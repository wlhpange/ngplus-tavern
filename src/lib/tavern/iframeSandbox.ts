/**
 * 酒馆 P2-3：沙箱 iframe 前端卡（交互控件）的纯函数与 postMessage 协议。
 *
 * 安全边界：
 * - 仅识别 Markdown 围栏代码块（``` / ~~~，最多 3 个前导空格）中的 tavern-frame /
 *   tavern-iframe；普通代码块、行内代码、未闭合围栏都按原 Markdown 保留。
 * - iframe 只能是 sandbox="allow-scripts"（无 allow-same-origin），srcdoc 里第一条
 *   就是 default-src 'none' 的 CSP：禁外联、禁 frame/object、禁表单、禁 base。
 * - 所有进出的 postMessage 都带 channel / version / nonce；host 侧再校验 event.source。
 * - 这里不碰 DOM / React / 网络；任何非法输入都不抛异常，只用 null / 错误文档兜底。
 */

export const TAVERN_FRAME_CHANNEL = "ngplus-tavern-frame";
export const TAVERN_FRAME_VERSION = 1;

/** 每条消息最多渲染的 frame 数（超出的转成 Markdown 错误提示） */
export const MAX_FRAMES_PER_MESSAGE = 4;
/** 单个 frame 的 source 最大字符数 */
export const MAX_FRAME_SOURCE_CHARS = 120_000;

export const MIN_FRAME_HEIGHT = 80;
export const MAX_FRAME_HEIGHT = 1200;
export const DEFAULT_FRAME_HEIGHT = 160;

/** TavernFrame.send(text) 允许的最大文本长度（trim 后计算） */
export const MAX_SEND_TEXT = 2000;
export const MAX_FRAME_ERROR_LENGTH = 200;
export const MAX_FRAME_TITLE_CHARS = 80;

/** 每次挂载由 crypto.getRandomValues 生成的小写 32 位 hex nonce */
export const FRAME_NONCE_PATTERN = /^[a-f0-9]{32}$/;

/** host 页面订阅已校验 frame 动作的 window CustomEvent 名称 */
export const TAVERN_FRAME_ACTION_EVENT = "ngplus:tavern-frame-action";

/** host 视口内的默认标题（title 缺省 / 全空白时） */
export const FALLBACK_FRAME_TITLE = "交互卡片";

/** 超限 frame 不渲染，替换为纯文本 Markdown 提示（固定文案，不含用户 source） */
export const FRAME_SOURCE_TOO_LARGE_NOTICE = "[iframe 卡片内容过大，已跳过]";
export const FRAME_LIMIT_NOTICE = "[iframe 卡片数量超过上限，已跳过]";

export type FrameSegment =
  | { kind: "markdown"; text: string }
  | { kind: "frame"; source: string; title?: string; index: number };

export type FrameAction =
  | { kind: "ready" }
  | { kind: "send"; text: string }
  | { kind: "setHeight"; height: number }
  | { kind: "error"; message: string };

/** iframe 内可用的唯一 host 能力面（由静态桥接脚本挂到 window.TavernFrame） */
export type TavernFrameApi = {
  send: (text: string) => boolean;
  setHeight: (height: number) => boolean;
};

export type SplitTavernFrameBlocksResult = {
  segments: FrameSegment[];
  errors: string[];
};

export type BuildTavernFrameSrcdocOptions = {
  source: string;
  nonce: string;
  title?: string;
};

/** 把字符串压成单行、有限长度的展示标题；非字符串 / 空白返回 ""。 */
export function normalizeFrameTitle(value: unknown): string {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const chars = Array.from(cleaned);
  if (chars.length <= MAX_FRAME_TITLE_CHARS) return cleaned;
  return chars.slice(0, MAX_FRAME_TITLE_CHARS).join("");
}

/** 把任意数值钳制到 [MIN_FRAME_HEIGHT, MAX_FRAME_HEIGHT] 的整数；非法回退 fallback。 */
export function clampFrameHeight(value: unknown, fallback: number = DEFAULT_FRAME_HEIGHT): number {
  const base =
    typeof fallback === "number" && Number.isFinite(fallback)
      ? Math.round(fallback)
      : DEFAULT_FRAME_HEIGHT;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return Math.min(MAX_FRAME_HEIGHT, Math.max(MIN_FRAME_HEIGHT, base));
  }
  return Math.min(MAX_FRAME_HEIGHT, Math.max(MIN_FRAME_HEIGHT, Math.round(value)));
}

type SourceLine = { start: number; end: number; next: number; body: string };

function splitSourceLines(text: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    if (newline < 0) {
      let end = text.length;
      if (end > start && text[end - 1] === "\r") end -= 1;
      lines.push({ start, end, next: text.length, body: text.slice(start, end) });
      break;
    }
    let end = newline;
    if (end > start && text[end - 1] === "\r") end -= 1;
    lines.push({ start, end, next: newline + 1, body: text.slice(start, end) });
    start = newline + 1;
  }
  return lines;
}

const OPEN_FENCE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const CLOSE_FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

const FRAME_FENCE_LANGS = new Set(["tavern-frame", "tavern-iframe"]);

/** 解析 info string：第一个 token 是语言，余下可为 title="..." / title='...' / 自由标题。 */
function parseFrameFenceInfo(infoText: string): { lang: string; title?: string } {
  const info = infoText.trim();
  if (!info) return { lang: "" };
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(info);
  if (!match) return { lang: "" };
  const lang = match[1].toLowerCase();
  if (!FRAME_FENCE_LANGS.has(lang)) return { lang };
  const rest = (match[2] ?? "").trim();
  if (!rest) return { lang };
  const quoted = /^title\s*=\s*(?:"([^"]*)"|'([^']*)')(?:\s+[\s\S]*)?$/i.exec(rest);
  if (quoted) {
    const title = normalizeFrameTitle(quoted[1] ?? quoted[2] ?? "");
    return title ? { lang, title } : { lang };
  }
  const bare = /^title\s*=\s*([^\s]+)(?:\s+[\s\S]*)?$/i.exec(rest);
  const title = normalizeFrameTitle(bare ? bare[1] : rest);
  return title ? { lang, title } : { lang };
}

/**
 * 在 Markdown 解析之前，把文本拆成 markdown / frame 段。
 *
 * - 只认整行的 fenced code block：<=3 个前导空格 + 三个及以上 ` 或 ~ + info string。
 * - 第一个 info token（大小写不敏感）为 tavern-frame / tavern-iframe 才是 frame。
 * - 必须找到同字符、长度不短于开启围栏的闭合行；未闭合围栏（及其后的内容）按原文
 *   作为 markdown 保留。非 frame 的围栏整块跳过，不会被误认。
 * - 超过 MAX_FRAME_SOURCE_CHARS / MAX_FRAMES_PER_MESSAGE 的 frame 不产出，
 *   在同一位置插入固定的纯文本提示，并把原因写入 errors。
 * - 一个 frame 都没有时原样返回单个 markdown 段（逐字符零影响）。
 */
export function splitTavernFrameBlocks(text: string): SplitTavernFrameBlocksResult {
  if (typeof text !== "string") {
    return { segments: [], errors: ["tavern-frame split skipped: text is not a string"] };
  }
  if (!text) {
    return { segments: [{ kind: "markdown", text }], errors: [] };
  }

  const lines = splitSourceLines(text);
  const segments: FrameSegment[] = [];
  const errors: string[] = [];
  let markdownBuffer = "";
  let cursor = 0;
  let frameOrdinal = 0;
  let sawFrameBlock = false;

  const flushMarkdown = (): void => {
    if (markdownBuffer.trim().length > 0) {
      segments.push({ kind: "markdown", text: markdownBuffer });
    }
    markdownBuffer = "";
  };

  let lineIndex = 0;
  while (lineIndex < lines.length) {
    const line = lines[lineIndex];
    const open = OPEN_FENCE_RE.exec(line.body);
    if (!open) {
      lineIndex += 1;
      continue;
    }
    const fence = open[2];
    const fenceChar = fence[0];
    const infoText = open[3];
    // CommonMark：反引号围栏的 info string 不能含反引号（避免把行内代码当成围栏）。
    if (fenceChar === "`" && infoText.includes("`")) {
      lineIndex += 1;
      continue;
    }

    let closeIndex = -1;
    for (let probe = lineIndex + 1; probe < lines.length; probe += 1) {
      const close = CLOSE_FENCE_RE.exec(lines[probe].body);
      if (close && close[1][0] === fenceChar && close[1].length >= fence.length) {
        closeIndex = probe;
        break;
      }
    }
    if (closeIndex < 0) {
      // 未闭合围栏：按 CommonMark 它吞掉剩余全文，这里不提取为 frame，原样保留。
      break;
    }

    const info = parseFrameFenceInfo(infoText);
    if (!FRAME_FENCE_LANGS.has(info.lang)) {
      lineIndex = closeIndex + 1;
      continue;
    }

    sawFrameBlock = true;
    frameOrdinal += 1;
    markdownBuffer += text.slice(cursor, line.start);

    let source = text.slice(line.next, lines[closeIndex].start);
    if (source.endsWith("\r\n")) source = source.slice(0, -2);
    else if (source.endsWith("\n")) source = source.slice(0, -1);

    const blockEnd = lines[closeIndex].end;

    if (source.length > MAX_FRAME_SOURCE_CHARS) {
      markdownBuffer += FRAME_SOURCE_TOO_LARGE_NOTICE;
      errors.push(
        "tavern-frame skipped: source length " + source.length + " exceeds " + MAX_FRAME_SOURCE_CHARS,
      );
    } else if (frameOrdinal > MAX_FRAMES_PER_MESSAGE) {
      markdownBuffer += FRAME_LIMIT_NOTICE;
      errors.push(
        "tavern-frame skipped: more than " + MAX_FRAMES_PER_MESSAGE + " frames in one message",
      );
    } else {
      flushMarkdown();
      const segment: FrameSegment = {
        kind: "frame",
        source,
        index: frameOrdinal - 1,
      };
      if (info.title) segment.title = info.title;
      segments.push(segment);
    }

    cursor = blockEnd;
    lineIndex = closeIndex + 1;
  }

  if (!sawFrameBlock) {
    return { segments: [{ kind: "markdown", text }], errors: [] };
  }

  markdownBuffer += text.slice(cursor);
  flushMarkdown();
  return { segments, errors };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (Object.prototype.toString.call(value) !== "[object Object]") return false;
  const proto = Object.getPrototypeOf(value);
  if (proto === null) return true;
  const ctor = Object.prototype.hasOwnProperty.call(proto, "constructor")
    ? (proto as { constructor?: unknown }).constructor
    : undefined;
  return typeof ctor === "function" && ctor.name === "Object";
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

/**
 * 校验来自 iframe 的 postMessage 数据，返回归一化后的 FrameAction；非法返回 null。
 *
 * 必须同时满足：plain object；channel/version/nonce 严格匹配；type（也兼容 kind）
 * 在 ready/send/setHeight/error 白名单内。未知字段一律忽略（不会被带回 action）。
 * send.text 去首尾空白后 1..2000；height 必须是有限数，四舍五入后 80..1200；
 * error.message 必须是长度 <=200 的字符串。任何异常都吞掉并返回 null。
 */
export function validateFrameAction(raw: unknown, expectedNonce: string): FrameAction | null {
  try {
    if (typeof expectedNonce !== "string" || !FRAME_NONCE_PATTERN.test(expectedNonce)) return null;
    if (!isPlainObject(raw)) return null;
    if (own(raw, "channel") !== TAVERN_FRAME_CHANNEL) return null;
    if (own(raw, "version") !== TAVERN_FRAME_VERSION) return null;
    if (own(raw, "nonce") !== expectedNonce) return null;

    const hasType = Object.prototype.hasOwnProperty.call(raw, "type");
    const hasKind = Object.prototype.hasOwnProperty.call(raw, "kind");
    const rawType = hasType ? raw.type : undefined;
    const rawKind = hasKind ? raw.kind : undefined;
    if (hasType && hasKind && rawType !== rawKind) return null;
    const type = hasType ? rawType : rawKind;
    if (typeof type !== "string") return null;

    switch (type) {
      case "ready":
        return { kind: "ready" };
      case "send": {
        const text = own(raw, "text");
        if (typeof text !== "string") return null;
        const trimmed = text.trim();
        if (trimmed.length < 1 || trimmed.length > MAX_SEND_TEXT) return null;
        return { kind: "send", text: trimmed };
      }
      case "setHeight": {
        const height = own(raw, "height");
        if (typeof height !== "number" || !Number.isFinite(height)) return null;
        const rounded = Math.round(height);
        if (rounded < MIN_FRAME_HEIGHT || rounded > MAX_FRAME_HEIGHT) return null;
        return { kind: "setHeight", height: rounded };
      }
      case "error": {
        const message = own(raw, "message");
        if (typeof message !== "string" || message.length > MAX_FRAME_ERROR_LENGTH) return null;
        return { kind: "error", message };
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** CSP：默认全禁；只允许自带的 inline script/style 与 data: 图/字体。 */
export const TAVERN_FRAME_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
].join("; ");

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** HTML 属性值（双引号包裹）转义：单引号保持原样，便于 CSP 文本/测试保持可读。 */
function escapeHtmlAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** JSON.stringify 之后把 < 转义，避免任何字符串提前闭合 <script>。 */
function jsStringLiteral(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeDocumentText(value: string): string {
  return escapeHtml(value).replace(/\u2028/g, "&#x2028;").replace(/\u2029/g, "&#x2029;");
}

/**
 * 静态可信桥接脚本：nonce 先过 32hex 校验，再经 JSON.stringify + < 转义后嵌入。
 * 用户 source 不进入脚本；桥接只暴露 TavernFrame.send / setHeight。
 */
const BRIDGE_SCRIPT_TEMPLATE = `(function () {
  "use strict";
  var TAVERN_FRAME_CHANNEL = "ngplus-tavern-frame";
  var TAVERN_FRAME_VERSION = 1;
  var TAVERN_FRAME_NONCE = __TAVERN_FRAME_NONCE__;
  var MAX_SEND_TEXT = 2000;
  var MIN_HEIGHT = 80;
  var MAX_HEIGHT = 1200;

  function post(type, fields) {
    var message = {
      channel: TAVERN_FRAME_CHANNEL,
      version: TAVERN_FRAME_VERSION,
      nonce: TAVERN_FRAME_NONCE,
      type: type
    };
    if (fields) {
      for (var key in fields) {
        if (Object.prototype.hasOwnProperty.call(fields, key)) message[key] = fields[key];
      }
    }
    try {
      window.parent.postMessage(message, "*");
    } catch (err) {}
  }

  function roundHeight(height) {
    if (typeof height !== "number" || !isFinite(height)) return null;
    var rounded = Math.round(height);
    if (rounded < MIN_HEIGHT || rounded > MAX_HEIGHT) return null;
    return rounded;
  }

  var api = {
    send: function (text) {
      if (typeof text !== "string" || text.length > MAX_SEND_TEXT) return false;
      post("send", { text: text });
      return true;
    },
    setHeight: function (height) {
      var rounded = roundHeight(height);
      if (rounded === null) return false;
      post("setHeight", { height: rounded });
      return true;
    }
  };
  try {
    Object.freeze(api);
    Object.defineProperty(window, "TavernFrame", {
      value: api,
      configurable: false,
      enumerable: true,
      writable: false
    });
  } catch (err) {
    window.TavernFrame = api;
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    if (data.channel !== TAVERN_FRAME_CHANNEL) return;
    if (data.version !== TAVERN_FRAME_VERSION) return;
    if (data.nonce !== TAVERN_FRAME_NONCE) return;
    if (data.type === "hostReady") {
      try {
        window.dispatchEvent(new CustomEvent("tavern-frame:host-ready"));
      } catch (err) {}
    }
  });

  function notifyError(message) {
    var text = typeof message === "string" && message ? message : "卡片脚本错误";
    post("error", { message: text.slice(0, 200) });
  }
  // sandbox 已禁 top navigation / popup；Chrome 不执行 CSP navigate-to，因此顺手在
  // 捕获阶段拦掉会让本 iframe 自身跳到外链的 <a href> 点击与表单提交，
  // 并用 MutationObserver 清掉会触发导航的 meta refresh。
  document.addEventListener("click", function (event) {
    var node = event.target;
    while (node && node !== document) {
      if (node.tagName && String(node.tagName).toUpperCase() === "A" && node.getAttribute) {
        var href = node.getAttribute("href") || "";
        if (href.charAt(0) !== "#") event.preventDefault();
        return;
      }
      node = node.parentNode;
    }
  }, true);
  document.addEventListener("submit", function (event) {
    event.preventDefault();
  }, true);
  try {
    var refreshObserver = new MutationObserver(function () {
      var metas = document.querySelectorAll("meta[http-equiv]");
      for (var i = 0; i < metas.length; i += 1) {
        if (String(metas[i].getAttribute("http-equiv") || "").toLowerCase() === "refresh") {
          metas[i].remove();
        }
      }
    });
    refreshObserver.observe(document.documentElement, { childList: true, subtree: true });
  } catch (err) {}

  window.addEventListener("error", function (event) {
    notifyError(event && event.message);
  });
  window.addEventListener("unhandledrejection", function (event) {
    var reason = event ? event.reason : "";
    notifyError(reason && typeof reason.message === "string" ? reason.message : String(reason || ""));
  });

  // 延迟到 DOMContentLoaded 之后再补发一次 ready，避免 host 的监听器晚于本脚本挂载。
  post("ready");
  document.addEventListener("DOMContentLoaded", function () {
    post("ready");
  });
  window.addEventListener("load", function () {
    post("ready");
  });
})();`;

function buildSafeErrorDocument(reason: string): string {
  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta http-equiv="Content-Security-Policy" content="' + escapeHtmlAttribute(TAVERN_FRAME_CSP) + '">',
    '<meta charset="utf-8">',
    "<title>交互卡片不可用</title>",
    "</head>",
    "<body>",
    '<p role="alert">交互卡片不可用：' + escapeDocumentText(reason) + "</p>",
    "</body>",
    "</html>",
  ].join("");
}

/**
 * 构造 sandbox iframe 的 srcdoc。
 *
 * - nonce 必须是 /^[a-f0-9]{32}$/，否则返回安全的错误文档（不抛异常）。
 * - source 必须是 string 且 <= MAX_FRAME_SOURCE_CHARS；否则返回同样的错误文档。
 * - 完整 HTML：head 第一项为 CSP meta，随后是转义后的 <title>，再是静态桥接脚本；
 *   source 原样放 body（其资源/网络受 CSP + sandbox 限制）。
 */
export function buildTavernFrameSrcdoc(opts: BuildTavernFrameSrcdocOptions): string {
  if (!opts || typeof opts !== "object") {
    return buildSafeErrorDocument("invalid options");
  }
  const nonce = (opts as { nonce?: unknown }).nonce;
  if (typeof nonce !== "string" || !FRAME_NONCE_PATTERN.test(nonce)) {
    return buildSafeErrorDocument("invalid frame nonce");
  }
  const source = (opts as { source?: unknown }).source;
  if (typeof source !== "string") {
    return buildSafeErrorDocument("frame source is not a string");
  }
  if (source.length > MAX_FRAME_SOURCE_CHARS) {
    return buildSafeErrorDocument(
      "frame source exceeds " + MAX_FRAME_SOURCE_CHARS + " characters",
    );
  }

  const title = normalizeFrameTitle(opts.title) || FALLBACK_FRAME_TITLE;
  const nonceLiteral = jsStringLiteral(nonce);
  const bridge = BRIDGE_SCRIPT_TEMPLATE.replace("__TAVERN_FRAME_NONCE__", nonceLiteral);

  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta http-equiv="Content-Security-Policy" content="' + escapeHtmlAttribute(TAVERN_FRAME_CSP) + '">',
    '<meta charset="utf-8">',
    "<title>" + escapeDocumentText(title) + "</title>",
    "<script>" + bridge + "</script>",
    "</head>",
    "<body>" + source + "</body>",
    "</html>",
  ].join("");
}
