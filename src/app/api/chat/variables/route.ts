import { NextRequest, NextResponse } from "next/server";
import { bootstrap } from "@/server/bootstrap";
import { getSession } from "@/server/chatSessions";
import {
  applyUserVariablePatch,
  getOrMigrateSessionVariables,
} from "@/server/tavern/variableService";
import type { VariableFieldDef } from "@/lib/tavern/variables";

export const dynamic = "force-dynamic";

/** P2-1 显式会话变量 API：GET bootstrap / POST 用户 patch（revision 乐观并发）。 */

interface ApiField extends VariableFieldDef {
  builtin: boolean;
}

function presentFields(fields: readonly VariableFieldDef[]): ApiField[] {
  return fields.map((f) => ({
    key: f.key,
    label: f.label,
    kind: f.kind,
    fallback: f.fallback,
    source: f.source,
    builtin: f.source === "builtin",
  }));
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

interface VariableScopeSession {
  masterId: string;
  isGroup: boolean;
  participants: { masterId: string }[];
}

/**
 * P2-5 变量 scope 解析：
 * - 群聊：speakerId 必须是 participants；未传默认 host（session.masterId）scope；
 * - 单聊：scope 恒为 ""；若传 speakerId 必须是 host（session.masterId）。
 */
function resolveScope(
  session: VariableScopeSession,
  speakerInput: string,
): { ok: true; scopeMasterId: string; speakerId: string } | { ok: false; error: string } {
  if (session.isGroup) {
    const speaker = speakerInput || session.masterId;
    if (!session.participants.some((p) => p.masterId === speaker)) {
      return { ok: false, error: "未知发言人" };
    }
    return { ok: true, scopeMasterId: speaker, speakerId: speaker };
  }
  if (speakerInput && speakerInput !== session.masterId) {
    return { ok: false, error: "未知发言人" };
  }
  return { ok: true, scopeMasterId: "", speakerId: session.masterId };
}

export async function GET(req: NextRequest) {
  const { db, userId } = bootstrap();
  const rawSessionId = req.nextUrl.searchParams.get("sessionId");
  const sessionId = typeof rawSessionId === "string" ? rawSessionId.trim() : "";
  if (!sessionId) return bad("缺少 sessionId");

  // 归属校验：只能读自己的会话（含归档会话）。
  const session = getSession(db, userId, sessionId);
  if (!session) return bad("会话不存在或不属于当前用户", 404);

  const rawSpeaker = (req.nextUrl.searchParams.get("speakerId") ?? "").trim();
  const scope = resolveScope(session, rawSpeaker);
  if (!scope.ok) return bad(scope.error);

  try {
    const state = session.isGroup
      ? getOrMigrateSessionVariables(db, userId, sessionId, {
          scopeMasterId: scope.scopeMasterId,
          masterId: scope.scopeMasterId,
        })
      : getOrMigrateSessionVariables(db, userId, sessionId);
    return NextResponse.json({
      ok: true,
      sessionId,
      revision: state.revision,
      fields: presentFields(state.fields),
      values: state.values,
      sources: state.sources,
      speakerId: scope.speakerId,
      scopeMasterId: scope.scopeMasterId,
    });
  } catch (e) {
    console.error("[chat/variables] GET 失败：", e instanceof Error ? e.message : e);
    return bad("读取会话变量失败", 500);
  }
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

  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  if (!sessionId) return bad("缺少 sessionId");
  const expectedRevision = body.expectedRevision;
  if (
    typeof expectedRevision !== "number" ||
    !Number.isInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    return bad("expectedRevision 必须是非负整数");
  }
  if (body.action !== undefined && body.action !== "resetAll") {
    return bad("action 只能是 resetAll");
  }
  if (body.action === "resetAll" && body.patches !== undefined) {
    return bad("resetAll 不能同时提交 patches");
  }
  if (body.patches !== undefined && !Array.isArray(body.patches)) {
    return bad("patches 必须是数组");
  }

  // 归属校验（404 与校验失败 400 分开）。
  const session = getSession(db, userId, sessionId);
  if (!session) return bad("会话不存在或不属于当前用户", 404);

  const rawSpeaker = typeof body.speakerId === "string" ? body.speakerId.trim() : "";
  const scope = resolveScope(session, rawSpeaker);
  if (!scope.ok) return bad(scope.error);

  const result = applyUserVariablePatch(db, userId, sessionId, {
    expectedRevision,
    ...(session.isGroup ? { scopeMasterId: scope.scopeMasterId } : {}),
    ...(body.action === "resetAll" ? { action: "resetAll" as const } : {}),
    ...(body.patches !== undefined ? { patches: body.patches } : {}),
  });

  if (result.ok) {
    return NextResponse.json({
      ok: true,
      sessionId,
      revision: result.state.revision,
      fields: presentFields(result.state.fields),
      values: result.state.values,
      sources: result.state.sources,
      speakerId: scope.speakerId,
      scopeMasterId: scope.scopeMasterId,
    });
  }
  if (result.code === "conflict") {
    return NextResponse.json(
      {
        error: result.error || "变量已被更新，请刷新后重试",
        code: "conflict",
        revision: result.revision,
        state: {
          values: result.state.values,
          sources: result.state.sources,
        },
      },
      { status: 409 },
    );
  }
  if (result.code === "not_found") return bad(result.error, 404);
  if (result.code === "invalid") return bad(result.error, 400);
  return bad("变量更新失败", 500);
}
