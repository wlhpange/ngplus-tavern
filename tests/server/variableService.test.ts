import { beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db";
import type { PersonaJson } from "../../src/server/llm/prompts";
import {
  chatLog,
  chatSessionVariables,
  chatSessions,
} from "../../src/server/db/schema";
import { DDL } from "../../src/server/db/ddl";
import { applyMigrations } from "../../src/server/db/migrations";
import { createCustomMaster } from "../../src/server/masters";
import {
  createSession,
  deleteSession,
  purgeMasterChatData,
} from "../../src/server/chatSessions";
import { loadLatestStatusSnapshot } from "../../src/server/tavern/statusService";
import {
  STATUS_FALLBACKS,
  STATUS_PLACEHOLDER_KEYS,
  extractStatusSnapshot,
} from "../../src/lib/tavern/status";
import {
  applyUserVariablePatch,
  clearSessionVariables,
  getOrMigrateSessionVariables,
  syncVariablesFromSnapshot,
} from "../../src/server/tavern/variableService";
import { createTestDb } from "../llm/helpers";

const mockCtx = vi.hoisted(() => ({ current: null as unknown as { db: Db; userId: string } }));
vi.mock("@/server/bootstrap", () => ({ bootstrap: () => mockCtx.current }));
import {
  GET as getVariables,
  POST as postVariables,
} from "../../src/app/api/chat/variables/route";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
  mockCtx.current = { db, userId };
});

const FIELDS = {
  loc: "种子地点",
  charStatus: "种子状态",
  system: "种子系统状态",
  traits: "<li>种子词条</li>",
  inventory: "<li>种子物品</li>",
  others: '<div class="character-entry"><p><strong>老杰克:</strong> <span>村长</span></p></div>',
};

function statusHtml(v: typeof FIELDS): string {
  return [
    '<div id="stci_user_container">',
    "<ul>",
    `  <li><strong>地点:</strong> <span>${v.loc}</span></li>`,
    `  <li><strong>当前状态:</strong> <span>${v.charStatus}</span></li>`,
    `  <li><strong>系统状态:</strong> <span>${v.system}</span></li>`,
    `  <li><strong>持有词条:</strong><ul>${v.traits}</ul></li>`,
    `  <li><strong>装备/物品:</strong><ul>${v.inventory}</ul></li>`,
    "</ul>",
    "</div>",
    '<div id="stci_others_container">',
    `  <div id="stci_others_content">${v.others}</div>`,
    "</div>",
  ].join("\n");
}

const SEED_HTML = statusHtml(FIELDS);
const SEED_EXPECTED = extractStatusSnapshot(SEED_HTML);

function makeMaster(persona: Partial<PersonaJson> = {}): string {
  const created = createCustomMaster(db, userId, {
    name: "变量测试",
    brief: "用于变量服务测试的角色简介",
    persona: { description: "描述 {{my_field}}", ...persona },
  });
  return created.id;
}

function newSession(masterId: string): string {
  return createSession(db, userId, masterId, "变量测试会话");
}

function addMessage(sessionId: string, role: "user" | "master" | "system", content: string): void {
  db.insert(chatLog)
    .values({
      id: randomUUID(),
      userId,
      role,
      content,
      mode: "chat",
      sessionId,
      createdAt: Date.now(),
    })
    .run();
}

function sessionRow(sessionId: string) {
  return db.select().from(chatSessions).where(eq(chatSessions.id, sessionId)).get()!;
}

function rowsFor(sessionId: string) {
  return db
    .select()
    .from(chatSessionVariables)
    .where(eq(chatSessionVariables.sessionId, sessionId))
    .all();
}

function rowsSnapshot(sessionId: string) {
  return rowsFor(sessionId)
    .map((r) => ({ key: r.fieldKey, value: r.value, source: r.source }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

function sqliteOf(db: Db): Database.Database {
  return (db as unknown as { $client: Database.Database }).$client;
}

describe("P2-1 DB schema / 迁移", () => {
  it("新库：chat_sessions.vars_revision + chat_session_variables 列、联合主键与 user/session 索引", () => {
    const client = sqliteOf(db);
    const sessionCols = client.prepare("PRAGMA table_info(chat_sessions)").all() as {
      name: string;
      notnull: number;
      dflt_value: string | null;
    }[];
    const rev = sessionCols.find((c) => c.name === "vars_revision");
    expect(rev).toBeDefined();
    expect(rev!.notnull).toBe(1);
    expect(rev!.dflt_value).toBe("0");

    const cols = client.prepare("PRAGMA table_info(chat_session_variables)").all() as {
      name: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }[];
    expect(cols.map((c) => c.name)).toEqual([
      "session_id",
      "user_id",
      "scope_master_id",
      "field_key",
      "value",
      "source",
      "updated_at",
    ]);
    expect(cols.filter((c) => c.pk > 0).map((c) => c.name)).toEqual([
      "session_id",
      "scope_master_id",
      "field_key",
    ]);
    const byName = new Map(cols.map((c) => [c.name, c]));
    expect(byName.get("scope_master_id")!.notnull).toBe(1);
    expect(byName.get("scope_master_id")!.dflt_value).toBe("''");
    expect(byName.get("value")!.notnull).toBe(1);
    expect(byName.get("value")!.dflt_value).toBe("''");
    expect(byName.get("source")!.notnull).toBe(1);
    expect(byName.get("source")!.dflt_value).toBe("'snapshot'");
    expect(byName.get("updated_at")!.notnull).toBe(1);

    const indexList = client
      .prepare("PRAGMA index_list(chat_session_variables)")
      .all() as { name: string }[];
    const hasUserSessionIndex = indexList.some((idx) => {
      const info = client.prepare(`PRAGMA index_info(${idx.name})`).all() as {
        name: string;
      }[];
      return (
        info.length === 2 &&
        info[0].name === "user_id" &&
        info[1].name === "session_id"
      );
    });
    expect(hasUserSessionIndex).toBe(true);
  });

  it("旧库补列 + 建表幂等：老 chat_sessions 行 vars_revision 默认 0，重复 applyMigrations 不抛", () => {
    let oldDdl = DDL.replace(
      ",\n  -- P2-1 显式会话变量乐观并发版本号（每次成功写入 +1）\n  vars_revision INTEGER NOT NULL DEFAULT 0\n);",
      "\n);",
    );
    oldDdl = oldDdl.replace(
      /-- P2-1 显式会话变量（按 user_id \+ session_id 隔离）。[\s\S]*?CREATE TABLE IF NOT EXISTS master_affinity \(/,
      "CREATE TABLE IF NOT EXISTS master_affinity (",
    );
    oldDdl = oldDdl.replace(
      "CREATE INDEX IF NOT EXISTS idx_chat_session_variables_user_session ON chat_session_variables(user_id, session_id);\n",
      "",
    );
    expect(oldDdl).not.toContain("vars_revision");
    expect(oldDdl).not.toContain("chat_session_variables");

    const sqlite = new Database(":memory:");
    try {
      sqlite.exec(oldDdl);
      sqlite
        .prepare(
          "INSERT INTO chat_sessions (id, user_id, master_id, title, created_at, updated_at) VALUES (?,?,?,?,?,?)",
        )
        .run("legacy_session", "u1", "m1", "旧会话", 1, 1);
      const beforeCols = sqlite
        .prepare("PRAGMA table_info(chat_sessions)")
        .all() as { name: string }[];
      expect(beforeCols.some((c) => c.name === "vars_revision")).toBe(false);
      // 与 createDb 一致：新 DDL 建新表/索引，再 applyMigrations 给老表补列。
      sqlite.exec(DDL);
      applyMigrations(sqlite);

      const sessionCols = sqlite
        .prepare("PRAGMA table_info(chat_sessions)")
        .all() as { name: string; notnull: number; dflt_value: string | null }[];
      const rev = sessionCols.find((c) => c.name === "vars_revision");
      expect(rev).toBeDefined();
      expect(rev!.notnull).toBe(1);
      expect(rev!.dflt_value).toBe("0");
      const row = sqlite
        .prepare("SELECT vars_revision FROM chat_sessions WHERE id = ?")
        .get("legacy_session") as { vars_revision: number };
      expect(row.vars_revision).toBe(0);
      const table = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'chat_session_variables'")
        .get() as { name?: string } | undefined;
      expect(table?.name).toBe("chat_session_variables");

      expect(() => applyMigrations(sqlite)).not.toThrow();
      const twice = sqlite
        .prepare("PRAGMA table_info(chat_sessions)")
        .all() as { name: string }[];
      expect(twice.filter((c) => c.name === "vars_revision")).toHaveLength(1);
    } finally {
      sqlite.close();
    }
  });
});

describe("getOrMigrateSessionVariables", () => {
  it("新会话（无消息）从 mes_example 首组种子迁移 builtin；自动注册 my_field；重复调用幂等", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    const state = getOrMigrateSessionVariables(db, userId, sessionId);

    expect(state.sessionId).toBe(sessionId);
    expect(state.revision).toBe(0);
    expect(state.fields.slice(0, 6).map((f) => f.key)).toEqual([...STATUS_PLACEHOLDER_KEYS]);
    expect(state.fields.some((f) => f.key === "my_field" && f.source === "card")).toBe(true);
    expect(state.values.char_loc).toBe(SEED_EXPECTED.char_loc);
    for (const key of STATUS_PLACEHOLDER_KEYS) {
      expect(state.values[key]).toBe(SEED_EXPECTED[key] ?? STATUS_FALLBACKS[key]);
      expect(state.sources[key]).toBe("snapshot");
    }
    expect(state.values.my_field).toBe("");
    expect(rowsFor(sessionId)).toHaveLength(6);
    expect(rowsFor(sessionId).every((r) => r.source === "snapshot")).toBe(true);

    const before = rowsFor(sessionId).map((r) => r.updatedAt).sort();
    const again = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(again.revision).toBe(0);
    expect(again.values).toEqual(state.values);
    expect(rowsFor(sessionId).map((r) => r.updatedAt).sort()).toEqual(before);
    expect(rowsFor(sessionId)).toHaveLength(6);
  });

  it("旧会话（有 chat_log 状态 HTML、无 rows）→ loadLatestStatusSnapshot 同值迁移；幂等且 revision 不变", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    const older = statusHtml({ ...FIELDS, loc: "旧地点", charStatus: "旧状态" });
    const newer = statusHtml({ ...FIELDS, loc: "最新地点", charStatus: "最新状态" });
    addMessage(sessionId, "master", older);
    addMessage(sessionId, "master", newer);
    const expected = loadLatestStatusSnapshot(db, userId, sessionId);
    expect(expected.char_loc).toBe("最新地点");

    const state = getOrMigrateSessionVariables(db, userId, sessionId);
    for (const key of STATUS_PLACEHOLDER_KEYS) {
      expect(state.values[key]).toBe(expected[key] ?? STATUS_FALLBACKS[key]);
    }
    // 有消息分支：不会套用 mes_example 的 index0 种子。
    expect(state.values.char_loc).toBe("最新地点");
    expect(state.values.char_loc).not.toBe(SEED_EXPECTED.char_loc);
    expect(rowsFor(sessionId).map((r) => r.source)).toEqual(
      expect.arrayContaining(["snapshot"]),
    );
    const before = rowsSnapshot(sessionId);
    const again = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(again.revision).toBe(0);
    expect(rowsSnapshot(sessionId)).toEqual(before);
  });

  it("有消息但无状态（alternate/fallback 模板）→ 空，不套 index0 种子", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    const fallbackHtml = statusHtml({
      loc: "未知",
      charStatus: "暂无记录",
      system: "暂无记录",
      traits: "<li>暂无词条</li>",
      inventory: "<li>暂无物品</li>",
      others: "暂无其他人物",
    });
    addMessage(sessionId, "master", fallbackHtml + " 只是开场白，没有状态值");
    const state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.values.char_loc).toBe(STATUS_FALLBACKS.char_loc);
    expect(state.values.char_loc).not.toBe(SEED_EXPECTED.char_loc);
    expect(rowsFor(sessionId)).toHaveLength(0);
    expect(state.revision).toBe(0);
  });

  it("已存未知 rows 的 key 合成 card 字段防丢", () => {
    const masterId = makeMaster({});
    const sessionId = newSession(masterId);
    db.insert(chatSessionVariables)
      .values({
        sessionId,
        userId,
        fieldKey: "legacy_unknown",
        value: "旧值",
        source: "snapshot",
        updatedAt: 123,
      })
      .run();
    const state = getOrMigrateSessionVariables(db, userId, sessionId);
    const field = state.fields.find((f) => f.key === "legacy_unknown");
    expect(field).toEqual({
      key: "legacy_unknown",
      label: "legacy_unknown",
      kind: "text",
      fallback: "",
      source: "card",
    });
    expect(state.values.legacy_unknown).toBe("旧值");
    expect(state.sources.legacy_unknown).toBe("snapshot");
  });

  it("会话不属于 user → 抛错；另一 user 的同名 sessionId 不可读", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    expect(() => getOrMigrateSessionVariables(db, "other-user", sessionId)).toThrow();
    const otherSession = createSession(db, "other-user", masterId, "别人的会话");
    expect(() => getOrMigrateSessionVariables(db, userId, otherSession)).toThrow();
    expect(getOrMigrateSessionVariables(db, "other-user", otherSession).sessionId).toBe(
      otherSession,
    );
  });
});

describe("syncVariablesFromSnapshot", () => {
  it("只更新 builtin（source=model）、revision +1、相同快照不重复 bump、不删旧值/不动 custom", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    const initial = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(initial.revision).toBe(0);

    const before = rowsSnapshot(sessionId);
    expect(
      syncVariablesFromSnapshot(db, userId, sessionId, {
        char_loc: "模型新地点",
        char_status: "模型新状态",
      }),
    ).toBe(true);
    let state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.revision).toBe(1);
    expect(state.values.char_loc).toBe("模型新地点");
    expect(state.values.char_status).toBe("模型新状态");
    expect(state.sources.char_loc).toBe("model");
    expect(state.sources.char_status).toBe("model");
    // 其他 builtin 旧值保留，不删旧值
    expect(state.values.system_status).toBe(SEED_EXPECTED.system_status);
    expect(state.values.user_traits).toBe(SEED_EXPECTED.user_traits);
    expect(state.sources.system_status).toBe("snapshot");
    // custom 行不动
    expect(state.values.my_field).toBe("");
    expect(
      rowsFor(sessionId).find((r) => r.fieldKey === "my_field"),
    ).toBeUndefined();

    expect(
      syncVariablesFromSnapshot(db, userId, sessionId, {
        char_loc: "模型新地点",
      }),
    ).toBe(false);
    state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.revision).toBe(1);
    expect(state.values.char_loc).toBe("模型新地点");

    expect(syncVariablesFromSnapshot(db, userId, sessionId, null)).toBe(false);
    expect(syncVariablesFromSnapshot(db, userId, sessionId, {})).toBe(false);
    expect(
      syncVariablesFromSnapshot(db, userId, sessionId, {
        char_loc: STATUS_FALLBACKS.char_loc,
        char_status: "{{char_status}}",
      }),
    ).toBe(false);
    state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.revision).toBe(1);
    expect(before).not.toEqual(rowsSnapshot(sessionId));
  });

  it("user 源不被快照覆盖，其他 builtin 仍可由 model 更新；异常 snapshot 不抛且不改 revision", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    let state = getOrMigrateSessionVariables(db, userId, sessionId);
    const patched = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: state.revision,
      patches: [
        { key: "char_loc", value: "用户地点" },
        { key: "my_field", value: "用户字段" },
      ],
    });
    expect(patched.ok).toBe(true);
    state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.sources.char_loc).toBe("user");
    const revBefore = state.revision;

    expect(
      syncVariablesFromSnapshot(db, userId, sessionId, {
        char_loc: "模型地点",
        char_status: "模型状态更新",
      }),
    ).toBe(true);
    state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.revision).toBe(revBefore + 1);
    expect(state.values.char_loc).toBe("用户地点");
    expect(state.sources.char_loc).toBe("user");
    expect(state.values.char_status).toBe("模型状态更新");
    expect(state.sources.char_status).toBe("model");
    expect(state.values.my_field).toBe("用户字段");
    expect(state.sources.my_field).toBe("user");

    const bad = {} as Record<string, string>;
    Object.defineProperty(bad, "char_loc", {
      enumerable: true,
      get() {
        throw new Error("boom");
      },
    });
    expect(syncVariablesFromSnapshot(db, userId, sessionId, bad)).toBe(false);
    expect(getOrMigrateSessionVariables(db, userId, sessionId).revision).toBe(revBefore + 1);
    expect(syncVariablesFromSnapshot(db, userId, "not-my-session", { char_loc: "x" })).toBe(false);
  });
});

describe("applyUserVariablePatch / revision / reset / clear", () => {
  it("用户 patch：trim 存值 source=user、revision+1、刷新持久；空 patches no-op", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    let state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.revision).toBe(0);

    const res = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: [
        { key: "my_field", value: "  新值  " },
        { key: "char_loc", value: "手动地点" },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.state.revision).toBe(1);
    expect(res.state.values.my_field).toBe("新值");
    expect(res.state.values.char_loc).toBe("手动地点");
    expect(res.state.sources.my_field).toBe("user");
    expect(res.state.sources.char_loc).toBe("user");
    expect(res.state.fields.some((f) => f.key === "my_field")).toBe(true);

    state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.revision).toBe(1);
    expect(state.values.my_field).toBe("新值");
    expect(state.values.char_loc).toBe("手动地点");
    expect(res.state.values).toEqual(state.values);
    const row = rowsFor(sessionId).find((r) => r.fieldKey === "my_field")!;
    expect(row.source).toBe("user");
    expect(row.value).toBe("新值");

    const noop = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 1,
      patches: [],
    });
    expect(noop.ok).toBe(true);
    expect(noop.ok && noop.state.revision).toBe(1);
    const noop2 = applyUserVariablePatch(db, userId, sessionId, { expectedRevision: 1 });
    expect(noop2.ok).toBe(true);
    expect(getOrMigrateSessionVariables(db, userId, sessionId).revision).toBe(1);
  });

  it("首次 apply：conflict/非法校验不触发 legacy 迁移（零写入）；校验通过后才迁移再写入", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    const stale = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 1,
      patches: [{ key: "my_field", value: "x" }],
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.code).toBe("conflict");
      if (stale.code === "conflict") expect(stale.state.revision).toBe(0);
    }
    expect(rowsFor(sessionId)).toHaveLength(0);
    expect(sessionRow(sessionId).varsRevision).toBe(0);

    const invalid = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: [{ key: "unknown_key", value: "x" }],
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.code).toBe("invalid");
    expect(rowsFor(sessionId)).toHaveLength(0);
    expect(sessionRow(sessionId).varsRevision).toBe(0);

    // 合法 patch 才触发 legacy 迁移，并在同一事务里写入用户值
    const ok = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "首个用户值" }],
    });
    expect(ok.ok).toBe(true);
    if (!ok.ok) throw new Error("unreachable");
    expect(ok.state.revision).toBe(1);
    expect(ok.state.values.char_loc).toBe(SEED_EXPECTED.char_loc);
    expect(ok.state.values.my_field).toBe("首个用户值");
    expect(ok.state.sources.my_field).toBe("user");
    expect(rowsFor(sessionId).length).toBe(7);
  });

  it("revision 旧 → conflict 带 revision/state，无写入；并发第二次旧 revision 也冲突", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    getOrMigrateSessionVariables(db, userId, sessionId);
    const first = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "第一次" }],
    });
    expect(first.ok).toBe(true);
    const before = rowsSnapshot(sessionId);

    const stale = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "过期写入" }],
    });
    expect(stale.ok).toBe(false);
    if (stale.ok) throw new Error("unreachable");
    expect(stale.code).toBe("conflict");
    if (stale.code === "conflict") {
      expect(stale.revision).toBe(1);
      expect(stale.state.values.my_field).toBe("第一次");
      expect(stale.error).toMatch(/更新/);
    }
    expect(rowsSnapshot(sessionId)).toEqual(before);
    expect(sessionRow(sessionId).varsRevision).toBe(1);
    // 两个旧 revision 的调用者：只有先到的成功
    const racer = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 1,
      patches: [{ key: "my_field", value: "并发者" }],
    });
    expect(racer.ok).toBe(true);
    const stale2 = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 1,
      patches: [{ key: "my_field", value: "迟到者" }],
    });
    expect(stale2.ok).toBe(false);
    if (!stale2.ok) expect(stale2.code).toBe("conflict");
    expect(getOrMigrateSessionVariables(db, userId, sessionId).values.my_field).toBe("并发者");
  });

  it("非法 patch（未知/超长/重复/reset冲突/类型）整笔拒绝，无任何副作用", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    getOrMigrateSessionVariables(db, userId, sessionId);
    const before = rowsSnapshot(sessionId);
    const beforeRev = sessionRow(sessionId).varsRevision;
    const invalidPayloads: unknown[] = [
      [{ key: "char_loc", value: "合法但整笔不应生效" }, { key: "nope", value: "x" }],
      [{ key: "my_field", value: "a".repeat(8001) }],
      [
        { key: "my_field", value: "a" },
        { key: "my_field", value: "b" },
      ],
      [{ key: "my_field", value: "a", reset: true }],
      [{ key: "my_field", value: 5 }],
      [{ key: "char", value: "x" }],
      [{ key: "my_field" }],
      [{ key: "my_field", reset: "yes" }],
      "nope",
    ];
    for (const patches of invalidPayloads) {
      const res = applyUserVariablePatch(db, userId, sessionId, {
        expectedRevision: beforeRev,
        patches,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("invalid");
      expect(rowsSnapshot(sessionId)).toEqual(before);
      expect(sessionRow(sessionId).varsRevision).toBe(beforeRev);
    }
    expect(() =>
      applyUserVariablePatch(db, userId, sessionId, {
        expectedRevision: -1,
        patches: [],
      }),
    ).not.toThrow();
  });

  it("reset:true 删除该 key 行（custom 回空；builtin 由 fallback 兜底）；revision+1", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    getOrMigrateSessionVariables(db, userId, sessionId);
    let res = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: [
        { key: "my_field", value: "待重置" },
        { key: "char_loc", value: "待重置地点" },
      ],
    });
    expect(res.ok).toBe(true);
    res = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 1,
      patches: [
        { key: "my_field", reset: true },
        { key: "char_loc", reset: true },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.state.revision).toBe(2);
    expect(res.state.values.my_field).toBe("");
    expect(res.state.values.char_loc).toBe(STATUS_FALLBACKS.char_loc);
    expect(rowsFor(sessionId).some((r) => r.fieldKey === "my_field")).toBe(false);
    expect(rowsFor(sessionId).some((r) => r.fieldKey === "char_loc")).toBe(false);
    // 其他 builtin rows 还在 → getOrMigrate 不会把已删的 char_loc 迁移回来，走 fallback
    const reloaded = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(reloaded.values.my_field).toBe("");
    expect(reloaded.values.char_loc).toBe(STATUS_FALLBACKS.char_loc);
  });

  it("resetAll：删该 user/session 全部 rows、revision+1；随后 getOrMigrate 可按契约从 legacy 快照再迁移 builtin", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    getOrMigrateSessionVariables(db, userId, sessionId);
    const patched = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "自定义" }],
    });
    expect(patched.ok).toBe(true);
    const res = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 1,
      action: "resetAll",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.state.revision).toBe(2);
    expect(rowsFor(sessionId)).toHaveLength(0);
    expect(res.state.values.char_loc).toBe(STATUS_FALLBACKS.char_loc);
    expect(res.state.values.my_field).toBe("");

    // 契约明示：删除 builtin rows 后，getOrMigrate 的 legacy 迁移可再次写入快照值
    const migrated = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(migrated.values.char_loc).toBe(SEED_EXPECTED.char_loc);
    expect(migrated.sources.char_loc).toBe("snapshot");
    expect(migrated.values.my_field).toBe("");
    expect(migrated.revision).toBe(2);

    const stale = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 1,
      action: "resetAll",
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe("conflict");
  });

  it("clearSessionVariables：删该 user/session 行、revision 重置 0、返回删除数；其他会话不受影响", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const s1 = newSession(masterId);
    const s2 = newSession(masterId);
    getOrMigrateSessionVariables(db, userId, s1);
    getOrMigrateSessionVariables(db, userId, s2);
    applyUserVariablePatch(db, userId, s1, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "一号" }],
    });
    applyUserVariablePatch(db, userId, s2, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "二号" }],
    });
    const beforeCount = rowsFor(s1).length;
    const deleted = clearSessionVariables(db, userId, s1);
    expect(deleted).toBe(beforeCount);
    expect(rowsFor(s1)).toHaveLength(0);
    expect(sessionRow(s1).varsRevision).toBe(0);
    expect(getOrMigrateSessionVariables(db, userId, s2).values.my_field).toBe("二号");
    expect(getOrMigrateSessionVariables(db, userId, s1).revision).toBe(0);
    // 清空后下一次 getOrMigrate 会重新从种子迁移 builtin；custom 被清掉后为空
    expect(getOrMigrateSessionVariables(db, userId, s1).values.my_field).toBe("");
    // 不跨 user 清：wrong user 不删行
    const beforeOther = rowsFor(s2).length;
    expect(clearSessionVariables(db, "other-user", s2)).toBe(0);
    expect(rowsFor(s2)).toHaveLength(beforeOther);
  });

  it("两 session / 两 user 隔离：patch 只影响本会话；错 user patch → not_found", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const s1 = newSession(masterId);
    const s2 = newSession(masterId);
    getOrMigrateSessionVariables(db, userId, s1);
    getOrMigrateSessionVariables(db, userId, s2);
    const r = applyUserVariablePatch(db, userId, s1, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "only-s1" }],
    });
    expect(r.ok).toBe(true);
    expect(getOrMigrateSessionVariables(db, userId, s2).values.my_field).toBe("");
    expect(getOrMigrateSessionVariables(db, userId, s1).values.my_field).toBe("only-s1");

    const otherSession = createSession(db, "other-user", masterId, "别人的会话");
    getOrMigrateSessionVariables(db, "other-user", otherSession);
    const wrong = applyUserVariablePatch(db, userId, otherSession, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "越权" }],
    });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.code).toBe("not_found");
    expect(getOrMigrateSessionVariables(db, "other-user", otherSession).values.my_field).toBe("");
  });

  it("deleteSession / purgeMasterChatData 会清理变量行", () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const s1 = newSession(masterId);
    getOrMigrateSessionVariables(db, userId, s1);
    applyUserVariablePatch(db, userId, s1, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "待删" }],
    });
    expect(deleteSession(db, userId, s1)).toBe(true);
    expect(rowsFor(s1)).toHaveLength(0);

    const s2 = newSession(masterId);
    getOrMigrateSessionVariables(db, userId, s2);
    applyUserVariablePatch(db, userId, s2, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "待清" }],
    });
    expect(rowsFor(s2).length).toBeGreaterThan(0);
    const purged = purgeMasterChatData(db, userId, masterId);
    expect(purged.sessions).toBeGreaterThanOrEqual(1);
    expect(rowsFor(s2)).toHaveLength(0);
  });
});

describe("P2-1 /api/chat/variables 路由", () => {
  function getReq(sessionId?: string): NextRequest {
    const url = new URL("http://localhost/api/chat/variables");
    if (sessionId !== undefined) url.searchParams.set("sessionId", sessionId);
    return new NextRequest(url);
  }
  function postReq(body: unknown): NextRequest {
    return new NextRequest("http://localhost/api/chat/variables", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("GET：缺 sessionId 400、非本用户会话 404、成功返回 fields(带 builtin)+values+sources 不泄露 persona", async () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);

    const missing = await getVariables(getReq());
    expect(missing.status).toBe(400);
    expect((await missing.json()).error).toBeTruthy();

    const noSession = await getVariables(getReq("no-such-session"));
    expect(noSession.status).toBe(404);

    mockCtx.current = { db, userId: "other-user" };
    const otherUser = await getVariables(getReq(sessionId));
    expect(otherUser.status).toBe(404);
    mockCtx.current = { db, userId };

    const ok = await getVariables(getReq(sessionId));
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.ok).toBe(true);
    expect(body.sessionId).toBe(sessionId);
    expect(body.revision).toBe(0);
    expect(body.fields[0]).toEqual({
      key: "char_loc",
      label: "地点",
      kind: "text",
      fallback: STATUS_FALLBACKS.char_loc,
      source: "builtin",
      builtin: true,
    });
    expect(body.fields.some((f: { key: string; builtin: boolean }) => f.key === "my_field" && f.builtin === false)).toBe(true);
    expect(body.values.char_loc).toBe(SEED_EXPECTED.char_loc);
    expect(body.sources.char_loc).toBe("snapshot");
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("relationship_stages");
    expect(serialized).not.toContain("mes_example");
    expect(serialized).not.toContain("personaJson");
    expect(body).not.toHaveProperty("persona");
  });

  it("POST：成功 patch；旧 revision → 409 conflict + revision/state；非法 → 400 无副作用", async () => {
    const masterId = makeMaster({ mes_example: SEED_HTML });
    const sessionId = newSession(masterId);
    const initial = await (await getVariables(getReq(sessionId))).json();
    expect(initial.revision).toBe(0);

    const success = await postVariables(
      postReq({
        sessionId,
        expectedRevision: 0,
        patches: [{ key: "my_field", value: "  API 值  " }],
      }),
    );
    expect(success.status).toBe(200);
    const successBody = await success.json();
    expect(successBody.ok).toBe(true);
    expect(successBody.revision).toBe(1);
    expect(successBody.values.my_field).toBe("API 值");
    expect(successBody.sources.my_field).toBe("user");
    expect(successBody.fields.length).toBeGreaterThan(6);

    const conflict = await postVariables(
      postReq({
        sessionId,
        expectedRevision: 0,
        patches: [{ key: "my_field", value: "过期" }],
      }),
    );
    expect(conflict.status).toBe(409);
    const conflictBody = await conflict.json();
    expect(conflictBody.code).toBe("conflict");
    expect(conflictBody.error).toBe("变量已被更新，请刷新后重试");
    expect(conflictBody.revision).toBe(1);
    expect(conflictBody.state.values.my_field).toBe("API 值");
    expect(conflictBody.state.sources.my_field).toBe("user");

    const invalid = await postVariables(
      postReq({
        sessionId,
        expectedRevision: 1,
        patches: [{ key: "unknown_key", value: "x" }],
      }),
    );
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error).toBeTruthy();

    for (const badBody of [
      { sessionId, expectedRevision: "0" },
      { expectedRevision: 1, patches: [] },
      { sessionId, expectedRevision: 1, action: "bogus" },
      { sessionId, expectedRevision: 1, patches: "nope" },
      { sessionId, expectedRevision: 1, action: "resetAll", patches: [] },
    ]) {
      const res = await postVariables(postReq(badBody));
      expect(res.status).toBe(400);
    }

    const reset = await postVariables(
      postReq({ sessionId, expectedRevision: 1, action: "resetAll" }),
    );
    expect(reset.status).toBe(200);
    const resetBody = await reset.json();
    expect(resetBody.ok).toBe(true);
    expect(resetBody.revision).toBe(2);
    expect(resetBody.values.my_field).toBe("");

    mockCtx.current = { db, userId: "other-user" };
    const other = await postVariables(
      postReq({ sessionId, expectedRevision: 2, patches: [{ key: "my_field", value: "越权" }] }),
    );
    expect(other.status).toBe(404);
  });
});
