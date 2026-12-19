import { describe, it, expect, beforeEach } from "vitest";
import { wrapLanguageModel, simulateStreamingMiddleware } from "ai";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { eq } from "drizzle-orm";
import { createTestDb, ScriptedModel, text } from "../llm/helpers";
import type { Db } from "../../src/server/db";
import { saves } from "../../src/server/db/schema";
import { createSession, ensureActiveSession, getSession, listSessions, setSessionReplyLengthTier } from "../../src/server/chatSessions";
import { setRpEnabled } from "../../src/server/rp";
import { buildChatPrompt } from "../../src/server/llm/prompts";
import { runChatConversation, type ConversationStreamEvent } from "../../src/server/llm/conversation";
import {
  REPLY_LENGTH_TIERS,
  DEFAULT_REPLY_LENGTH_TIER,
  buildReplyLengthRetryRule,
  buildReplyLengthRule,
  clampReplyToMax,
  countReplyChars,
  isReplyLengthInRange,
  parseReplyLengthTier,
} from "../../src/lib/chatReplyLength";

let db: Db;
let userId: string;
let sessionId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
  const save = db.select().from(saves).where(eq(saves.userId, userId)).get()!;
  sessionId = ensureActiveSession(db, userId, save.activeMasterId!);
  setRpEnabled(db, true);
});

/** 生成一段“非空白字符数 = n”的中文文本（不含换行/空格）。 */
function zh(n: number): string {
  return "她".repeat(Math.max(0, n - 1)) + "。";
}

describe("回复字数三档定义（src/lib/chatReplyLength）", () => {
  it("三档边界：100–1000 / 1000–2000 / 2000–5000；默认二档", () => {
    expect(REPLY_LENGTH_TIERS.map((t) => [t.min, t.max])).toEqual([
      [100, 1000],
      [1000, 2000],
      [2000, 5000],
    ]);
    expect(DEFAULT_REPLY_LENGTH_TIER).toBe(2);
    expect(REPLY_LENGTH_TIERS.map((t) => t.rangeText)).toEqual(["100–1000 字", "1000–2000 字", "2000–5000 字"]);
    expect(REPLY_LENGTH_TIERS.map((t) => t.maxOutputTokens)).toEqual([2048, 4096, 8000]);
  });

  it("parseReplyLengthTier 只接受 1/2/3（数字或数字字符串）", () => {
    expect(parseReplyLengthTier(1)).toBe(1);
    expect(parseReplyLengthTier("3")).toBe(3);
    expect(parseReplyLengthTier(" 2 ")).toBe(2);
    for (const bad of [0, 4, 2.5, "", "2.0", "abc", null, undefined, {}]) {
      expect(parseReplyLengthTier(bad)).toBeNull();
    }
  });

  it("字数统计去掉空白、标点算字；区间边界含端点", () => {
    expect(countReplyChars(" 你 好，\n世界！ ")).toBe(6);
    expect(isReplyLengthInRange(zh(100), 1)).toBe(true);
    expect(isReplyLengthInRange(zh(1000), 1)).toBe(true);
    expect(isReplyLengthInRange(zh(99), 1)).toBe(false);
    expect(isReplyLengthInRange(zh(1001), 1)).toBe(false);
    expect(isReplyLengthInRange(zh(1999), 2)).toBe(true);
    expect(isReplyLengthInRange(zh(2000), 2)).toBe(true);
    expect(isReplyLengthInRange(zh(2001), 2)).toBe(false);
    expect(isReplyLengthInRange(zh(2000), 3)).toBe(true);
    expect(isReplyLengthInRange(zh(5000), 3)).toBe(true);
    expect(isReplyLengthInRange(zh(5001), 3)).toBe(false);
  });

  it("clampReplyToMax：优先按区间后段的完整句末收束，无标点时精确截到上限", () => {
    const s1 = "甲".repeat(85) + "。「乙」" + "丙".repeat(30);
    const clamped = clampReplyToMax(s1, 100);
    expect(countReplyChars(clamped)).toBeLessThanOrEqual(100);
    expect(clamped.endsWith("。“") || clamped.endsWith("。") || clamped.endsWith("」")).toBe(true);
    const noPunc = "字".repeat(120);
    expect(countReplyChars(clampReplyToMax(noPunc, 100))).toBe(100);
  });

  it("buildReplyLengthRule：含硬边界/目标/最高优先级，并明确覆盖旧的 2k~5k 指示", () => {
    const r2 = buildReplyLengthRule(2);
    expect(r2).toContain("【本轮回复字数 · 最高优先级】");
    expect(r2).toContain("1000–2000 字");
    expect(r2).toContain("1200–1800 字");
    expect(r2).not.toContain("2,000 to 5,000");
    expect(r2).toContain("一律以本轮区间为准");
    expect(buildReplyLengthRule(1)).toContain("100–1000 字");
    expect(buildReplyLengthRule(3)).toContain("2000–5000 字");
    const retry = buildReplyLengthRetryRule(1, 42);
    expect(retry).toContain("字数校验未通过");
    expect(retry).toContain("42 字");
    expect(retry).toContain("100–1000 字");
  });

  it("buildChatPrompt 传档位时去掉 R18 旧的 2,000 to 5,000 固定建议；不传时保留", () => {
    const base = {
      masterName: "薇拉",
      persona: {},
      memories: [],
      adultContent: true,
    } as Parameters<typeof buildChatPrompt>[0];
    const off = buildChatPrompt(base);
    expect(off).toContain("2,000 to 5,000");
    const withTier = buildChatPrompt({ ...base, replyLengthTier: 2 });
    expect(withTier).not.toContain("2,000 to 5,000");
    expect(withTier).toContain("【本轮回复字数】");
    expect(withTier).toContain("<general-rules>");
  });
});

describe("每会话字数档位持久化", () => {
  it("新会话默认二档；getSession / listSessions 带 replyLengthTier", () => {
    const s = getSession(db, userId, sessionId)!;
    expect(s.replyLengthTier).toBe(2);
    const list = listSessions(db, userId, s.masterId);
    expect(list.find((x) => x.id === sessionId)?.replyLengthTier).toBe(2);
  });

  it("setSessionReplyLengthTier 可切到三档并读回（不影响其它会话）", () => {
    const other = createSession(db, userId, getSession(db, userId, sessionId)!.masterId, "另一段");
    expect(setSessionReplyLengthTier(db, userId, sessionId, 3)).toBe(true);
    expect(getSession(db, userId, sessionId)!.replyLengthTier).toBe(3);
    expect(getSession(db, userId, other)!.replyLengthTier).toBe(2);
    expect(setSessionReplyLengthTier(db, userId, "no-such-session", 1)).toBe(false);
  });
});

describe("runChatConversation 字数档位", () => {
  it("二档：system 末尾带硬性规则，并覆盖 R18 旧 2k~5k；1500 字落在区间内不重试", async () => {
    const reply = zh(1500);
    const llm = new ScriptedModel([text(reply)]);
    const r = await runChatConversation(db, userId, "陪我聊聊。", sessionId, {
      model: llm.model,
      replyLengthTier: 2,
    });
    expect(r.replyText).toBe(reply);
    expect(llm.calls).toHaveLength(1);
    const sys = llm.calls[0].system;
    expect(sys).toContain("【本轮回复字数 · 最高优先级】");
    expect(sys).toContain("1000–2000 字");
    expect(sys).not.toContain("2,000 to 5,000");
    expect(sys.indexOf("【本轮回复字数 · 最高优先级】")).toBeGreaterThan(sys.indexOf("<general-rules>"));
  });

  it("一档：回复太短会自动重试一次；最终落库的是重试后 500 字版本", async () => {
    const short = "太短了。";
    const good = zh(500);
    const llm = new ScriptedModel([text(short), text(good)]);
    const r = await runChatConversation(db, userId, "你在干嘛？", sessionId, {
      model: llm.model,
      replyLengthTier: 1,
    });
    expect(llm.calls).toHaveLength(2);
    expect(r.replyText).toBe(good);
    expect(countReplyChars(r.replyText)).toBe(500);
    expect(llm.calls[0].system).toContain("100–1000 字");
    expect(llm.calls[1].system).toContain("【字数校验未通过 · 必须重写】");
    expect(llm.calls[1].system).toContain("4 字");
    expect(llm.calls[1].system).toContain("100–1000 字");
  });

  it("流式一档太短：发 reset 清空草稿 → 重试 500 字 → 最终 delta 拼起来就是成品", async () => {
    const short = "太短了。";
    const good = zh(500);
    const scripted = new ScriptedModel([text(short), text(good)]);
    const model = wrapLanguageModel({
      model: scripted.model as unknown as LanguageModelV4,
      middleware: simulateStreamingMiddleware(),
    });
    const events: ConversationStreamEvent[] = [];
    const r = await runChatConversation(db, userId, "你在干嘛？", sessionId, {
      model,
      onEvent: (e) => events.push(e),
      replyLengthTier: 1,
    });
    expect(r.replyText).toBe(good);
    expect(scripted.calls).toHaveLength(2);
    const resetIndexes = events.map((e, i) => (e.type === "reset" ? i : -1)).filter((i) => i >= 0);
    expect(resetIndexes).toHaveLength(1);
    const beforeReset = events.slice(0, resetIndexes[0]).filter((e): e is Extract<ConversationStreamEvent, { type: "delta" }> => e.type === "delta");
    expect(beforeReset.length).toBeGreaterThan(0);
    const afterReset = events.slice(resetIndexes[0] + 1).filter((e): e is Extract<ConversationStreamEvent, { type: "delta" }> => e.type === "delta").map((e) => e.text).join("");
    expect(afterReset).toBe(good);
    expect(scripted.calls[1].system).toContain("【字数校验未通过 · 必须重写】");
  });

  it("三档：超过 5000 字也会重写；最终落在 2000–5000", async () => {
    const tooLong = zh(5100);
    const good = zh(2600);
    const llm = new ScriptedModel([text(tooLong), text(good)]);
    const r = await runChatConversation(db, userId, "写长一点。", sessionId, {
      model: llm.model,
      replyLengthTier: 3,
    });
    expect(llm.calls).toHaveLength(2);
    expect(r.replyText).toBe(good);
    expect(countReplyChars(r.replyText)).toBeGreaterThanOrEqual(2000);
    expect(countReplyChars(r.replyText)).toBeLessThanOrEqual(5000);
  });

  it("不传档位时保持旧行为：不追加字数规则、不因短回复重试", async () => {
    const llm = new ScriptedModel([text("好呀。")]);
    const r = await runChatConversation(db, userId, "你好", sessionId, { model: llm.model });
    expect(r.replyText).toBe("好呀。");
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0].system).toContain("2,000 to 5,000");
    expect(llm.calls[0].system).not.toContain("【本轮回复字数 · 最高优先级】");
  });

  it("一档重试后依然超过 1000 字时，确定性按句末收束到上限内", async () => {
    const stillLong = "她".repeat(920) + "。" + "风".repeat(220) + "。";
    const llm = new ScriptedModel([text(zh(1300)), text(stillLong)]);
    const r = await runChatConversation(db, userId, "聊聊", sessionId, {
      model: llm.model,
      replyLengthTier: 1,
    });
    expect(llm.calls).toHaveLength(2);
    expect(countReplyChars(r.replyText)).toBe(921);
    expect(r.replyText.endsWith("。")).toBe(true);
  });
});
