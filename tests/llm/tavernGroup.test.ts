import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db";
import {
  chatLog,
  chatSessionVariables,
} from "../../src/server/db/schema";
import { createCustomMaster } from "../../src/server/masters";
import {
  createSession,
  deleteSession,
  getSession,
} from "../../src/server/chatSessions";
import {
  GROUP_WORLDBOOK_BUDGET_TOKENS,
  createGroupSession,
  pickGroupSpeaker,
  updateGroupParticipants,
} from "../../src/server/tavern/groupChat";
import {
  GroupSpeakerError,
  runChatConversation,
} from "../../src/server/llm/chatTurn";
import { ensureChatGreeting } from "../../src/server/llm/conversation";
import { loadChatPromptContext } from "../../src/server/llm/promptContext";
import {
  assignBook,
  createBook,
  replaceBookEntries,
  type WorldBookInsert,
} from "../../src/server/worldbook";
import {
  applyUserVariablePatch,
  getOrMigrateSessionVariables,
} from "../../src/server/tavern/variableService";
import { addMemory } from "../../src/server/memory";
import { getReplyLengthSpec } from "../../src/lib/chatReplyLength";
import { createTestDb, ScriptedModel, text } from "./helpers";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
});

function makeChar(
  name: string,
  opts: {
    description?: string;
    first_mes?: string;
    mes_example?: string;
    extensions?: Record<string, unknown>;
  } = {},
): string {
  const created = createCustomMaster(db, userId, {
    name,
    brief: "群聊集成测试用角色设定",
    persona: {
      first_mes: opts.first_mes ?? "FIRST_" + name,
      description: opts.description ?? "DESC_" + name,
      ...(opts.mes_example ? { mes_example: opts.mes_example } : {}),
      ...(opts.extensions ? { extensions: opts.extensions } : {}),
    } as never,
  });
  return created.id;
}

function attachBook(masterId: string, entries: WorldBookInsert[], tokenBudget?: number): string {
  const bookId = createBook(db, userId, "测试书 " + masterId, {
    ...(tokenBudget != null ? { tokenBudget } : {}),
  });
  replaceBookEntries(db, userId, bookId, entries);
  assignBook(db, userId, masterId, bookId);
  return bookId;
}

function statusHtml(loc: string): string {
  return (
    "<ul><li><strong>地点:</strong> <span>" + loc + "</span></li></ul>"
  );
}

function masterRows(sessionId: string) {
  return db
    .select()
    .from(chatLog)
    .where(eq(chatLog.sessionId, sessionId))
    .all()
    .filter((r) => r.role === "master");
}

function regexScript(input: Record<string, unknown>): Record<string, unknown> {
  const id = typeof input.id === "string" ? input.id : "r";
  return {
    id,
    scriptName: id,
    findRegex: "/x/g",
    replaceString: "",
    placement: [1, 2],
    disabled: false,
    markdownOnly: false,
    promptOnly: false,
    minDepth: null,
    maxDepth: null,
    trimStrings: [],
    substituteRegex: 0,
    ...input,
  };
}

describe("P2-5 群聊 · 确定性轮转与 ctx 隔离", () => {
  it("自动 host → B → host 轮转；ctx / 世界书 / {{char}} / 回复归属各自隔离；显式 speaker 可覆盖；未知发言人拒绝且零写入", async () => {
    const host = makeChar("甲群主", { description: "HOST_CARD_DESC {{char}}" });
    const b = makeChar("乙成员", { description: "B_CARD_DESC {{char}}" });
    attachBook(host, [
      { keys: ["hostkey"], content: "HOST_WORLDBOOK_ONLY", constant: true },
    ]);
    attachBook(b, [{ keys: ["bkey"], content: "B_WORLDBOOK_ONLY", constant: true }]);

    const created = createGroupSession(db, userId, host, [b], "轮转测试群");
    if (!created.ok) throw new Error("group create failed");
    const sid = created.sessionId;
    expect(masterRows(sid)).toHaveLength(0);

    // 第 1 轮：自动 → host
    const m1 = new ScriptedModel([text("甲的第一句回答")]);
    const r1 = await runChatConversation(db, userId, "第一问", sid, {
      model: m1.model,
      memoryExtractor: null,
    });
    expect(r1.speakerId).toBe(host);
    expect(r1.speakerName).toBe("甲群主");
    expect(m1.calls[0].system).toContain("HOST_CARD_DESC 甲群主");
    expect(m1.calls[0].system).toContain("HOST_WORLDBOOK_ONLY");
    expect(m1.calls[0].system).not.toContain("B_CARD_DESC");
    expect(m1.calls[0].system).not.toContain("B_WORLDBOOK_ONLY");
    expect(m1.calls[0].messages.some((m) => m.text === "第一问")).toBe(true);
    const row1 = db.select().from(chatLog).where(eq(chatLog.id, r1.masterMessageId)).get()!;
    expect(row1.masterId).toBe(host);
    expect(row1.role).toBe("master");
    expect(row1.content).toBe("甲的第一句回答");
    const userRow1 = db.select().from(chatLog).where(eq(chatLog.id, r1.userMessageId)).get()!;
    expect(userRow1.masterId).toBeNull();

    // 第 2 轮：自动 → B（ctx/卡/世界书/宏 全是 B 的）
    const m2 = new ScriptedModel([text("乙的回答 B_ANSWER")]);
    const r2 = await runChatConversation(db, userId, "第二问", sid, {
      model: m2.model,
      memoryExtractor: null,
    });
    expect(r2.speakerId).toBe(b);
    expect(r2.speakerName).toBe("乙成员");
    expect(m2.calls[0].system).toContain("B_CARD_DESC 乙成员");
    expect(m2.calls[0].system).toContain("B_WORLDBOOK_ONLY");
    expect(m2.calls[0].system).not.toContain("HOST_CARD_DESC");
    expect(m2.calls[0].system).not.toContain("HOST_WORLDBOOK_ONLY");
    // 全 session 历史保留：上一轮 host 的问答也在 messages 里
    expect(m2.calls[0].messages.some((m) => m.text === "甲的第一句回答")).toBe(true);
    expect(m2.calls[0].messages.some((m) => m.text === "第二问")).toBe(true);
    const row2 = db.select().from(chatLog).where(eq(chatLog.id, r2.masterMessageId)).get()!;
    expect(row2.masterId).toBe(b);

    // 第 3 轮：自动 → host（B 之后回首位）
    const m3 = new ScriptedModel([text("甲的第二句回答")]);
    const r3 = await runChatConversation(db, userId, "第三问", sid, {
      model: m3.model,
      memoryExtractor: null,
    });
    expect(r3.speakerId).toBe(host);
    expect(m3.calls[0].system).toContain("HOST_CARD_DESC 甲群主");

    // 显式 speakerId=B 强制 B：此时自动轮转本应 host（上一条 master 是 host）
    expect(pickGroupSpeaker(db, userId, sid)).toBe(b);
    // 先制造「上一条是 B」的状态，再显式指定 B（继续同一人）
    const m4 = new ScriptedModel([text("乙被点名继续")]);
    const r4 = await runChatConversation(db, userId, "请乙回答", sid, {
      model: m4.model,
      memoryExtractor: null,
      speakerId: b,
    });
    expect(r4.speakerId).toBe(b);
    expect(m4.calls[0].system).toContain("B_CARD_DESC 乙成员");
    // 现在上一条 master 是 B → 自动轮转应回到 host
    expect(pickGroupSpeaker(db, userId, sid)).toBe(host);

    // 未知 speakerId：抛 GroupSpeakerError，不调用模型、不落任何消息
    const beforeCount = db.select().from(chatLog).where(eq(chatLog.sessionId, sid)).all().length;
    const beforeVars = db
      .select()
      .from(chatSessionVariables)
      .where(eq(chatSessionVariables.sessionId, sid))
      .all().length;
    const poison = new ScriptedModel([text("不应出现的回复")]);
    await expect(
      runChatConversation(db, userId, "幽灵发言", sid, {
        model: poison.model,
        speakerId: "no-such-speaker",
        memoryExtractor: null,
      }),
    ).rejects.toBeInstanceOf(GroupSpeakerError);
    await expect(
      runChatConversation(db, userId, "幽灵发言2", sid, {
        model: poison.model,
        speakerId: "no-such-speaker",
        memoryExtractor: null,
      }),
    ).rejects.toThrow("未知发言人");
    expect(poison.calls).toHaveLength(0);
    expect(db.select().from(chatLog).where(eq(chatLog.sessionId, sid)).all().length).toBe(
      beforeCount,
    );
    expect(
      db
        .select()
        .from(chatSessionVariables)
        .where(eq(chatSessionVariables.sessionId, sid))
        .all().length,
    ).toBe(beforeVars);

    // 各回合 master 归属记录：host, b, host, b 交替
    const speakers = [r1, r2, r3, r4].map((r) => r.speakerId);
    expect(speakers).toEqual([host, b, host, b]);
  });
});

describe("P2-5 群聊 · 世界书预算帽", () => {
  it("群聊传 budgetTokens=GROUP_WORLDBOOK_BUDGET_TOKENS：超 4096 的常驻条目被截断；单聊不传预算仍全量", async () => {
    const host = makeChar("预算甲", { description: "BUDGET_HOST_DESC" });
    const b = makeChar("预算乙", { description: "BUDGET_B_DESC" });
    const entries: WorldBookInsert[] = [0, 1, 2, 3].map((i) => {
      const prefix = "BUDGET_ENTRY_" + i + "_";
      return {
        keys: ["budgetkey" + i],
        constant: true,
        content: prefix + "z".repeat(3000 - prefix.length),
        insertionOrder: i,
      };
    });
    // 书级预算 8192 高于群全局帽 4096：若没传预算 4 条都放得下（6000 tokens）。
    attachBook(host, entries, 8192);
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("group create failed");
    const sid = created.sessionId;

    const groupModel = new ScriptedModel([text("群聊回复")]);
    await runChatConversation(db, userId, "群里问", sid, {
      model: groupModel.model,
      memoryExtractor: null,
    });
    const groupSystem = groupModel.calls[0].system;
    expect(groupSystem).toContain("BUDGET_ENTRY_0_");
    expect(groupSystem).toContain("BUDGET_ENTRY_1_");
    expect(groupSystem).not.toContain("BUDGET_ENTRY_2_");
    expect(groupSystem).not.toContain("BUDGET_ENTRY_3_");
    expect(GROUP_WORLDBOOK_BUDGET_TOKENS).toBe(4096);

    // 同一本书的单聊：不传 budgetTokens → 沿用旧预算（8192），4 条都进
    const single = createSession(db, userId, host, "单聊预算回归");
    const singleModel = new ScriptedModel([text("单聊回复")]);
    await runChatConversation(db, userId, "单聊问", single, {
      model: singleModel.model,
      memoryExtractor: null,
    });
    const singleSystem = singleModel.calls[0].system;
    expect(singleSystem).toContain("BUDGET_ENTRY_0_");
    expect(singleSystem).toContain("BUDGET_ENTRY_3_");
  });
});

describe("P2-5 群聊 · 状态 / 变量 / 记忆隔离", () => {
  it("A 的状态栏 HTML 不流入 B：B 用自己 mes_example 种子；变量 scope 独立；user patch 不串", async () => {
    const host = makeChar("变量甲", {
      description: "HOST_CARD {{char}} {{my_field}}",
      mes_example: statusHtml("A种子地点"),
    });
    const b = makeChar("变量乙", {
      description: "B_CARD {{char}} {{my_field}}",
      mes_example: statusHtml("B种子地点"),
    });
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("group create failed");
    const sid = created.sessionId;

    // 第 1 轮 host：回复里带 A 的地点状态 HTML
    const m1 = new ScriptedModel([text(statusHtml("A回复地点") + " A 的回复")]);
    const r1 = await runChatConversation(db, userId, "第一问", sid, {
      model: m1.model,
      memoryExtractor: null,
    });
    expect(r1.speakerId).toBe(host);
    let hostState = getOrMigrateSessionVariables(db, userId, sid, {
      scopeMasterId: host,
      masterId: host,
    });
    expect(hostState.scopeMasterId).toBe(host);
    expect(hostState.values.char_loc).toBe("A回复地点");

    // 用户 patch host scope 的 my_field：只影响 host
    const patched = applyUserVariablePatch(db, userId, sid, {
      expectedRevision: hostState.revision,
      scopeMasterId: host,
      patches: [{ key: "my_field", value: "HOST_FIELD_ONLY" }],
    });
    expect(patched.ok).toBe(true);
    hostState = getOrMigrateSessionVariables(db, userId, sid, {
      scopeMasterId: host,
      masterId: host,
    });
    expect(hostState.values.my_field).toBe("HOST_FIELD_ONLY");

    // B 尚未发言 → 自己 mes_example 的种子（不是 A 的状态）
    const bState = getOrMigrateSessionVariables(db, userId, sid, {
      scopeMasterId: b,
      masterId: b,
    });
    expect(bState.values.char_loc).toBe("B种子地点");
    expect(bState.values.my_field).toBe("");

    // 第 2 轮自动 B：system 不含 Host 的自定义变量值；{{char_loc}} 展开为 B 的种子
    const m2 = new ScriptedModel([text("地点={{char_loc}} 字段={{my_field}}")]);
    const r2 = await runChatConversation(db, userId, "第二问", sid, {
      model: m2.model,
      memoryExtractor: null,
    });
    expect(r2.speakerId).toBe(b);
    expect(m2.calls[0].system).not.toContain("HOST_FIELD_ONLY");
    expect(r2.replyText).toBe("地点=B种子地点 字段=");
    expect(r2.replyText).not.toContain("A回复地点");

    // 模型同步只改 host scope：B 的 char_loc 仍是 B 种子，不因 A 的回复改变
    const rowsForB = db
      .select()
      .from(chatSessionVariables)
      .where(eq(chatSessionVariables.sessionId, sid))
      .all()
      .filter((r) => r.scopeMasterId === b);
    expect(rowsForB.find((r) => r.fieldKey === "char_loc")?.value).toBe("B种子地点");

    // 第 3 轮 host：A 状态仍然自己的 A回复地点；host 自定义变量仍在
    const m3 = new ScriptedModel([text("{{char_loc}}")]);
    const r3 = await runChatConversation(db, userId, "第三问", sid, {
      model: m3.model,
      memoryExtractor: null,
    });
    expect(r3.speakerId).toBe(host);
    expect(r3.replyText).toBe("A回复地点");
    expect(m3.calls[0].system).toContain("HOST_FIELD_ONLY");
  });

  it("ctx.memories 按 speaker + session 隔离（永久 + 会话私有）", () => {
    const host = makeChar("记忆甲");
    const b = makeChar("记忆乙");
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("group create failed");
    const sid = created.sessionId;

    addMemory(db, userId, host, "story", "HOST_SESSION_MEM", sid);
    addMemory(db, userId, b, "story", "B_SESSION_MEM", sid);
    addMemory(db, userId, host, "story", "HOST_PERMANENT_MEM");
    addMemory(db, userId, b, "story", "B_PERMANENT_MEM");

    const hostMem = loadChatPromptContext(db, userId, sid, host).memories.map((m) => m.content);
    expect(hostMem).toContain("HOST_SESSION_MEM");
    expect(hostMem).toContain("HOST_PERMANENT_MEM");
    expect(hostMem).not.toContain("B_SESSION_MEM");
    expect(hostMem).not.toContain("B_PERMANENT_MEM");

    const bMem = loadChatPromptContext(db, userId, sid, b).memories.map((m) => m.content);
    expect(bMem).toContain("B_SESSION_MEM");
    expect(bMem).toContain("B_PERMANENT_MEM");
    expect(bMem).not.toContain("HOST_SESSION_MEM");
    expect(bMem).not.toContain("HOST_PERMANENT_MEM");
  });
});

describe("P2-5 群聊 · regex / 宏 / 回复字数档位", () => {
  it("regex 与 {{char}} 按各自 speaker persona：host 的脚本不改 B 的 system；B 的脚本也不改 host", async () => {
    const host = makeChar("正则甲", {
      description: "HOST_CARD HOST_RAW_TOKEN B_RAW_TOKEN {{char}}",
      extensions: {
        regex_scripts: [
          regexScript({
            id: "host-sys",
            findRegex: "/HOST_RAW_TOKEN/g",
            replaceString: "HOST_REGEX_OK",
            placement: [5],
            promptOnly: true,
          }),
        ],
      },
    });
    const b = makeChar("正则乙", {
      description: "B_CARD HOST_RAW_TOKEN B_RAW_TOKEN {{char}}",
      extensions: {
        regex_scripts: [
          regexScript({
            id: "b-sys",
            findRegex: "/B_RAW_TOKEN/g",
            replaceString: "B_REGEX_OK",
            placement: [5],
            promptOnly: true,
          }),
        ],
      },
    });
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("group create failed");
    const sid = created.sessionId;

    const m1 = new ScriptedModel([text("回复一")]);
    await runChatConversation(db, userId, "问一", sid, {
      model: m1.model,
      memoryExtractor: null,
    });
    const sys1 = m1.calls[0].system;
    expect(sys1).toContain("HOST_REGEX_OK");
    expect(sys1).toContain("B_RAW_TOKEN");
    expect(sys1).not.toContain("B_REGEX_OK");
    expect(sys1).toContain("HOST_CARD");
    expect(sys1).toContain("正则甲");

    const m2 = new ScriptedModel([text("回复二")]);
    await runChatConversation(db, userId, "问二", sid, {
      model: m2.model,
      memoryExtractor: null,
    });
    const sys2 = m2.calls[0].system;
    expect(sys2).toContain("B_REGEX_OK");
    expect(sys2).toContain("HOST_RAW_TOKEN");
    expect(sys2).not.toContain("HOST_REGEX_OK");
    expect(sys2).toContain("B_CARD");
    expect(sys2).toContain("正则乙");
  });

  it("群聊 replyLengthTier 仍生效：2 档 maxOutputTokens=4096；4 档不传上限", async () => {
    const host = makeChar("档位甲");
    const b = makeChar("档位乙");
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("group create failed");
    const sid = created.sessionId;

    const longReply = "回".repeat(1200);
    const m1 = new ScriptedModel([text(longReply)]);
    const r1 = await runChatConversation(db, userId, "问一", sid, {
      model: m1.model,
      replyLengthTier: 2,
      memoryExtractor: null,
    });
    expect(r1.speakerId).toBe(host);
    expect(m1.calls[0].maxOutputTokens).toBe(getReplyLengthSpec(2).maxOutputTokens);
    expect(getReplyLengthSpec(2).maxOutputTokens).toBe(4096);

    const m2 = new ScriptedModel([text("不限")]);
    const r2 = await runChatConversation(db, userId, "问二", sid, {
      model: m2.model,
      replyLengthTier: 4,
      memoryExtractor: null,
    });
    expect(r2.speakerId).toBe(b);
    expect(m2.calls[0].maxOutputTokens).toBeUndefined();
  });
});

describe("P2-5 群聊 · 移除参与者后的路由与清理", () => {
  it("移除后显式 speaker 被拒；自动轮转跳过 removed；旧 scope 变量清除；少于 2 人拒绝", async () => {
    const host = makeChar("移除甲");
    const b = makeChar("移除乙");
    const c = makeChar("移除丙");
    const created = createGroupSession(db, userId, host, [b, c]);
    if (!created.ok) throw new Error("group create failed");
    const sid = created.sessionId;

    // 先让 host 说一句，之后自动下一位本应 b
    const m1 = new ScriptedModel([text("甲开头")]);
    await runChatConversation(db, userId, "开场", sid, {
      model: m1.model,
      memoryExtractor: null,
    });
    expect(pickGroupSpeaker(db, userId, sid)).toBe(b);

    // 移除 b
    const updated = updateGroupParticipants(db, userId, sid, [host, c]);
    expect(updated.ok).toBe(true);
    if (!updated.ok) throw new Error("unreachable");
    expect(updated.participants.map((p) => p.masterId)).toEqual([host, c]);
    // b 的变量行清除（此刻 db 行里不应再有 b 的 scope）
    const bVarRows = db
      .select()
      .from(chatSessionVariables)
      .where(eq(chatSessionVariables.sessionId, sid))
      .all()
      .filter((r) => r.scopeMasterId === b);
    expect(bVarRows).toHaveLength(0);

    // 移除后 b 不能再发言（显式 speaker 被拒；不落消息）
    const countBefore = db.select().from(chatLog).where(eq(chatLog.sessionId, sid)).all().length;
    const poison = new ScriptedModel([text("不应出现")]);
    await expect(
      runChatConversation(db, userId, "叫乙", sid, {
        model: poison.model,
        speakerId: b,
        memoryExtractor: null,
      }),
    ).rejects.toThrow("未知发言人");
    expect(poison.calls).toHaveLength(0);
    expect(db.select().from(chatLog).where(eq(chatLog.sessionId, sid)).all().length).toBe(
      countBefore,
    );

    // 自动轮转跳过 removed → 上一条 master 是 host → 下一位是 c
    expect(pickGroupSpeaker(db, userId, sid)).toBe(c);
    const m2 = new ScriptedModel([text("丙回复")]);
    const r2 = await runChatConversation(db, userId, "下一问", sid, {
      model: m2.model,
      memoryExtractor: null,
    });
    expect(r2.speakerId).toBe(c);
    expect(m2.calls[0].system).toContain("DESC_移除丙");

    // 至少保留 2 人：只剩 host 的更新失败且无改动
    const before = updateGroupParticipants(db, userId, sid, [host, c]);
    expect(before.ok).toBe(true);
    const bad = updateGroupParticipants(db, userId, sid, [host]);
    expect(bad.ok).toBe(false);

    // 删除群会话：参与者/变量/消息全清
    deleteSession(db, userId, sid);
    expect(getSession(db, userId, sid)).toBeNull();
  });
});

describe("P2-5 群聊 · 旧单聊回归", () => {
  it("单聊 result 也带 speakerId/speakerName，且变量 scope 仍为 ''", async () => {
    const host = makeChar("单聊甲", {
      description: "SINGLE_DESC {{char}}",
      first_mes: "SINGLE_HELLO",
    });
    const single = createSession(db, userId, host, "旧单聊");
    ensureChatGreeting(db, userId, single);
    const m = new ScriptedModel([text("单聊回复")]);
    const r = await runChatConversation(db, userId, "你好", single, {
      model: m.model,
      memoryExtractor: null,
    });
    expect(r.speakerId).toBe(host);
    expect(r.speakerName).toBe("单聊甲");
    const rows = db
      .select()
      .from(chatSessionVariables)
      .where(eq(chatSessionVariables.sessionId, single))
      .all();
    expect(rows.every((row) => row.scopeMasterId === "")).toBe(true);
  });
});
