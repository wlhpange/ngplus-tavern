import { beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db";
import {
  chatLog,
  chatSessionVariables,
  chatSessions,
  masters,
  tavernScriptPermissions,
} from "../../src/server/db/schema";
import { DDL } from "../../src/server/db/ddl";
import { createTestDb } from "../llm/helpers";
import { createSession } from "../../src/server/chatSessions";
import {
  applyScriptVariablePatch,
  applyUserVariablePatch,
  getOrMigrateSessionVariables,
} from "../../src/server/tavern/variableService";
import { extractCardScripts } from "../../src/lib/tavern/cardScripts";

const mockCtx = vi.hoisted(() => ({
  current: null as unknown as { db: Db; userId: string },
}));
vi.mock("@/server/bootstrap", () => ({ bootstrap: () => mockCtx.current }));

import {
  GET as sandboxGET,
  POST as sandboxPOST,
} from "../../src/app/api/chat/sandbox/route";

let db: Db;
let userId: string;
let msgClock = 1000000;

beforeEach(() => {
  ({ db, userId } = createTestDb());
  mockCtx.current = { db, userId };
  msgClock = 1000000;
});

const DESCRIPTION = "描述：{{my_field}} 与 {{hp}}";

function rawCard(
  name: string,
  scripts: unknown[],
  extraExtensions: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name,
      description: DESCRIPTION,
      first_mes: "你好",
      extensions: {
        TavernHelper_characterScripts: scripts,
        ...extraExtensions,
      },
    },
  };
}

interface MasterOptions {
  name?: string;
  persona?: Record<string, unknown>;
  ownerId?: string | null;
  isOfficial?: number;
  rawText?: string;
}

function makeMaster(
  raw: unknown,
  opts: MasterOptions = {},
  owner: string = userId,
): string {
  const id = randomUUID();
  const ownerId = opts.ownerId === undefined ? owner : opts.ownerId;
  const cardRawJson =
    raw === undefined
      ? null
      : opts.rawText !== undefined
        ? opts.rawText
        : typeof raw === "string"
          ? raw
          : JSON.stringify(raw);
  db.insert(masters)
    .values({
      id,
      ownerId,
      name: opts.name ?? "脚本测试卡",
      personaJson: JSON.stringify(opts.persona ?? { description: DESCRIPTION, first_mes: "你好" }),
      cardRawJson,
      isOfficial: opts.isOfficial ?? (ownerId === null ? 1 : 0),
      createdAt: Date.now(),
    })
    .run();
  return id;
}

function newSession(owner: string, masterId: string, title = "测试会话"): string {
  return createSession(db, owner, masterId, title);
}

function addMessage(
  owner: string,
  sessionId: string,
  role: "user" | "master" | "system",
  content: string,
  mode: "chat" | "quest" = "chat",
): void {
  msgClock += 1;
  db.insert(chatLog)
    .values({
      id: randomUUID(),
      userId: owner,
      role,
      content,
      mode,
      sessionId,
      createdAt: msgClock,
    })
    .run();
}

function getReq(params: { masterId?: string; sessionId?: string } = {}): NextRequest {
  const url = new URL("http://localhost/api/chat/sandbox");
  if (params.masterId !== undefined) url.searchParams.set("masterId", params.masterId);
  if (params.sessionId !== undefined) url.searchParams.set("sessionId", params.sessionId);
  return new NextRequest(url);
}

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/chat/sandbox", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function getSandbox(params: { masterId?: string; sessionId?: string } = {}) {
  return sandboxGET(getReq(params));
}

async function postSandbox(body: unknown) {
  return sandboxPOST(postReq(body));
}

function revOf(sessionId: string): number {
  return (
    db.select().from(chatSessions).where(eqId(chatSessions.id, sessionId)).get()!
      .varsRevision ?? 0
  );
}

function eqId<T extends Parameters<typeof eq>[0]>(column: T, value: string) {
  return eq(column as never, value as never);
}

function varRows(sessionId: string) {
  return db
    .select()
    .from(chatSessionVariables)
    .where(eqId(chatSessionVariables.sessionId, sessionId))
    .all()
    .sort((a, b) => a.fieldKey.localeCompare(b.fieldKey));
}

function permissionRows(masterId?: string) {
  const all = db.select().from(tavernScriptPermissions).all();
  return masterId ? all.filter((r) => r.masterId === masterId) : all;
}

async function enableScript(masterId: string, scriptId: string, enabled = true) {
  return postSandbox({ action: "setEnabled", masterId, scriptId, enabled });
}

async function applyPatches(body: Record<string, unknown>) {
  return postSandbox({ action: "applyPatches", ...body });
}

function sqliteOf(): Database.Database {
  return (db as unknown as { $client: Database.Database }).$client;
}

const BIG_SCRIPT = "// " + "长脚本内容".repeat(80) + "\nTavernSandbox.setVariable('hp', 100);";
const SMALL_SCRIPT = "TavernSandbox.setVariable('my_field', '值');";

describe("P2-2 schema / DDL", () => {
  it("tavern_script_permissions：列、联合主键、默认值、user+master 索引", () => {
    const client = sqliteOf();
    const cols = client.prepare("PRAGMA table_info(tavern_script_permissions)").all() as {
      name: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }[];
    expect(cols.map((c) => c.name)).toEqual([
      "user_id",
      "master_id",
      "script_id",
      "enabled",
      "updated_at",
    ]);
    expect(cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name)).toEqual([
      "user_id",
      "master_id",
      "script_id",
    ]);
    const byName = new Map(cols.map((c) => [c.name, c]));
    expect(byName.get("enabled")!.notnull).toBe(1);
    expect(byName.get("enabled")!.dflt_value).toBe("0");
    expect(byName.get("updated_at")!.notnull).toBe(1);
    expect(byName.get("user_id")!.notnull).toBe(1);
    expect(byName.get("master_id")!.notnull).toBe(1);
    expect(byName.get("script_id")!.notnull).toBe(1);

    const indexes = client.prepare("PRAGMA index_list(tavern_script_permissions)").all() as {
      name: string;
    }[];
    const names = indexes.map((i) => i.name);
    expect(names).toContain("idx_tavern_script_permissions_user_master");
    const info = client
      .prepare("PRAGMA index_info(idx_tavern_script_permissions_user_master)")
      .all() as { name: string }[];
    expect(info.map((i) => i.name)).toEqual(["user_id", "master_id"]);

    // DDL 可重复执行（IF NOT EXISTS 幂等），已有权限行不丢
    client
      .prepare(
        "INSERT INTO tavern_script_permissions (user_id, master_id, script_id, enabled, updated_at) VALUES (?,?,?,?,?)",
      )
      .run("u", "m", "s", 1, 1);
    expect(() => client.exec(DDL)).not.toThrow();
    expect(permissionRows()).toHaveLength(1);
    expect(
      client.prepare("PRAGMA table_info(tavern_script_permissions)").all(),
    ).toHaveLength(5);
  });

  it("默认 enabled=0；无权限行等价于关闭", () => {
    const masterId = makeMaster(rawCard("卡", [SMALL_SCRIPT]));
    const script = extractCardScripts(rawCard("卡", [SMALL_SCRIPT]))[0];
    sqliteOf()
      .prepare(
        "INSERT INTO tavern_script_permissions (user_id, master_id, script_id, updated_at) VALUES (?,?,?,?)",
      )
      .run(userId, masterId, script.id, 123);
    const row = permissionRows(masterId)[0];
    expect(row.enabled).toBe(0);
  });
});

describe("P2-2 GET /api/chat/sandbox：归属与清单", () => {
  it("缺 masterId 400；不存在 / 他人卡 404；其他人无权读取", async () => {
    const own = makeMaster(rawCard("我的卡", [SMALL_SCRIPT]));
    expect((await getSandbox()).status).toBe(400);
    expect((await getSandbox({ masterId: "no-such-master" })).status).toBe(404);

    expect((await getSandbox({ masterId: own })).status).toBe(200);
    mockCtx.current = { db, userId: "other-user" };
    const otherRead = await getSandbox({ masterId: own });
    expect(otherRead.status).toBe(404);
    expect((await otherRead.json()).error).toBeTruthy();
    expect((await enableScript(own, "whatever")).status).toBe(404);
    expect(permissionRows(own)).toHaveLength(0);
    mockCtx.current = { db, userId };
  });

  it("没有原始卡 / 非法 JSON 原始卡 / 无声明脚本 → 200 空列表不抛", async () => {
    const noRaw = makeMaster(undefined);
    const badRaw = makeMaster(undefined, { rawText: "{not-json" });
    const noScripts = makeMaster({ data: { name: "X", first_mes: "<script>alert(1)</script>" } });
    for (const masterId of [noRaw, badRaw, noScripts]) {
      const res = await getSandbox({ masterId });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.scripts).toEqual([]);
    }
  });

  it("返回 name/sourcePath/chars/hash/preview（截断 200）/content/enabled=false；不泄露 persona/card_raw", async () => {
    const raw = rawCard("清单卡", [BIG_SCRIPT, { name: "短脚本", content: SMALL_SCRIPT }], {
      TavernHelper_globalScripts: ["globalScript();"],
    });
    const masterId = makeMaster(raw, { name: "清单卡" });
    const res = await getSandbox({ masterId });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.masterId).toBe(masterId);
    expect(body.scripts).toHaveLength(3);
    expect(body.scripts.map((s: { name: string }) => s.name)).toEqual([
      "data.extensions.TavernHelper_characterScripts[0]",
      "短脚本",
      "data.extensions.TavernHelper_globalScripts[0]",
    ]);
    const big = body.scripts[0];
    expect(big.chars).toBe(BIG_SCRIPT.length);
    expect(big.preview).toBe(BIG_SCRIPT.slice(0, 200));
    expect(big.preview).toHaveLength(200);
    expect(big.content).toBe(BIG_SCRIPT);
    expect(big.hash).toMatch(/^[0-9a-f]{8}$/);
    expect(big.sourcePath).toBe("data.extensions.TavernHelper_characterScripts[0]");
    expect(big.enabled).toBe(false);
    const small = body.scripts[1];
    expect(small.preview).toBe(SMALL_SCRIPT);
    expect(small.content).toBe(SMALL_SCRIPT);
    expect(body.scripts[2].content).toBe("globalScript();");
    expect(body.scripts.every((s: { enabled: boolean }) => s.enabled === false)).toBe(true);
    expect(body).not.toHaveProperty("context");
    expect(body).not.toHaveProperty("revision");

    const serialized = JSON.stringify(body);
    for (const leak of ["personaJson", "relationship_stages", "cardRawJson", "card_raw_json", "ownerId", "isOfficial"]) {
      expect(serialized).not.toContain(leak);
    }
  });

  it("带 sessionId：返回 revision/fields/values/sources/context；最近消息只取本会话 chat user/master 并映射角色", async () => {
    const raw = rawCard("上下文卡", [SMALL_SCRIPT, "second();"]);
    const masterId = makeMaster(raw, { name: "上下文卡" });
    const sessionId = newSession(userId, masterId);
    const otherSession = newSession(userId, masterId, "另一段对话");
    for (let i = 0; i < 14; i += 1) {
      addMessage(userId, sessionId, i % 2 === 0 ? "user" : "master", "msg-" + i);
    }
    addMessage(userId, sessionId, "system", "system-hidden");
    addMessage(userId, sessionId, "user", "quest-hidden", "quest");
    addMessage(userId, otherSession, "user", "other-session-hidden");
    // 其他用户的同名会话也不能串进来
    const otherOwnerSession = newSession("other-user", masterId, "他人会话");
    addMessage("other-user", otherOwnerSession, "user", "other-user-hidden");

    const res = await getSandbox({ masterId, sessionId });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.masterName).toBe("上下文卡");
    expect(body.sessionId).toBe(sessionId);
    expect(body.revision).toBe(0);
    expect(Array.isArray(body.fields)).toBe(true);
    const fieldKeys = body.fields.map((f: { key: string }) => f.key);
    expect(fieldKeys).toContain("my_field");
    expect(fieldKeys).toContain("hp");
    expect(fieldKeys).toContain("char_loc");
    expect(body.values.my_field).toBe("");
    expect(body.sources.my_field).toBe("default");
    expect(body.context.revision).toBe(0);
    expect(body.context.charName).toBe("上下文卡");
    expect(body.context.messages.map((m: { content: string }) => m.content)).toEqual(
      Array.from({ length: 12 }, (_, i) => "msg-" + (i + 2)),
    );
    expect(body.context.messages[0].role).toBe("user"); // msg-2
    expect(body.context.messages[1].role).toBe("assistant"); // msg-3
    expect(body.messages).toEqual(body.context.messages);
    expect(JSON.stringify(body)).not.toContain("system-hidden");
    expect(JSON.stringify(body)).not.toContain("quest-hidden");
    expect(JSON.stringify(body)).not.toContain("other-session-hidden");
    expect(JSON.stringify(body)).not.toContain("other-user-hidden");
    expect(JSON.stringify(body)).not.toContain("relationship_stages");
    expect(JSON.stringify(body)).not.toContain("personaJson");
    expect(Object.keys(body.context.variables).sort()).toEqual([...fieldKeys].sort());
  });

  it("sessionId 归属/匹配校验：缺会话 404、他人会话 404、不属于该卡的会话 400", async () => {
    const m1 = makeMaster(rawCard("卡一", [SMALL_SCRIPT]));
    const m2 = makeMaster(rawCard("卡二", [SMALL_SCRIPT]));
    const s1 = newSession(userId, m1);
    const s2 = newSession(userId, m2);
    const otherUserSession = newSession("other-user", m1);
    expect((await getSandbox({ masterId: m1, sessionId: "no-such-session" })).status).toBe(404);
    expect((await getSandbox({ masterId: m1, sessionId: otherUserSession })).status).toBe(404);
    const mismatch = await getSandbox({ masterId: m1, sessionId: s2 });
    expect(mismatch.status).toBe(400);
    expect((await mismatch.json()).error).toBeTruthy();
    expect((await getSandbox({ masterId: m1, sessionId: s1 })).status).toBe(200);
  });

  it("官方卡（owner_id NULL）所有用户可读，但权限按用户隔离", async () => {
    const official = makeMaster(rawCard("官方脚本卡", [SMALL_SCRIPT]), { ownerId: null, isOfficial: 1 });
    const script = extractCardScripts(rawCard("官方脚本卡", [SMALL_SCRIPT]))[0];
    const aRead = await getSandbox({ masterId: official });
    expect(aRead.status).toBe(200);
    expect((await enableScript(official, script.id)).status).toBe(200);

    mockCtx.current = { db, userId: "user-b" };
    const bRead = await getSandbox({ masterId: official, sessionId: undefined });
    expect(bRead.status).toBe(200);
    const bBody = await bRead.json();
    expect(bBody.scripts[0].enabled).toBe(false);
    const bSession = newSession("user-b", official);
    const bApply = await applyPatches({
      masterId: official, sessionId: bSession, scriptId: script.id, expectedRevision: 0,
      patches: [{ key: "my_field", value: "B 未启用不能写" }],
    });
    expect(bApply.status).toBe(403);
    expect(varRows(bSession)).toHaveLength(0);
    expect(permissionRows(official)).toHaveLength(1);
    mockCtx.current = { db, userId };
  });
});

describe("P2-2 POST setEnabled：显式权限持久化", () => {
  it("参数/未知 action/坏 JSON 校验；未知 scriptId 400 且不落库", async () => {
    const masterId = makeMaster(rawCard("权限卡", [SMALL_SCRIPT]));
    expect((await postSandbox("{not json")).status).toBe(400);
    expect((await postSandbox([1, 2])).status).toBe(400);
    expect((await postSandbox({ action: "bogus", masterId })).status).toBe(400);
    expect((await postSandbox({ masterId })).status).toBe(400);
    expect((await enableScript("", "x")).status).toBe(400);
    expect((await enableScript(masterId, "")).status).toBe(400);
    expect((await postSandbox({ action: "setEnabled", masterId, scriptId: "x", enabled: "true" })).status).toBe(400);
    expect((await postSandbox({ action: "setEnabled", masterId, scriptId: "x", enabled: 1 })).status).toBe(400);
    const unknown = await enableScript(masterId, "scr_deadbeef");
    expect(unknown.status).toBe(400);
    expect(permissionRows(masterId)).toHaveLength(0);
    // 缺失 scriptId
    expect((await postSandbox({ action: "setEnabled", masterId, enabled: true })).status).toBe(400);
  });

  it("开启/关闭持久化到 tavern_script_permissions 并反映在 GET scripts 的 enabled", async () => {
    const masterId = makeMaster(rawCard("权限卡", [SMALL_SCRIPT, "second();"]));
    const scripts = extractCardScripts(rawCard("权限卡", [SMALL_SCRIPT, "second();"]));
    const id0 = scripts[0].id;
    const id1 = scripts[1].id;

    const on = await enableScript(masterId, id0, true);
    expect(on.status).toBe(200);
    const onBody = await on.json();
    expect(onBody.ok).toBe(true);
    expect(onBody.enabled).toBe(true);
    expect(onBody.scripts.map((s: { id: string; enabled: boolean }) => [s.id, s.enabled])).toEqual([
      [id0, true],
      [id1, false],
    ]);
    let rows = permissionRows(masterId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId, masterId, scriptId: id0, enabled: 1 });
    expect(typeof rows[0].updatedAt).toBe("number");

    const listed = await (await getSandbox({ masterId })).json();
    expect(listed.scripts[0].enabled).toBe(true);
    expect(listed.scripts[1].enabled).toBe(false);

    const off = await enableScript(masterId, id0, false);
    expect(off.status).toBe(200);
    expect((await off.json()).scripts[0].enabled).toBe(false);
    rows = permissionRows(masterId);
    expect(rows).toHaveLength(1);
    expect(rows[0].enabled).toBe(0);
    expect((await (await getSandbox({ masterId })).json()).scripts[0].enabled).toBe(false);

    // 再次开启走冲突更新，不产生重复行
    expect((await enableScript(masterId, id0, true)).status).toBe(200);
    expect(permissionRows(masterId)).toHaveLength(1);
    expect(permissionRows(masterId)[0].enabled).toBe(1);
    expect(permissionRows(masterId)[0].updatedAt).toBeGreaterThanOrEqual(rows[0].updatedAt);
  });

  it("权限按卡隔离：开 m1 的脚本不影响 m2 同位置脚本；他人卡不能授权", async () => {
    const raw1 = rawCard("卡甲", [SMALL_SCRIPT, "onlyInCardOne();"]);
    const raw2 = rawCard("卡乙", [SMALL_SCRIPT]);
    const m1 = makeMaster(raw1);
    const m2 = makeMaster(raw2);
    const s1 = extractCardScripts(raw1)[0];
    const s2 = extractCardScripts(raw2)[0];
    const onlyCardOne = extractCardScripts(raw1)[1].id;
    // script id 只由来源路径+名称+内容决定：同内容同位置的脚本在不同卡上 id 相同，权限按 master_id 隔离
    expect(s1.id).toBe(s2.id);
    expect((await enableScript(m1, s1.id, true)).status).toBe(200);
    const m2Scripts = (await (await getSandbox({ masterId: m2 })).json()).scripts;
    expect(m2Scripts[0].enabled).toBe(false);
    expect(permissionRows(m2)).toHaveLength(0);
    // onlyCardOne 只存在于卡甲 → 在卡乙上授权/校验均 400
    expect((await enableScript(m2, onlyCardOne, true)).status).toBe(400);
    expect(permissionRows(m2)).toHaveLength(0);

    mockCtx.current = { db, userId: "other-user" };
    expect((await enableScript(m1, s1.id, false)).status).toBe(404);
    expect(permissionRows(m1)[0].enabled).toBe(1);
    mockCtx.current = { db, userId };
  });
});

describe("P2-2 POST applyPatches：权限门与正常写入", () => {
  it("未启用 → 403 且无任何写入；启用后可写入注册的自定义与内置字段，source=script，revision+1，下一轮读取生效", async () => {
    const masterId = makeMaster(rawCard("流程卡", [SMALL_SCRIPT, "second();"]));
    const sessionId = newSession(userId, masterId);
    const scripts = extractCardScripts(rawCard("流程卡", [SMALL_SCRIPT, "second();"]));
    const scriptId = scripts[0].id;

    const blocked = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 0,
      patches: [{ key: "my_field", value: "未启用写入" }],
    });
    expect(blocked.status).toBe(403);
    expect((await blocked.json()).error).toBeTruthy();
    expect(varRows(sessionId)).toHaveLength(0);
    expect(revOf(sessionId)).toBe(0);

    expect((await enableScript(masterId, scriptId, true)).status).toBe(200);
    const ok = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 0,
      patches: [
        { key: "my_field", value: " 星夜 " },
        { key: "char_loc", value: "月下酒馆" },
      ],
    });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.ok).toBe(true);
    expect(body.revision).toBe(1);
    expect(body.values.my_field).toBe("星夜");
    expect(body.values.char_loc).toBe("月下酒馆");
    expect(body.sources.my_field).toBe("script");
    expect(body.sources.char_loc).toBe("script");
    expect(body.skipped).toEqual([]);
    expect(Array.isArray(body.fields)).toBe(true);
    expect(revOf(sessionId)).toBe(1);

    const rows = varRows(sessionId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [r.fieldKey, r.value, r.source])).toEqual([
      ["char_loc", "月下酒馆", "script"],
      ["my_field", "星夜", "script"],
    ]);
    expect(rows.every((r) => r.userId === userId && r.sessionId === sessionId)).toBe(true);

    // 下一轮 / 变量面板读取（getOrMigrateSessionVariables 与 GET 都看到新值）
    const state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.revision).toBe(1);
    expect(state.values.my_field).toBe("星夜");
    expect(state.sources.my_field).toBe("script");
    expect(state.values.char_loc).toBe("月下酒馆");
    const listed = await (await getSandbox({ masterId, sessionId })).json();
    expect(listed.revision).toBe(1);
    expect(listed.values.my_field).toBe("星夜");
    expect(listed.sources.char_loc).toBe("script");
    expect(listed.context.revision).toBe(1);
    expect(listed.context.variables.my_field).toBe("星夜");

    // 相同脚本值再次提交：no-op 不推进 revision
    const same = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 1,
      patches: [{ key: "my_field", value: "星夜" }],
    });
    expect(same.status).toBe(200);
    expect((await same.json()).revision).toBe(1);

    // 空 patches / 空 reset（本来就没有行）：合法 no-op
    const empty = await applyPatches({ masterId, sessionId, scriptId, expectedRevision: 1, patches: [] });
    expect(empty.status).toBe(200);
    expect((await empty.json()).revision).toBe(1);
    const noopReset = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 1,
      patches: [{ key: "hp", reset: true }],
    });
    expect(noopReset.status).toBe(200);
    const noopResetBody = await noopReset.json();
    expect(noopResetBody.revision).toBe(1);
    expect(noopResetBody.skipped).toEqual([]);
  });

  it("关掉开关后：applyPatches 立即 403 且无写入，历史值不变", async () => {
    const masterId = makeMaster(rawCard("开关卡", [SMALL_SCRIPT]));
    const sessionId = newSession(userId, masterId);
    const scriptId = extractCardScripts(rawCard("开关卡", [SMALL_SCRIPT]))[0].id;
    await enableScript(masterId, scriptId, true);
    const first = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 0,
      patches: [{ key: "my_field", value: "第一次" }],
    });
    expect(first.status).toBe(200);
    await enableScript(masterId, scriptId, false);

    const blocked = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 1,
      patches: [{ key: "my_field", value: "关闭后不应写入" }, { key: "hp", value: "999" }],
    });
    expect(blocked.status).toBe(403);
    const body = await blocked.json();
    expect(body.error).toBeTruthy();
    expect(revOf(sessionId)).toBe(1);
    expect(varRows(sessionId).map((r) => [r.fieldKey, r.value])).toEqual([["my_field", "第一次"]]);
    expect(getOrMigrateSessionVariables(db, userId, sessionId).values.my_field).toBe("第一次");
  });

  it("非法参数/未启用之外：脚本 id 不存在、其他 master 的脚本、会话不匹配、会话非本人", async () => {
    const m1 = makeMaster(rawCard("卡一", [SMALL_SCRIPT]));
    const m2 = makeMaster(rawCard("卡二", ["otherCode();"]));
    const s1 = newSession(userId, m1);
    const s2 = newSession(userId, m2);
    const script1 = extractCardScripts(rawCard("卡一", [SMALL_SCRIPT]))[0].id;
    await enableScript(m1, script1, true);

    expect((await applyPatches({ masterId: m1, sessionId: s1, scriptId: "scr_nope", expectedRevision: 0, patches: [] })).status).toBe(400);
    expect((await applyPatches({ masterId: m2, sessionId: s2, scriptId: script1, expectedRevision: 0, patches: [{ key: "my_field", value: "x" }] })).status).toBe(400);
    // 会话不属于该卡（m1 的 script 对 s2 的会话）
    const mismatch = await applyPatches({ masterId: m1, sessionId: s2, scriptId: script1, expectedRevision: 0, patches: [{ key: "my_field", value: "x" }] });
    expect(mismatch.status).toBe(403);
    expect(varRows(s2)).toHaveLength(0);
    expect(revOf(s2)).toBe(0);

    const otherUserSession = newSession("other-user", m1);
    expect((await applyPatches({ masterId: m1, sessionId: otherUserSession, scriptId: script1, expectedRevision: 0, patches: [{ key: "my_field", value: "x" }] })).status).toBe(404);
    expect(varRows(otherUserSession)).toHaveLength(0);

    for (const bad of [
      { masterId: m1, sessionId: s1, scriptId: script1, expectedRevision: 0 },
      { masterId: m1, sessionId: s1, scriptId: script1, expectedRevision: 0, patches: "not-array" },
      { masterId: m1, sessionId: s1, scriptId: script1, expectedRevision: "0", patches: [] },
      { masterId: m1, sessionId: s1, scriptId: script1, expectedRevision: -1, patches: [] },
      { masterId: m1, sessionId: s1, scriptId: script1, expectedRevision: 1.5, patches: [] },
      { masterId: m1, sessionId: s1, scriptId: "", expectedRevision: 0, patches: [] },
      { masterId: m1, sessionId: "", scriptId: script1, expectedRevision: 0, patches: [] },
      { masterId: "", sessionId: s1, scriptId: script1, expectedRevision: 0, patches: [] },
    ]) {
      expect((await applyPatches(bad)).status).toBe(400);
    }
    expect(varRows(s1)).toHaveLength(0);
    expect(revOf(s1)).toBe(0);
  });

  it("他人卡：A 不能借 B 的卡/脚本/权限写入；切到 B 后需自行启用才能写自己的会话", async () => {
    const rawB = rawCard("B 的卡", [SMALL_SCRIPT]);
    const masterB = makeMaster(rawB, { ownerId: "user-b" });
    const scriptB = extractCardScripts(rawB)[0].id;
    const sessionB = newSession("user-b", masterB);
    expect((await enableScript(masterB, scriptB, true)).status).toBe(404);
    expect((await applyPatches({ masterId: masterB, sessionId: sessionB, scriptId: scriptB, expectedRevision: 0, patches: [{ key: "my_field", value: "A 越权" }] })).status).toBe(404);
    expect(permissionRows(masterB)).toHaveLength(0);
    expect(varRows(sessionB)).toHaveLength(0);

    mockCtx.current = { db, userId: "user-b" };
    expect((await enableScript(masterB, scriptB, true)).status).toBe(200);
    const ok = await applyPatches({
      masterId: masterB, sessionId: sessionB, scriptId: scriptB, expectedRevision: 0,
      patches: [{ key: "my_field", value: "B 自己的值" }],
    });
    expect(ok.status).toBe(200);
    expect((await ok.json()).values.my_field).toBe("B 自己的值");
    expect(varRows(sessionB)[0].userId).toBe("user-b");
    mockCtx.current = { db, userId };
    expect(permissionRows(masterB)).toHaveLength(1);
    expect(permissionRows(masterB)[0].userId).toBe("user-b");
  });

  it("同卡两段会话隔离：写 s1 不影响 s2；revision 各自独立；冲突 409 返回最新 state 且不覆盖", async () => {
    const raw = rawCard("双会话卡", [SMALL_SCRIPT]);
    const masterId = makeMaster(raw);
    const scriptId = extractCardScripts(raw)[0].id;
    const s1 = newSession(userId, masterId, "会话一");
    const s2 = newSession(userId, masterId, "会话二");
    await enableScript(masterId, scriptId, true);

    const w1 = await applyPatches({
      masterId, sessionId: s1, scriptId, expectedRevision: 0,
      patches: [{ key: "my_field", value: "一号值" }, { key: "hp", value: "10" }],
    });
    expect(w1.status).toBe(200);
    expect(revOf(s1)).toBe(1);
    expect(revOf(s2)).toBe(0);
    expect(varRows(s2)).toHaveLength(0);
    expect(getOrMigrateSessionVariables(db, userId, s2).values.my_field).toBe("");

    // s1 上再写一次推进 revision 到 2
    const w2 = await applyPatches({
      masterId, sessionId: s1, scriptId, expectedRevision: 1,
      patches: [{ key: "my_field", value: "一号新值" }],
    });
    expect(w2.status).toBe(200);
    expect((await w2.json()).revision).toBe(2);

    // 用旧 revision=1 再写（模拟过期快照）→ 409，返回最新 revision/state，DB 不变
    const stale = await applyPatches({
      masterId, sessionId: s1, scriptId, expectedRevision: 1,
      patches: [{ key: "my_field", value: "过期覆盖" }, { key: "hp", value: "999" }],
    });
    expect(stale.status).toBe(409);
    const staleBody = await stale.json();
    expect(staleBody.code).toBe("conflict");
    expect(staleBody.error).toBe("变量已被更新，请刷新后重试");
    expect(staleBody.revision).toBe(2);
    expect(staleBody.state.values.my_field).toBe("一号新值");
    expect(staleBody.state.values.hp).toBe("10");
    expect(staleBody.state.sources.my_field).toBe("script");
    expect(revOf(s1)).toBe(2);
    expect(getOrMigrateSessionVariables(db, userId, s1).values.my_field).toBe("一号新值");
    expect(getOrMigrateSessionVariables(db, userId, s2).values.my_field).toBe("");

    // s2 revision 仍为 0 → 可写
    const w3 = await applyPatches({
      masterId, sessionId: s2, scriptId, expectedRevision: 0,
      patches: [{ key: "my_field", value: "二号值" }],
    });
    expect(w3.status).toBe(200);
    const w3Body = await w3.json();
    expect(w3Body.revision).toBe(1);
    expect(w3Body.values.my_field).toBe("二号值");
    expect(w3Body.values.hp).toBe(""); // 没被 s1 的 hp 污染
  });
});

describe("P2-2 applyPatches：校验与原子性", () => {
  async function setup(patchCount = 2) {
    const raw = rawCard("校验卡", [SMALL_SCRIPT]);
    const masterId = makeMaster(raw);
    const scriptId = extractCardScripts(raw)[0].id;
    const sessionId = newSession(userId, masterId);
    await enableScript(masterId, scriptId, true);
    void patchCount;
    return { masterId, scriptId, sessionId };
  }

  it("未知 key / 保留字 / 超长值 / 非字符串 / 缺 value / 重复 key / 超过 16 条：400 整笔拒绝无副作用", async () => {
    const raw = rawCard("校验卡", [SMALL_SCRIPT]);
    const sixteenFields = Array.from({ length: 17 }, (_, i) => "{{p" + i + "}}").join(" ");
    const masterId = makeMaster(raw, {
      name: "多字段卡",
      persona: { description: sixteenFields, first_mes: "你好" },
    });
    const scriptId = extractCardScripts(raw)[0].id;
    const sessionId = newSession(userId, masterId);
    await enableScript(masterId, scriptId, true);

    const badPatchesList: unknown[] = [
      [{ key: "apiKey", value: "x" }],
      [{ key: "p0", value: "ok" }, { key: "unknown_key", value: "x" }],
      [{ key: "char", value: "x" }],
      [{ key: "p0", value: "x".repeat(8001) }],
      [{ key: "p0", value: 123 }],
      [{ key: "p0", value: true }],
      [{ key: "p0" }],
      [{ key: "p0", value: "a" }, { key: "p0", value: "b" }],
      [{ key: "p0", value: "a", reset: true }],
      [{ key: "p0", reset: false }],
      [{ key: "__proto__", value: "x" }],
      [null],
      ["p0"],
      Array.from({ length: 17 }, (_, i) => ({ key: "p" + i, value: "v" + i })),
    ];
    for (const patches of badPatchesList) {
      const res = await applyPatches({ masterId, sessionId, scriptId, expectedRevision: 0, patches });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBeTruthy();
      expect(body.code).toBe("validation");
    }
    expect(varRows(sessionId)).toHaveLength(0);
    expect(revOf(sessionId)).toBe(0);

    // 16 条正好允许（16 个注册字段）
    const sixteen = Array.from({ length: 16 }, (_, i) => ({ key: "p" + i, value: "v" + i }));
    const ok = await applyPatches({ masterId, sessionId, scriptId, expectedRevision: 0, patches: sixteen });
    expect(ok.status).toBe(200);
    const okBody = await ok.json();
    expect(okBody.revision).toBe(1);
    expect(varRows(sessionId)).toHaveLength(16);
  });

  it("混合合法+非法 patch 整笔拒绝；revision 过期 409；无任何部分写入", async () => {
    const { masterId, scriptId, sessionId } = await setup();
    for (const patches of [
      [{ key: "my_field", value: "应当回滚" }, { key: "unknown_key", value: "x" }],
      [{ key: "my_field", value: "应当回滚" }, { key: "hp", value: "x".repeat(9000) }],
      [{ key: "my_field", value: "应当回滚" }, { key: "hp", value: 7 }],
    ]) {
      const res = await applyPatches({ masterId, sessionId, scriptId, expectedRevision: 0, patches });
      expect(res.status).toBe(400);
    }
    expect(varRows(sessionId)).toHaveLength(0);
    expect(revOf(sessionId)).toBe(0);

    // revision 冲突优先于 patch 校验？这里用合法 patch 验证 409
    const conflict = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 5,
      patches: [{ key: "my_field", value: "x" }],
    });
    expect(conflict.status).toBe(409);
    const conflictBody = await conflict.json();
    expect(conflictBody.code).toBe("conflict");
    expect(conflictBody.revision).toBe(0);
    expect(conflictBody.state).toEqual({ values: conflictBody.state.values, sources: conflictBody.state.sources });
    expect(varRows(sessionId)).toHaveLength(0);
    expect(revOf(sessionId)).toBe(0);
  });

  it("source=user 保护：脚本不能覆盖/重置手动值，skipped 报告，其余 patch 正常写入", async () => {
    const { masterId, scriptId, sessionId } = await setup();
    // 用户手动设置 my_field 与 char_loc（走既有用户变量接口）
    const manual1 = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "用户手写" }],
    });
    expect(manual1.ok).toBe(true);
    const manual2 = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 1,
      patches: [{ key: "char_loc", value: "用户地点" }],
    });
    expect(manual2.ok).toBe(true);
    expect(revOf(sessionId)).toBe(2);

    const res = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 2,
      patches: [
        { key: "my_field", value: "脚本想覆盖" },
        { key: "char_loc", value: "脚本想覆盖地点" },
        { key: "hp", value: "42" },
      ],
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.revision).toBe(3);
    expect(body.skipped).toEqual(["my_field", "char_loc"]);
    expect(body.values.my_field).toBe("用户手写");
    expect(body.values.char_loc).toBe("用户地点");
    expect(body.values.hp).toBe("42");
    expect(body.sources.my_field).toBe("user");
    expect(body.sources.char_loc).toBe("user");
    expect(body.sources.hp).toBe("script");
    let rows = varRows(sessionId);
    expect(rows.find((r) => r.fieldKey === "my_field")).toMatchObject({ value: "用户手写", source: "user" });
    expect(rows.find((r) => r.fieldKey === "char_loc")).toMatchObject({ value: "用户地点", source: "user" });
    expect(rows.find((r) => r.fieldKey === "hp")).toMatchObject({ value: "42", source: "script" });

    // 全部 skipped（含 reset:true 想删用户值）：200，revision 不变，DB 不变
    const allSkipped = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 3,
      patches: [
        { key: "my_field", value: "再次覆盖" },
        { key: "char_loc", reset: true },
      ],
    });
    expect(allSkipped.status).toBe(200);
    const skipBody = await allSkipped.json();
    expect(skipBody.revision).toBe(3);
    expect(skipBody.skipped).toEqual(["my_field", "char_loc"]);
    expect(skipBody.values.my_field).toBe("用户手写");
    expect(skipBody.values.char_loc).toBe("用户地点");
    expect(skipBody.sources.my_field).toBe("user");
    expect(skipBody.sources.char_loc).toBe("user");
    expect(revOf(sessionId)).toBe(3);
    rows = varRows(sessionId);
    expect(rows.find((r) => r.fieldKey === "char_loc")).toMatchObject({ value: "用户地点", source: "user" });

    // 非用户行（script）允许被 reset 删除并 +1 revision
    const resetHp = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 3,
      patches: [{ key: "hp", reset: true }],
    });
    expect(resetHp.status).toBe(200);
    const resetBody = await resetHp.json();
    expect(resetBody.revision).toBe(4);
    expect(resetBody.skipped).toEqual([]);
    expect(resetBody.sources.hp).toBe("default");
    expect(resetBody.values.hp).toBe("");
    expect(varRows(sessionId).some((r) => r.fieldKey === "hp")).toBe(false);
    expect(revOf(sessionId)).toBe(4);
  });

  it("snapshot/model 来源的行可被脚本覆盖（变为 script）；外部字段不落库、不泄漏", async () => {
    const { masterId, scriptId, sessionId } = await setup();
    db.insert(chatSessionVariables)
      .values({
        sessionId, userId, fieldKey: "char_loc", value: "旧快照地点", source: "snapshot", updatedAt: 1,
      })
      .run();
    const res = await applyPatches({
      masterId, sessionId, scriptId, expectedRevision: 0,
      patches: [
        { key: "char_loc", value: "脚本地点", source: "user", sourcePath: "forged" },
        { key: "hp", value: "12", id: "forged-id" },
      ],
      apiKey: "sk-secret-should-not-persist",
      code: "process.exit(1)",
      exec: "rm -rf /",
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const serialized = JSON.stringify(body);
    for (const secret of ["sk-secret-should-not-persist", "process.exit", "rm -rf", "forged-id", "forged"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(body.values.char_loc).toBe("脚本地点");
    expect(body.values.hp).toBe("12");
    expect(body.sources.char_loc).toBe("script");
    expect(body.sources.hp).toBe("script");
    const rows = varRows(sessionId);
    expect(rows.map((r) => [r.fieldKey, r.value, r.source])).toEqual([
      ["char_loc", "脚本地点", "script"],
      ["hp", "12", "script"],
    ]);
    const dbDump = JSON.stringify(rows);
    for (const secret of ["sk-secret", "process.exit", "rm -rf", "forged"]) {
      expect(dbDump).not.toContain(secret);
    }
    // 所有行 userId 都是当前用户，无跨用户写入
    expect(rows.every((r) => r.userId === userId)).toBe(true);
  });
});

describe("P2-2 applyScriptVariablePatch（服务层）", () => {
  it("input 校验 / 不属于用户 / 空 patches / 冲突 code 明确", () => {
    const raw = rawCard("服务层卡", [SMALL_SCRIPT]);
    const masterId = makeMaster(raw);
    const sessionId = newSession(userId, masterId);
    const bad = applyScriptVariablePatch(db, userId, sessionId, { expectedRevision: -2, patches: [] });
    expect(bad).toMatchObject({ ok: false, code: "validation" });
    expect(applyScriptVariablePatch(db, userId, sessionId, { expectedRevision: "0" as never, patches: [] })).toMatchObject({ ok: false, code: "validation" });
    expect(applyScriptVariablePatch(db, userId, "no-such-session", { expectedRevision: 0, patches: [] })).toMatchObject({ ok: false, code: "not_found" });
    expect(applyScriptVariablePatch(db, "other-user", sessionId, { expectedRevision: 0, patches: [] })).toMatchObject({ ok: false, code: "not_found" });
    // 缺 patches / 非数组
    expect(applyScriptVariablePatch(db, userId, sessionId, { expectedRevision: 0 })).toMatchObject({ ok: false, code: "validation" });
    expect(applyScriptVariablePatch(db, userId, sessionId, { expectedRevision: 0, patches: "x" })).toMatchObject({ ok: false, code: "validation" });

    const empty = applyScriptVariablePatch(db, userId, sessionId, { expectedRevision: 0, patches: [] });
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(empty.skipped).toEqual([]);
      expect(empty.state.revision).toBe(0);
    }

    const conflict = applyScriptVariablePatch(db, userId, sessionId, {
      expectedRevision: 9, patches: [{ key: "my_field", value: "x" }],
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok && conflict.code === "conflict") {
      expect(conflict.revision).toBe(0);
      expect(conflict.state.values.my_field).toBe("");
    } else {
      throw new Error("应当 conflict");
    }
    expect(varRows(sessionId)).toHaveLength(0);
    expect(revOf(sessionId)).toBe(0);
  });

  it("API 与 service 都不执行脚本源码：value 原样存储字符串，脚本仍 disabled 时 service 也不带权限概念", async () => {
    const raw = rawCard("数据卡", ["dangerousExec();"]);
    const masterId = makeMaster(raw);
    const scriptId = extractCardScripts(raw)[0].id;
    const sessionId = newSession(userId, masterId);
    // 直接调用 service（不经过权限 API）：只是数据写入，不触发任何 JS 执行
    const direct = applyScriptVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "process.exit(1)" }],
    });
    expect(direct.ok).toBe(true);
    expect(varRows(sessionId)[0].value).toBe("process.exit(1)");
    // API 仍以权限门拒绝（未启用）
    const blocked = await applyPatches({ masterId, sessionId, scriptId, expectedRevision: 1, patches: [{ key: "hp", value: "1" }] });
    expect(blocked.status).toBe(403);
    expect(permissionRows(masterId)).toHaveLength(0);
  });
});
