import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { bootstrap } from "@/server/bootstrap";
import { getSession } from "@/server/chatSessions";
import type { Db } from "@/server/db";
import { chatLog } from "@/server/db/schema";
import {
  applyScriptVariablePatch,
  getOrMigrateSessionVariables,
} from "@/server/tavern/variableService";
import {
  listMasterScripts,
  setMasterScriptEnabled,
  type MasterScript,
} from "@/server/tavern/scriptService";
import { buildSandboxInput } from "@/lib/tavern/scriptSandbox";
import type { VariableFieldDef } from "@/lib/tavern/variables";

export const dynamic = "force-dynamic";

/**
 * P2-2 卡脚本 API：
 * - GET  /api/chat/sandbox?masterId=&sessionId=
 *     返回当前用户可见卡的受支持脚本清单（含 preview 与完整 content 供本机隔离运行器使用）、
 *     每脚本显式权限 enabled（默认 false）；带 sessionId 时附带该会话变量状态与最近消息快照
 *     （context 已经过 buildSandboxInput 收窄，不含密钥/用户 id/路径/其他会话）。
 * - POST /api/chat/sandbox  action:
 *     "setEnabled"   {masterId, scriptId, enabled} 持久化显式开关
 *     "applyPatches" {masterId, sessionId, scriptId, expectedRevision, patches}
 *     仅当脚本显式 enabled 且会话归属/角色卡匹配时，经 variableService 再次校验并原子写入。
 * 服务端绝不执行脚本，也不接受任意 code/exec 字段。
 */

const PREVIEW_CHARS = 200;

interface PresentedScript {
  id: string;
  name: string;
  sourcePath: string;
  chars: number;
  hash: string;
  preview: string;
  /** 仅返回给卡主（已通过归属校验）；供浏览器隔离运行器在用户显式开启后执行。 */
  content: string;
  enabled: boolean;
}

function presentScript(script: MasterScript): PresentedScript {
  return {
    id: script.id,
    name: script.name,
    sourcePath: script.sourcePath,
    chars: script.chars,
    hash: script.hash,
    preview: script.content.slice(0, PREVIEW_CHARS),
    content: script.content,
    enabled: script.enabled,
  };
}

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

function bad(error: string, status = 400): NextResponse {
  return NextResponse.json({ error }, { status });
}

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function GET(req: NextRequest) {
  const { db, userId } = bootstrap();
  const masterId = trimmedString(req.nextUrl.searchParams.get("masterId"));
  const sessionId = trimmedString(req.nextUrl.searchParams.get("sessionId"));
  if (!masterId) return bad("缺少 masterId");

  try {
    // 归属校验：只能读取自己的卡或官方卡；他人卡按不存在处理。
    const listed = listMasterScripts(db, userId, masterId);
    if (!listed.ok) {
      return bad(listed.error, listed.code === "not_found" ? 404 : 500);
    }
    const scripts = listed.scripts.map(presentScript);
    if (!sessionId) {
      return NextResponse.json({ ok: true, masterId, scripts });
    }

    const session = getSession(db, userId, sessionId);
    if (!session) return bad("会话不存在或不属于当前用户", 404);
    if (session.masterId !== masterId) return bad("会话不属于该角色卡", 400);

    const state = getOrMigrateSessionVariables(db, userId, sessionId);
    const recent = db
      .select({ role: chatLog.role, content: chatLog.content })
      .from(chatLog)
      .where(
        and(
          eq(chatLog.userId, userId),
          eq(chatLog.sessionId, sessionId),
          eq(chatLog.mode, "chat"),
          inArray(chatLog.role, ["user", "master"]),
        ),
      )
      // 同毫秒的 user→master 必须按插入次序（与聊天提示词的 loadHistory 排序一致）
      .orderBy(desc(chatLog.createdAt), desc(sql.raw("chat_log.rowid")))
      .limit(12)
      .all()
      .reverse();
    const messages = recent.map((row) => ({
      role: row.role === "user" ? ("user" as const) : ("assistant" as const),
      content: row.content,
    }));
    const fields = presentFields(state.fields);
    const snapshot = buildSandboxInput({
      charName: listed.masterName,
      messages,
      variables: state.values,
      fields,
    });

    return NextResponse.json({
      ok: true,
      masterId,
      masterName: listed.masterName,
      scripts,
      sessionId,
      revision: state.revision,
      fields,
      values: state.values,
      sources: state.sources,
      messages: snapshot.messages,
      context: { ...snapshot, revision: state.revision },
    });
  } catch (e) {
    console.error("[chat/sandbox] GET 失败：", e instanceof Error ? e.message : e);
    return bad("读取角色卡脚本失败", 500);
  }
}

interface SetEnabledBody extends Record<string, unknown> {
  masterId?: unknown;
  scriptId?: unknown;
  enabled?: unknown;
}

function handleSetEnabled(
  db: Db,
  userId: string,
  body: SetEnabledBody,
): NextResponse {
  const masterId = trimmedString(body.masterId);
  const scriptId = trimmedString(body.scriptId);
  const enabled = body.enabled;
  if (!masterId) return bad("缺少 masterId");
  if (!scriptId) return bad("缺少 scriptId");
  if (typeof enabled !== "boolean") return bad("enabled 必须是布尔值");

  const result = setMasterScriptEnabled(db, userId, masterId, scriptId, enabled);
  if (!result.ok) {
    if (result.code === "not_found") return bad(result.error, 404);
    if (result.code === "invalid") return bad(result.error, 400);
    return bad(result.error, 500);
  }
  const scripts = result.scripts.map(presentScript);
  return NextResponse.json({ ok: true, masterId, scriptId, enabled, scripts });
}

function handleApplyPatches(
  db: Db,
  userId: string,
  body: Record<string, unknown>,
): NextResponse {
  const masterId = trimmedString(body.masterId);
  const scriptId = trimmedString(body.scriptId);
  const sessionId = trimmedString(body.sessionId);
  const expectedRevision = body.expectedRevision;
  const patches = body.patches;
  if (!masterId) return bad("缺少 masterId");
  if (!sessionId) return bad("缺少 sessionId");
  if (!scriptId) return bad("缺少 scriptId");
  if (
    typeof expectedRevision !== "number" ||
    !Number.isInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    return bad("expectedRevision 必须是非负整数");
  }
  if (!Array.isArray(patches)) return bad("patches 必须是数组");

  // 归属 + 权限校验全部先于任何写入。
  const listed = listMasterScripts(db, userId, masterId);
  if (!listed.ok) {
    return bad(listed.error, listed.code === "not_found" ? 404 : 500);
  }
  const script = listed.scripts.find((s) => s.id === scriptId);
  if (!script) return bad("脚本不存在或不受支持", 400);
  if (!script.enabled) return bad("脚本未启用，不能写入变量", 403);

  const session = getSession(db, userId, sessionId);
  if (!session) return bad("会话不存在或不属于当前用户", 404);
  if (session.masterId !== masterId) return bad("会话不属于该角色卡", 403);

  const result = applyScriptVariablePatch(db, userId, sessionId, {
    expectedRevision,
    patches,
  });
  if (result.ok) {
    return NextResponse.json({
      ok: true,
      sessionId,
      revision: result.state.revision,
      fields: presentFields(result.state.fields),
      values: result.state.values,
      sources: result.state.sources,
      skipped: result.skipped,
    });
  }
  if (result.code === "conflict") {
    return NextResponse.json(
      {
        error: result.error,
        code: "conflict",
        revision: result.revision,
        state: { values: result.state.values, sources: result.state.sources },
      },
      { status: 409 },
    );
  }
  if (result.code === "validation") {
    return NextResponse.json(
      { error: result.error, code: "validation" },
      { status: 400 },
    );
  }
  if (result.code === "not_found") return bad(result.error, 404);
  return bad("变量更新失败", 500);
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
  const action = body.action;
  if (action === "setEnabled") {
    return handleSetEnabled(db, userId, body as SetEnabledBody);
  }
  if (action === "applyPatches") {
    return handleApplyPatches(db, userId, body);
  }
  return bad("未知的 action");
}
