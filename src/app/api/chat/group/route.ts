import { NextRequest, NextResponse } from "next/server";
import { bootstrap } from "@/server/bootstrap";
import { deleteSession, getSession } from "@/server/chatSessions";
import { getChatMasterId } from "@/server/masters";
import {
  createGroupSession,
  updateGroupParticipants,
} from "@/server/tavern/groupChat";

export const dynamic = "force-dynamic";

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** P2-5 群聊管理：GET 查询 / POST create | updateParticipants | delete */
export async function GET(req: NextRequest) {
  const { db, userId } = bootstrap();
  const sessionId = (req.nextUrl.searchParams.get("sessionId") ?? "").trim();
  if (!sessionId) return bad("缺少 sessionId");
  const session = getSession(db, userId, sessionId);
  if (!session) return bad("会话不存在或不属于当前用户", 404);
  return NextResponse.json({
    ok: true,
    sessionId: session.id,
    title: session.title,
    masterId: session.masterId,
    isGroup: session.isGroup,
    participants: session.participants,
  });
}

export async function POST(req: NextRequest) {
  const { db, userId } = bootstrap();

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return bad("请求体必须是 JSON 对象");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return bad("请求体必须是 JSON 对象");
  }
  const body = raw as Record<string, unknown>;
  const action = typeof body.action === "string" ? body.action : "";
  if (!action) return bad("缺少 action");

  switch (action) {
    case "create": {
      const hostMasterId =
        typeof body.hostMasterId === "string" ? body.hostMasterId.trim() : "";
      if (!hostMasterId) return bad("缺少 hostMasterId");
      // 发起者必须是当前聊天会长（不修改 saves.chat_master_id，只校验）。
      const current = getChatMasterId(db, userId);
      if (!current) return bad("还没有会长，先去选一位");
      if (hostMasterId !== current) return bad("请先切换到该会长再发起群聊");
      if (!stringArray(body.participantIds)) {
        return bad("participantIds 必须是字符串数组");
      }
      const title = typeof body.title === "string" ? body.title : undefined;
      const result = createGroupSession(
        db,
        userId,
        hostMasterId,
        body.participantIds,
        title,
      );
      if (!result.ok) return bad(result.error, result.status ?? 400);
      return NextResponse.json({
        ok: true,
        sessionId: result.sessionId,
        participants: result.participants,
      });
    }
    case "updateParticipants": {
      const sessionId =
        typeof body.sessionId === "string" ? body.sessionId.trim() : "";
      if (!sessionId) return bad("缺少 sessionId");
      const session = getSession(db, userId, sessionId);
      if (!session) return bad("会话不存在或不属于当前用户", 404);
      if (!session.isGroup) return bad("该会话不是群聊");
      if (!stringArray(body.participantIds)) {
        return bad("participantIds 必须是字符串数组");
      }
      const result = updateGroupParticipants(db, userId, sessionId, body.participantIds);
      if (!result.ok) return bad(result.error, result.status ?? 400);
      return NextResponse.json({
        ok: true,
        sessionId,
        participants: result.participants,
      });
    }
    case "delete": {
      const sessionId =
        typeof body.sessionId === "string" ? body.sessionId.trim() : "";
      if (!sessionId) return bad("缺少 sessionId");
      const session = getSession(db, userId, sessionId);
      if (!session) return bad("会话不存在或不属于当前用户", 404);
      if (!session.isGroup) return bad("只能删除群聊会话");
      deleteSession(db, userId, sessionId);
      return NextResponse.json({ ok: true, sessionId });
    }
    default:
      return bad("未知 action：" + action);
  }
}
