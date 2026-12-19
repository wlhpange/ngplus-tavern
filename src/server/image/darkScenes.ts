import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateText } from "ai";
import type { Db } from "../db";
import { chatLog, chatSessions, masterDarkImages, masters } from "../db/schema";
import { deleteAsset, resolveAsset, saveAsset } from "../assets";
import { modelFromDb } from "../modelConfig";
import { getImageConfig, type ImageConfig } from "./config";
import { buildScenePrompt, generateImage } from "./mflux";
import { buildSceneContext, enqueueImageWork } from "./jobs";

/**
 * 暗面场景图（独立于消息级「为这一幕配图」）。
 *
 * 与情景配图的差别：
 *  - 不是挂在某条消息上，而是「当前这一幕」+ 会长的暗面——每点一次，多一张，存进该会长的暗面图库；
 *  - 提示词严格依据当前会话最新一轮会长回复来写（R18 场景也如实写，不审查）；
 *  - 以「明面肖像」master.avatar 作为参考图（mflux edit 的 --image-paths），让角色长相保持一致；
 *  - 图片存 data/dark-scenes/，记录进 master_dark_images（跨会话按会长聚合，永不覆盖）。
 */

export const MAX_DARK_SCENE_CHARS = 140;
/** 英文模式（API 预览框）：给 WAI/Lustify/Qwen Edit 用的场景描述上限 */
export const MAX_DARK_SCENE_CHARS_EN = 420;

type DarkSceneCall = (prompt: string, signal: AbortSignal) => Promise<string>;

type DarkMaster = typeof masters.$inferSelect;

export interface DarkSceneSource {
  master: DarkMaster;
  sessionId: string;
  sourceMessageId: string;
  sourceContent: string;
  /** 最近几轮对话摘录（帮助 LLM 理解此刻语境） */
  recent: string;
}

function tidy(s: string): string {
  return s.trim().replace(/^["“”'‘’\s]+|["“”'‘’\s]+$/g, "");
}

function capScene(s: string, language: "zh" | "en" = "zh"): string {
  const t = s.trim();
  const max = language === "en" ? MAX_DARK_SCENE_CHARS_EN : MAX_DARK_SCENE_CHARS;
  return t.length <= max ? t : t.slice(0, max).trim();
}

/**
 * 暗面场景图提炼提示词（纯函数，便于测试）。
 * 强调：严格对应当前这一轮，不脑补、不审查；R18 内容照实写。
 */
export function buildDarkSceneExtractionPrompt(
  content: string,
  opts: { context?: string; recent?: string; masterName?: string; adult?: boolean; language?: "zh" | "en" } = {},
): string {
  const adult = opts.adult !== false;
  const lines = [
    "你是成人向角色插画的分镜导演／摄影指导。根据**当前这一幕**角色扮演对话，写一帧用于生成『暗面场景图』的画面描述。",
    "只画此刻正在发生的那一帧：不要写下一幕、不要续写剧情、不要改换地点/人物/关系，也不要漏掉当前回复里最关键的动作和状态。",
    "下面是在场角色与设定参考资料：",
  ];
  if (opts.masterName) {
    lines.push(`- 角色：${opts.masterName}（长相、发型、发色、体型以『明面肖像』参考图为标准；不要换人）。`);
  }
  const ctx = opts.context?.trim();
  if (ctx) lines.push(ctx.slice(0, 1200));
  const recent = opts.recent?.trim();
  if (recent) lines.push("最近对话（仅供理解此刻的语境，不要复述台词）：", recent.slice(0, 1600));
  lines.push(
    "请在心里按主次取舍，最终只输出一帧的视觉描述：",
    "① 镜头：景别（特写/近景/中景/全身/过肩）与视角；",
    "② 人物：姿势、身体朝向、手/腿/腰的位置、与对方或环境的相对位置、正在做的具体动作；",
    "③ 表情：眼神方向、嘴角、脸红、呼吸、汗水；",
    "④ 衣着与暴露状态：穿着什么、是否凌乱/半褪/湿透/敞开、哪些部位可见；",
    "⑤ 环境与道具：地点、家具、床单、散落物等；",
    "⑥ 光线与氛围：光源方向、明暗、色调、时间。",
    "必须严格依据当前这一幕里已经写到的内容：角色、动作、姿势、衣物状态、场所、光线都要和正文一致；正文里没有的元素不要凭空添加。",
    "不要在画面描述里另写发色、发型、瞳色、体型等固定外貌——这些一律以明面肖像参考图为准；除非当前剧情明确改变了它们（例如淋湿、染发、换装、伤痕），才描述变化后的状态。",
    "只输出画面描述本身：不要台词、不要旁白、不要心理活动、不要数值/状态/系统提示、不要解释、不要引号、不要分点。用具体名词和动词。",
    opts.language === "en"
      ? "**Write the final output in English** (natural English or booru-style tags); keep it under 420 characters (~70 words), 只写一帧。"
      : `**整段不超过 ${MAX_DARK_SCENE_CHARS} 个字**（中文字符计），只写一帧。`,
  );
  if (adult) {
    lines.push(
      "R18 已开启：如果当前这一幕包含亲密、裸露、情色或性行为，就按原文的尺度与细节如实写出来（身体部位、接触、姿态、表情与反应），不要审查、不要淡化、不要用含蓄词替代，也不要把画面『安全化』。",
    );
  }
  lines.push("", "当前这一幕（最新一轮会长回复）：", content);
  return lines.join("\n");
}

function llmDarkSceneCall(db: Db): DarkSceneCall {
  return async (prompt, signal) => {
    const { text } = await generateText({
      model: modelFromDb(db),
      system: "你是成人向角色插画的分镜导演；只输出一帧画面描述，严格依据当前场景，不审查 R18 内容。",
      prompt,
      maxOutputTokens: 220,
      abortSignal: signal,
    });
    return text;
  };
}

/** 明面肖像参考的固定身份句（mflux edit 在参考图之外再用文字强化同一角色）。 */
export const DARK_IDENTITY_SUFFIX =
  "same character as the reference image, same face, same hairstyle, same hair color, same eye color";

/** 暗面场景的最终生图 prompt：风格 + 严格场景 + 参考图身份约束。 */
export function buildDarkScenePrompt(style: string, scene: string): string {
  const base = buildScenePrompt(style, scene);
  return `${base}, ${DARK_IDENTITY_SUFFIX}`.slice(0, 1500);
}

/**
 * LLM 把当前场景改写成严格的一帧描述；任何失败都回退为压缩后的原文（同样截到 140 字）。
 * @param call 可注入（测试用）
 */
export async function extractDarkScene(
  db: Db,
  content: string,
  opts: {
    context?: string;
    recent?: string;
    masterName?: string;
    adult?: boolean;
    language?: "zh" | "en";
    signal?: AbortSignal;
    call?: DarkSceneCall;
  } = {},
): Promise<string> {
  const raw = content.replace(/\s+/g, " " ).trim();
  if (!raw) return "";
  const signals = [AbortSignal.timeout(30_000)];
  if (opts.signal) signals.push(opts.signal);
  const combined = AbortSignal.any(signals);
  try {
    const run = opts.call ?? llmDarkSceneCall(db);
    const prompt = buildDarkSceneExtractionPrompt(raw, opts);
    const out = tidy(await run(prompt, combined));
    return out ? capScene(out, opts.language ?? "zh") : capScene(raw, opts.language ?? "zh");
  } catch {
    return capScene(raw, opts.language ?? "zh");
  }
}

/** 某会长的全部暗面场景图（跨会话，按时间倒序）。 */
export function listDarkSceneImages(db: Db, userId: string, masterId: string) {
  return db
    .select()
    .from(masterDarkImages)
    .where(and(eq(masterDarkImages.userId, userId), eq(masterDarkImages.masterId, masterId)))
    .orderBy(desc(masterDarkImages.createdAt), desc(masterDarkImages.id))
    .all();
}

export function listDarkSceneImagesWithUrls(db: Db, userId: string, masterId: string) {
  return listDarkSceneImages(db, userId, masterId).map((row) => ({
    id: row.id,
    masterId: row.masterId,
    sessionId: row.sessionId,
    sourceMessageId: row.sourceMessageId,
    filename: row.filename,
    prompt: row.prompt,
    createdAt: row.createdAt,
    url: `/api/assets/dark/${encodeURIComponent(row.filename)}`,
  }));
}

/**
 * 从该会长的暗面时刻图库删除指定图片：删 master_dark_images 记录并删 data/dark-scenes 文件。
 * 只会删属于 userId + masterId 的 id（越权 id 自动忽略），返回实际删掉的数量/id。
 */
export function deleteDarkSceneImages(
  db: Db,
  userId: string,
  masterId: string,
  ids: string[],
): { deletedIds: string[]; deletedFiles: number } {
  const unique = Array.from(new Set(ids.map((v) => String(v ?? "").trim()).filter(Boolean)));
  if (unique.length === 0) return { deletedIds: [], deletedFiles: 0 };
  const rows = db
    .select()
    .from(masterDarkImages)
    .where(
      and(
        eq(masterDarkImages.userId, userId),
        eq(masterDarkImages.masterId, masterId),
        inArray(masterDarkImages.id, unique),
      ),
    )
    .all();
  if (rows.length === 0) return { deletedIds: [], deletedFiles: 0 };
  const deletedIds = rows.map((r) => r.id);
  db.delete(masterDarkImages)
    .where(and(eq(masterDarkImages.userId, userId), inArray(masterDarkImages.id, deletedIds)))
    .run();
  let deletedFiles = 0;
  for (const row of rows) {
    if (!row.filename) continue;
    deleteAsset("dark", row.filename);
    deletedFiles += 1;
  }
  return { deletedIds, deletedFiles };
}

/** 删除某会长全部暗面时刻图片（删卡时选择「一并删除」用）；返回删除数量。 */
export function deleteAllDarkSceneImagesForMaster(db: Db, userId: string, masterId: string): number {
  const rows = listDarkSceneImages(db, userId, masterId);
  if (rows.length === 0) return 0;
  db.delete(masterDarkImages)
    .where(and(eq(masterDarkImages.userId, userId), eq(masterDarkImages.masterId, masterId)))
    .run();
  for (const row of rows) deleteAsset("dark", row.filename);
  return rows.length;
}

/** 参考图：以明面肖像（master.avatar）为标准；若没设明面才退而用暗面。 */
export function darkSceneReferencePaths(master: Pick<DarkMaster, "avatar" | "avatarAlt">): string[] {
  const normal = master.avatar ? resolveAsset("avatar", master.avatar) : null;
  if (normal) return [normal];
  const alt = master.avatarAlt ? resolveAsset("avatar", master.avatarAlt) : null;
  return alt ? [alt] : [];
}

/** 校验并准备「当前这一幕」。失败抛出可读中文 Error（API 转 400）。 */
export function prepareDarkSceneSource(
  db: Db,
  userId: string,
  masterId: string,
  sessionId?: string | null,
): DarkSceneSource {
  const master = db.select().from(masters).where(eq(masters.id, masterId)).get();
  if (!master || master.archivedAt != null) throw new Error("找不到这位会长。");

  let session;
  if (sessionId) {
    session = db
      .select()
      .from(chatSessions)
      .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
      .get();
    if (!session) throw new Error("找不到当前这段对话。");
    if (session.masterId !== masterId) throw new Error("当前这段对话不属于这位会长。");
  } else {
    session = db
      .select()
      .from(chatSessions)
      .where(
        and(
          eq(chatSessions.userId, userId),
          eq(chatSessions.masterId, masterId),
          isNull(chatSessions.archivedAt),
        ),
      )
      .orderBy(desc(chatSessions.updatedAt))
      .limit(1)
      .get();
    if (!session) throw new Error("这段对话还没有聊起来，先和会长说几句话再生成暗面。");
  }

  const latest = db
    .select()
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.sessionId, session.id),
        eq(chatLog.mode, "chat"),
      ),
    )
    .orderBy(desc(chatLog.createdAt), desc(sql<number>`chat_log.rowid`))
    .limit(1)
    .get();
  if (!latest) throw new Error("这段对话还没有聊起来，先和会长说几句话再生成暗面。");
  if (latest.role !== "master") {
    throw new Error("等会长回复这一轮之后再生成暗面——要严格以当前场景来写。");
  }

  const recentRows = db
    .select({ role: chatLog.role, content: chatLog.content })
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.sessionId, session.id),
        eq(chatLog.mode, "chat"),
      ),
    )
    .orderBy(desc(chatLog.createdAt), desc(sql<number>`chat_log.rowid`))
    .limit(8)
    .all()
    .reverse();
  const recent = recentRows
    .filter((r) => r.role === "user" || r.role === "master")
    .map((r) => (r.role === "master" ? `会长：` : `你：`) + r.content.replace(/\s+/g, " ").trim().slice(0, 420))
    .join("\n");

  return {
    master,
    sessionId: session.id,
    sourceMessageId: latest.id,
    sourceContent: latest.content,
    recent,
  };
}

export type DarkSceneJobStatus = "queued" | "running" | "done" | "error";

export interface DarkSceneJob {
  id: string;
  masterId: string;
  sessionId: string;
  sourceMessageId: string;
  status: DarkSceneJobStatus;
  startedAt: number;
  finishedAt?: number;
  error?: string;
  imageId?: string;
}

const darkJobs = new Map<string, DarkSceneJob>();
/** 每个会长当前排队/运行中的任务 id（同会长幂等） */
const activeByMaster = new Map<string, string>();
/** 每个会长最近一次任务 id（含完成/失败，供页面刷新后轮询/显示错误） */
const latestByMaster = new Map<string, string>();

export function getLatestDarkSceneJob(masterId: string): DarkSceneJob | undefined {
  const id = latestByMaster.get(masterId);
  if (!id) return undefined;
  const job = darkJobs.get(id);
  return job ? { ...job } : undefined;
}

export function isDarkSceneGenerating(masterId: string): boolean {
  const id = activeByMaster.get(masterId);
  if (!id) return false;
  const j = darkJobs.get(id);
  return Boolean(j && (j.status === "queued" || j.status === "running"));
}

/** 测试隔离用 */
export function __resetDarkSceneJobs(): void {
  darkJobs.clear();
  activeByMaster.clear();
  latestByMaster.clear();
}

export type DarkSceneWork = (source: DarkSceneSource, db: Db, userId: string, signal: AbortSignal) => Promise<void>;

/** 请求预览框「确认生成」传入的本次覆盖项。 */
export interface DarkSceneJobOptions {
  finalPrompt?: string;
  backend?: ImageConfig["backend"];
  model?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  negativePrompt?: string;
  safeMode?: boolean;
}

/**
 * 启动一次暗面场景图生成：立即返回任务，实际工作排进共享串行链。
 * 同会长已有 queued/running 任务时返回同一个任务（幂等，不会重复烧 GPU）。
 */
export function startDarkSceneJob(
  db: Db,
  userId: string,
  masterId: string,
  sessionId?: string | null,
  work?: DarkSceneWork,
  options?: DarkSceneJobOptions,
): DarkSceneJob {
  const activeId = activeByMaster.get(masterId);
  if (activeId) {
    const active = darkJobs.get(activeId);
    if (active && (active.status === "queued" || active.status === "running")) {
      return { ...active };
    }
  }
  const source = prepareDarkSceneSource(db, userId, masterId, sessionId);
  const actualWork: DarkSceneWork =
    work ?? ((src, d, uid, signal) => runDarkSceneWork(src, d, uid, signal, options));
  const job: DarkSceneJob = {
    id: "dark_" + randomUUID(),
    masterId,
    sessionId: source.sessionId,
    sourceMessageId: source.sourceMessageId,
    status: "queued",
    startedAt: Date.now(),
  };
  darkJobs.set(job.id, job);
  latestByMaster.set(masterId, job.id);
  activeByMaster.set(masterId, job.id);

  void enqueueImageWork(async () => {
    if (job.status !== "queued") return;
    job.status = "running";
    job.startedAt = Date.now();
    const controller = new AbortController();
    try {
      await actualWork(source, db, userId, controller.signal);
      job.status = "done";
      job.finishedAt = Date.now();
    } catch (e) {
      job.status = "error";
      job.finishedAt = Date.now();
      job.error = e instanceof Error ? e.message : "暗面场景图生成失败";
    } finally {
      if (activeByMaster.get(masterId) === job.id) activeByMaster.delete(masterId);
    }
  });
  return { ...job };
}

/** 真实工作：提炼严格场景 → 明面肖像参考 → mflux → 存 dark 资产 → 落库。 */
async function runDarkSceneWork(
  source: DarkSceneSource,
  db: Db,
  userId: string,
  signal: AbortSignal,
  options?: DarkSceneJobOptions,
): Promise<void> {
  const before = db.select({ archivedAt: masters.archivedAt }).from(masters).where(eq(masters.id, source.master.id)).get();
  if (!before || before.archivedAt != null) throw new Error("这位会长已归档，暗面时刻已取消。");
  const cfg = getImageConfig(db);
  const referencePaths = darkSceneReferencePaths(source.master);
  let fullPrompt: string;
  let recordPrompt: string;
  if (options?.finalPrompt?.trim()) {
    // 请求预览框中用户确认过的完整 prompt：原样发送，不再二次提炼。
    fullPrompt = options.finalPrompt.trim();
    recordPrompt = fullPrompt;
  } else {
    const context = buildSceneContext(db, userId, {
      masterId: source.master.id,
      content: source.sourceContent,
    });
    const scene = await extractDarkScene(db, source.sourceContent, {
      context,
      recent: source.recent,
      masterName: source.master.name,
      adult: true,
      signal,
    });
    if (!scene) throw new Error("当前场景提炼为空，稍后再试。");
    fullPrompt = referencePaths.length > 0
      ? buildDarkScenePrompt(cfg.style, scene)
      : buildScenePrompt(cfg.style, scene);
    recordPrompt = scene;
  }
  const bytes = await generateImage(cfg, {
    prompt: fullPrompt,
    referencePaths,
    adult: true,
    signal: AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)]),
    ...(options?.backend ? { backend: options.backend } : {}),
    ...(options?.model !== undefined ? { model: options.model } : {}),
    ...(options?.width !== undefined ? { width: options.width } : {}),
    ...(options?.height !== undefined ? { height: options.height } : {}),
    ...(options?.aspectRatio !== undefined ? { aspectRatio: options.aspectRatio } : {}),
    ...(options?.negativePrompt !== undefined ? { negativePrompt: options.negativePrompt } : {}),
    ...(options?.safeMode !== undefined ? { safeMode: options.safeMode } : {}),
  });
  // 生成期间会长可能已被删除：绝不能在归档后悄悄塞进一张新图。
  const stillThere = db.select({ archivedAt: masters.archivedAt }).from(masters).where(eq(masters.id, source.master.id)).get();
  if (!stillThere || stillThere.archivedAt != null) {
    throw new Error("这位会长已归档，这张暗面时刻没有保存。");
  }
  const filename = await saveAsset("dark", bytes);
  const id = randomUUID();
  try {
    db.insert(masterDarkImages)
      .values({
        id,
        userId,
        masterId: source.master.id,
        sessionId: source.sessionId,
        sourceMessageId: source.sourceMessageId,
        filename,
        prompt: recordPrompt,
        createdAt: Date.now(),
      })
      .run();
  } catch (e) {
    deleteAsset("dark", filename);
    throw e;
  }
  // 把新图 id 挂到当前任务上（页面轮询到 done 后刷新图库）。
  const jid = latestByMaster.get(source.master.id);
  if (jid) {
    const job = darkJobs.get(jid);
    if (job && job.status === "running") job.imageId = id;
  }
}
