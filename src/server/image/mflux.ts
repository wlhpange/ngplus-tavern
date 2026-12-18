import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  anatomyLoraPath,
  localFluxModelDir,
  ANATOMY_LORA_SCALE,
  type ImageConfig,
} from "./config";
import { generateImageViaApi } from "./api";
import { DEFAULT_VENICE_MODEL_ID, generateVeniceImage } from "./venice";

/**
 * 本地生图客户端：mflux（MLX 原生，Apple Silicon）。
 *
 * 走**命令行**，不依赖常驻服务：每次点按钮 → 起一个 mflux 进程 → 出图 → 进程退出。
 * 好处是 start 脚本不用拉第二个服务、不占后台内存；代价是每张图有模型加载冷启动。
 *
 * 默认模型 FLUX.2 klein 4B（Apache-2.0，蒸馏版 4 步，快）。
 *   mflux-generate-flux2 --model flux2-klein-4b --prompt … --steps 4 -q 4 --output out.png
 * 注意：FLUX.2 不支持 --negative-prompt，所以提示词只有正向。
 */

const execFileAsync = promisify(execFile);

/** 生图失败：带中文可读信息，供界面直接展示 */
export class ImageBackendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageBackendError";
  }
}

/**
 * 把 mflux 的失败归类成可读、可操作的中文提示（导出以便单测）。
 * 覆盖：没装 / 超时 / 内存不足 / 网络下载 / 其它。
 */
export function classifyMfluxError(e: unknown, bin: string): ImageBackendError {
  const err = e as NodeJS.ErrnoException & {
    stderr?: string;
    stdout?: string;
    killed?: boolean;
    signal?: string;
    name?: string;
  };
  const blob = `${err.stderr ?? ""}\n${err.stdout ?? ""}`.trim();
  const lower = blob.toLowerCase();

  if (err.code === "ENOENT") {
    return new ImageBackendError(
      `没找到 mflux（${bin}）。先一次性安装：在终端运行 \`uv tool install mflux\`，或在设置里填 mflux 的完整路径。`,
    );
  }
  if (err.killed || err.signal === "SIGTERM" || err.name === "AbortError") {
    return new ImageBackendError(
      "生图超时被中止（上限 30 分钟）。若这是首次运行，可能还在下载模型；确认网络/镜像可用后重试。",
    );
  }
  if (
    /out of memory|outofmemory|insufficient memory|resource limit|metal::malloc|kiogpu|command buffer|not enough memory/.test(
      lower,
    )
  ) {
    return new ImageBackendError(
      "内存不足：本地生图峰值约 10GB。请关掉其它占内存的程序（尤其本地 LLM），或到「本地生图」把量化改为 4-bit 后重试。",
    );
  }
  if (
    /handshake|ssl|connection|xet|huggingface|resolve\/main|proxy|temporary failure|name resolution/.test(
      lower,
    )
  ) {
    return new ImageBackendError(
      "模型下载 / 网络出错。确认「本地生图」里的 HF 镜像可用（默认 hf-mirror.com），或检查网络后重试。",
    );
  }
  const tail = blob.split("\n").slice(-3).join(" / ").slice(0, 300);
  return new ImageBackendError(
    `mflux 执行失败${tail ? `：${tail}` : ""}。可在终端手动运行一次该命令查看完整日志。`,
  );
}

export interface MfluxModelDef {
  /** 配置里存的值 */
  id: string;
  label: string;
  /** mflux 可执行文件名（纯文生图） */
  command: string;
  /** 图像条件生成（带参考图）的可执行文件名 */
  editCommand: string;
  /** 传给 --model 的值 */
  model: string;
  /** 蒸馏版默认步数 */
  steps: number;
  /** 是否支持参考图（图像条件生成）；Z-Image 无 edit 命令，置 false */
  supportsRefs?: boolean;
  /** 第三方 / 预量化权重必须显式指定 --base-model（如 flux2-klein-4b） */
  baseModel?: string;
  /** 权重已自带量化：不要再传 -q，否则会二次量化 */
  prequantized?: boolean;
}

/**
 * 唯一内置生图模型：FLUX.2 klein 4B · Q4（mflux-community 预量化）+ 内置 NSFW LoRA。
 * 用户验收时只保留这一个模型——旧的两个占位模型（FLUX.2 klein 4B-bf16 / Z-Image turbo）已移除。
 * 本地已下载 models/flux2-klein-4b-q4 时走本地目录；否则按 HF repo id 解析。
 */
export const MFLUX_MODELS: MfluxModelDef[] = [
  {
    id: "flux2-klein-4b",
    label: "FLUX.2 klein 4B · Q4（4 步 · 内置 NSFW LoRA）",
    command: "mflux-generate-flux2",
    editCommand: "mflux-generate-flux2-edit",
    model: "mflux-community/flux2-klein-4b-mflux-q4",
    baseModel: "flux2-klein-4b",
    prequantized: true,
    steps: 4,
    supportsRefs: true,
  },
];

export function modelDef(id: string): MfluxModelDef {
  return MFLUX_MODELS.find((m) => m.id === id) ?? MFLUX_MODELS[0];
}

/** 情景图提示词：固定风格前缀 + 场景描述。纯函数，便于测试。 */
export function buildScenePrompt(style: string, scene: string): string {
  const s = scene.replace(/\s+/g, " ").trim();
  const parts = [style.trim(), s].filter((p) => p.length > 0);
  return parts.join(", ").slice(0, 1200);
}

/**
 * LoRA 触发词：很多 LoRA 需要专门的触发词才明显生效。挂 LoRA 且有触发词时，
 * 把触发词追加到提示词最前。纯函数，便于测试。
 */
export function applyLoraTrigger(
  prompt: string,
  loraPath: string | undefined,
  loraTrigger: string | undefined,
): string {
  const trigger = loraTrigger?.trim();
  if (!loraPath?.trim() || !trigger) return prompt;
  return `${trigger}, ${prompt}`;
}

/**
 * 拼 mflux 命令行参数。纯函数（便于单测）。
 * 只传确认支持的参数：--model/--prompt/--width/--height/--steps/--seed/--output/-q。
 */
export function buildMfluxArgs(
  cfg: Pick<ImageConfig, "model" | "steps" | "width" | "height" | "quantize"> & {
    loraPath?: string;
    loraScale?: number;
  },
  prompt: string,
  outputPath: string,
  seed: number,
  referencePaths: string[] = [],
  options: {
    /** R18 已开启（或暗面场景图）：才挂 NSFW LoRA */
    adult?: boolean;
    /** 本地预量化模型目录；缺省用内置模型仓库 id */
    model?: string;
    /** 辅助 Anatomy Fixer LoRA（调用方确认文件存在后再传） */
    anatomyLoraPath?: string | null;
  } = {},
): string[] {
  const def = modelDef(cfg.model);
  const args = [
    "--model",
    options.model || def.model,
  ];
  if (def.baseModel) args.push("--base-model", def.baseModel);
  // 16GB 统一内存：decode 前释放 text encoder / transformer，避免与其它 app 抢内存。
  args.push("--low-ram");
  args.push(
    "--prompt",
    prompt,
    "--width",
    String(cfg.width),
    "--height",
    String(cfg.height),
    "--steps",
    String(cfg.steps || def.steps),
    "--seed",
    String(seed),
    "--output",
    outputPath,
  );
  // 预量化权重自家带量化，不能再 -q；仅老的非预量化配置才加。
  if (!def.prequantized && (cfg.quantize === 4 || cfg.quantize === 8)) {
    args.push("-q", String(cfg.quantize));
  }
  // NSFW LoRA 只在 R18 已开启（或暗面）时挂；SFW 场景不挂，避免画风/裸露漂移。
  if (options.adult && cfg.loraPath) {
    args.push("--lora", cfg.loraPath, String(cfg.loraScale ?? 0.7));
  }
  // 解剖/质量修复 LoRA：始终挂（非 NSFW 内容，修 Klein 4B 的肢体细节）。
  const anatomy = options.anatomyLoraPath?.trim();
  if (anatomy && anatomy !== cfg.loraPath) {
    args.push("--lora", anatomy, String(ANATOMY_LORA_SCALE));
  }
  // 图像条件生成：把参考图路径交给 --image-paths（仅支持参考图的模型）
  if (def.supportsRefs !== false && referencePaths.length > 0) {
    args.push("--image-paths", ...referencePaths);
  }
  return args;
}

/**
 * 定位 mflux 可执行文件。优先配置的完整路径，其次常见安装位置，最后交给 PATH。
 * （Finder 双击启动的进程 PATH 可能不含 ~/.local/bin，所以显式找。）
 */
export function resolveMfluxBin(configured: string, command: string): string {
  const explicit = configured.trim();
  if (explicit) return explicit;
  const envBin = process.env.MFLUX_BIN;
  if (envBin && envBin.trim()) return envBin.trim();
  const candidates = [
    path.join(os.homedir(), ".local", "bin", command),
    `/opt/homebrew/bin/${command}`,
    `/usr/local/bin/${command}`,
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      /* ignore */
    }
  }
  return command; // 交给 PATH
}

export interface GenerateInput {
  prompt: string;
  /** 参考图（图像条件生成）；空则纯文生图 */
  referencePaths?: string[];
  /** R18 已开启：挂内置 NSFW LoRA（SFW 不挂） */
  adult?: boolean;
  signal?: AbortSignal;
  /** 请求预览框确认后：显式选择后端（不改动已保存设置） */
  backend?: ImageConfig["backend"];
  /** Venice / 自定义 API 的模型覆盖 */
  model?: string;
  /** 本次生成的宽高（覆盖设置） */
  width?: number;
  height?: number;
  /** Venice 参考图编辑的画幅 */
  aspectRatio?: string;
  negativePrompt?: string;
  /** Venice safe_mode：true=模糊成人内容；false=不模糊（R18 默认） */
  safeMode?: boolean;
}

/** 首次运行要下模型（约 15GB），给足超时 */
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

export async function generateImage(
  cfg: Pick<
    ImageConfig,
    | "model"
    | "steps"
    | "width"
    | "height"
    | "quantize"
    | "mfluxBin"
    | "hfEndpoint"
    | "backend"
    | "apiBaseUrl"
    | "apiKey"
    | "apiModel"
  > & {
    loraPath?: string;
    loraScale?: number;
    loraModel?: string;
    loraTrigger?: string;
    veniceApiKey?: string;
    veniceModel?: string;
  },
  input: GenerateInput,
): Promise<Buffer> {
  const backend = input.backend ?? cfg.backend;
  // 自定义生图接口：直接走 OpenAI 兼容后端，语义与本地 mflux 无关
  if (backend === "api") {
    return generateImageViaApi(
      {
        ...cfg,
        apiModel: input.model ?? cfg.apiModel,
        width: input.width ?? cfg.width,
        height: input.height ?? cfg.height,
      },
      { prompt: input.prompt, signal: input.signal },
    );
  }
  // Venice API：文生图 / 参考图编辑（模型决定走哪个端点）
  if (backend === "venice") {
    return generateVeniceImage(
      {
        veniceApiKey: cfg.veniceApiKey ?? "",
        veniceModel: cfg.veniceModel ?? DEFAULT_VENICE_MODEL_ID,
        width: cfg.width,
        height: cfg.height,
      },
      {
        prompt: input.prompt,
        model: input.model,
        width: input.width,
        height: input.height,
        aspectRatio: input.aspectRatio,
        negativePrompt: input.negativePrompt,
        safeMode: input.safeMode ?? !input.adult,
        referencePaths: input.referencePaths,
        signal: input.signal,
      },
    );
  }
  const def = modelDef(cfg.model);
  const useRefs = def.supportsRefs !== false && (input.referencePaths?.length ?? 0) > 0;
  const command = useRefs ? def.editCommand : def.command;
  // 参考图走 edit 命令；显式配置的路径只对纯文生图命令生效，edit 命令按名自动探测
  const bin = useRefs ? resolveMfluxBin("", command) : resolveMfluxBin(cfg.mfluxBin, command);
  const outPath = path.join(os.tmpdir(), `ngplus-scene-${randomUUID()}.png`);
  const seed = Math.floor(Math.random() * 2_147_483_647);
  // LoRA 触发词：挂 LoRA 时追加在提示词最前（不改变 buildScenePrompt 的固定风格前缀）
  const prompt = input.adult
    ? applyLoraTrigger(input.prompt, cfg.loraPath, cfg.loraTrigger)
    : input.prompt;
  const localModel = localFluxModelDir();
  const anatomy = anatomyLoraPath();
  const anatomyUsable = fs.existsSync(anatomy) && anatomy !== cfg.loraPath ? anatomy : null;
  const args = buildMfluxArgs(cfg, prompt, outPath, seed, input.referencePaths, {
    adult: Boolean(input.adult),
    model: localModel ?? undefined,
    anatomyLoraPath: anatomyUsable,
  });

  // 注入 HF 端点：mflux 底层用 huggingface_hub，读 HF_ENDPOINT 决定下载地址。
  // 指向国内镜像即可免 VPN 下载模型。
  // 注意：huggingface_hub 2.0 默认走 Xet，而 Xet 会绕过 HF_ENDPOINT 直连 AWS CDN
  // （国内会失败），必须关掉才会走镜像。
  const env = { ...process.env } as NodeJS.ProcessEnv;
  if (cfg.hfEndpoint) env.HF_ENDPOINT = cfg.hfEndpoint;
  env.HF_HUB_DISABLE_XET = "1";
  // 走国内 HF 镜像直连：清掉代理环境变量，避免误用用户的 SOCKS/HTTP 代理
  // （会把模型下载流量算到用户的代理额度上；且 SOCKS 代理还要求 mflux 装 socksio）。
  for (const k of [
    "all_proxy",
    "ALL_PROXY",
    "http_proxy",
    "HTTP_PROXY",
    "https_proxy",
    "HTTPS_PROXY",
    // 本机 NO_PROXY 常含 `[::1]`；httpx 解析它时会在 normalize_port 直接抛 InvalidURL。
    // 既然已经决定直连 HF 镜像，就把它一并清掉。
    "no_proxy",
    "NO_PROXY",
  ]) {
    delete env[k];
  }

  try {
    await execFileAsync(bin, args, {
      timeout: DEFAULT_TIMEOUT_MS,
      maxBuffer: 64 * 1024 * 1024,
      signal: input.signal,
      env,
    });
  } catch (e) {
    throw classifyMfluxError(e, bin);
  }

  try {
    const bytes = fs.readFileSync(outPath);
    if (bytes.length === 0) throw new Error("empty");
    return bytes;
  } catch {
    throw new ImageBackendError("mflux 没有产出图片（可能被中断或内存不足）。");
  } finally {
    fs.rmSync(outPath, { force: true });
  }
}
