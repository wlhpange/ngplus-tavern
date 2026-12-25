import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db";
import { saves, worldbookSessionState } from "../../src/server/db/schema";
import {
  cycleChatGreeting,
  ensureChatGreeting,
  runChatConversation,
} from "../../src/server/llm/conversation";
import {
  assignBook,
  createBook,
  replaceBookEntries,
  replaceMasterBookFromCharacterBook,
  type WorldBookInsert,
} from "../../src/server/worldbook";
import {
  createSession,
  deleteSession,
  purgeMasterChatData,
} from "../../src/server/chatSessions";
import { createCustomMaster } from "../../src/server/masters";
import {
  loadSessionWorldbookState,
  saveSessionWorldbookState,
} from "../../src/server/tavern/worldbookRuntime";
import { createTestDb, ScriptedModel, text } from "./helpers";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
});

function makeMaster(
  persona: Record<string, unknown> = { first_mes: "你好" },
  name = "测试会长",
): string {
  const created = createCustomMaster(db, userId, {
    name,
    brief: "用于世界书动态语义测试的会长",
    persona: persona as never,
  });
  db.update(saves).set({ activeMasterId: created.id }).where(eq(saves.userId, userId)).run();
  return created.id;
}

function attachBook(masterId: string, entries: WorldBookInsert[]): string {
  const bookId = createBook(db, userId, "动态世界书");
  replaceBookEntries(db, userId, bookId, entries);
  assignBook(db, userId, masterId, bookId);
  return bookId;
}

function stateRows(sessionId: string) {
  return db
    .select()
    .from(worldbookSessionState)
    .where(eq(worldbookSessionState.sessionId, sessionId))
    .all();
}

async function send(
  sessionId: string,
  message: string,
  extra: { worldbookRandom?: () => number } = {},
): Promise<{ system: string; all: string }> {
  const llm = new ScriptedModel([text("好。")]);
  await runChatConversation(db, userId, message, sessionId, {
    model: llm.model,
    memoryExtractor: null,
    ...extra,
  });
  const call = llm.calls[0];
  return { system: call.system, all: [call.system, ...call.messages.map((m) => m.text)].join("\n") };
}

describe("P1-2 集成 · sticky 与 cooldown", () => {
  it("sticky：turn0 触发后无 keyword 仍注入 turn1/2，turn3 失效；状态表随之清理", async () => {
    const masterId = makeMaster({ first_mes: "暗号 开场白" });
    attachBook(masterId, [
      { keys: ["暗号"], content: "STICKY_SECRET", extensions: { sticky: 2 } },
    ]);
    const sessionId = createSession(db, userId, masterId, "sticky 会话");
    ensureChatGreeting(db, userId, sessionId);

    // turn0：greeting 里含关键词 → 命中触发
    const t0 = await send(sessionId, "第一句");
    expect(t0.system).toContain("STICKY_SECRET");
    const rows0 = stateRows(sessionId);
    expect(rows0).toHaveLength(1);
    expect(rows0[0]).toMatchObject({
      userId,
      lastTriggerTurn: 0,
      stickyUntilTurn: 2,
      cooldownUntilTurn: 2,
    });

    // turn1/turn2：历史末尾已不含「暗号」，sticky 自动注入
    expect((await send(sessionId, "第二句")).system).toContain("STICKY_SECRET");
    expect((await send(sessionId, "第三句")).system).toContain("STICKY_SECRET");

    // turn2 保存时状态过期 → 被清理；turn3 不再注入
    expect(stateRows(sessionId)).toHaveLength(0);
    expect((await send(sessionId, "第四句")).system).not.toContain("STICKY_SECRET");
  });

  it("cooldown=3：turn1/2/3 命中 keyword 也不注入，turn4 恢复", async () => {
    const masterId = makeMaster({ first_mes: "暗号 开场白" });
    attachBook(masterId, [
      { keys: ["暗号"], content: "COOLDOWN_SECRET", extensions: { cooldown: 3 } },
    ]);
    const sessionId = createSession(db, userId, masterId, "cooldown 会话");
    ensureChatGreeting(db, userId, sessionId);

    expect((await send(sessionId, "暗号 第0问")).system).toContain("COOLDOWN_SECRET"); // turn0 触发
    for (const n of [1, 2, 3]) {
      expect((await send(sessionId, "暗号 第" + n + "问")).system).not.toContain("COOLDOWN_SECRET");
    }
    expect((await send(sessionId, "暗号 第4问")).system).toContain("COOLDOWN_SECRET"); // turn4 恢复
  });
});

describe("P1-2 集成 · probability 与注入随机源", () => {
  it("probability=0 永不注入；中间值按 worldbookRandom 判定；不传也不炸", async () => {
    const masterId = makeMaster({ first_mes: "零 半 开场白" });
    attachBook(masterId, [
      { keys: ["零"], content: "PROB_ZERO", extensions: { probability: 0 } },
      { keys: ["半"], content: "PROB_FIFTY", extensions: { probability: 50 } },
    ]);
    const sessionId = createSession(db, userId, masterId, "probability 会话");
    ensureChatGreeting(db, userId, sessionId);

    const t0 = await send(sessionId, "零 半 第一问", { worldbookRandom: () => 0 });
    expect(t0.system).toContain("PROB_FIFTY"); // 0*100 < 50
    expect(t0.system).not.toContain("PROB_ZERO"); // 0 恒不过

    const t1 = await send(sessionId, "零 半 第二问", { worldbookRandom: () => 0.99 });
    expect(t1.system).not.toContain("PROB_FIFTY"); // 99 < 50 false
    expect(t1.system).not.toContain("PROB_ZERO");

    // 不传 worldbookRandom（默认 Math.random）不抛错
    await expect(send(sessionId, "无关的话")).resolves.toBeTruthy();
  });
});

describe("P1-2 集成 · 顶层动态字段转换落库后生效", () => {
  it("character_book 顶层 sticky/probability 经 convertCharacterBook 落库并参与激活", async () => {
    const masterId = makeMaster({ first_mes: "暗号 开场白" });
    const replaced = replaceMasterBookFromCharacterBook(db, userId, masterId, "测试会长", {
      entries: [
        {
          keys: ["暗号"],
          content: "TOP_STICKY",
          enabled: true,
          probability: 100,
          sticky: 1,
          extensions: { depth: 4, role: "system" },
        },
      ],
    });
    expect(replaced.entries).toBe(1);
    const sessionId = createSession(db, userId, masterId, "顶层字段会话");
    ensureChatGreeting(db, userId, sessionId);

    expect((await send(sessionId, "第一句")).system).toContain("TOP_STICKY"); // turn0 触发
    expect((await send(sessionId, "第二句")).system).toContain("TOP_STICKY"); // turn1 sticky
    expect((await send(sessionId, "第三句")).system).not.toContain("TOP_STICKY"); // turn2 失效
  });
});

describe("P1-2 集成 · 清理", () => {
  it("deleteSession 清空该会话状态；其他会话不受影响", async () => {
    const masterId = makeMaster({ first_mes: "暗号 开场白" });
    attachBook(masterId, [
      { keys: ["暗号"], content: "DEL_SECRET", extensions: { sticky: 3 } },
    ]);
    const s1 = createSession(db, userId, masterId, "会话一");
    const s2 = createSession(db, userId, masterId, "会话二");
    ensureChatGreeting(db, userId, s1);
    ensureChatGreeting(db, userId, s2);

    await send(s1, "第一句");
    await send(s2, "第一句");
    expect(stateRows(s1)).toHaveLength(1);
    expect(stateRows(s2)).toHaveLength(1);

    deleteSession(db, userId, s1);
    expect(stateRows(s1)).toHaveLength(0);
    expect(stateRows(s2)).toHaveLength(1);
  });

  it("cycleChatGreeting 清空该会话状态", () => {
    const masterId = makeMaster({ first_mes: "开场一", alternate_greetings: ["开场二"] });
    const sessionId = createSession(db, userId, masterId, "换开场白");
    ensureChatGreeting(db, userId, sessionId);
    saveSessionWorldbookState(
      db,
      userId,
      sessionId,
      { e: { lastTriggerTurn: 0, stickyUntilTurn: 9, cooldownUntilTurn: 9 } },
      0,
    );
    expect(loadSessionWorldbookState(db, userId, sessionId)).not.toEqual({});

    const cycled = cycleChatGreeting(db, userId, sessionId);
    expect(cycled.ok).toBe(true);
    expect(loadSessionWorldbookState(db, userId, sessionId)).toEqual({});
  });

  it("purgeMasterChatData 清空该会长名下全部会话状态", async () => {
    const masterId = makeMaster({ first_mes: "暗号 开场白" });
    attachBook(masterId, [
      { keys: ["暗号"], content: "PURGE_SECRET", extensions: { sticky: 3 } },
    ]);
    const s1 = createSession(db, userId, masterId, "A");
    const s2 = createSession(db, userId, masterId, "B");
    ensureChatGreeting(db, userId, s1);
    ensureChatGreeting(db, userId, s2);
    await send(s1, "第一句");
    await send(s2, "第一句");
    expect(stateRows(s1)).toHaveLength(1);
    expect(stateRows(s2)).toHaveLength(1);

    purgeMasterChatData(db, userId, masterId);
    expect(stateRows(s1)).toHaveLength(0);
    expect(stateRows(s2)).toHaveLength(0);
  });
});
