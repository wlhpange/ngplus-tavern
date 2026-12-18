import path from "node:path";
import type { Db } from "../db";
import { getImageConfig } from "./config";
import { getRpSettings } from "../rp";
import { buildSceneContext } from "./jobs";
import { extractScene } from "./scene";
import { buildScenePrompt } from "./mflux";
import {
  darkSceneReferencePaths,
  extractDarkScene,
  prepareDarkSceneSource,
} from "./darkScenes";
import {
  DEFAULT_VENICE_MODEL_ID,
  VENICE_EDIT_ASPECT_RATIOS,
  VENICE_EDIT_MODEL_ID,
  VENICE_MODELS,
  getVeniceModel,
  snapVeniceSize,
  veniceApiBase,
  veniceGenerateModel,
} from "./venice";

/**
 * API 模式的「生图请求预览草稿」与确认参数校验。
 *
 * 流程：点击生图 → preview 得到 draft → 弹层可编辑 → confirm 把编辑后的 request
 * 原样送入任务（不再二次提炼/拼风格）。这样用户看到的就是发送给 API 的内容。
 * 只有 API 后端（Venice / 自定义 API）会走这个流程；本地 mflux 仍是直接生成。
 */

export interface ImageRequestModelOption {
  id: string;
  label: string;
  kind: "generate" | "edit";
  priceUsd: number;
  note: string;
  promptLimit: number;
}

export interface ImageRequestDraft {
  kind: "scene" | "dark";
  backend: "venice" | "api";
  prompt: string;
  model: string;
  models: ImageRequestModelOption[];
  width: number;
  height: number;
  aspectRatio: string;
  negativePrompt: string;
  /** true = safe_mode（模糊成人内容）；R18 开启时默认 false */
  safeMode: boolean;
  maxPromptChars: number;
  reference: { label: string; filename: string; url: string } | null;
  endpoint: string;
  sourceMessageId?: string;
  masterId?: string;
  sessionId?: string;
  notice?: string;
}

export interface ImageRequestEdits {
  backend: "venice" | "api" | "mflux";
  prompt: string;
  model?: string;
  width: number;
  height: number;
  aspectRatio?: string;
  negativePrompt?: string;
  safeMode?: boolean;
  sourceMessageId?: string;
}

export interface ImageRequestParseContext {
  /** 只有暗面场景图允许 Venice 的参考图编辑模型 */
  allowVeniceEdit: boolean;
  hasReference: boolean;
  rpEnabled: boolean;
  defaultWidth: number;
  defaultHeight: number;
}

export type ImageRequestParseResult =
  | { ok: true; value: ImageRequestEdits }
  | { ok: false; error: string };

function modelOptions(allowEdit: boolean): ImageRequestModelOption[] {
  const edit = VENICE_MODELS.filter((m) => m.kind === "edit").map((m) => ({
    id: m.id, label: m.label, kind: m.kind, priceUsd: m.priceUsd, note: m.note, promptLimit: m.promptLimit,
  }));
  const gen = VENICE_MODELS.filter((m) => m.kind === "generate").map((m) => ({
    id: m.id, label: m.label, kind: m.kind, priceUsd: m.priceUsd, note: m.note, promptLimit: m.promptLimit,
  }));
  return allowEdit ? [...edit, ...gen] : gen;
}

function customApiEndpoint(base: string): string {
  const b = base.trim().replace(/\/+$/, "");
  return b ? `${b}/images/generations` : "";
}

/** 消息级「为这一幕配图」的草稿。仅在 API 后端时调用。 */
export async function buildSceneRequestDraft(
  db: Db,
  userId: string,
  message: { id: string; content: string; masterId: string | null; sessionId: string | null },
): Promise<ImageRequestDraft> {
  const cfg = getImageConfig(db);
  if (cfg.backend === "mflux") throw new Error("当前是本地生图后端，直接生成即可。");
  const backend: "venice" | "api" = cfg.backend === "api" ? "api" : "venice";
  const adult = getRpSettings(db).enabled;
  const context = buildSceneContext(db, userId, message);
  // API 文生图（WAI/Lustify/Qwen）用英文提示词更稳；中文在 WAI 上实测会跑偏。
  const scene = await extractScene(
    db,
    message.content,
    undefined,
    undefined,
    context,
    adult,
    backend === "venice" ? "en" : "zh",
  );

  const prompt = buildScenePrompt(cfg.style, scene);
  if (backend === "api") {
    return {
      kind: "scene",
      backend,
      prompt,
      model: cfg.apiModel,
      models: [],
      width: cfg.width,
      height: cfg.height,
      aspectRatio: "2:3",
      negativePrompt: "",
      safeMode: !adult,
      maxPromptChars: 4000,
      reference: null,
      endpoint: customApiEndpoint(cfg.apiBaseUrl),
      sourceMessageId: message.id,
      sessionId: message.sessionId ?? undefined,
      notice: "自定义 API 只发送「模型 / prompt / 尺寸」；不支持参考图。",
    };
  }

  const def = veniceGenerateModel(cfg.veniceModel);
  const size = snapVeniceSize(cfg.width, cfg.height, def.widthHeightDivisor ?? 1);
  return {
    kind: "scene",
    backend,
    prompt,
    model: def.id,
    models: modelOptions(false),
    width: size.width,
    height: size.height,
    aspectRatio: "2:3",
    negativePrompt: "",
    safeMode: !adult,
    maxPromptChars: def.promptLimit,
    reference: null,
    endpoint: `${veniceApiBase()}/image/generate`,
    sourceMessageId: message.id,
    sessionId: message.sessionId ?? undefined,
    notice: "API 模式：提示词已用英文生成（WAI / Lustify 对中文理解差）；可自由修改，或切到 Qwen Image 3 用中文。",
  };
}

/** 暗面场景图的草稿：默认以明面肖像为参考走 Qwen Edit Uncensored（锁脸）。 */
export async function buildDarkRequestDraft(
  db: Db,
  userId: string,
  masterId: string,
  sessionId?: string | null,
): Promise<ImageRequestDraft> {
  const cfg = getImageConfig(db);
  if (cfg.backend === "mflux") throw new Error("当前是本地生图后端，直接生成即可。");
  const backend: "venice" | "api" = cfg.backend === "api" ? "api" : "venice";
  const source = prepareDarkSceneSource(db, userId, masterId, sessionId);
  const context = buildSceneContext(db, userId, {
    masterId: source.master.id,
    content: source.sourceContent,
  });
  const scene = await extractDarkScene(db, source.sourceContent, {
    context,
    recent: source.recent,
    masterName: source.master.name,
    adult: true,
    language: backend === "venice" ? "en" : "zh",
  });
  if (!scene) throw new Error("当前场景提炼为空，稍后再试。");

  const refPaths = darkSceneReferencePaths(source.master);
  const refFilename = refPaths.length > 0 ? path.basename(refPaths[0]) : "";
  const reference = backend === "venice" && refFilename
    ? {
        label: source.master.avatar && refFilename === source.master.avatar ? "明面肖像" : "暗面肖像（未设明面）",
        filename: refFilename,
        url: `/api/assets/avatar/${encodeURIComponent(refFilename)}`,
      }
    : null;
  const prompt = refPaths.length > 0 ? `${buildScenePrompt(cfg.style, scene)}, same character as the reference image, same face, same hairstyle, same hair color, same eye color`.slice(0, 1500) : buildScenePrompt(cfg.style, scene);

  if (backend === "api") {
    return {
      kind: "dark",
      backend,
      prompt,
      model: cfg.apiModel,
      models: [],
      width: cfg.width,
      height: cfg.height,
      aspectRatio: "2:3",
      negativePrompt: "",
      safeMode: false,
      maxPromptChars: 4000,
      reference: null,
      endpoint: customApiEndpoint(cfg.apiBaseUrl),
      sourceMessageId: source.sourceMessageId,
      masterId: source.master.id,
      sessionId: source.sessionId,
      notice: "自定义 API 不支持参考图编辑：本次不会把明面肖像发给 API，会长长相可能不一致。",
    };
  }

  const genDef = veniceGenerateModel(cfg.veniceModel);
  const size = snapVeniceSize(cfg.width, cfg.height, genDef.widthHeightDivisor ?? 1);
  const model = reference ? VENICE_EDIT_MODEL_ID : genDef.id;
  return {
    kind: "dark",
    backend,
    prompt,
    model,
    models: modelOptions(Boolean(reference)),
    width: size.width,
    height: size.height,
    aspectRatio: "2:3",
    negativePrompt: "",
    safeMode: false,
    maxPromptChars: 1500,
    reference,
    endpoint: `${veniceApiBase()}/${model === VENICE_EDIT_MODEL_ID ? "image/edit" : "image/generate"}`,
    sourceMessageId: source.sourceMessageId,
    masterId: source.master.id,
    sessionId: source.sessionId,
    notice: reference
      ? "默认用参考图编辑（Qwen Edit Uncensored）锁住明面肖像的脸与画风；换成其他模型会改走文生图，不再锁脸。"
      : "没有可用的明面肖像：本次只能文生图，无法锁脸。",
  };
}

function toWidth(v: unknown, fallback: number): number | null {
  if (v === undefined || v === null || v === "") return fallback;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** 校验请求预览框确认后的编辑结果；返回可直接交给 job / generateImage 的参数。 */
export function parseImageRequestEdits(
  raw: unknown,
  ctx: ImageRequestParseContext,
): ImageRequestParseResult {
  if (!raw || typeof raw !== "object") return { ok: false, error: "缺少请求内容。" };
  const r = raw as Record<string, unknown>;
  const backend = r.backend;
  if (backend !== "venice" && backend !== "api" && backend !== "mflux") {
    return { ok: false, error: "未知的生图后端。" };
  }
  const prompt = typeof r.prompt === "string" ? r.prompt.trim() : "";
  if (!prompt) return { ok: false, error: "提示词不能为空。" };

  const width = toWidth(r.width, ctx.defaultWidth);
  const height = toWidth(r.height, ctx.defaultHeight);
  if (width === null || height === null) return { ok: false, error: "宽度 / 高度需要是数字。" };
  if (width < 256 || width > 1536 || height < 256 || height > 1536) {
    return { ok: false, error: "宽度和高度需要在 256–1536 之间。" };
  }

  if (backend === "venice") {
    const model = getVeniceModel(typeof r.model === "string" ? r.model : "");
    if (!model) return { ok: false, error: "请选择一个 Venice 模型。" };
    if (prompt.length > model.promptLimit) {
      return { ok: false, error: `提示词太长：${model.label} 最多 ${model.promptLimit} 字（现在 ${prompt.length} 字）。` };
    }
    const safeMode = ctx.rpEnabled ? r.safeMode === true : true;
    if (model.kind === "edit") {
      if (!ctx.allowVeniceEdit) return { ok: false, error: "参考图编辑模型只能用于暗面场景图。" };
      if (!ctx.hasReference) return { ok: false, error: "没有可用的明面肖像作参考图，不能使用参考图编辑。" };
      const aspectRatio = typeof r.aspectRatio === "string" && VENICE_EDIT_ASPECT_RATIOS.includes(r.aspectRatio)
        ? r.aspectRatio
        : "2:3";
      return {
        ok: true,
        value: {
          backend,
          prompt,
          model: model.id,
          width,
          height,
          aspectRatio,
          negativePrompt: "",
          safeMode,
          ...(typeof r.sourceMessageId === "string" ? { sourceMessageId: r.sourceMessageId } : {}),
        },
      };
    }
    const divisor = model.widthHeightDivisor ?? 1;
    if (width % divisor !== 0 || height % divisor !== 0) {
      return { ok: false, error: `${model.label} 的宽高需要是 ${divisor} 的倍数（当前 ${width}×${height}）。` };
    }
    const negativePrompt = typeof r.negativePrompt === "string" ? r.negativePrompt.trim().slice(0, 1000) : "";
    return {
      ok: true,
      value: {
        backend,
        prompt,
        model: model.id,
        width,
        height,
        aspectRatio: "2:3",
        negativePrompt,
        safeMode,
        ...(typeof r.sourceMessageId === "string" ? { sourceMessageId: r.sourceMessageId } : {}),
      },
    };
  }

  if (backend === "api") {
    const model = typeof r.model === "string" ? r.model.trim() : "";
    if (!model) return { ok: false, error: "请填写自定义生图接口的模型名。" };
    if (prompt.length > 4000) return { ok: false, error: "提示词太长（最多 4000 字）。" };
    return {
      ok: true,
      value: { backend, prompt, model, width, height },
    };
  }

  if (prompt.length > 4000) return { ok: false, error: "提示词太长（最多 4000 字）。" };
  return {
    ok: true,
    value: {
      backend: "mflux",
      prompt,
      width,
      height,
      ...(typeof r.sourceMessageId === "string" ? { sourceMessageId: r.sourceMessageId } : {}),
    },
  };
}

export { DEFAULT_VENICE_MODEL_ID };
