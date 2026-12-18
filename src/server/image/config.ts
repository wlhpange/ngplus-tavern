import { eq } from "drizzle-orm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Db } from "../db";
import { appSettings } from "../db/schema";

/**
 * 本地生图（情景配图）设置。
 *
 * 后端：mflux（MLX 原生，Apple Silicon），命令行调用，无常驻服务。
 * 单一内置模型 FLUX.2 klein 4B（mflux-community Q4 预量化，4.62GB）；
 * 内置 NSFW LoRA（R18 开启时挂）与 Anatomy Fixer（始终挂）。
 *
 * 下载走国内 HF 镜像（HF_ENDPOINT），避免消耗 VPN 流量；可在设置里改。
 */

const KEY = {
  enabled: "image.enabled",
  /** 生图后端：mflux（本地 MLX）| venice（Venice 云端 R18 API）| api（自定义 OpenAI 兼容） */
  backend: "image.backend",
  model: "image.model",
  quantize: "image.quantize",
  mfluxBin: "image.mflux_bin",
  hfEndpoint: "image.hf_endpoint",
  steps: "image.steps",
  width: "image.width",
  height: "image.height",
  style: "image.style",
  loraPath: "image.lora_path",
  loraScale: "image.lora_scale",
  loraModel: "image.lora_model",
  loraTrigger: "image.lora_trigger",
  apiBaseUrl: "image.api_base_url",
  apiKey: "image.api_key",
  apiModel: "image.api_model",
  veniceApiKey: "image.venice_api_key",
  veniceModel: "image.venice_model",
} as const;

export interface ImageConfig {
  /** 总开关 */
  enabled: boolean;
  /** 后端：mflux = 本地 MLX；venice = Venice 云端（R18）；api = 自定义 OpenAI 兼容生图接口 */
  backend: "mflux" | "api" | "venice";
  /** 模型 id（见 mflux.ts 的 MFLUX_MODELS） */
  model: string;
  /** 量化位宽：4 或 8（0 = 不量化） */
  quantize: 4 | 8 | 0;
  /** mflux 可执行文件完整路径；留空自动探测 */
  mfluxBin: string;
  /** HuggingFace 端点（国内镜像），注入给 mflux 进程的 HF_ENDPOINT */
  hfEndpoint: string;
  steps: number;
  width: number;
  height: number;
  /** 固定风格前缀（锁画风） */
  style: string;
  /** LoRA：HF 仓库 id 或本地 .safetensors 路径；留空 = 不挂 LoRA */
  loraPath: string;
  /** LoRA 权重 */
  loraScale: number;
  /** 这个 LoRA 只属于哪个模型 id（切到别的模型时不挂，避免错配）；留空 = 不限 */
  loraModel: string;
  /** LoRA 触发词（很多 LoRA 需要它才明显生效）；挂 LoRA 时追加在提示词最前 */
  loraTrigger: string;
  /** 自定义生图接口：地址（到 /v1 为止）、Key、模型名 */
  apiBaseUrl: string;
  apiKey: string;
  apiModel: string;
  /** Venice AI：API Key（存本机）与默认文生图模型（可在每次生成前临时改） */
  veniceApiKey: string;
  veniceModel: string;
}

/** 锁画风的默认前缀：插画 + 电影感，跨图观感统一 */
export const DEFAULT_IMAGE_STYLE =
  "cinematic lighting, detailed background, illustration, high quality";

/** 默认 HF 国内镜像：mflux 下载模型时走这里，不消耗 VPN 流量 */
export const DEFAULT_HF_ENDPOINT = "https://hf-mirror.com";

/** 唯一内置生图模型：FLUX.2 klein 4B（Q4 预量化 mflux 版本）。 */
export const SINGLE_IMAGE_MODEL_ID = "flux2-klein-4b";
/** 本地模型/ LoRA 目录名（默认在 Application Support/NgPlusGuild/models）。 */
export const LOCAL_MODEL_DIRNAME = "flux2-klein-4b-q4";
/** 内置 NSFW LoRA（CivitAI: Party Time - Female Nudity, Klein 4B v2.1） */
export const NSFW_LORA_FILENAME = "party_time_nudity_4b.safetensors";
/** 辅助解剖/质量修复 LoRA（CivitAI: Klein Anatomy / Quality Fixer, 4B） */
export const ANATOMY_LORA_FILENAME = "klein_anatomy_fixer_4b.safetensors";
export const NSFW_LORA_SCALE = 0.65;
export const ANATOMY_LORA_SCALE = 2.0;

/**
 * 本地模型资产目录：
 *   NGPLUS_IMAGE_MODELS_DIR 显式覆盖 → 当前 support 目录 → 真实 App Support → 项目 models/。
 * QA 用临时 NGPLUS_APP_SUPPORT 时会自动回落到真实 App Support 的已下载模型，不必重复下 4.6GB。
 */
export function imageModelsDir(): string {
  const explicit = process.env.NGPLUS_IMAGE_MODELS_DIR?.trim();
  if (explicit) return explicit;
  const homeDir = path.join(os.homedir(), "Library", "Application Support", "NgPlusGuild", "models");
  const candidates = [
    process.env.NGPLUS_APP_SUPPORT ? path.join(process.env.NGPLUS_APP_SUPPORT, "models") : "",
    homeDir,
    path.join(process.cwd(), "models"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate; } catch { /* ignore */ }
  }
  return homeDir;
}

/** 内置 NSFW LoRA 路径（可用 IMAGE_LORA_PATH 覆盖，方便脚本/测试）。 */
export function nsfwLoraPath(): string {
  const override = process.env.IMAGE_LORA_PATH?.trim();
  if (override) return override;
  return path.join(imageModelsDir(), "loras", NSFW_LORA_FILENAME);
}

export function anatomyLoraPath(): string {
  return path.join(imageModelsDir(), "loras", ANATOMY_LORA_FILENAME);
}

/** 若本地已放好预量化模型目录则返回绝对路径；否则返回 null（改用 HF 仓库 id 下载/缓存）。 */
export function localFluxModelDir(): string | null {
  const dir = path.join(imageModelsDir(), LOCAL_MODEL_DIRNAME);
  try {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
  } catch { /* ignore */ }
  return null;
}

export const DEFAULT_IMAGE_CONFIG: ImageConfig = {
  enabled: false,
  backend: "mflux",
  model: SINGLE_IMAGE_MODEL_ID,
  quantize: 4,
  mfluxBin: "",
  hfEndpoint: DEFAULT_HF_ENDPOINT,
  steps: 4,
  width: 832,
  height: 1216,
  style: DEFAULT_IMAGE_STYLE,
  loraPath: "",
  loraScale: NSFW_LORA_SCALE,
  loraModel: SINGLE_IMAGE_MODEL_ID,
  loraTrigger: "",
  apiBaseUrl: "",
  apiKey: "",
  apiModel: "",
  veniceApiKey: "",
  veniceModel: "wai-Illustrious",
};

function readMap(db: Db): Map<string, string> {
  // app_settings 极小（单用户），直接全表读再取用
  const all = db.select().from(appSettings).all();
  return new Map(all.map((r) => [r.key, r.value]));
}

function upsert(db: Db, key: string, value: string): void {
  const existing = db
    .select({ key: appSettings.key })
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .get();
  if (existing) {
    db.update(appSettings)
      .set({ value, updatedAt: Date.now() })
      .where(eq(appSettings.key, key))
      .run();
  } else {
    db.insert(appSettings)
      .values({ key, value, updatedAt: Date.now() })
      .run();
  }
}

function toInt(v: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(v ?? "", 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function toQuantize(v: string | undefined): 4 | 8 | 0 {
  return v === "8" ? 8 : v === "0" ? 0 : 4;
}

function toFloat(v: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseFloat(v ?? "");
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * 面板没设过（DB 里没有这个键）时，回落到环境变量——供启动器预设默认值（如随生图一起装的 LoRA）。
 * 只要面板里保存过（哪怕存的是空串），就以面板为准，环境变量不再覆盖。
 */
function pick(m: Map<string, string>, key: string, envName: string): string {
  const v = m.get(key);
  return v !== undefined ? v : process.env[envName] ?? "";
}

export function getImageConfig(db: Db): ImageConfig {
  const m = readMap(db);
  // 单一内置模型（旧的占位模型值一律归一到 FLUX.2 klein 4B）。
  const nsfwLora = nsfwLoraPath();
  return {
    enabled: m.has(KEY.enabled) ? m.get(KEY.enabled) === "1" : process.env.IMAGE_ENABLED === "1",
    backend: (() => {
      const b = pick(m, KEY.backend, "IMAGE_BACKEND");
      return b === "api" || b === "venice" ? b : "mflux";
    })(),
    model: SINGLE_IMAGE_MODEL_ID,
    quantize: toQuantize(m.get(KEY.quantize)),
    mfluxBin: m.get(KEY.mfluxBin) ?? "",
    hfEndpoint: m.get(KEY.hfEndpoint)?.trim() ?? DEFAULT_HF_ENDPOINT,
    steps: toInt(m.get(KEY.steps), DEFAULT_IMAGE_CONFIG.steps, 1, 50),
    width: toInt(m.get(KEY.width), DEFAULT_IMAGE_CONFIG.width, 256, 1536),
    height: toInt(m.get(KEY.height), DEFAULT_IMAGE_CONFIG.height, 256, 1536),
    style: m.get(KEY.style) ?? DEFAULT_IMAGE_CONFIG.style,
    // 内置 NSFW LoRA / 单模型：面板旧值不再参与（旧占位机型设置自动失效）。
    loraPath: nsfwLora,
    loraScale: toFloat(process.env.IMAGE_LORA_SCALE, DEFAULT_IMAGE_CONFIG.loraScale, 0, 2),
    loraModel: SINGLE_IMAGE_MODEL_ID,
    loraTrigger: process.env.IMAGE_LORA_TRIGGER?.trim() ?? "",
    apiBaseUrl: pick(m, KEY.apiBaseUrl, "IMAGE_API_BASE_URL").trim(),
    apiKey: pick(m, KEY.apiKey, "IMAGE_API_KEY").trim(),
    apiModel: pick(m, KEY.apiModel, "IMAGE_API_MODEL").trim(),
    veniceApiKey: pick(m, KEY.veniceApiKey, "VENICE_API_KEY").trim(),
    veniceModel: pick(m, KEY.veniceModel, "VENICE_IMAGE_MODEL").trim() || "wai-Illustrious",
  };
}

export function setImageSettings(db: Db, patch: Partial<ImageConfig>): ImageConfig {
  if (patch.enabled !== undefined) upsert(db, KEY.enabled, patch.enabled ? "1" : "0");
  if (patch.backend !== undefined) {
    upsert(db, KEY.backend, patch.backend === "api" || patch.backend === "venice" ? patch.backend : "mflux");
  }
  if (patch.model !== undefined) upsert(db, KEY.model, patch.model.trim());
  if (patch.quantize !== undefined) upsert(db, KEY.quantize, String(patch.quantize));
  if (patch.mfluxBin !== undefined) upsert(db, KEY.mfluxBin, patch.mfluxBin.trim());
  if (patch.hfEndpoint !== undefined) upsert(db, KEY.hfEndpoint, patch.hfEndpoint.trim());
  if (patch.steps !== undefined) upsert(db, KEY.steps, String(patch.steps));
  if (patch.width !== undefined) upsert(db, KEY.width, String(patch.width));
  if (patch.height !== undefined) upsert(db, KEY.height, String(patch.height));
  if (patch.style !== undefined) upsert(db, KEY.style, patch.style);
  if (patch.loraPath !== undefined) upsert(db, KEY.loraPath, patch.loraPath.trim());
  if (patch.loraScale !== undefined) upsert(db, KEY.loraScale, String(patch.loraScale));
  if (patch.loraModel !== undefined) upsert(db, KEY.loraModel, patch.loraModel.trim());
  if (patch.loraTrigger !== undefined) upsert(db, KEY.loraTrigger, patch.loraTrigger.trim());
  if (patch.apiBaseUrl !== undefined) upsert(db, KEY.apiBaseUrl, patch.apiBaseUrl.trim());
  if (patch.apiKey !== undefined) upsert(db, KEY.apiKey, patch.apiKey.trim());
  if (patch.apiModel !== undefined) upsert(db, KEY.apiModel, patch.apiModel.trim());
  if (patch.veniceApiKey !== undefined) upsert(db, KEY.veniceApiKey, patch.veniceApiKey.trim());
  if (patch.veniceModel !== undefined) upsert(db, KEY.veniceModel, patch.veniceModel.trim());
  return getImageConfig(db);
}
