import fs from "node:fs";
import type { ImageConfig } from "./config";

/**
 * Venice AI 云端生图（第三方平台 API，明确允许成人内容）。
 *
 *  - 文生图：POST {base}/image/generate，safe_mode 控制是否模糊成人图；
 *  - 参考图编辑：POST {base}/image/edit，raw 图片返回（qwen-edit-uncensored 是唯一无审查编辑模型）。
 *
 * 文档：https://docs.venice.ai/guides/media/image-generation
 *       https://docs.venice.ai/guides/media/image-editing
 * 模型价格与 ID 来自 GET /models?type=image / ?type=inpaint（2026-12 核对）。
 */

export const VENICE_API_DEFAULT_BASE = "https://api.venice.ai/api/v1";
export const VENICE_EDIT_MODEL_ID = "qwen-edit-uncensored";
export const DEFAULT_VENICE_MODEL_ID = "wai-Illustrious";

export interface VeniceModelDef {
  id: string;
  label: string;
  kind: "generate" | "edit";
  priceUsd: number;
  /** 给请求预览框里模型下拉的一句提示 */
  note: string;
  promptLimit: number;
  /** 文生图宽高需为该数的倍数（编辑模型不适用） */
  widthHeightDivisor?: number;
}

/** 2026-12 在 Venice /models 核对的 ID / 价格；只展示明确可选且支持 R18 的模型。 */
export const VENICE_MODELS: VeniceModelDef[] = [
  {
    id: "wai-Illustrious",
    label: "二次元 · WAI Illustrious",
    kind: "generate",
    priceUsd: 0.01,
    note: "Illustrious 二次元插画，成人内容；英文提示词效果最好，约 5–8 秒",
    promptLimit: 1500,
    widthHeightDivisor: 16,
  },
  {
    id: "lustify-v8",
    label: "写实 · Lustify v8",
    kind: "generate",
    priceUsd: 0.01,
    note: "写实成人向 SDXL；英文提示词效果最好，约 5–8 秒",
    promptLimit: 1500,
    widthHeightDivisor: 8,
  },
  {
    id: "qwen-image-3",
    label: "高画质 · Qwen Image 3",
    kind: "generate",
    priceUsd: 0.04,
    note: "中文/英文都可，画质更细；实测可出成人图，约 7–10 秒",
    promptLimit: 10000,
    widthHeightDivisor: 1,
  },
  {
    id: VENICE_EDIT_MODEL_ID,
    label: "参考图编辑 · Qwen Edit Uncensored",
    kind: "edit",
    priceUsd: 0.04,
    note: "用明面肖像作参考锁脸、按当前场景重绘；支持成人内容，约 7–10 秒",
    promptLimit: 1500,
  },
];

export const VENICE_EDIT_ASPECT_RATIOS = [
  "auto", "1:1", "5:4", "4:3", "3:2", "16:9", "21:9", "4:5", "3:4", "2:3", "9:16", "9:21",
];

export function veniceApiBase(): string {
  return (process.env.VENICE_API_BASE_URL?.trim() || VENICE_API_DEFAULT_BASE).replace(/\/+$/, "");
}

export function getVeniceModel(id: string | undefined | null): VeniceModelDef | undefined {
  return VENICE_MODELS.find((m) => m.id === (id ?? "").trim());
}

export function veniceGenerateModel(id: string | undefined | null): VeniceModelDef {
  const m = getVeniceModel(id);
  return m && m.kind === "generate" ? m : VENICE_MODELS.find((x) => x.id === DEFAULT_VENICE_MODEL_ID)!;
}

export class VeniceApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "VeniceApiError";
  }
}

export function snapVeniceSize(width: number, height: number, divisor = 1): { width: number; height: number } {
  const d = Math.max(1, Math.floor(divisor || 1));
  const snap = (v: number) => Math.min(1536, Math.max(256, Math.round(v / d) * d));
  return { width: snap(width), height: snap(height) };
}

export interface VeniceGenerateInput {
  prompt: string;
  model?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  negativePrompt?: string;
  safeMode?: boolean;
  /** 仅参考图编辑模型使用；文生图会忽略 */
  referencePaths?: string[];
  signal?: AbortSignal;
}

export interface VenicePayloadOptions {
  width?: number;
  height?: number;
  aspectRatio?: string;
  negativePrompt?: string;
  safeMode?: boolean;
}

export function buildVeniceGeneratePayload(
  def: VeniceModelDef,
  prompt: string,
  opts: VenicePayloadOptions = {},
): Record<string, unknown> {
  const size = snapVeniceSize(opts.width ?? 832, opts.height ?? 1216, def.widthHeightDivisor ?? 1);
  const payload: Record<string, unknown> = {
    model: def.id,
    prompt,
    width: size.width,
    height: size.height,
    safe_mode: opts.safeMode === true,
    format: "webp",
  };
  const neg = opts.negativePrompt?.trim();
  if (neg) payload.negative_prompt = neg;
  return payload;
}

export function buildVeniceEditPayload(
  prompt: string,
  imageBase64: string,
  opts: VenicePayloadOptions = {},
): Record<string, unknown> {
  const ratio = opts.aspectRatio && VENICE_EDIT_ASPECT_RATIOS.includes(opts.aspectRatio) ? opts.aspectRatio : "2:3";
  return {
    model: VENICE_EDIT_MODEL_ID,
    prompt,
    image: imageBase64,
    aspect_ratio: ratio,
    safe_mode: opts.safeMode === true,
    output_format: "webp",
  };
}

function parseErrorDetail(text: string): { detail: string; refunded?: boolean } {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const e = j.error;
    const detail = typeof e === "string"
      ? e
      : e && typeof e === "object"
        ? String((e as Record<string, unknown>).message ?? JSON.stringify(e))
        : String(j.message ?? j.detail ?? "");
    return { detail: detail.slice(0, 500), refunded: j.credits_refunded === true };
  } catch {
    return { detail: text.replace(/\s+/g, " ").trim().slice(0, 300) };
  }
}

export function describeVeniceError(status: number, text: string): VeniceApiError {
  const { detail, refunded } = parseErrorDetail(text);
  const extra = detail ? `：${detail}` : "";
  if (status === 401) {
    return new VeniceApiError(`Venice API Key 无效或没有权限（401）${extra}。请到「设置 → 配图与暗面」检查 Key。`, status);
  }
  if (status === 402) {
    return new VeniceApiError(`Venice 余额不足或 Key 已达到消费上限（402）${extra}。请到 venice.ai/settings/api 充值 / 调高限额。`, status);
  }
  if (status === 422) {
    return new VeniceApiError(`Venice 拒绝了这次请求（422，模型内容政策）${extra}${refunded ? "（本次未扣费）" : ""}。可换模型或改提示词再试。`, status);
  }
  if (status === 429) return new VeniceApiError(`Venice 当前繁忙或触发限流（429）${extra}。稍等几秒再试。`, status);
  if (status === 503) return new VeniceApiError(`Venice 模型暂时满载（503）${extra}。稍后重试或换模型。`, status);
  if (status === 400) return new VeniceApiError(`Venice 请求参数有误（400）${extra}。`, status);
  return new VeniceApiError(`Venice 生图失败（${status}）${extra}`, status);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const RETRYABLE = new Set([429, 500, 503]);
const TIMEOUT_MS = 180_000;

function combinedSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * 调 Venice 生成/编辑，返回原始图片字节。
 * - 明确传了 edit 模型时走 /image/edit（必须给 referencePaths[0] 的本地文件）；
 * - 其余走 /image/generate（文生图模型，忽略 referencePaths）。
 * 429/500/503 自动重试一次（约 0.8s 后）。
 */
export async function generateVeniceImage(
  cfg: Pick<ImageConfig, "veniceApiKey" | "veniceModel" | "width" | "height">,
  input: VeniceGenerateInput,
): Promise<Buffer> {
  const key = cfg.veniceApiKey.trim();
  if (!key) {
    throw new VeniceApiError("还没填 Venice API Key。到「设置 → 配图与暗面」选 Venice API 并填入 Key。");
  }
  const prompt = input.prompt.trim();
  if (!prompt) throw new VeniceApiError("提示词为空。");
  const modelId = input.model?.trim() || cfg.veniceModel.trim() || DEFAULT_VENICE_MODEL_ID;
  const def = getVeniceModel(modelId);
  if (!def) throw new VeniceApiError(`未知的 Venice 模型：${modelId}`);
  if (prompt.length > def.promptLimit) {
    throw new VeniceApiError(`提示词太长：${def.label} 最多 ${def.promptLimit} 字（现在 ${prompt.length} 字）。`);
  }

  const isEdit = def.kind === "edit";
  let endpoint = `${veniceApiBase()}/${isEdit ? "image/edit" : "image/generate"}`;
  let payload: Record<string, unknown> | null = null;
  const safeOpts: VenicePayloadOptions = {
    ...(input.width !== undefined ? { width: input.width } : {}),
    ...(input.height !== undefined ? { height: input.height } : {}),
    ...(input.aspectRatio !== undefined ? { aspectRatio: input.aspectRatio } : {}),
    ...(input.negativePrompt !== undefined ? { negativePrompt: input.negativePrompt } : {}),
    ...(input.safeMode !== undefined ? { safeMode: input.safeMode } : {}),
  };

  if (isEdit) {
    const ref = input.referencePaths?.find((p) => p && fs.existsSync(p));
    if (!ref) throw new VeniceApiError("参考图编辑需要一张参考图，但没有找到明面肖像。");
    const base64 = fs.readFileSync(ref).toString("base64");
    payload = buildVeniceEditPayload(prompt, base64, safeOpts);
  } else {
    payload = buildVeniceGeneratePayload(def, prompt, {
      ...safeOpts,
      width: input.width ?? cfg.width,
      height: input.height ?? cfg.height,
    });
  }

  const signal = combinedSignal(input.signal);
  let res: Response | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      });
    } catch (e) {
      lastError = e;
      if (signal.aborted) break;
      if (attempt === 0) { await sleep(800); continue; }
      break;
    }
    if (RETRYABLE.has(res.status) && attempt === 0) {
      await res.arrayBuffer().catch(() => undefined);
      await sleep(800);
      continue;
    }
    break;
  }
  if (!res) {
    const le = lastError as (Error & { cause?: { code?: string; errno?: string; message?: string } }) | undefined;
    if (le && (le.name === "AbortError" || le.name === "TimeoutError")) {
      throw new VeniceApiError(`Venice 请求被取消或超过 ${Math.round(TIMEOUT_MS / 1000)} 秒。`);
    }
    const causeCode = le?.cause?.code || le?.cause?.errno || "";
    const causeMsg = le?.cause?.message || "";
    try {
      console.error(`[venice] fetch failed${causeCode ? " " + causeCode : ""}: ${(causeMsg || le?.message || "").slice(0, 300)}`);
    } catch { /* ignore */ }
    throw new VeniceApiError(
      `连接 Venice 失败${causeCode ? `（${causeCode}）` : ""}：${le?.message || "fetch failed"}` +
      `${causeMsg && causeMsg !== le?.message ? ` / ${causeMsg}` : ""}。` +
      `请确认系统代理已开启（app 会自动读取 macOS 系统代理）；也可在 env.local 设置 NGPLUS_PROXY=http://127.0.0.1:7897。`,
    );
  }

  if (!res.ok) {
    let text = "";
    try { text = await res.text(); } catch { /* ignore */ }
    throw describeVeniceError(res.status, text);
  }

  if (isEdit) {
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0) throw new VeniceApiError("Venice 编辑接口返回了空图片。");
    return bytes;
  }

  let json: { images?: unknown; error?: unknown } | null = null;
  try { json = (await res.json()) as { images?: unknown; error?: unknown }; } catch { /* ignore */ }
  const first = Array.isArray(json?.images) ? json!.images[0] : null;
  if (typeof first === "string" && first.length > 0) {
    return Buffer.from(first.replace(/^data:image\/[a-z]+;base64,/, ""), "base64");
  }
  const raw = json?.error ? parseErrorDetail(JSON.stringify(json)).detail : "";
  throw new VeniceApiError(`Venice 返回里没有 images[0] 图片数据${raw ? `：${raw}` : ""}。`);
}
