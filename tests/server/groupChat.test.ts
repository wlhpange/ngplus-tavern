import { beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db";
import { DDL } from "../../src/server/db/ddl";
import { applyMigrations } from "../../src/server/db/migrations";
import {
  chatGroupParticipants,
  chatLog,
  chatSessionVariables,
  masters,
  memory,
} from "../../src/server/db/schema";
import { createTestDb } from "../llm/helpers";
import { createCustomMaster } from "../../src/server/masters";
import {
  createSession,
  deleteSession,
  getSession,
  listSessions,
  purgeMasterChatData,
} from "../../src/server/chatSessions";
import {
  GROUP_WORLDBOOK_BUDGET_TOKENS,
  MAX_GROUP_PARTICIPANTS,
  createGroupSession,
  getGroupOnlyGreeting,
  isGroupSession,
  listGroupParticipants,
  pickGroupSpeaker,
  readGroupOnlyGreeting,
  updateGroupParticipants,
} from "../../src/server/tavern/groupChat";
import {
  chatGreetingOptions,
  cycleChatGreeting,
  ensureChatGreeting,
} from "../../src/server/llm/conversation";
import { getUserPersona } from "../../src/server/userPersona";
import {
  assignBook,
  createBook,
  listWorldBookEntries,
  replaceBookEntries,
} from "../../src/server/worldbook";
import {
  loadSessionWorldbookState,
  saveSessionWorldbookState,
} from "../../src/server/tavern/worldbookRuntime";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
});

let seq = 0;
function makeMaster(name: string, persona: Record<string, unknown> = {}): string {
  seq += 1;
  const created = createCustomMaster(db, userId, {
    name,
    brief: "群聊后端测试用角色设定",
    persona: {
      first_mes: "FIRST_MES_" + name + "_" + seq,
      description: "DESC_" + name + "_" + seq,
      ...persona,
    } as never,
  });
  return created.id;
}

function masterName(id: string): string {
  return db.select({ name: masters.name }).from(masters).where(eq(masters.id, id)).get()!.name;
}

function setRawCard(masterId: string, raw: unknown): void {
  db.update(masters)
    .set({ cardRawJson: typeof raw === "string" ? raw : JSON.stringify(raw) })
    .where(eq(masters.id, masterId))
    .run();
}

function participantRows(sessionId: string) {
  return db
    .select()
    .from(chatGroupParticipants)
    .where(eq(chatGroupParticipants.sessionId, sessionId))
    .all();
}

function variableRows(sessionId: string) {
  return db
    .select()
    .from(chatSessionVariables)
    .where(eq(chatSessionVariables.sessionId, sessionId))
    .all();
}

function chatRows(sessionId: string) {
  return db.select().from(chatLog).where(eq(chatLog.sessionId, sessionId)).all();
}

function addVar(sessionId: string, scopeMasterId: string, fieldKey: string, value: string): void {
  db.insert(chatSessionVariables)
    .values({
      sessionId,
      userId,
      scopeMasterId,
      fieldKey,
      value,
      source: "user",
      updatedAt: Date.now(),
    })
    .run();
}

function addSessionMemory(sessionId: string, masterId: string, content: string, id: string): void {
  db.insert(memory)
    .values({
      id,
      userId,
      masterId,
      sessionId,
      category: "story",
      content,
      enabled: 1,
      createdAt: Date.now(),
    })
    .run();
}

describe("P2-5 群聊 · 创建与参与者校验", () => {
  it("2..4 数量、去重、host 自动第一、未知/归档/他人 master 拒绝", () => {
    const host = makeMaster("群主阿甲");
    const b = makeMaster("成员小乙");
    const c = makeMaster("成员小丙");
    const d = makeMaster("成员小丁");
    const e = makeMaster("成员小戊");

    expect(GROUP_WORLDBOOK_BUDGET_TOKENS).toBe(4096);
    expect(MAX_GROUP_PARTICIPANTS).toBe(4);
    // 只有 host（去重后 1 位）→ 拒绝
    expect(createGroupSession(db, userId, host, []).ok).toBe(false);
    expect(createGroupSession(db, userId, host, [host]).ok).toBe(false);
    expect(createGroupSession(db, userId, host, [host, host]).ok).toBe(false);
    // host + 4 位 = 5 位 → 超过上限拒绝
    expect(createGroupSession(db, userId, host, [b, c, d, e]).ok).toBe(false);

    // 重复去重
    const dup = createGroupSession(db, userId, host, [b, b, host, b]);
    expect(dup.ok).toBe(true);
    if (!dup.ok) throw new Error("unreachable");
    expect(dup.participants.map((p) => p.masterId)).toEqual([host, b]);
    expect(dup.participants.map((p) => p.position)).toEqual([0, 1]);
    expect(dup.participants.map((p) => p.isHost)).toEqual([true, false]);

    // host 未出现在 participantIds：自动补进并放首位
    const auto = createGroupSession(db, userId, host, [c, b]);
    expect(auto.ok).toBe(true);
    if (!auto.ok) throw new Error("unreachable");
    expect(auto.participants.map((p) => p.masterId)).toEqual([host, c, b]);
    expect(auto.participants.map((p) => p.position)).toEqual([0, 1, 2]);

    // host 在 input 中被置于中间：仍强制首位
    const reorder = createGroupSession(db, userId, host, [c, host, b]);
    expect(reorder.ok).toBe(true);
    if (reorder.ok) expect(reorder.participants[0].masterId).toBe(host);

    // 未知 master
    expect(createGroupSession(db, userId, host, [b, "no-such-master"]).ok).toBe(false);
    // 归档 master
    db.update(masters).set({ archivedAt: Date.now() }).where(eq(masters.id, c)).run();
    expect(createGroupSession(db, userId, host, [b, c]).ok).toBe(false);
    // 空 userId / 空 host
    expect(createGroupSession(db, "", host, [b]).ok).toBe(false);
    expect(createGroupSession(db, userId, "", [b]).ok).toBe(false);

    // 他人的 master 不属于当前 user
    seq += 1;
    const foreign = createCustomMaster(db, "another-user", {
      name: "他人会长",
      brief: "来自另一个用户的角色设定",
      persona: { first_mes: "x", description: "y" } as never,
    }).id;
    expect(createGroupSession(db, userId, host, [b, foreign]).ok).toBe(false);
    expect(createGroupSession(db, userId, foreign, [b]).ok).toBe(false);
  });

  it("参与者/会话元数据：排序、isHost、列表归属、单聊 []、其他 user 隔离", () => {
    const host = makeMaster("群主阿甲");
    const b = makeMaster("成员小乙");
    const created = createGroupSession(db, userId, host, [b], "午后茶会");
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;

    const row = db.select().from(masters).where(eq(masters.id, host)).get()!;
    const list = listGroupParticipants(db, userId, sid);
    expect(list).toEqual([
      { masterId: host, name: row.name, position: 0, isHost: true },
      { masterId: b, name: masterName(b), position: 1, isHost: false },
    ]);
    expect(isGroupSession(db, userId, sid)).toBe(true);
    expect(isGroupSession(db, "another-user", sid)).toBe(false);
    expect(listGroupParticipants(db, "another-user", sid)).toEqual([]);

    const session = getSession(db, userId, sid)!;
    expect(session.isGroup).toBe(true);
    expect(session.masterId).toBe(host);
    expect(session.title).toBe("午后茶会");
    expect(session.participants.map((p) => p.masterId)).toEqual([host, b]);

    // 群会话归属 host 列表；参与者本身不单独出现在列表
    const hostList = listSessions(db, userId, host);
    const inList = hostList.find((s) => s.id === sid)!;
    expect(inList.isGroup).toBe(true);
    expect(inList.participants.map((p) => p.masterId)).toEqual([host, b]);
    expect(listSessions(db, userId, b)).toEqual([]);
    expect(getSession(db, "another-user", sid)).toBeNull();
    expect(getSession(db, userId, "no-such-session")).toBeNull();

    // 单聊：无参与者行，isGroup=false / participants=[]，行为不变
    const single = createSession(db, userId, host, "单聊");
    const singleSession = getSession(db, userId, single)!;
    expect(singleSession.isGroup).toBe(false);
    expect(singleSession.participants).toEqual([]);
    expect(isGroupSession(db, userId, single)).toBe(false);
    expect(listSessions(db, userId, host).find((s) => s.id === single)!.isGroup).toBe(false);

    // 对他人的会话更新参与者 → 404 错误；无改动
    const before = participantRows(sid);
    const denied = updateGroupParticipants(db, "another-user", sid, [host, b]);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.status).toBe(404);
    expect(participantRows(sid)).toEqual(before);
  });
});

describe("P2-5 群聊 · group_only_greetings 与单人开场白互斥", () => {
  it("仅取 host 的 group_only_greetings 第一条并展开宏，不用 first_mes；data 优先于顶层", () => {
    const host = makeMaster("群主阿甲");
    const b = makeMaster("成员小乙");
    setRawCard(host, {
      group_only_greetings: ["TOP_LEVEL_SHOULD_NOT_USE"],
      data: {
        first_mes: "FIRST_MES_SHOULD_NOT_USE",
        group_only_greetings: ["群聊欢迎 {{char}} 与 {{user}}", "第二条_不应出现"],
      },
    });
    expect(getGroupOnlyGreeting(db, userId, host)).toBe("群聊欢迎 {{char}} 与 {{user}}");

    const created = createGroupSession(db, userId, host, [b]);
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("unreachable");
    const rows = chatRows(created.sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      role: "master",
      masterId: host,
      mode: "chat",
      sessionId: created.sessionId,
    });
    expect(rows[0].content).toContain("群聊欢迎");
    expect(rows[0].content).toContain(masterName(host));
    expect(rows[0].content).toContain(getUserPersona(db).name);
    expect(rows[0].content).not.toContain("FIRST_MES_SHOULD_NOT_USE");
    expect(rows[0].content).not.toContain("第二条_不应出现");
    expect(rows[0].content).not.toContain("TOP_LEVEL_SHOULD_NOT_USE");
  });

  it("顶层 group_only_greetings 与 personaJson 兼容；坏 raw JSON 忽略；无则零消息", () => {
    const hostTop = makeMaster("顶层群主");
    setRawCard(hostTop, { group_only_greetings: ["TOP_ONLY_GREETING"] });
    const top = createGroupSession(db, userId, hostTop, [makeMaster("顶层成员")]);
    expect(top.ok).toBe(true);
    if (top.ok) {
      const rows = chatRows(top.sessionId);
      expect(rows).toHaveLength(1);
      expect(rows[0].content).toBe("TOP_ONLY_GREETING");
    }

    // personaJson 兼容（没有 card_raw_json 时）
    const hostPersona = makeMaster("人格群主");
    const pj = db
      .select({ personaJson: masters.personaJson })
      .from(masters)
      .where(eq(masters.id, hostPersona))
      .get()!.personaJson;
    const parsed = JSON.parse(pj) as Record<string, unknown>;
    parsed.group_only_greetings = ["PERSONA_ONLY_GREETING"];
    db.update(masters)
      .set({ personaJson: JSON.stringify(parsed) })
      .where(eq(masters.id, hostPersona))
      .run();
    const persona = createGroupSession(db, userId, hostPersona, [makeMaster("人格成员")]);
    expect(persona.ok).toBe(true);
    if (persona.ok) {
      expect(chatRows(persona.sessionId).map((r) => r.content)).toEqual([
        "PERSONA_ONLY_GREETING",
      ]);
    }

    // 坏 raw JSON：忽略并回退 personaJson
    setRawCard(hostPersona, "{not-json");
    const badRaw = readGroupOnlyGreeting({
      cardRawJson: "{not-json",
      personaJson: JSON.stringify(parsed),
    });
    expect(badRaw).toBe("PERSONA_ONLY_GREETING");

    // 没有 group_only_greetings → 不写任何消息（不会落 first_mes）
    const plainHost = makeMaster("无群白群主");
    const plain = createGroupSession(db, userId, plainHost, [makeMaster("无群白成员")]);
    expect(plain.ok).toBe(true);
    if (plain.ok) expect(chatRows(plain.sessionId)).toEqual([]);
  });

  it("ensureChatGreeting 群聊 no-op；cycle 拒绝且不删消息/变量；options 为空；单聊仍可 swipe", () => {
    const host = makeMaster("群主阿甲", {
      first_mes: "SINGLE_FIRST_MES",
      alternate_greetings: ["SINGLE_ALT_ONE"],
    });
    const b = makeMaster("成员小乙");
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;
    expect(chatRows(sid)).toHaveLength(0);

    ensureChatGreeting(db, userId, sid);
    expect(chatRows(sid)).toHaveLength(0);
    expect(chatGreetingOptions(db, userId, sid)).toEqual({ greetings: [], currentIndex: 0 });

    addVar(sid, host, "my_field", "保留值");
    const cycled = cycleChatGreeting(db, userId, sid);
    expect(cycled).toEqual({ ok: false, reason: "群聊不支持切换单人开场白" });
    expect(chatRows(sid)).toHaveLength(0);
    expect(variableRows(sid).map((r) => r.value)).toEqual(["保留值"]);

    // 旧单聊：ensure 仍落 first_mes；有 alternate 仍可 swipe
    const single = createSession(db, userId, host, "单人会话");
    ensureChatGreeting(db, userId, single);
    expect(chatRows(single)).toHaveLength(1);
    expect(chatRows(single)[0].content).toBe("SINGLE_FIRST_MES");
    expect(chatRows(single)[0].masterId).toBe(host);
    const opts = chatGreetingOptions(db, userId, single);
    expect(opts.greetings.length).toBeGreaterThan(1);
    const swiped = cycleChatGreeting(db, userId, single);
    expect(swiped.ok).toBe(true);
    expect(chatRows(single)[0].content).toBe("SINGLE_ALT_ONE");
  });
});

describe("P2-5 群聊 · 清理路径", () => {
  it("updateParticipants：移除者清 scope 变量与私有记忆，历史消息保留；非法整笔无改动", () => {
    const host = makeMaster("群主阿甲");
    const b = makeMaster("成员小乙");
    const c = makeMaster("成员小丙");
    const created = createGroupSession(db, userId, host, [b, c]);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;

    for (const m of [host, b, c]) addVar(sid, m, "my_field", "v_" + m);
    addSessionMemory(sid, host, "host 会话记忆", "mem-host");
    addSessionMemory(sid, c, "c 会话记忆", "mem-c");
    db.insert(chatLog)
      .values({
        id: "c-msg",
        userId,
        role: "master",
        content: "C 的旧历史",
        masterId: c,
        mode: "chat",
        sessionId: sid,
        createdAt: Date.now(),
      })
      .run();

    const removed = updateGroupParticipants(db, userId, sid, [host, b]);
    expect(removed.ok).toBe(true);
    if (!removed.ok) throw new Error("unreachable");
    expect(removed.participants.map((p) => p.masterId)).toEqual([host, b]);
    expect(removed.participants.map((p) => p.position)).toEqual([0, 1]);

    // c 的 scope 变量与私有记忆被清；host / b 保留
    expect(
      variableRows(sid)
        .filter((r) => r.scopeMasterId === c)
        .length,
    ).toBe(0);
    expect(variableRows(sid).filter((r) => r.scopeMasterId === host)).toHaveLength(1);
    expect(variableRows(sid).filter((r) => r.scopeMasterId === b)).toHaveLength(1);
    expect(
      db
        .select()
        .from(memory)
        .where(eq(memory.sessionId, sid))
        .all()
        .map((m) => m.masterId),
    ).toEqual([host]);
    // 历史消息保留
    expect(chatRows(sid).some((r) => r.id === "c-msg")).toBe(true);

    // 失败校验：不修改参与者 / 变量 / 记忆
    const beforeP = participantRows(sid);
    const beforeV = variableRows(sid).length;
    const bad = [
      [host], // <2
      [b], // host 缺失且 <2
      [b, c], // 缺 host
      [host, b, c, "x", "y"], // >4
      [host, b, "no-such-master"], // 未知
    ];
    for (const ids of bad) {
      const r = updateGroupParticipants(db, userId, sid, ids);
      expect(r.ok).toBe(false);
      expect(participantRows(sid)).toEqual(beforeP);
      expect(variableRows(sid)).toHaveLength(beforeV);
    }
    // host 被归档 → 未归档校验拒绝（host 缺失亦拒绝）
    db.update(masters).set({ archivedAt: Date.now() }).where(eq(masters.id, host)).run();
    const archived = updateGroupParticipants(db, userId, sid, [host, b]);
    expect(archived.ok).toBe(false);
    expect(participantRows(sid)).toEqual(beforeP);
    db.update(masters).set({ archivedAt: null }).where(eq(masters.id, host)).run();

    // host 放到 input 中间：仍强制 position 0；其余按传入顺序
    const reordered = updateGroupParticipants(db, userId, sid, [b, host]);
    expect(reordered.ok).toBe(true);
    if (reordered.ok) {
      expect(reordered.participants.map((p) => p.masterId)).toEqual([host, b]);
      expect(reordered.participants.map((p) => p.position)).toEqual([0, 1]);
    }

    // 单聊不能 updateParticipants
    const single = createSession(db, userId, host, "单人");
    expect(updateGroupParticipants(db, userId, single, [host, b]).ok).toBe(false);
  });

  it("deleteSession / purgeMasterChatData 清参与者行 + 所有 scope 变量", () => {
    const host = makeMaster("群主阿甲");
    const b = makeMaster("成员小乙");
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;
    addVar(sid, host, "my_field", "h");
    addVar(sid, b, "my_field", "b");
    addVar(sid, "", "char_loc", "should-also-clear");

    deleteSession(db, userId, sid);
    expect(participantRows(sid)).toEqual([]);
    expect(variableRows(sid)).toEqual([]);
    expect(chatRows(sid)).toEqual([]);
    expect(getSession(db, userId, sid)).toBeNull();

    // purgeMasterChatData：host 名下群会话 → 参与者与所有 scope 变量清空
    const c = makeMaster("成员小丙");
    const created2 = createGroupSession(db, userId, host, [b, c]);
    if (!created2.ok) throw new Error("unreachable");
    const sid2 = created2.sessionId;
    addVar(sid2, host, "my_field", "h2");
    addVar(sid2, b, "my_field", "b2");
    addVar(sid2, c, "my_field", "c2");
    addSessionMemory(sid2, b, "b 私有记忆", "mem-b2");

    purgeMasterChatData(db, userId, host);
    expect(participantRows(sid2)).toEqual([]);
    expect(variableRows(sid2)).toEqual([]);
    expect(chatRows(sid2)).toEqual([]);
    expect(getSession(db, userId, sid2)).toBeNull();
  });

  it("purgeMasterChatData 清除该会长在别人 host 群里的参与行与 scope 变量", () => {
    const host = makeMaster("群主阿甲");
    const b = makeMaster("成员小乙");
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;
    addVar(sid, host, "my_field", "h");
    addVar(sid, b, "my_field", "b");

    purgeMasterChatData(db, userId, b);
    // host 的群与变量保留；b 参与行与 b 的 scope 变量消失
    expect(participantRows(sid).map((r) => r.masterId)).toEqual([host]);
    expect(variableRows(sid).map((r) => r.scopeMasterId)).toEqual([host]);
    expect(getSession(db, userId, sid)).not.toBeNull();
  });
});

describe("P2-5 · 确定性轮转的纯数据层", () => {
  it("pickGroupSpeaker：无历史→position0；上一位之后→下一位并回环；上一位已移除→position0", () => {
    const host = makeMaster("群主阿甲");
    const b = makeMaster("成员小乙");
    const c = makeMaster("成员小丙");
    const created = createGroupSession(db, userId, host, [b, c]);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;
    expect(pickGroupSpeaker(db, userId, sid)).toBe(host);

    const addMaster = (masterId: string, createdAt: number) => {
      db.insert(chatLog)
        .values({
          id: "msg-" + createdAt,
          userId,
          role: "master",
          content: "x",
          masterId,
          mode: "chat",
          sessionId: sid,
          createdAt,
        })
        .run();
    };
    addMaster(host, 10);
    expect(pickGroupSpeaker(db, userId, sid)).toBe(b);
    addMaster(b, 20);
    expect(pickGroupSpeaker(db, userId, sid)).toBe(c);
    addMaster(c, 30);
    expect(pickGroupSpeaker(db, userId, sid)).toBe(host);

    // 上一位是被移除者 → 不在参与者内 → position0
    addMaster("removed-master", 40);
    expect(pickGroupSpeaker(db, userId, sid)).toBe(host);
  });
});

describe("P2-5 · 旧变量表幂等无损迁移", () => {
  it("旧 PK(session_id, field_key) 无 scope_master_id → 重建后旧行 scope='' 保留、索引与 PK 正确、可重复迁移", () => {
    const sqlite = new Database(":memory:");
    try {
      sqlite.exec(`
        CREATE TABLE chat_session_variables (
          session_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          field_key TEXT NOT NULL,
          value TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'snapshot',
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (session_id, field_key)
        );
        CREATE INDEX idx_chat_session_variables_user_session
          ON chat_session_variables(user_id, session_id);
        INSERT INTO chat_session_variables
          (session_id, user_id, field_key, value, source, updated_at)
        VALUES ('s1', 'u1', 'char_loc', '旧地点', 'snapshot', 11),
               ('s1', 'u1', 'my_field', '旧自定义', 'user', 12);
      `);

      // 新 DDL 不会覆盖旧的已存在表；applyMigrations 负责重建
      sqlite.exec(DDL);
      applyMigrations(sqlite);

      const cols = sqlite.prepare("PRAGMA table_info(chat_session_variables)").all() as {
        name: string;
        pk: number;
        notnull: number;
        dflt_value: string | null;
      }[];
      expect(cols.map((c) => c.name)).toContain("scope_master_id");
      expect(cols.filter((c) => c.pk > 0).map((c) => c.name)).toEqual([
        "session_id",
        "scope_master_id",
        "field_key",
      ]);
      const scopeCol = cols.find((c) => c.name === "scope_master_id")!;
      expect(scopeCol.notnull).toBe(1);
      expect(scopeCol.dflt_value).toBe("''");

      const rows = sqlite
        .prepare(
          "SELECT session_id, user_id, scope_master_id, field_key, value, source, updated_at FROM chat_session_variables ORDER BY field_key",
        )
        .all() as Record<string, unknown>[];
      expect(rows).toEqual([
        {
          session_id: "s1",
          user_id: "u1",
          scope_master_id: "",
          field_key: "char_loc",
          value: "旧地点",
          source: "snapshot",
          updated_at: 11,
        },
        {
          session_id: "s1",
          user_id: "u1",
          scope_master_id: "",
          field_key: "my_field",
          value: "旧自定义",
          source: "user",
          updated_at: 12,
        },
      ]);

      // 索引恢复
      const idx = sqlite.prepare("PRAGMA index_list(chat_session_variables)").all() as { name: string }[];
      const found = idx.some((i) => {
        const info = sqlite.prepare("PRAGMA index_info(" + i.name + ")").all() as { name: string }[];
        return info.length === 2 && info[0].name === "user_id" && info[1].name === "session_id";
      });
      expect(found).toBe(true);

      // 幂等：再跑一次无变化不抛
      expect(() => applyMigrations(sqlite)).not.toThrow();
      const count = sqlite
        .prepare("SELECT COUNT(*) AS n FROM chat_session_variables")
        .get() as { n: number };
      expect(count.n).toBe(2);

      // 三元 PK 生效：同 session/field 不同 scope 可并存
      sqlite
        .prepare(
          "INSERT INTO chat_session_variables (session_id, user_id, scope_master_id, field_key, value, source, updated_at) VALUES (?,?,?,?,?,?,?)",
        )
        .run("s1", "u1", "master-b", "char_loc", "B 地点", "snapshot", 13);
      const total = sqlite.prepare("SELECT COUNT(*) AS n FROM chat_session_variables").get() as {
        n: number;
      };
      expect(total.n).toBe(3);
    } finally {
      sqlite.close();
    }
  });
});


describe("P2-5 · 移除参与者清世界书 session state", () => {
  it("清掉被移除者专属条目的 state（共享状态不在场时）；不抛事务嵌套错误", () => {
    const host = makeMaster("书主甲");
    const b = makeMaster("书主乙");
    const c = makeMaster("书主丙");
    const book = createBook(db, userId, "乙的专属书");
    replaceBookEntries(db, userId, book, [{ keys: ["乙书"], content: "乙的书内容" }]);
    assignBook(db, userId, b, book);
    const entryId = listWorldBookEntries(db, userId, b)[0].id;
    const created = createGroupSession(db, userId, host, [b, c]);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;
    saveSessionWorldbookState(
      db,
      userId,
      sid,
      {
        [entryId]: { lastTriggerTurn: 0, stickyUntilTurn: 5, cooldownUntilTurn: 5 },
      },
      0,
    );
    expect(loadSessionWorldbookState(db, userId, sid)[entryId]).toBeTruthy();

    const updated = updateGroupParticipants(db, userId, sid, [host, c]);
    expect(updated.ok).toBe(true);
    expect(loadSessionWorldbookState(db, userId, sid)[entryId]).toBeUndefined();
  });
});
