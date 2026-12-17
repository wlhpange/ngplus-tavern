import { NextRequest, NextResponse } from "next/server";
import { bootstrap } from "@/server/bootstrap";
import { getRpSettings } from "@/server/rp";
import {
  getLatestDarkSceneJob,
  listDarkSceneImagesWithUrls,
  startDarkSceneJob,
} from "@/server/image/darkScenes";

export const dynamic = "force-dynamic";

/**
 * 暗面场景图（独立于 /api/chat/image 的消息情景配图）。
 *
 *   GET  ?masterId=<id>   → { ok, images: [...url/prompt/createdAt], job }
 *   POST { masterId, sessionId } → 以当前会话最新一幕为严格依据，生成一张并存入该会长图库
 *
 * 每点一次生成就新增一条 master_dark_images 记录（同会长同刻不会覆盖）；
 * job 状态供前端轮询：queued/running → done/error。同会长已有在途任务时 POST 幂等返回它。
 */

export async function GET(req: NextRequest) {
  const masterId = req.nextUrl.searchParams.get("masterId")?.trim() ?? "";
  if (!masterId) return NextResponse.json({ error: "缺少 masterId" }, { status: 400 });
  const { db, userId } = bootstrap();
  return NextResponse.json({
    ok: true,
    images: listDarkSceneImagesWithUrls(db, userId, masterId),
    job: getLatestDarkSceneJob(masterId) ?? null,
  });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    masterId?: string;
    sessionId?: string;
  } | null;
  const masterId = typeof body?.masterId === "string" ? body.masterId.trim() : "";
  if (!masterId) return NextResponse.json({ error: "缺少 masterId" }, { status: 400 });
  const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
  const { db, userId } = bootstrap();

  if (!getRpSettings(db).enabled) {
    return NextResponse.json(
      { error: "暗面场景图需要先在「设置 → 内容/R18」开启 R18 内容。" },
      { status: 403 },
    );
  }
  try {
    const job = startDarkSceneJob(db, userId, masterId, sessionId || undefined);
    return NextResponse.json({ ok: true, job });
  } catch (e) {
    const message = e instanceof Error ? e.message : "暗面场景图暂时无法生成。";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
