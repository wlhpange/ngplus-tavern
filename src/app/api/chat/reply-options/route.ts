import { NextRequest, NextResponse } from "next/server";
import { bootstrap } from "@/server/bootstrap";
import { getSession } from "@/server/chatSessions";
import { generateReplyOptions } from "@/server/llm/replyOptions";

export const dynamic = "force-dynamic";

/**
 * 酒馆回复选项：为当前会话最新一条会长消息生成 A–H 回复选项（或读取 30 分钟缓存）。
 *   POST { sessionId, force?: boolean } → { ok, forMessageId, options: [{ style, text }] }
 * 最新一条不是会长回复时返回 400；点击某条选项由前端走 /api/chat 正常发送。
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { sessionId?: unknown; force?: unknown } | null;
  const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
  if (!sessionId) return NextResponse.json({ error: "缺少 sessionId" }, { status: 400 });
  const { db, userId } = bootstrap();
  const session = getSession(db, userId, sessionId);
  if (!session) return NextResponse.json({ error: "找不到这段对话。" }, { status: 404 });

  try {
    const result = await generateReplyOptions(db, userId, sessionId, { force: body?.force === true });
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error("[/api/chat/reply-options]", e);
    const message = e instanceof Error && e.message ? e.message : "回复选项没写成，换一批试试。";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
