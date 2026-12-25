"use client";

import {
  DEFAULT_TIMEOUT_MS,
  MAX_INPUT_JSON_CHARS,
  MAX_SCRIPT_CHARS,
  MAX_TIMEOUT_MS,
  SANDBOX_CHANNEL,
  SANDBOX_NONCE_PATTERN,
  SANDBOX_VERSION,
  buildSandboxInput,
  buildScriptSandboxSrcdoc,
  validateSandboxReadyMessage,
  validateSandboxResult,
  type SandboxInput,
  type SandboxResult,
} from "./scriptSandbox";

/**
 * P2-2 浏览器端沙箱运行器：
 * - 每次运行创建隐藏 iframe（sandbox="allow-scripts" 仅此一个 token、无 allow-same-origin）、
 *   nonce 一次性、超时由宿主强制移除 iframe（其浏览上下文与 Worker 一并销毁）；
 * - 只接受 event.source === iframe.contentWindow 且通过 validateSandboxResult 的消息；
 * - 使用 buildSandboxInput 再次收窄传入数据（即便调用方误传多余字段也不会进 iframe）；
 * - 不 eval / 不 new Function；非浏览器调用直接返回可控错误。
 *
 * 返回语义：
 * - { ok: true, result, elapsedMs }：成功收到并校验沙箱结果；脚本自身失败时 result.ok=false；
 * - { ok: false, error }：参数/环境/超时等宿主侧失败，未得到可用结果。
 */

export interface RunSandboxOptions {
  scriptSource: string;
  input: SandboxInput;
  timeoutMs?: number;
  /** 测试可注入 32 位小写 hex；默认用 crypto.getRandomValues 生成。 */
  nonce?: string;
}

export type RunSandboxScriptOutcome =
  | { ok: true; result: SandboxResult; elapsedMs: number }
  | { ok: false; error: string };

function clockNow(): number {
  try {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      return performance.now();
    }
  } catch {
    // ignore
  }
  return Date.now();
}

function makeNonce(): string | null {
  try {
    if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function") {
      return null;
    }
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let out = "";
    for (let i = 0; i < bytes.length; i += 1) {
      out += bytes[i].toString(16).padStart(2, "0");
    }
    return SANDBOX_NONCE_PATTERN.test(out) ? out : null;
  } catch {
    return null;
  }
}

function normalizeTimeout(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(value)));
}

export async function runSandboxScript(opts: RunSandboxOptions): Promise<RunSandboxScriptOutcome> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { ok: false, error: "沙箱仅在浏览器中运行" };
  }
  if (!opts || typeof opts !== "object" || typeof opts.scriptSource !== "string") {
    return { ok: false, error: "缺少脚本源码" };
  }
  const scriptSource = opts.scriptSource;
  if (scriptSource.length > MAX_SCRIPT_CHARS) {
    return { ok: false, error: "脚本超过 " + MAX_SCRIPT_CHARS + " 字符上限，未执行" };
  }

  let nonce: string;
  if (opts.nonce !== undefined) {
    if (typeof opts.nonce !== "string" || !SANDBOX_NONCE_PATTERN.test(opts.nonce)) {
      return { ok: false, error: "沙箱 nonce 无效" };
    }
    nonce = opts.nonce;
  } else {
    const generated = makeNonce();
    if (!generated) return { ok: false, error: "无法生成安全随机数，未启动沙箱" };
    nonce = generated;
  }

  // 先按调用方传入的原始 input 测量：序列化超过 60000 直接失败，不创建 iframe。
  if (opts.input === undefined) return { ok: false, error: "缺少沙箱输入" };
  try {
    const rawSerialized = JSON.stringify(opts.input);
    if (typeof rawSerialized !== "string") return { ok: false, error: "沙箱输入无法序列化" };
    if (rawSerialized.length > MAX_INPUT_JSON_CHARS) {
      return { ok: false, error: "沙箱输入超过上限，未执行" };
    }
  } catch {
    return { ok: false, error: "沙箱输入无法序列化" };
  }

  let safeInput: SandboxInput;
  let inputJson: string;
  try {
    safeInput = buildSandboxInput(opts.input);
    const serialized = JSON.stringify(safeInput);
    if (typeof serialized !== "string") return { ok: false, error: "沙箱输入无法序列化" };
    inputJson = serialized;
  } catch {
    return { ok: false, error: "沙箱输入无法序列化" };
  }
  if (inputJson.length > MAX_INPUT_JSON_CHARS) {
    return { ok: false, error: "沙箱输入超过上限，未执行" };
  }

  let srcdoc: string;
  try {
    srcdoc = buildScriptSandboxSrcdoc({ nonce });
  } catch {
    return { ok: false, error: "沙箱初始化失败" };
  }

  const timeoutMs = normalizeTimeout(opts.timeoutMs);

  return new Promise<RunSandboxScriptOutcome>((resolve) => {
    let settled = false;
    let started = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let iframe: HTMLIFrameElement | null = null;
    const startedAt = clockNow();

    const elapsed = (): number => Math.max(0, Math.round(clockNow() - startedAt));

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      try {
        window.removeEventListener("message", onMessage);
      } catch {
        // ignore
      }
      try {
        if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe);
      } catch {
        // ignore
      }
      iframe = null;
    };

    const settle = (outcome: RunSandboxScriptOutcome): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const fail = (error: string): void => settle({ ok: false, error });

    function onMessage(event: MessageEvent): void {
      if (settled || !iframe) return;
      // 只信任我们自己的 iframe 窗口；opaque sandbox 的 event.origin 是 "null" 字符串，不可用作身份。
      if (event.source !== iframe.contentWindow) return;
      const data: unknown = event.data;
      if (validateSandboxReadyMessage(data, nonce)) {
        if (started) return;
        started = true;
        try {
          const target = iframe.contentWindow;
          if (!target) {
            fail("沙箱窗口不可用");
            return;
          }
          // iframe 是 opaque origin，targetOrigin 只能是 "*"；消息只发给这个受 sandbox 约束的窗口，
          // 内容仅为脚本源码与已收窄的只读输入快照（不含密钥/会话 id/用户 id/路径）。
          target.postMessage(
            {
              channel: SANDBOX_CHANNEL,
              version: SANDBOX_VERSION,
              nonce,
              type: "start",
              scriptSource,
              inputJson,
            },
            "*",
          );
        } catch {
          fail("无法向沙箱发送脚本");
        }
        return;
      }
      const result = validateSandboxResult(data, nonce);
      if (!result) return; // 非法/超限/错 nonce 的消息直接忽略，等待合法结果或超时
      settle({ ok: true, result, elapsedMs: elapsed() });
    }

    try {
      timer = setTimeout(() => {
        // 移除 iframe 会销毁其浏览上下文与 Worker；这是最强制的超时终止手段。
        fail("沙箱脚本超时（已终止）");
      }, timeoutMs);
      window.addEventListener("message", onMessage);
      const frame = document.createElement("iframe");
      iframe = frame;
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("aria-hidden", "true");
      frame.setAttribute("tabindex", "-1");
      frame.setAttribute("title", "NG+ 脚本沙箱");
      frame.setAttribute("referrerpolicy", "no-referrer");
      frame.referrerPolicy = "no-referrer";
      frame.style.position = "fixed";
      frame.style.left = "0";
      frame.style.top = "0";
      frame.style.width = "0";
      frame.style.height = "0";
      frame.style.border = "0";
      frame.style.opacity = "0";
      frame.style.pointerEvents = "none";
      frame.srcdoc = srcdoc;
      const host = document.body ?? document.documentElement;
      if (!host) {
        fail("文档尚未就绪，无法启动沙箱");
        return;
      }
      host.appendChild(frame);
    } catch {
      fail("无法创建沙箱 iframe");
    }
  });
}
