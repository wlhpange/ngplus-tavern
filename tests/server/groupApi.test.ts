import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db";
import {
  wrapLanguageModel,
  simulateStreamingMiddleware,
  type LanguageModel,
} from "ai";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import {
  chatLog,
  chatSessionVariables,
  masters,
  saves,
} from "../../src/server/db/schema";
import { createTestDb, ScriptedModel, text } from "../llm/helpers";
import { createCustomMaster, setChatMaster } from "../../src/server/masters";
import { createSession, getSession } from "../../src/server/chatSessions";
import { createGroupSession } from "../../src/server/tavern/groupChat";

const mockCtx = vi.hoisted(() => ({
  current: null as unknown as { db: Db; userId: string },
}));
vi.mock("@/server/bootstrap", () => ({ bootstrap: () => mockCtx.current }));

const mockModel = vi.hoisted(() => ({ current: null as unknown as LanguageModel }));
vi.mock("@/server/modelConfig", () => ({
  modelFromDb: (...args: unknown[]) => {
    if (args[1] === "judge") throw new Error("judge model disabled in test");
    return mockModel.current;
  },
}));

import {
  GET as groupGET,
  POST as groupPOST,
} from "../../src/app/api/chat/group/route";
import { POST as chatPOST } from "../../src/app/api/chat/route";
import {
  GET as variablesGET,
  POST as variablesPOST,
} from "../../src/app/api/chat/variables/route";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
  mockCtx.current = { db, userId };
  mockModel.current = null as unknown as LanguageModel;
});

let seq = 0;
function makeChar(
  name: string,
  opts: { description?: string; first_mes?: string } = {},
): string {
  seq += 1;
  return createCustomMaster(db, userId, {
    name,
    brief: "群聊 API 测试用角色设定",
    persona: {
      description: opts.description ?? "DESC_" + name + " {{my_field}}",
      first_mes: opts.first_mes ?? "FIRST_" + name + "_" + seq,
    } as never,
  }).id;
}

function asChatMaster(host: string): void {
  expect(setChatMaster(db, userId, host)).toBe(true);
}

function groupReq(sessionId?: string): NextRequest {
  const url = new URL("http://localhost/api/chat/group");
  if (sessionId !== undefined) url.searchParams.set("sessionId", sessionId);
  return new NextRequest(url);
}

function jsonPost(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function varGet(sessionId: string, speakerId?: string): NextRequest {
  const url = new URL("http://localhost/api/chat/variables");
  url.searchParams.set("sessionId", sessionId);
  if (speakerId !== undefined) url.searchParams.set("speakerId", speakerId);
  return new NextRequest(url);
}

function streamingModel(scripted: ScriptedModel): LanguageModel {
  return wrapLanguageModel({
    model: scripted.model as unknown as LanguageModelV4,
    middleware: simulateStreamingMiddleware(),
  }) as unknown as LanguageModel;
}

function parseSse(body: string): Record<string, unknown>[] {
  return body
    .split("\n\n")
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.startsWith("data:"))
    .map((chunk) => JSON.parse(chunk.slice(5).trim()) as Record<string, unknown>);
}

describe("P2-5 /api/chat/group · GET 与 create", () => {
  it("GET：群聊返回 isGroup/participants/title/masterId；单聊 isGroup=false；缺参 400、越权 404", async () => {
    const host = makeChar("接口甲");
    const b = makeChar("接口乙");
    asChatMaster(host);
    const created = createGroupSession(db, userId, host, [b], "接口群");
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;

    const ok = await groupGET(groupReq(sid));
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body).toMatchObject({
      ok: true,
      sessionId: sid,
      title: "接口群",
      masterId: host,
      isGroup: true,
    });
    expect(body.participants.map((p: { masterId: string }) => p.masterId)).toEqual([host, b]);
    expect(body.participants[0].isHost).toBe(true);

    const single = createSession(db, userId, host, "单聊查询");
    const sres = await groupGET(groupReq(single));
    expect(sres.status).toBe(200);
    const sbody = await sres.json();
    expect(sbody.isGroup).toBe(false);
    expect(sbody.participants).toEqual([]);

    expect((await groupGET(groupReq())).status).toBe(400);
    mockCtx.current = { db, userId: "another-user" };
    expect((await groupGET(groupReq(sid))).status).toBe(404);
    mockCtx.current = { db, userId };
  });

  it("create：host 必须等于当前 chat master；2..4 校验；不修改 saves.chat_master_id", async () => {
    const host = makeChar("创建甲");
    const b = makeChar("创建乙");
    const c = makeChar("创建丙");
    const d = makeChar("创建丁");
    const e = makeChar("创建戊");
    asChatMaster(host);

    const before = db.select().from(saves).where(eq(saves.userId, userId)).get()!;
    const ok = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "create",
        hostMasterId: host,
        participantIds: [b],
        title: "API 群",
      }),
    );
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.ok).toBe(true);
    expect(typeof body.sessionId).toBe("string");
    expect(body.participants.map((p: { masterId: string }) => p.masterId)).toEqual([host, b]);
    const after = db.select().from(saves).where(eq(saves.userId, userId)).get()!;
    expect(after.chatMasterId).toBe(before.chatMasterId);
    expect(after.chatMasterId).toBe(host);
    expect(body.participants[0].position).toBe(0);

    // hostMasterId 不是当前 chat master → 400（提示先切换）
    const wrongHost = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "create",
        hostMasterId: b,
        participantIds: [host],
      }),
    );
    expect(wrongHost.status).toBe(400);
    expect((await wrongHost.json()).error).toBeTruthy();

    const tooFew = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "create",
        hostMasterId: host,
        participantIds: [host],
      }),
    );
    expect(tooFew.status).toBe(400);

    const tooMany = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "create",
        hostMasterId: host,
        participantIds: [b, c, d, e],
      }),
    );
    expect(tooMany.status).toBe(400);

    const unknown = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "create",
        hostMasterId: host,
        participantIds: [b, "no-such-master"],
      }),
    );
    expect(unknown.status).toBe(400);

    // participantIds 非数组 / 缺 hostMasterId / 未知 action → 400
    for (const bodyBad of [
      { action: "create", hostMasterId: host, participantIds: "nope" },
      { action: "create", participantIds: [b] },
      { action: "bogus" },
    ]) {
      const res = await groupPOST(
        jsonPost("http://localhost/api/chat/group", bodyBad as Record<string, unknown>),
      );
      expect(res.status).toBe(400);
    }

    // 归档 master → 400
    db.update(masters).set({ archivedAt: Date.now() }).where(eq(masters.id, b)).run();
    const archived = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "create",
        hostMasterId: host,
        participantIds: [c],
      }),
    );
    expect(archived.status).toBe(200); // c 仍有效（b 归档不参与该请求）
    const archivedBad = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "create",
        hostMasterId: host,
        participantIds: [b],
      }),
    );
    expect(archivedBad.status).toBe(400);
  });
});


describe("P2-5 /api/chat/group · updateParticipants 与 delete", () => {
  it("updateParticipants：越权 404、非法 400 无改动、合法增删返回新 participants", async () => {
    const host = makeChar("更新甲");
    const b = makeChar("更新乙");
    const c = makeChar("更新丙");
    asChatMaster(host);
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;

    const before = getSession(db, userId, sid)!.participants;
    mockCtx.current = { db, userId: "another-user" };
    const denied = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "updateParticipants",
        sessionId: sid,
        participantIds: [host, b, c],
      }),
    );
    expect(denied.status).toBe(404);
    mockCtx.current = { db, userId };
    expect(getSession(db, userId, sid)!.participants).toEqual(before);

    const invalidBodies = [
      { action: "updateParticipants", sessionId: sid, participantIds: [host] }, // <2
      { action: "updateParticipants", sessionId: sid, participantIds: [b, c] }, // 缺 host
      { action: "updateParticipants", sessionId: sid, participantIds: [host, b, c, "x", "y"] }, // >4
      { action: "updateParticipants", sessionId: sid, participantIds: [host, b, "ghost"] }, // 未知
      { action: "updateParticipants", sessionId: sid, participantIds: "nope" },
    ];
    for (const badBody of invalidBodies) {
      const res = await groupPOST(
        jsonPost("http://localhost/api/chat/group", badBody as Record<string, unknown>),
      );
      expect(res.status).toBe(400);
      expect(getSession(db, userId, sid)!.participants.map((p) => p.masterId)).toEqual([
        host,
        b,
      ]);
    }

    const added = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "updateParticipants",
        sessionId: sid,
        participantIds: [host, b, c],
      }),
    );
    expect(added.status).toBe(200);
    const addedBody = await added.json();
    expect(addedBody.participants.map((p: { masterId: string }) => p.masterId)).toEqual([
      host,
      b,
      c,
    ]);

    const removed = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "updateParticipants",
        sessionId: sid,
        participantIds: [host, c],
      }),
    );
    expect(removed.status).toBe(200);
    const removedBody = await removed.json();
    expect(removedBody.participants.map((p: { masterId: string }) => p.masterId)).toEqual([
      host,
      c,
    ]);

    // 单聊不是群 → 400
    const single = createSession(db, userId, host, "单聊更新");
    const singleUpdate = await groupPOST(
      jsonPost("http://localhost/api/chat/group", {
        action: "updateParticipants",
        sessionId: single,
        participantIds: [host, b],
      }),
    );
    expect(singleUpdate.status).toBe(400);
  });

  it("delete：越权 404；单聊 400；群聊删除后参与者/会话都没了", async () => {
    const host = makeChar("删除甲");
    const b = makeChar("删除乙");
    asChatMaster(host);
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;
    const single = createSession(db, userId, host, "单聊删除");

    const singleDelete = await groupPOST(
      jsonPost("http://localhost/api/chat/group", { action: "delete", sessionId: single }),
    );
    expect(singleDelete.status).toBe(400);

    mockCtx.current = { db, userId: "another-user" };
    const denied = await groupPOST(
      jsonPost("http://localhost/api/chat/group", { action: "delete", sessionId: sid }),
    );
    expect(denied.status).toBe(404);
    mockCtx.current = { db, userId };

    const ok = await groupPOST(
      jsonPost("http://localhost/api/chat/group", { action: "delete", sessionId: sid }),
    );
    expect(ok.status).toBe(200);
    expect(getSession(db, userId, sid)).toBeNull();
    expect(
      db
        .select()
        .from(chatLog)
        .where(eq(chatLog.sessionId, sid))
        .all(),
    ).toEqual([]);

    const again = await groupPOST(
      jsonPost("http://localhost/api/chat/group", { action: "delete", sessionId: sid }),
    );
    expect(again.status).toBe(404);
  });
});

describe("P2-5 /api/chat · speakerId 校验与 done 字段", () => {
  it("未知 speakerId 在调用模型前 400 且不落消息；显式/自动发言人 done 返回 speakerId/speakerName", async () => {
    const host = makeChar("聊天接口甲");
    const b = makeChar("聊天接口乙");
    asChatMaster(host);
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;

    const beforeCount = db.select().from(chatLog).where(eq(chatLog.sessionId, sid)).all().length;
    const badModel = new ScriptedModel([text("不应使用")]);
    mockModel.current = badModel.model;
    const badRes = await chatPOST(
      jsonPost("http://localhost/api/chat", {
        message: "你好",
        mode: "chat",
        sessionId: sid,
        speakerId: "ghost",
      }),
    );
    expect(badRes.status).toBe(400);
    expect((await badRes.json()).error).toBe("未知发言人");
    expect(badModel.calls).toHaveLength(0);
    expect(db.select().from(chatLog).where(eq(chatLog.sessionId, sid)).all().length).toBe(
      beforeCount,
    );

    // 显式 speakerId = B → SSE done 带 B
    const bModel = new ScriptedModel([text("乙的 API 回复")]);
    mockModel.current = streamingModel(bModel);
    const bRes = await chatPOST(
      jsonPost("http://localhost/api/chat", {
        message: "请乙说",
        mode: "chat",
        sessionId: sid,
        speakerId: b,
      }),
    );
    expect(bRes.status).toBe(200);
    expect(bRes.headers.get("content-type")).toContain("text/event-stream");
    const bEvents = parseSse(await bRes.text());
    const bDone = bEvents.find((e) => e.type === "done")!;
    expect(bDone).toBeTruthy();
    expect(bDone.speakerId).toBe(b);
    expect(bDone.speakerName).toBe("聊天接口乙");
    expect(bDone.reply).toBe("乙的 API 回复");
    expect(typeof bDone.userMessageId).toBe("string");
    expect(typeof bDone.masterMessageId).toBe("string");
    const bRow = db
      .select()
      .from(chatLog)
      .where(eq(chatLog.id, bDone.masterMessageId as string))
      .get()!;
    expect(bRow.masterId).toBe(b);

    // 自动轮转：上一条 master 是 B → host
    const hostModel = new ScriptedModel([text("甲的 API 回复")]);
    mockModel.current = streamingModel(hostModel);
    const autoRes = await chatPOST(
      jsonPost("http://localhost/api/chat", {
        message: "自动下一位",
        mode: "chat",
        sessionId: sid,
      }),
    );
    expect(autoRes.status).toBe(200);
    const autoEvents = parseSse(await autoRes.text());
    const autoDone = autoEvents.find((e) => e.type === "done")!;
    expect(autoDone.speakerId).toBe(host);
    expect(autoDone.speakerName).toBe("聊天接口甲");

    // 单聊：speakerId 若传必须是会话所属 master（host），否则 400
    const single = createSession(db, userId, host, "单聊接口");
    const singleBad = await chatPOST(
      jsonPost("http://localhost/api/chat", {
        message: "单聊",
        mode: "chat",
        sessionId: single,
        speakerId: b,
      }),
    );
    expect(singleBad.status).toBe(400);
    expect((await singleBad.json()).error).toBe("未知发言人");

    const singleModel = new ScriptedModel([text("单聊回复")]);
    mockModel.current = streamingModel(singleModel);
    const singleRes = await chatPOST(
      jsonPost("http://localhost/api/chat", {
        message: "单聊",
        mode: "chat",
        sessionId: single,
        speakerId: host,
      }),
    );
    expect(singleRes.status).toBe(200);
    const singleDone = parseSse(await singleRes.text()).find((e) => e.type === "done")!;
    expect(singleDone.speakerId).toBe(host);
    expect(singleDone.speakerName).toBe("聊天接口甲");
  });
});

describe("P2-5 /api/chat/variables · speaker scope", () => {
  it("群聊：GET 默认 host scope；speakerId 切 B 的独立 scope；未知 400；POST 按 scope 写", async () => {
    const host = makeChar("变量接口甲", { description: "HOST {{my_field}}" });
    const b = makeChar("变量接口乙", { description: "B {{my_field}}" });
    asChatMaster(host);
    const created = createGroupSession(db, userId, host, [b]);
    if (!created.ok) throw new Error("unreachable");
    const sid = created.sessionId;

    const defaultGet = await variablesGET(varGet(sid));
    expect(defaultGet.status).toBe(200);
    const defaultBody = await defaultGet.json();
    expect(defaultBody.ok).toBe(true);
    expect(defaultBody.scopeMasterId).toBe(host);
    expect(defaultBody.speakerId).toBe(host);
    expect(defaultBody.revision).toBe(0);

    const bGet = await variablesGET(varGet(sid, b));
    expect(bGet.status).toBe(200);
    const bBody = await bGet.json();
    expect(bBody.scopeMasterId).toBe(b);
    expect(bBody.speakerId).toBe(b);
    expect(bBody.values.my_field).toBe("");

    const unknown = await variablesGET(varGet(sid, "ghost"));
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error).toBe("未知发言人");

    const hostPatch = await variablesPOST(
      jsonPost("http://localhost/api/chat/variables", {
        sessionId: sid,
        expectedRevision: 0,
        speakerId: host,
        patches: [{ key: "my_field", value: "HOST_ONLY" }],
      }),
    );
    expect(hostPatch.status).toBe(200);
    const hostPatchBody = await hostPatch.json();
    expect(hostPatchBody.scopeMasterId).toBe(host);
    expect(hostPatchBody.values.my_field).toBe("HOST_ONLY");

    const bAfter = await (await variablesGET(varGet(sid, b))).json();
    expect(bAfter.values.my_field).toBe("");
    expect(bAfter.revision).toBe(1);

    const bPatch = await variablesPOST(
      jsonPost("http://localhost/api/chat/variables", {
        sessionId: sid,
        expectedRevision: 1,
        speakerId: b,
        patches: [{ key: "my_field", value: "B_ONLY" }],
      }),
    );
    expect(bPatch.status).toBe(200);
    expect((await bPatch.json()).values.my_field).toBe("B_ONLY");

    const hostAfter = await (await variablesGET(varGet(sid, host))).json();
    expect(hostAfter.values.my_field).toBe("HOST_ONLY");
    const defaultAfter = await (await variablesGET(varGet(sid))).json();
    expect(defaultAfter.scopeMasterId).toBe(host);
    expect(defaultAfter.values.my_field).toBe("HOST_ONLY");

    // 行确实按 scope 分开
    const rows = db
      .select()
      .from(chatSessionVariables)
      .where(eq(chatSessionVariables.sessionId, sid))
      .all()
      .filter((r) => r.fieldKey === "my_field");
    expect(rows.map((r) => r.scopeMasterId).sort()).toEqual([host, b].sort());
  });

  it("单聊：scope 仍为 ''，旧请求完全不变；speakerId 若传必须是 host", async () => {
    const host = makeChar("变量单聊甲", { description: "SINGLE {{my_field}}" });
    const b = makeChar("变量单聊乙", { description: "B {{my_field}}" });
    asChatMaster(host);
    const single = createSession(db, userId, host, "变量单聊");

    const get = await variablesGET(varGet(single));
    expect(get.status).toBe(200);
    const getBody = await get.json();
    expect(getBody.scopeMasterId).toBe("");
    expect(getBody.ok).toBe(true);
    expect(getBody.revision).toBe(0);

    const getHost = await variablesGET(varGet(single, host));
    expect(getHost.status).toBe(200);
    expect((await getHost.json()).scopeMasterId).toBe("");

    const getBad = await variablesGET(varGet(single, b));
    expect(getBad.status).toBe(400);

    const post = await variablesPOST(
      jsonPost("http://localhost/api/chat/variables", {
        sessionId: single,
        expectedRevision: 0,
        patches: [{ key: "my_field", value: "SINGLE_VALUE" }],
      }),
    );
    expect(post.status).toBe(200);
    expect((await post.json()).values.my_field).toBe("SINGLE_VALUE");

    const rows = db
      .select()
      .from(chatSessionVariables)
      .where(eq(chatSessionVariables.sessionId, single))
      .all();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.scopeMasterId === "")).toBe(true);
    expect(rows.find((r) => r.fieldKey === "my_field")!.value).toBe("SINGLE_VALUE");
  });
});
