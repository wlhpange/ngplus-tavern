import { describe, it, expect, beforeEach } from "vitest";
import { wrapLanguageModel, simulateStreamingMiddleware } from "ai";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { eq } from "drizzle-orm";
import { createTestDb, ScriptedModel, text } from "../llm/helpers";
import type { Db } from "../../src/server/db";
import { chatLog, saves } from "../../src/server/db/schema";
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
  isUnlimitedReplyLength,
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

/** 把 ScriptedModel 包成流式（simulateStreamingMiddleware），模拟真实增量输出。 */
function streamingModel(scripted: ScriptedModel) {
  return wrapLanguageModel({
    model: scripted.model as unknown as LanguageModelV4,
    middleware: simulateStreamingMiddleware(),
  });
}

/** 已落库的最后一条 master 消息正文 */
function lastStoredMaster(): string | undefined {
  const rows = db
    .select()
    .from(chatLog)
    .where(eq(chatLog.mode, "chat"))
    .all()
    .filter((r) => r.role === "master");
  return rows[rows.length - 1]?.content;
}

/** onEvent 捕获到的 delta 拼接文本 */
function deltaText(events: ConversationStreamEvent[]): string {
  return events
    .filter((e): e is Extract<ConversationStreamEvent, { type: "delta" }> => e.type === "delta")
    .map((e) => e.text)
    .join("");
}

describe("回复字数四档定义（src/lib/chatReplyLength）", () => {
  it("四档边界：100–1000 / 1000–2000 / 2000–5000 / 不限制；默认二档", () => {
    expect(REPLY_LENGTH_TIERS.map((t) => t.tier)).toEqual([1, 2, 3, 4]);
    expect(REPLY_LENGTH_TIERS.map((t) => t.key)).toEqual(["short", "medium", "long", "unlimited"]);
    expect(REPLY_LENGTH_TIERS.map((t) => t.unlimited)).toEqual([false, false, false, true]);
    expect(REPLY_LENGTH_TIERS.map((t) => [t.min, t.max])).toEqual([
      [100, 1000],
      [1000, 2000],
      [2000, 5000],
      [0, Number.POSITIVE_INFINITY],
    ]);
    expect(DEFAULT_REPLY_LENGTH_TIER).toBe(2);
    expect(REPLY_LENGTH_TIERS.map((t) => t.rangeText)).toEqual([
      "100–1000 字",
      "1000–2000 字",
      "2000–5000 字",
      "不限字数",
    ]);
    expect(REPLY_LENGTH_TIERS.map((t) => t.maxOutputTokens)).toEqual([2048, 4096, 8000, null]);
    const unlimited = REPLY_LENGTH_TIERS[3];
    expect(unlimited.tier).toBe(4);
    expect(unlimited.label).toBe("不限制");
    expect(unlimited.name).toBe("不限制");
    expect(unlimited.hint).toBe("不设字数上限，长短由剧情自然决定");
    expect(isUnlimitedReplyLength(4)).toBe(true);
    expect(isUnlimitedReplyLength(1)).toBe(false);
    expect(isUnlimitedReplyLength(2)).toBe(false);
    expect(isUnlimitedReplyLength(3)).toBe(false);
  });

  it("parseReplyLengthTier 接受 1/2/3/4（数字或带空白的数字字符串）", () => {
    expect(parseReplyLengthTier(1)).toBe(1);
    expect(parseReplyLengthTier("3")).toBe(3);
    expect(parseReplyLengthTier(" 2 ")).toBe(2);
    expect(parseReplyLengthTier(4)).toBe(4);
    expect(parseReplyLengthTier("4")).toBe(4);
    expect(parseReplyLengthTier(" 4 ")).toBe(4);
    for (const bad of [0, 5, -1, 2.5, "", "2.0", "5", "abc", null, undefined, {}]) {
      expect(parseReplyLengthTier(bad)).toBeNull();
    }
  });

  it("字数统计去掉空白、标点算字；区间边界含端点；第 4 档任何文本都在区间内", () => {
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
    expect(isReplyLengthInRange("", 4)).toBe(true);
    expect(isReplyLengthInRange("好。", 4)).toBe(true);
    expect(isReplyLengthInRange(zh(200000), 4)).toBe(true);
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

  it("第 4 档：buildReplyLengthRule 与 buildReplyLengthRetryRule 都返回空串", () => {
    expect(buildReplyLengthRule(4)).toBe("");
    expect(buildReplyLengthRetryRule(4, 12000)).toBe("");
    expect(buildReplyLengthRetryRule(4, 0)).toBe("");
  });

  it("buildChatPrompt 传 1-3 档时去掉 R18 旧的 2,000 to 5,000 固定建议；不传时保留", () => {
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
    expect(withTier).toContain("follow the 【本轮回复字数】");
    expect(withTier).toContain("<general-rules>");
  });

  it("buildChatPrompt 第 4 档：R18 改为中性无限制表述，不引用旧 2k~5k 或字数规则", () => {
    const base = {
      masterName: "薇拉",
      persona: {},
      memories: [],
      adultContent: true,
    } as Parameters<typeof buildChatPrompt>[0];
    const tier4 = buildChatPrompt({ ...base, replyLengthTier: 4 });
    expect(tier4).not.toContain("【本轮回复字数");
    expect(tier4).not.toContain("2,000 to 5,000");
    expect(tier4).not.toContain("follow the 【本轮回复字数】");
    expect(tier4).toContain(
      "In-character reply length is unrestricted: follow the scene and dramatic rhythm naturally; replies may be short or very long as the story demands.",
    );
    expect(tier4).toContain("<general-rules>");
    const plain4 = buildChatPrompt({ ...base, adultContent: false, replyLengthTier: 4 });
    expect(plain4).not.toContain("【本轮回复字数");
    expect(plain4).not.toContain("2,000 to 5,000");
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

  it("setSessionReplyLengthTier 可切到四档「不限制」并读回（不影响其它会话）", () => {
    const other = createSession(db, userId, getSession(db, userId, sessionId)!.masterId, "另一段");
    expect(setSessionReplyLengthTier(db, userId, sessionId, 4)).toBe(true);
    expect(getSession(db, userId, sessionId)!.replyLengthTier).toBe(4);
    expect(listSessions(db, userId, getSession(db, userId, sessionId)!.masterId).find((x) => x.id === sessionId)?.replyLengthTier).toBe(4);
    expect(getSession(db, userId, other)!.replyLengthTier).toBe(2);
    expect(setSessionReplyLengthTier(db, userId, "no-such-session", 4)).toBe(false);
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
    expect(llm.calls[0].maxOutputTokens).toBe(4096);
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
    expect(lastStoredMaster()).toBe(good);
    expect(llm.calls[0].system).toContain("100–1000 字");
    expect(llm.calls[1].system).toContain("【字数校验未通过 · 必须重写】");
    expect(llm.calls[1].system).toContain("4 字");
    expect(llm.calls[1].system).toContain("100–1000 字");
  });

  it("流式一档太短：不再 reset/重试，只调一次 LLM，短回复原文落库", async () => {
    const short = "太短了。";
    const scripted = new ScriptedModel([text(short)]);
    const events: ConversationStreamEvent[] = [];
    const r = await runChatConversation(db, userId, "你在干嘛？", sessionId, {
      model: streamingModel(scripted),
      onEvent: (e) => events.push(e),
      replyLengthTier: 1,
    });
    expect(scripted.calls).toHaveLength(1);
    expect(events.some((e) => e.type === "reset")).toBe(false);
    expect(r.replyText).toBe(short);
    expect(lastStoredMaster()).toBe(short);
    expect(deltaText(events)).toBe(short);
    expect(scripted.calls[0].system).not.toContain("【字数校验未通过");
    expect(scripted.calls[0].maxOutputTokens).toBe(2048);
  });

  it("流式一档空文本：不重试，沿用原有兜底句", async () => {
    const scripted = new ScriptedModel([text("")]);
    const events: ConversationStreamEvent[] = [];
    const r = await runChatConversation(db, userId, "还在吗？", sessionId, {
      model: streamingModel(scripted),
      onEvent: (e) => events.push(e),
      replyLengthTier: 1,
    });
    expect(scripted.calls).toHaveLength(1);
    expect(events.some((e) => e.type === "reset")).toBe(false);
    expect(r.replyText).toContain("没接上话");
    expect(lastStoredMaster()).toBe(r.replyText);
  });
  it("流式一档超长：不重试不 reset，delta 是原文，返回值/落库按句末静默收束", async () => {
    const raw = ("她".repeat(99) + "。").repeat(13);
    expect(countReplyChars(raw)).toBe(1300);
    const expected = clampReplyToMax(raw, 1000);
    expect(countReplyChars(expected)).toBe(1000);
    expect(expected).not.toBe(raw);
    expect(expected.endsWith("。")).toBe(true);
    const scripted = new ScriptedModel([text(raw)]);
    const events: ConversationStreamEvent[] = [];
    const r = await runChatConversation(db, userId, "再写长一点。", sessionId, {
      model: streamingModel(scripted),
      onEvent: (e) => events.push(e),
      replyLengthTier: 1,
    });
    expect(scripted.calls).toHaveLength(1);
    expect(events.some((e) => e.type === "reset")).toBe(false);
    expect(deltaText(events)).toBe(raw);
    expect(r.replyText).toBe(expected);
    expect(countReplyChars(r.replyText)).toBeLessThanOrEqual(1000);
    expect(lastStoredMaster()).toBe(expected);
    expect(scripted.calls[0].system).not.toContain("【字数校验未通过");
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
    expect(llm.calls[0].maxOutputTokens).toBe(8000);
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

  it("四档「不限制」：12000 字长回复一次调用原文落库，不重试、不发 reset、不传 maxOutputTokens", async () => {
    const raw = zh(12000);
    const scripted = new ScriptedModel([text(raw)]);
    const events: ConversationStreamEvent[] = [];
    const r = await runChatConversation(db, userId, "把这一幕写长。", sessionId, {
      model: streamingModel(scripted),
      onEvent: (e) => events.push(e),
      replyLengthTier: 4,
    });
    expect(scripted.calls).toHaveLength(1);
    expect(events.some((e) => e.type === "reset")).toBe(false);
    expect(deltaText(events)).toBe(raw);
    expect(r.replyText).toBe(raw);
    expect(countReplyChars(r.replyText)).toBeGreaterThan(5000);
    expect(lastStoredMaster()).toBe(raw);
    const sys = scripted.calls[0].system;
    expect(sys).not.toContain("【本轮回复字数");
    expect(sys).not.toContain("2,000 to 5,000");
    expect(sys).not.toContain("follow the 【本轮回复字数】");
    expect(sys).not.toContain("【字数校验未通过");
    expect(sys).toContain("In-character reply length is unrestricted");
    expect(scripted.calls[0].maxOutputTokens).toBeUndefined();
  });

  it("四档「不限制」：极短回复也不重试，一次调用原文落库", async () => {
    const scripted = new ScriptedModel([text("好。")]);
    const events: ConversationStreamEvent[] = [];
    const r = await runChatConversation(db, userId, "嗯？", sessionId, {
      model: streamingModel(scripted),
      onEvent: (e) => events.push(e),
      replyLengthTier: 4,
    });
    expect(scripted.calls).toHaveLength(1);
    expect(events.some((e) => e.type === "reset")).toBe(false);
    expect(r.replyText).toBe("好。");
    expect(lastStoredMaster()).toBe("好。");
    expect(deltaText(events)).toBe("好。");
    expect(scripted.calls[0].maxOutputTokens).toBeUndefined();
  });

  it("四档「不限制」非流式：同样不重试、不截断，超长原文落库", async () => {
    const raw = zh(6000);
    const llm = new ScriptedModel([text(raw)]);
    const r = await runChatConversation(db, userId, "继续写。", sessionId, {
      model: llm.model,
      replyLengthTier: 4,
    });
    expect(llm.calls).toHaveLength(1);
    expect(r.replyText).toBe(raw);
    expect(lastStoredMaster()).toBe(raw);
    expect(llm.calls[0].maxOutputTokens).toBeUndefined();
  });
});
