import { describe, expect, it, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db";
import { chatLog, masters, saves } from "../../src/server/db/schema";
import { ensureActiveSession } from "../../src/server/chatSessions";
import { runChatConversation } from "../../src/server/llm/conversation";
import { queryRecords } from "../../src/server/records";
import { createTestDb, ScriptedModel, text } from "./helpers";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
});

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

function seedMaster(
  extensions: Record<string, unknown>,
  opts: { id?: string; name?: string; description?: string } = {},
): string {
  const id = opts.id ?? "regex-master";
  const name = opts.name ?? "测试会长";
  const persona = {
    description: opts.description ?? "一张用于正则测试的会长卡。",
    first_mes: "开场白",
    extensions,
  };
  db.insert(masters)
    .values({
      id,
      ownerId: userId,
      name,
      personaJson: JSON.stringify(persona),
      isOfficial: 0,
      createdAt: 1,
    })
    .run();
  db.update(saves)
    .set({ activeMasterId: id, chatMasterId: id })
    .where(eq(saves.userId, userId))
    .run();
  return id;
}

function insertMessage(
  id: string,
  role: "user" | "master",
  content: string,
  opts: {
    at?: number;
    mode?: "quest" | "chat";
    sessionId?: string | null;
    masterId?: string | null;
  } = {},
): void {
  db.insert(chatLog)
    .values({
      id,
      userId,
      role,
      content,
      masterId: opts.masterId ?? null,
      mode: opts.mode ?? "chat",
      sessionId: opts.sessionId ?? null,
      createdAt: opts.at ?? 1,
    })
    .run();
}

describe("P1-3 regex_scripts：提示词侧（runChatConversation）", () => {
  it("world/system、assistant 历史、user 历史与当前输入按 placement 变换；落库仍为原文", async () => {
    const masterId = seedMaster(
      {
        regex_scripts: [
          regexScript({
            id: "world",
            findRegex: "/SYSTEM_WORLD/g",
            replaceString: "SYSTEM_OK",
            placement: [5],
            promptOnly: true,
          }),
          regexScript({
            id: "world-depth",
            findRegex: "/SYSTEM_WORLD/g",
            replaceString: "SHOULD_NOT_APPLY",
            placement: [5],
            minDepth: 0,
            maxDepth: 99,
          }),
          regexScript({
            id: "assistant",
            findRegex: "/SECRET/g",
            replaceString: "[REDACTED]",
            placement: [2],
          }),
          regexScript({
            id: "user",
            findRegex: "/USER_BAD/g",
            replaceString: "USER_OK",
            placement: [1],
            promptOnly: true,
          }),
          regexScript({
            id: "display-only",
            findRegex: "/SECRET/g",
            replaceString: "公开",
            placement: [2],
            markdownOnly: true,
          }),
        ],
      },
      { description: "卡片规则 SYSTEM_WORLD 与 SECRET 以及 SYSTEM_WORLD。" },
    );
    const sessionId = ensureActiveSession(db, userId, masterId);
    insertMessage("h1", "user", "旧用户 USER_BAD SECRET", { at: 1, sessionId });
    insertMessage("h2", "master", "旧回复 SECRET USER_BAD", {
      at: 2,
      sessionId,
      masterId,
    });
    insertMessage("h3", "user", "近用户 USER_BAD", { at: 3, sessionId });
    insertMessage("h4", "master", "近回复 SECRET", { at: 4, sessionId, masterId });

    const llm = new ScriptedModel([text("模型回复 SECRET")]);
    const result = await runChatConversation(
      db,
      userId,
      "本轮 USER_BAD SECRET",
      sessionId,
      { model: llm.model },
    );

    // 回复本身不做输出侧 regex；原样返回并落库
    expect(result.replyText).toBe("模型回复 SECRET");

    expect(llm.calls).toHaveLength(1);
    const call = llm.calls[0]!;
    // system 只吃 placement 含 5 且无深度限制的脚本；depth=null 时受限 world 脚本跳过
    expect(call.system).toContain("SYSTEM_OK");
    expect(call.system).not.toContain("SYSTEM_WORLD");
    expect(call.system).not.toContain("SHOULD_NOT_APPLY");
    // assistant / display 脚本不作用于 world 文本
    expect(call.system).toContain("SECRET");
    expect(call.system).not.toContain("[REDACTED]");
    expect(call.system).not.toContain("公开");

    expect(call.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "旧用户 USER_OK SECRET"],
      ["assistant", "旧回复 [REDACTED] USER_BAD"],
      ["user", "近用户 USER_OK"],
      ["assistant", "近回复 [REDACTED]"],
      ["user", "本轮 USER_OK SECRET"],
    ]);

    const rows = db
      .select()
      .from(chatLog)
      .where(eq(chatLog.sessionId, sessionId))
      .all();
    const contentById = new Map(rows.map((r) => [r.id, r.content]));
    expect(contentById.get("h1")).toBe("旧用户 USER_BAD SECRET");
    expect(contentById.get("h2")).toBe("旧回复 SECRET USER_BAD");
    expect(contentById.get("h3")).toBe("近用户 USER_BAD");
    expect(contentById.get("h4")).toBe("近回复 SECRET");
    expect(rows.some((r) => r.role === "user" && r.content === "本轮 USER_BAD SECRET")).toBe(
      true,
    );
    expect(rows.some((r) => r.role === "master" && r.content === "模型回复 SECRET")).toBe(
      true,
    );
    // 不写入变换后的用户消息/回复
    expect(rows.some((r) => r.content === "本轮 USER_OK SECRET")).toBe(false);
  });

  it("无脚本或全部脚本无效：system/messages 与基线逐字节一致", async () => {
    async function capture(extensions: Record<string, unknown>) {
      const local = createTestDb();
      const masterId = "baseline-master";
      local.db
        .insert(masters)
        .values({
          id: masterId,
          ownerId: local.userId,
          name: "基线会长",
          personaJson: JSON.stringify({
            description: "稳定描述：无脚本时保持原文。",
            first_mes: "开场白",
            extensions,
          }),
          isOfficial: 0,
          createdAt: 1,
        })
        .run();
      local.db
        .update(saves)
        .set({ activeMasterId: masterId, chatMasterId: masterId })
        .where(eq(saves.userId, local.userId))
        .run();
      const sid = ensureActiveSession(local.db, local.userId, masterId);
      const llm = new ScriptedModel([text("回复")]);
      await runChatConversation(local.db, local.userId, "你好", sid, {
        model: llm.model,
      });
      return llm.calls[0]!;
    }

    const baseline = await capture({});
    const invalidOnly = await capture({
      regex_scripts: [
        regexScript({ id: "bad-flag", findRegex: "/a/y", replaceString: "x" }),
        regexScript({ id: "bad-redos", findRegex: "/(a+)+/", replaceString: "x" }),
        regexScript({
          id: "bad-subst",
          findRegex: "/a/g",
          replaceString: "x",
          substituteRegex: 2,
        }),
        regexScript({ id: "bad-replace", findRegex: "/a/g", replaceString: 42 }),
        null,
        "not-an-object",
        { id: "missing-find", replaceString: "x" },
      ],
    });
    expect(invalidOnly).toEqual(baseline);

    const noRegex = await capture({ other_extension: { regex_scripts: [] } });
    expect(noRegex).toEqual(baseline);
  });

  it("minDepth/maxDepth 按最终 messages 深度生效（当前 user=0，最新历史=1）", async () => {
    const masterId = seedMaster({
      regex_scripts: [
        regexScript({
          id: "depth-one",
          findRegex: "/DEPTH/g",
          replaceString: "D",
          placement: [1, 2],
          minDepth: 1,
          maxDepth: 1,
        }),
        regexScript({
          id: "now-only",
          findRegex: "/NOW/g",
          replaceString: "NOW_OK",
          placement: [1],
          maxDepth: 0,
        }),
      ],
    });
    const sessionId = ensureActiveSession(db, userId, masterId);
    insertMessage("old-master", "master", "最旧 DEPTH", {
      at: 1,
      sessionId,
      masterId,
    });
    insertMessage("mid-user", "user", "中间 DEPTH", { at: 2, sessionId });
    insertMessage("newest-history", "master", "最新历史 DEPTH", {
      at: 3,
      sessionId,
      masterId,
    });

    const llm = new ScriptedModel([text("好")]);
    await runChatConversation(db, userId, "当前 DEPTH NOW", sessionId, {
      model: llm.model,
    });
    expect(llm.calls[0]!.messages.map((m) => [m.role, m.text])).toEqual([
      ["assistant", "最旧 DEPTH"],
      ["user", "中间 DEPTH"],
      ["assistant", "最新历史 D"],
      ["user", "当前 DEPTH NOW_OK"],
    ]);

    const currentUser = db
      .select()
      .from(chatLog)
      .where(eq(chatLog.sessionId, sessionId))
      .all()
      .find((r) => r.content === "当前 DEPTH NOW");
    expect(currentUser).toBeTruthy();
  });
});

describe("P1-3 regex_scripts：显示侧（queryRecords）", () => {
  it("chat 模式按会话所属会长卡应用 display 脚本，不改 DB 与搜索原文", () => {
    const masterId = seedMaster(
      {
        regex_scripts: [
          regexScript({
            id: "display-assistant",
            findRegex: "/SECRET/g",
            replaceString: "公开",
            placement: [2],
            markdownOnly: true,
          }),
          regexScript({
            id: "display-user",
            findRegex: "/BAD/g",
            replaceString: "GOOD",
            placement: [1],
            markdownOnly: true,
          }),
          regexScript({
            id: "prompt-only",
            findRegex: "/PROMPT_ONLY/g",
            replaceString: "SHOULD_NOT",
            placement: [1, 2],
            promptOnly: true,
          }),
          regexScript({
            id: "disabled",
            findRegex: "/SECRET/g",
            replaceString: "DISABLED",
            placement: [2],
            disabled: true,
          }),
          regexScript({
            id: "world",
            findRegex: "/SECRET/g",
            replaceString: "WORLD",
            placement: [5],
          }),
          regexScript({
            id: "depth-one",
            findRegex: "/DEPTH/g",
            replaceString: "D1",
            placement: [2],
            markdownOnly: true,
            minDepth: 1,
            maxDepth: 1,
          }),
        ],
      },
      { name: "测试会长" },
    );
    const sessionId = ensureActiveSession(db, userId, masterId);
    insertMessage("old-master", "master", "old SECRET DEPTH", {
      at: 1,
      sessionId,
      masterId,
    });
    insertMessage("old-user", "user", "old BAD", { at: 2, sessionId });
    insertMessage("new-master", "master", "newest SECRET DEPTH PROMPT_ONLY", {
      at: 3,
      sessionId,
      masterId,
    });
    insertMessage("new-user", "user", "new-user BAD PROMPT_ONLY", {
      at: 4,
      sessionId,
    });

    const result = queryRecords(db, userId, {
      mode: "chat",
      sessionId,
      limit: 10,
    });
    const messages = result.items.filter((it) => it.type === "message");
    const byId = new Map(
      messages.map((it) => [it.id, it.type === "message" ? it : null]),
    );
    expect(byId.get("new-user")).toMatchObject({
      role: "user",
      content: "new-user GOOD PROMPT_ONLY",
      sender: "你",
    });
    expect(byId.get("new-master")).toMatchObject({
      role: "master",
      content: "newest 公开 D1 PROMPT_ONLY",
      sender: "测试会长",
    });
    expect(byId.get("old-user")).toMatchObject({
      role: "user",
      content: "old GOOD",
      sender: "你",
    });
    // 本页深度：old-master 在 rows 倒序 index=3 → 受限 DEPTH 不改
    expect(byId.get("old-master")).toMatchObject({
      role: "master",
      content: "old 公开 DEPTH",
      sender: "测试会长",
    });

    // DB 原文不变
    const rows = db
      .select()
      .from(chatLog)
      .where(eq(chatLog.sessionId, sessionId))
      .all();
    const contentById = new Map(rows.map((r) => [r.id, r.content]));
    expect(contentById.get("old-master")).toBe("old SECRET DEPTH");
    expect(contentById.get("old-user")).toBe("old BAD");
    expect(contentById.get("new-master")).toBe(
      "newest SECRET DEPTH PROMPT_ONLY",
    );
    expect(contentById.get("new-user")).toBe("new-user BAD PROMPT_ONLY");

    // 搜索仍按 DB 原文：q=SECRET 命中原始正文，但返回内容为显示变换后文本
    const searched = queryRecords(db, userId, {
      mode: "chat",
      sessionId,
      q: "SECRET",
      limit: 10,
    });
    const searchedMsgs = searched.items.filter((it) => it.type === "message");
    expect(searchedMsgs.map((it) => (it.type === "message" ? it.id : ""))).toEqual([
      "new-master",
      "old-master",
    ]);
    for (const it of searchedMsgs) {
      if (it.type === "message") expect(it.content).toContain("公开");
    }

    // 搜索显示后的文本不会命中（DB 里没有“公开”）
    const searchedTransformed = queryRecords(db, userId, {
      mode: "chat",
      sessionId,
      q: "公开",
      limit: 10,
    });
    expect(
      searchedTransformed.items.filter((it) => it.type === "message"),
    ).toHaveLength(0);
  });

  it("chat 模式按会话归属解析 masterId（消息 masterId 为空也可），不同会长互不串", () => {
    const masterA = seedMaster(
      {
        regex_scripts: [
          regexScript({
            id: "a",
            findRegex: "/SECRET/g",
            replaceString: "甲公开",
            placement: [2],
            markdownOnly: true,
          }),
        ],
      },
      { id: "iso-a", name: "甲会长" },
    );
    const masterB = seedMaster(
      {
        regex_scripts: [
          regexScript({
            id: "b",
            findRegex: "/SECRET/g",
            replaceString: "乙公开",
            placement: [2],
            markdownOnly: true,
          }),
        ],
      },
      { id: "iso-b", name: "乙会长" },
    );
    const sessionA = ensureActiveSession(db, userId, masterA);
    const sessionB = ensureActiveSession(db, userId, masterB);
    // 故意不填消息的 masterId：chat 模式应以 session.masterId 为准
    insertMessage("a-msg", "master", "A SECRET", {
      at: 1,
      sessionId: sessionA,
      masterId: null,
    });
    insertMessage("b-msg", "master", "B SECRET", {
      at: 2,
      sessionId: sessionB,
      masterId: null,
    });

    const a = queryRecords(db, userId, { mode: "chat", sessionId: sessionA });
    const b = queryRecords(db, userId, { mode: "chat", sessionId: sessionB });
    const aMsg = a.items.find((it) => it.type === "message");
    const bMsg = b.items.find((it) => it.type === "message");
    expect(aMsg && aMsg.type === "message" ? aMsg.content : "").toBe("A 甲公开");
    expect(bMsg && bMsg.type === "message" ? bMsg.content : "").toBe("B 乙公开");
  });

  it("quest 模式：master 消息用行 masterId，无 masterId 的 user 消息原样", () => {
    const masterId = seedMaster({
      regex_scripts: [
        regexScript({
          id: "assistant",
          findRegex: "/SECRET/g",
          replaceString: "公开",
          placement: [2],
          markdownOnly: true,
        }),
        regexScript({
          id: "user",
          findRegex: "/BAD/g",
          replaceString: "GOOD",
          placement: [1],
          markdownOnly: true,
        }),
      ],
    });
    insertMessage("q-master", "master", "SECRET BAD", {
      at: 1,
      mode: "quest",
      masterId,
    });
    insertMessage("q-user-linked", "user", "SECRET BAD", {
      at: 2,
      mode: "quest",
      masterId,
    });
    insertMessage("q-user-null", "user", "SECRET BAD", {
      at: 3,
      mode: "quest",
      masterId: null,
    });

    const result = queryRecords(db, userId, { mode: "quest", limit: 10 });
    const msgs = result.items.filter((it) => it.type === "message");
    const byId = new Map(msgs.map((it) => [it.id, it.type === "message" ? it : null]));
    expect(byId.get("q-master")).toMatchObject({ content: "公开 BAD" });
    expect(byId.get("q-user-linked")).toMatchObject({ content: "SECRET GOOD" });
    expect(byId.get("q-user-null")).toMatchObject({ content: "SECRET BAD" });

    const rows = db.select().from(chatLog).all();
    expect(rows.find((r) => r.id === "q-master")!.content).toBe("SECRET BAD");
    expect(rows.find((r) => r.id === "q-user-linked")!.content).toBe("SECRET BAD");
    expect(rows.find((r) => r.id === "q-user-null")!.content).toBe("SECRET BAD");
  });

  it("坏脚本/坏 personaJson/找不到会话或 master 时不抛错且内容原样", () => {
    const masterId = seedMaster({
      regex_scripts: [
        { id: "lookaround", findRegex: "/a(?=b)/g", replaceString: "X", placement: [1, 2] },
        { id: "redos", findRegex: "/(a+)+/g", replaceString: "X", placement: [1, 2] },
        { id: "badflag", findRegex: "/SECRET/y", replaceString: "X", placement: [1, 2] },
        { id: "subst", findRegex: "/SECRET/g", replaceString: "X", placement: [1, 2], substituteRegex: 2 },
        { id: "badtype", findRegex: "/SECRET/g", replaceString: 42, placement: [1, 2] },
        { id: "neot", findRegex: "/SECRET/g", replaceString: "X", placement: [1, 2], minDepth: 0, maxDepth: 0 },
      ],
    });
    const sessionId = ensureActiveSession(db, userId, masterId);
    insertMessage("bad-master", "master", "STAY SECRET", {
      at: 1,
      sessionId,
      masterId,
    });

    let result = queryRecords(db, userId, { mode: "chat", sessionId, limit: 10 });
    let msg = result.items.find((it) => it.type === "message");
    // 前几条坏脚本被跳过；最后一条有效且 min/maxDepth=0 命中本页最新消息（depth 0）
    expect(msg && msg.type === "message" ? msg.content : "").toBe("STAY X");

    // 把最后一条也改成非法，整体应原样返回
    db.update(masters)
      .set({
        personaJson: JSON.stringify({
          description: "坏脚本",
          extensions: {
            regex_scripts: [
              { id: "lookaround", findRegex: "/a(?=b)/g", replaceString: "X", placement: [1, 2] },
              { id: "redos", findRegex: "/(a+)+/g", replaceString: "X", placement: [1, 2] },
              { id: "badflag", findRegex: "/SECRET/y", replaceString: "X", placement: [1, 2] },
              { id: "subst", findRegex: "/SECRET/g", replaceString: "X", placement: [1, 2], substituteRegex: 2 },
              { id: "badtype", findRegex: "/SECRET/g", replaceString: 42, placement: [1, 2] },
            ],
          },
        }),
      })
      .where(eq(masters.id, masterId))
      .run();
    result = queryRecords(db, userId, { mode: "chat", sessionId, limit: 10 });
    msg = result.items.find((it) => it.type === "message");
    expect(msg && msg.type === "message" ? msg.content : "").toBe("STAY SECRET");

    // 找不到会话（sessionId 不在 chat_sessions）且消息 masterId 为空 → 原样
    insertMessage("ghost-msg", "master", "GHOST SECRET", {
      at: 50,
      sessionId: "ghost-session",
      masterId: null,
    });
    const ghost = queryRecords(db, userId, {
      mode: "chat",
      sessionId: "ghost-session",
      limit: 10,
    });
    const ghostMsg = ghost.items.find(
      (it) => it.type === "message" && it.id === "ghost-msg",
    );
    expect(ghostMsg && ghostMsg.type === "message" ? ghostMsg.content : "").toBe(
      "GHOST SECRET",
    );

    // personaJson 损坏 → 不抛错，原样
    db.update(masters)
      .set({ personaJson: "{not valid json" })
      .where(eq(masters.id, masterId))
      .run();
    result = queryRecords(db, userId, { mode: "chat", sessionId, limit: 10 });
    msg = result.items.find((it) => it.type === "message");
    expect(msg && msg.type === "message" ? msg.content : "").toBe("STAY SECRET");
  });
});
