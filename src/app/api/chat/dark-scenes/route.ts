import { NextRequest, NextResponse } from "next/server";
import { bootstrap } from "@/server/bootstrap";
import { getRpSettings } from "@/server/rp";
import { getImageConfig } from "@/server/image/config";
import {
  darkSceneReferencePaths,
  deleteDarkSceneImages,
  getLatestDarkSceneJob,
  listDarkSceneImagesWithUrls,
  prepareDarkSceneSource,
  startDarkSceneJob,
} from "@/server/image/darkScenes";
import { buildDarkRequestDraft, parseImageRequestEdits } from "@/server/image/request";

export const dynamic = "force-dynamic";

/**
 * 暗面场景图（独立于 /api/chat/image 的消息情景配图）。
 *
 *   GET  ?masterId=<id>   → { ok, images: [...url/prompt/createdAt], job }
 *   DELETE { masterId, ids } → 从该会长图库删除指定张（记录 + 文件）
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

export async function DELETE(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { masterId?: string; ids?: unknown } | null;
  const masterId = typeof body?.masterId === "string" ? body.masterId.trim() : "";
  if (!masterId) return NextResponse.json({ error: "缺少 masterId" }, { status: 400 });
  const ids = Array.isArray(body?.ids)
    ? body.ids.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim())
    : [];
  if (ids.length === 0) return NextResponse.json({ error: "没有选择要删除的暗面时刻图片。" }, { status: 400 });
  if (new Set(ids).size > 1000) return NextResponse.json({ error: "一次最多删除 1000 张。" }, { status: 400 });
  const { db, userId } = bootstrap();
  const { deletedIds, deletedFiles } = deleteDarkSceneImages(db, userId, masterId, ids);
  return NextResponse.json({
    ok: true,
    deletedIds,
    deletedFiles,
    images: listDarkSceneImagesWithUrls(db, userId, masterId),
    job: getLatestDarkSceneJob(masterId) ?? null,
  });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    masterId?: string;
    sessionId?: string;
    action?: string;
    request?: unknown;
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

  // API 模式：先准备可编辑草稿（提取严格场景 + 明面参考），不发送生图请求。
  if (body?.action === "preview") {
    const cfg = getImageConfig(db);
    if (cfg.backend === "mflux") {
      return NextResponse.json({ error: "当前是本地生图后端，直接生成即可。" }, { status: 400 });
    }
    try {
      const draft = await buildDarkRequestDraft(db, userId, masterId, sessionId || undefined);
      return NextResponse.json({ ok: true, draft });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : "没能准备暗面生图请求。" }, { status: 400 });
    }
  }

  // API 模式：用户编辑并在弹层再次点击「生成」后才启动任务。
  if (body?.action === "confirm") {
    const cfg = getImageConfig(db);
    let source;
    try {
      source = prepareDarkSceneSource(db, userId, masterId, sessionId || undefined);
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : "当前场景无法生成暗面。" }, { status: 400 });
    }
    const rawReq = body.request && typeof body.request === "object" ? (body.request as Record<string, unknown>) : null;
    if (rawReq && typeof rawReq.sourceMessageId === "string" && rawReq.sourceMessageId && rawReq.sourceMessageId !== source.sourceMessageId) {
      return NextResponse.json(
        { error: "对话已经更新了——请重新打开请求确认框，按最新这一幕来写。" },
        { status: 409 },
      );
    }
    const refs = darkSceneReferencePaths(source.master);
    const parsed = parseImageRequestEdits(body.request, {
      allowVeniceEdit: true,
      hasReference: refs.length > 0,
      rpEnabled: true,
      defaultWidth: cfg.width,
      defaultHeight: cfg.height,
    });
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const v = parsed.value;
    if (v.backend === "venice" && !cfg.veniceApiKey.trim()) {
      return NextResponse.json({ error: "还没填 Venice API Key。到「设置 → 配图与暗面」填写。" }, { status: 400 });
    }
    if (v.backend === "api" && (!cfg.apiBaseUrl.trim() || !v.model)) {
      return NextResponse.json({ error: "自定义 API 还没填接口地址或模型名。" }, { status: 400 });
    }
    const job = startDarkSceneJob(db, userId, masterId, sessionId || undefined, undefined, {
      finalPrompt: v.prompt,
      backend: v.backend,
      model: v.model,
      width: v.width,
      height: v.height,
      aspectRatio: v.aspectRatio,
      negativePrompt: v.negativePrompt,
      safeMode: v.safeMode,
    });
    return NextResponse.json({ ok: true, job });
  }
  try {
    const job = startDarkSceneJob(db, userId, masterId, sessionId || undefined);
    return NextResponse.json({ ok: true, job });
  } catch (e) {
    const message = e instanceof Error ? e.message : "暗面场景图暂时无法生成。";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
