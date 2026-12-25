/**
 * P2-2 脚本沙箱：纯协议 / 只读输入快照 / iframe 桥与 Worker 源码构造 / 结果校验。
 *
 * 安全模型（分层）：
 * 1. 外层 iframe: sandbox="allow-scripts"（绝不加 allow-same-origin）+ 静态 srcdoc 桥
 *    + CSP（default-src 'none'，connect-src 'none'，只允许 inline/blob 脚本与 blob Worker）。
 *    桥不含任何用户脚本/输入；脚本源码和输入由 host 通过带 nonce 的 postMessage 传入。
 * 2. iframe 桥把用户脚本嵌进 Blob Worker 并只转发结构受限的结果（带每轮随机 marker）。
 * 3. Worker 内 TavernSandbox 只暴露只读 input、setVariable(s)/patch、display、log；
 *    网络/存储/宿主全局被遮蔽并由 CSP 兜底；超时由宿主直接移除 iframe 终止。
 * 4. Worker 内的数量/长度限制只是明确报错与体验保护；权威校验在宿主 validateSandboxResult
 *    与服务端 variableService.applyScriptVariablePatch（字段注册表、revision、source=user 保护）。
 *
 * 本模块所有导出函数永不抛：buildScriptSandboxSrcdoc / buildScriptWorkerSource 对非法参数
 * 返回锁定文档 / 惰性错误 Worker（不含用户代码）；其余函数坏输入返回 null / 空安全值。
 */

export const SANDBOX_CHANNEL = "ngplus-script-sandbox";
export const SANDBOX_VERSION = 1 as const;
export const SANDBOX_NONCE_PATTERN = /^[a-f0-9]{32}$/;
export const MAX_SCRIPT_CHARS = 100000;
export const MAX_INPUT_MESSAGES = 12;
export const MAX_INPUT_MESSAGE_CHARS = 2000;
export const MAX_INPUT_JSON_CHARS = 60000;
export const MAX_RESULT_PATCHES = 16;
export const MAX_DISPLAY_TEXT = 2000;
export const MAX_LOG_LINES = 20;
export const MAX_LOG_LINE_CHARS = 500;
export const DEFAULT_TIMEOUT_MS = 2000;
export const MAX_TIMEOUT_MS = 5000;
export const MAX_RESULT_VALUE_CHARS = 8000;
export const MAX_PATCH_KEY_CHARS = 64;
export const MAX_ERROR_CHARS = 300;
export const MAX_VALIDATED_ERROR_CHARS = 500;
export const MAX_RESULT_JSON_CHARS = 60000;
/** 宿主收到的整条结果信封（含 channel/version/nonce/type）允许比 result 本体多出的开销。 */
export const MAX_RESULT_MESSAGE_CHARS = MAX_RESULT_JSON_CHARS + 2048;
export const MAX_WORKER_INPUT_CHARS = 60000;
export const WORKER_RESULT_TYPE = "ngplus-script-result";
export const WORKER_INPUT_TYPE = "ngplus-script-input";
export const MAX_INPUT_FIELDS = 64;
export const MAX_CHAR_NAME_CHARS = 200;
/** 启动失败时桥返回的原始结果大小上限（由 validateSandboxResult 最终再校验）。 */

const FORBIDDEN_INPUT_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);

/** 参数非法时返回的锁定文档：CSP 全面禁止脚本/Worker，不含桥与 nonce，什么都不会执行。 */
const LOCKED_SANDBOX_SRCDOC =
  "<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"utf-8\">\n" +
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'none'; worker-src 'none'; connect-src 'none'; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'\">\n" +
  "<meta name=\"referrer\" content=\"no-referrer\">\n<title>NG+ 脚本沙箱不可用</title>\n</head>\n<body></body>\n</html>";

/** 参数非法时返回的惰性 Worker 源码：不嵌入任何用户代码，也不暴露 TavernSandbox。 */
const INERT_WORKER_SOURCE = [
  '\"use strict\";',
  "(function () {",
  '  var __scope = typeof globalThis !== "undefined" ? globalThis : null;',
  '  if (__scope && typeof __scope.postMessage === "function") {',
  '    __scope.onmessage = function () {',
  '      __scope.postMessage({ type: "ngplus-script-result", marker: "", result: { ok: false, error: "脚本参数无效" } });',
  "    };",
  "  }",
  "})();",
  "",
].join("\n");
const INVALID_MARKER = "ngplus-worker-invalid-marker";

export interface SandboxInputMessage {
  role: "user" | "assistant";
  content: string;
}

export interface SandboxInputField {
  key: string;
  label: string;
  kind: string;
  fallback: string;
  source?: "builtin" | "card";
}

/** 只读输入快照：只含角色名、最近对话、已注册字段表与对应变量值。 */
export interface SandboxInput {
  charName: string;
  messages: SandboxInputMessage[];
  variables: Record<string, string>;
  fields: SandboxInputField[];
}

export interface SandboxInputSource {
  charName?: unknown;
  messages?: unknown;
  variables?: unknown;
  fields?: unknown;
}

export interface SandboxPatch {
  key: string;
  value: string;
}

export type SandboxResult =
  | { ok: true; patches: SandboxPatch[]; display: string; logs: string[] }
  | { ok: false; error: string };

export interface SandboxStartMessage {
  channel: typeof SANDBOX_CHANNEL;
  version: typeof SANDBOX_VERSION;
  nonce: string;
  type: "start";
  scriptSource: string;
  inputJson: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  try {
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  } catch {
    return false;
  }
}

function jsonLength(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? text.length : Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function emptySandboxInput(): SandboxInput {
  return { charName: "", messages: [], variables: {}, fields: [] };
}

/**
 * 构造传给沙箱的只读输入快照（只保留白名单信息，绝不透传整个对象）：
 * - charName：字符串，最多 200 字符；
 * - fields：最多 64 个合法字段（key 1..64，去重；拒绝 __proto__ / constructor / prototype）；
 * - variables：只取 fields 里注册的 key，且值必须是 string，每个截断到 8000；
 * - messages：从尾部取最近 12 条 role 为 user/assistant 且 content 为 string 的消息，
 *   每条 content 截断到 2000；非法角色直接跳过（system/tool/坏对象）；
 * - 序列化超过 60000 时：先丢弃最旧消息，再逐步截短变量值/fallback/label，
 *   再丢弃末尾字段，最后是 charName；仍超限返回空安全快照。绝不抛。
 */
export function buildSandboxInput(source: SandboxInputSource | null | undefined): SandboxInput {
  try {
    if (!source || typeof source !== "object") return emptySandboxInput();
    const charName =
      typeof source.charName === "string" ? source.charName.slice(0, MAX_CHAR_NAME_CHARS) : "";
    const fields: SandboxInputField[] = [];
    const seenFields = new Set<string>();
    const rawFields = Array.isArray(source.fields) ? source.fields : [];
    for (let i = 0; i < rawFields.length && fields.length < MAX_INPUT_FIELDS; i += 1) {
      const rawField = rawFields[i];
      if (!rawField || typeof rawField !== "object" || Array.isArray(rawField)) continue;
      const f = rawField as Record<string, unknown>;
      const key = f.key;
      if (
        typeof key !== "string" ||
        key.length === 0 ||
        key.length > MAX_PATCH_KEY_CHARS ||
        FORBIDDEN_INPUT_KEYS.has(key) ||
        seenFields.has(key)
      ) {
        continue;
      }
      seenFields.add(key);
      const kind = f.kind;
      const field: SandboxInputField = {
        key,
        label: typeof f.label === "string" ? f.label.slice(0, 120) : key,
        kind: typeof kind === "string" && kind.length > 0 ? kind.slice(0, 32) : "text",
        fallback:
          typeof f.fallback === "string" ? f.fallback.slice(0, MAX_RESULT_VALUE_CHARS) : "",
      };
      if (f.source === "builtin" || f.source === "card") field.source = f.source;
      fields.push(field);
    }

    const variables: Record<string, string> = {};
    const sourceVars = source.variables;
    if (
      sourceVars &&
      typeof sourceVars === "object" &&
      !Array.isArray(sourceVars)
    ) {
      const vars = sourceVars as Record<string, unknown>;
      for (const field of fields) {
        if (FORBIDDEN_INPUT_KEYS.has(field.key)) continue;
        let raw: unknown;
        try {
          raw = Object.prototype.hasOwnProperty.call(vars, field.key) ? vars[field.key] : undefined;
        } catch {
          continue;
        }
        if (typeof raw === "string") {
          variables[field.key] = raw.slice(0, MAX_RESULT_VALUE_CHARS);
        }
      }
    }

    const rawMessages = Array.isArray(source.messages) ? source.messages : [];
    const picked: SandboxInputMessage[] = [];
    for (
      let i = rawMessages.length - 1;
      i >= 0 && picked.length < MAX_INPUT_MESSAGES;
      i -= 1
    ) {
      const rawMessage = rawMessages[i];
      if (!rawMessage || typeof rawMessage !== "object" || Array.isArray(rawMessage)) continue;
      const m = rawMessage as Record<string, unknown>;
      if (m.role !== "user" && m.role !== "assistant") continue;
      if (typeof m.content !== "string") continue;
      picked.push({
        role: m.role,
        content: m.content.slice(0, MAX_INPUT_MESSAGE_CHARS),
      });
    }
    picked.reverse();

    const input: SandboxInput = { charName, messages: picked, variables, fields };
    const fits = (candidate: SandboxInput): boolean =>
      jsonLength(candidate) <= MAX_INPUT_JSON_CHARS;

    if (fits(input)) return input;

    // 1) 丢弃最旧消息，直到符合上限。
    const working: SandboxInput = input;
    while (working.messages.length > 0 && !fits(working)) {
      working.messages.shift();
    }
    if (fits(working)) return working;

    // 2) 逐步截短变量值（只影响极端大的会话；正常路径保持 8000 截断语义）。
    for (const cap of [4000, 2000, 1000, 500, 250, 100, 50, 0]) {
      if (fits(working)) return working;
      for (const key of Object.keys(working.variables)) {
        working.variables[key] = working.variables[key].slice(0, cap);
      }
    }
    if (fits(working)) return working;

    // 3) 截短字段 fallback 与 label。
    for (const cap of [1000, 200, 0]) {
      if (fits(working)) return working;
      for (const field of working.fields) field.fallback = field.fallback.slice(0, cap);
    }
    if (fits(working)) return working;
    for (const cap of [40, 16, 0]) {
      if (fits(working)) return working;
      for (const field of working.fields) field.label = field.label.slice(0, cap);
    }
    if (fits(working)) return working;

    // 4) 从末尾丢弃字段（同时移除对应变量）。
    while (working.fields.length > 0 && !fits(working)) {
      const removed = working.fields.pop();
      if (removed) delete working.variables[removed.key];
    }
    if (fits(working)) return working;

    // 5) 最后丢弃角色名；仍超限返回空安全快照。
    working.charName = "";
    if (fits(working)) return working;
    return emptySandboxInput();
  } catch {
    return emptySandboxInput();
  }
}

/**
 * 纯结果形状校验（不看协议信封）。该函数会被 Function.prototype.toString() 嵌进
 * iframe 桥，因此必须完全自包含：不引用外部 helper/常量（上限写成字面量）。
 * 合法返回只含白名单字段的新对象；任何坏形状/超限/超总大小返回 null，永不抛。
 */
export function validateWorkerResultShape(raw: unknown): SandboxResult | null {
  function isPlain(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    try {
      const proto = Object.getPrototypeOf(value);
      return proto === Object.prototype || proto === null;
    } catch {
      return false;
    }
  }
  function size(value: unknown): number {
    try {
      const text = JSON.stringify(value);
      return typeof text === "string" ? text.length : Infinity;
    } catch {
      return Infinity;
    }
  }
  try {
    if (!isPlain(raw)) return null;
    if (size(raw) > 60000) return null;
    if (raw.ok === true) {
      const patches = raw.patches;
      const display = raw.display;
      const logs = raw.logs;
      if (!Array.isArray(patches) || patches.length > 16) return null;
      if (typeof display !== "string" || display.length > 2000) return null;
      if (!Array.isArray(logs) || logs.length > 20) return null;
      const cleanPatches: { key: string; value: string }[] = [];
      for (let i = 0; i < patches.length; i += 1) {
        const item = patches[i];
        if (!isPlain(item)) return null;
        if (typeof item.key !== "string" || item.key.length === 0 || item.key.length > 64) return null;
        if (typeof item.value !== "string" || item.value.length > 8000) return null;
        cleanPatches.push({ key: item.key, value: item.value });
      }
      const cleanLogs: string[] = [];
      for (let j = 0; j < logs.length; j += 1) {
        const line = logs[j];
        if (typeof line !== "string" || line.length > 500) return null;
        cleanLogs.push(line);
      }
      return { ok: true, patches: cleanPatches, display: display, logs: cleanLogs };
    }
    if (raw.ok === false) {
      const error = raw.error;
      if (typeof error !== "string" || error.trim().length === 0 || error.length > 500) return null;
      return { ok: false, error: error };
    }
    return null;
  } catch {
    return null;
  }
}

/** 校验 Worker -> iframe 桥的内部消息（type=ngplus-script-result + result 形状）。 */
export function validateSandboxWorkerMessage(raw: unknown): SandboxResult | null {
  try {
    if (!isPlainRecord(raw) || raw.type !== WORKER_RESULT_TYPE) return null;
    return validateWorkerResultShape(raw.result);
  } catch {
    return null;
  }
}

/**
 * 校验 iframe 桥 -> 宿主的结果消息：
 * channel / version / nonce / type=result 必须精确匹配；result 必须通过形状与大小校验。
 * 额外字段被忽略；任何非法/超限返回 null（宿主应丢弃而不是当成功）。
 */
export function validateSandboxResult(raw: unknown, nonce: string): SandboxResult | null {
  try {
    if (typeof nonce !== "string" || !SANDBOX_NONCE_PATTERN.test(nonce)) return null;
    if (!isPlainRecord(raw)) return null;
    if (
      raw.channel !== SANDBOX_CHANNEL ||
      raw.version !== SANDBOX_VERSION ||
      raw.nonce !== nonce ||
      raw.type !== "result"
    ) {
      return null;
    }
    if (jsonLength(raw) > MAX_RESULT_MESSAGE_CHARS) return null;
    return validateWorkerResultShape(raw.result);
  } catch {
    return null;
  }
}

/** 校验宿主 -> iframe 桥的启动消息（持有 nonce 的一侧才会接受）。 */
export function validateSandboxStartMessage(raw: unknown, nonce: string): SandboxStartMessage | null {
  try {
    if (typeof nonce !== "string" || !SANDBOX_NONCE_PATTERN.test(nonce)) return null;
    if (!isPlainRecord(raw)) return null;
    if (
      raw.channel !== SANDBOX_CHANNEL ||
      raw.version !== SANDBOX_VERSION ||
      raw.nonce !== nonce ||
      raw.type !== "start"
    ) {
      return null;
    }
    if (typeof raw.scriptSource !== "string" || raw.scriptSource.length > MAX_SCRIPT_CHARS) return null;
    if (typeof raw.inputJson !== "string" || raw.inputJson.length > MAX_INPUT_JSON_CHARS) return null;
    return {
      channel: SANDBOX_CHANNEL,
      version: SANDBOX_VERSION,
      nonce,
      type: "start",
      scriptSource: raw.scriptSource,
      inputJson: raw.inputJson,
    };
  } catch {
    return null;
  }
}

/** iframe 桥的 ready 握手校验。 */
export function validateSandboxReadyMessage(raw: unknown, nonce: string): boolean {
  try {
    if (typeof nonce !== "string" || !SANDBOX_NONCE_PATTERN.test(nonce)) return false;
    if (!isPlainRecord(raw)) return false;
    return (
      raw.channel === SANDBOX_CHANNEL &&
      raw.version === SANDBOX_VERSION &&
      raw.nonce === nonce &&
      raw.type === "ready"
    );
  } catch {
    return false;
  }
}

/**
 * 生成 Worker 源码（自包含 ES5 风格，供 Function.prototype.toString() 嵌进 iframe 桥）。
 *
 * - 顶层 "use strict"；先捕获真实的 postMessage 到闭包变量，再尝试把
 *   fetch/XMLHttpRequest/WebSocket/EventSource/importScripts/indexedDB/caches/navigator/
 *   storage/Function/eval 在 worker 全局上置为 undefined（不可写/不可配置；失败则忽略）。
 * - 通过消息接收宿主传入的 inputJson（≤60000），重建并深冻结只读 input；
 * - TavernSandbox（Object.freeze）: input / getInput() / setVariable(key,value) /
 *   setVariables(obj) / patch({key,value}) / display(text) / log(...args)；
 *   限制：≤16 patches、key 1..64 且属于输入 fields、value 为 string/number/boolean 且
 *   转字符串截断 8000；display ≤2000；logs ≤20 行每行 ≤500；超量/非法类型抛 Error。
 * - 用户代码在严格模式 IIFE 中同步执行，外层/函数内用 var 遮蔽
 *   window/document/parent/top/frames/opener/storage/navigator/location/history/fetch/
 *   XMLHttpRequest/WebSocket/EventSource/importScripts/indexedDB/caches/self/globalThis/
 *   postMessage/alert/confirm/prompt/open/close/print/timer/queueMicrotask/
 *   requestAnimationFrame/Function/WebAssembly。
 * - 同步结束后收集结果，整条 Worker -> 桥消息超过 60000 字符则返回 ok:false。
 * - 未处理的异常/语法错误 -> 桥转成 {ok:false,error}（错误消息 ≤300）。
 *
 * 注意：Worker 内的限制不是最终安全边界（用户代码理论上可通过语法拆解访问闭包）；
 * 宿主 validateSandboxResult 与服务端 applyScriptVariablePatch 会再次做权威校验。
 */
function workerSourceFactory(scriptSource: string, marker: string): string {
  const MARKER = JSON.stringify(String(marker));
  const lines: string[] = [];
  lines.push('"use strict";');
  lines.push("(function () {");
  lines.push('  var __scope = typeof globalThis !== "undefined" ? globalThis : null;');
  lines.push('  var __rawPost = __scope && typeof __scope.postMessage === "function" ? __scope.postMessage.bind(__scope) : null;');
  lines.push("  var __MARKER = " + MARKER + ";");
  lines.push('  var __Object = Object;');
  lines.push('  var __blocked = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "indexedDB", "caches", "navigator", "localStorage", "sessionStorage", "Function", "eval"];');
  lines.push("  if (__scope) {");
  lines.push("    for (var __bi = 0; __bi < __blocked.length; __bi += 1) {");
  lines.push("      try { __Object.defineProperty(__scope, __blocked[__bi], { value: undefined, writable: false, configurable: false }); } catch (__be1) { try { __scope[__blocked[__bi]] = undefined; } catch (__be2) {} }");
  lines.push("    }");
  lines.push("  }");
  lines.push("  var __patches = [];");
  lines.push("  var __logs = [];");
  lines.push('  var __displayText = "";');
  lines.push("  var __finished = false;");
  lines.push("  var __started = false;");
  lines.push("  var __input = null;");
  lines.push("  var __fieldKeys = {};");
  lines.push("  function __finish(result) {");
  lines.push("    if (__finished) return;");
  lines.push("    __finished = true;");
  lines.push('    try { if (__rawPost) __rawPost({ type: "ngplus-script-result", marker: __MARKER, result: result }); } catch (__e) {}');
  lines.push("  }");
  lines.push("  function __errorText(err) {");
  lines.push("    try {");
  lines.push('      if (err && typeof err === "object" && typeof err.message === "string") return err.message.slice(0, 300);');
  lines.push("      return String(err).slice(0, 300);");
  lines.push('    } catch (__e) { return "脚本执行失败"; }');
  lines.push("  }");
  lines.push('  function __fail(message) { __finish({ ok: false, error: String(message).slice(0, 300) }); }');
  lines.push("  function __deepFreeze(value, seen) {");
  lines.push('    if (!value || typeof value !== "object") return value;');
  lines.push("    try {");
  lines.push("      if (seen.indexOf(value) !== -1) return value;");
  lines.push("      seen.push(value);");
  lines.push("      var keys = __Object.keys(value);");
  lines.push("      for (var i = 0; i < keys.length; i += 1) __deepFreeze(value[keys[i]], seen);");
  lines.push("      return __Object.freeze(value);");
  lines.push("    } catch (__e) { return value; }");
  lines.push("  }");
  lines.push("  function __buildInput(raw) {");
  lines.push('    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;');
  lines.push('    var out = { charName: typeof raw.charName === "string" ? raw.charName.slice(0, 200) : "", messages: [], variables: {}, fields: [] };');
  lines.push("    var rawFields = Array.isArray(raw.fields) ? raw.fields : [];");
  lines.push("    for (var i = 0; i < rawFields.length && out.fields.length < 64; i += 1) {");
  lines.push("      var f = rawFields[i];");
  lines.push('      if (!f || typeof f !== "object" || typeof f.key !== "string" || f.key.length === 0 || f.key.length > 64) continue;');
  lines.push('      if (f.key === "__proto__" || f.key === "constructor" || f.key === "prototype") continue;');
  lines.push("      if (__Object.prototype.hasOwnProperty.call(__fieldKeys, f.key)) continue;");
  lines.push("      __fieldKeys[f.key] = true;");
  lines.push('      var field = { key: f.key, label: typeof f.label === "string" ? f.label.slice(0, 120) : f.key, kind: typeof f.kind === "string" ? f.kind.slice(0, 32) : "text", fallback: typeof f.fallback === "string" ? f.fallback.slice(0, 8000) : "" };');
  lines.push('      if (f.source === "builtin" || f.source === "card") field.source = f.source;');
  lines.push("      out.fields.push(field);");
  lines.push('      if (raw.variables && typeof raw.variables === "object" && !Array.isArray(raw.variables) && typeof raw.variables[f.key] === "string") out.variables[f.key] = raw.variables[f.key].slice(0, 8000);');
  lines.push("    }");
  lines.push("    var rawMessages = Array.isArray(raw.messages) ? raw.messages : [];");
  lines.push("    var start = rawMessages.length > 12 ? rawMessages.length - 12 : 0;");
  lines.push("    for (var j = start; j < rawMessages.length; j += 1) {");
  lines.push("      var m = rawMessages[j];");
  lines.push('      if (!m || typeof m !== "object" || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string") continue;');
  lines.push("      out.messages.push({ role: m.role, content: m.content.slice(0, 2000) });");
  lines.push("    }");
  lines.push("    return out;");
  lines.push("  }");
  lines.push("  function __setVariable(key, value) {");
  lines.push('    if (typeof key !== "string" || key.length === 0 || key.length > 64) throw new Error("变量名无效");');
  lines.push('    if (!__Object.prototype.hasOwnProperty.call(__fieldKeys, key)) throw new Error("变量未注册，不能修改");');
  lines.push("    var t = typeof value;");
  lines.push('    if (t !== "string" && t !== "number" && t !== "boolean") throw new Error("变量值必须是字符串、数字或布尔值");');
  lines.push('    if (__patches.length >= 16) throw new Error("一次最多修改变量 16 项");');
  lines.push("    __patches.push({ key: key, value: String(value).slice(0, 8000) });");
  lines.push("  }");
  lines.push("  function __setVariables(obj) {");
  lines.push('    if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("setVariables 需要一个对象");');
  lines.push("    var keys = __Object.keys(obj);");
  lines.push("    for (var i = 0; i < keys.length; i += 1) __setVariable(keys[i], obj[keys[i]]);");
  lines.push("  }");
  lines.push("  function __patch(entry) {");
  lines.push('    if (!entry || typeof entry !== "object") throw new Error("patch 需要 {key,value} 对象");');
  lines.push("    __setVariable(entry.key, entry.value);");
  lines.push("  }");
  lines.push("  function __display(text) {");
  lines.push("    var s;");
  lines.push('    try { s = typeof text === "string" ? text : String(text); } catch (__e) { s = ""; }');
  lines.push("    __displayText = s.slice(0, 2000);");
  lines.push("  }");
  lines.push("  function __log() {");
  lines.push("    if (__logs.length >= 20) return;");
  lines.push("    var parts = [];");
  lines.push("    for (var i = 0; i < arguments.length; i += 1) {");
  lines.push("      var s;");
  lines.push('      try { s = typeof arguments[i] === "string" ? arguments[i] : String(arguments[i]); } catch (__e) { s = "[无法显示]"; }');
  lines.push("      parts.push(s);");
  lines.push("    }");
  lines.push('    __logs.push(parts.join(" ").slice(0, 500));');
  lines.push("  }");
  lines.push("  if (__scope) {");
  lines.push("    __scope.onmessage = function (__ev) {");
  lines.push("      if (__started || !__ev || typeof __ev.data !== \"object\" || __ev.data === null) return;");
  lines.push("      var __msg = __ev.data;");
  lines.push('      if (__msg.type !== "ngplus-script-input" || typeof __msg.inputJson !== "string" || __msg.inputJson.length > 60000) { __started = true; __fail("沙箱输入无效"); return; }');
  lines.push("      __started = true;");
  lines.push("      var __parsed;");
  lines.push('      try { __parsed = JSON.parse(__msg.inputJson); } catch (__pe) { __fail("沙箱输入无效"); return; }');
  lines.push("      __input = __buildInput(__parsed);");
  lines.push('      if (!__input) { __fail("沙箱输入无效"); return; }');
  lines.push("      __deepFreeze(__input, []);");
  lines.push("      var __api = {};");
  lines.push('      __Object.defineProperty(__api, "input", { value: __input, enumerable: true, writable: false, configurable: false });');
  lines.push("      __api.getInput = function () { return __input; };");
  lines.push("      __api.setVariable = __setVariable;");
  lines.push("      __api.setVariables = __setVariables;");
  lines.push("      __api.patch = __patch;");
  lines.push("      __api.display = __display;");
  lines.push("      __api.log = __log;");
  lines.push("      __Object.freeze(__api);");
  lines.push("      var TavernSandbox = __api;");
  lines.push("      var window = undefined, document = undefined, parent = undefined, top = undefined, frames = undefined, opener = undefined;");
  lines.push("      var localStorage = undefined, sessionStorage = undefined, navigator = undefined, location = undefined, history = undefined;");
  lines.push("      var fetch = undefined, XMLHttpRequest = undefined, WebSocket = undefined, EventSource = undefined, importScripts = undefined, indexedDB = undefined, caches = undefined;");
  lines.push("      var self = undefined, globalThis = undefined, postMessage = undefined, alert = undefined, confirm = undefined, prompt = undefined, open = undefined, close = undefined, print = undefined;");
  lines.push("      var setTimeout = undefined, setInterval = undefined, clearTimeout = undefined, clearInterval = undefined, queueMicrotask = undefined, requestAnimationFrame = undefined, Function = undefined, WebAssembly = undefined;");
  lines.push("      try {");
  lines.push("        (function () {");
  lines.push('          "use strict";');
  lines.push("          " + scriptSource);
  lines.push("        }).call(undefined);");
  lines.push("      } catch (__ue) { __fail(__errorText(__ue)); return; }");
  lines.push("      var __result = { ok: true, patches: __patches, display: __displayText, logs: __logs };");
  lines.push("      var __size = 0;");
  lines.push('      try { __size = JSON.stringify({ type: "ngplus-script-result", marker: __MARKER, result: __result }).length; } catch (__se) { __size = 1000000; }');
  lines.push('      if (!(__size <= 60000)) { __fail("脚本输出超过 60000 字符上限"); return; }');
  lines.push("      __finish(__result);");
  lines.push("    };");
  lines.push("  }");
  lines.push("})();");
  return lines.join("\n") + "\n";
}

/** 把嵌入 <script> 的 JS 源码里的 </ 序列转义为 <\/，防止提前闭合脚本标签。 */
function escapeInlineScriptSource(source: string): string {
  return source.replace(/<\//g, "<\\/");
}

/**
 * 生成 Worker 源码（把用户脚本嵌进自包含运行时）。永不抛：
 * - opts 缺失 / scriptSource 非字符串 / 超过 100000 字符 → 返回惰性错误 Worker（不含用户代码）；
 * - marker 缺省用 ngplus-worker-default-marker；非法 marker 回退为固定的合法占位值（桥永远只传
 *   随机合法 marker，因此不会与占位值相同）。
 */
export function buildScriptWorkerSource(opts: { scriptSource: string; marker?: string }): string {
  if (!opts || typeof opts !== "object" || typeof opts.scriptSource !== "string") {
    return INERT_WORKER_SOURCE;
  }
  const source = opts.scriptSource;
  if (source.length > MAX_SCRIPT_CHARS) return INERT_WORKER_SOURCE;
  let marker = "ngplus-worker-default-marker";
  if (opts.marker !== undefined) {
    marker = typeof opts.marker === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(opts.marker)
      ? opts.marker
      : INVALID_MARKER;
  }
  return workerSourceFactory(source, marker);
}

/**
 * 生成外层 iframe 的静态 srcdoc：
 * - CSP: default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:;
 *   connect-src 'none'; img-src 'none'; style-src 'unsafe-inline'; base-uri 'none';
 *   form-action 'none'; frame-src 'none'; object-src 'none'
 * - 静态桥脚本（不含用户脚本/输入/密钥）：
 *   * 立即向 parent 发 {channel,version,nonce,type:"ready"}；
 *   * 只接受 event.source === window.parent 且 channel/version/nonce/type=start 的消息；
 *     校验 scriptSource ≤100000、inputJson ≤60000；
 *   * 生成每轮随机 marker + Blob Worker（buildWorkerSource 逻辑内嵌），
 *     只把带正确 marker、type=ngplus-script-result 且通过形状校验的 result
 *     包装 {channel,version,nonce,type:"result",result} 转发给 parent；
 *   * Worker 构造失败 / onerror（含语法错误）/ 无效结果 → 转发 ok:false 错误结果。
 * - 非对象 opts 或 nonce 不匹配 SANDBOX_NONCE_PATTERN → 返回无脚本、CSP 全禁的锁定文档（fail closed，不抛）。
 */
export function buildScriptSandboxSrcdoc(opts: { nonce: string }): string {
  if (
    !opts ||
    typeof opts !== "object" ||
    typeof opts.nonce !== "string" ||
    !SANDBOX_NONCE_PATTERN.test(opts.nonce)
  ) {
    // 永不抛：非法参数不生成桥/脚本，只返回 CSP 全禁的锁定文档。
    return LOCKED_SANDBOX_SRCDOC;
  }
  const nonce = opts.nonce;
  const workerFactorySrc = escapeInlineScriptSource(workerSourceFactory.toString());
  const validatorSrc = escapeInlineScriptSource(validateWorkerResultShape.toString());
  const bridge = [
    "(function () {",
    '  "use strict";',
    '  var CHANNEL = "ngplus-script-sandbox";',
    "  var VERSION = 1;",
    "  var NONCE = " + JSON.stringify(nonce) + ";",
    "  var MAX_SCRIPT_CHARS = 100000;",
    "  var MAX_INPUT_JSON_CHARS = 60000;",
    '  var WORKER_RESULT_TYPE = "ngplus-script-result";',
    '  var WORKER_INPUT_TYPE = "ngplus-script-input";',
    "  var makeWorkerSource = (" + workerFactorySrc + ");",
    "  var validateWorkerResult = (" + validatorSrc + ");",
    "  var started = false;",
    "  var settled = false;",
    "  var worker = null;",
    "  var workerUrl = null;",
    "  function sendToParent(payload) {",
    '    try { if (window.parent && window.parent !== window) window.parent.postMessage(payload, "*"); } catch (e) {}',
    "  }",
    "  function sendReady() {",
    '    sendToParent({ channel: CHANNEL, version: VERSION, nonce: NONCE, type: "ready" });',
    "  }",
    "  function cleanupWorker() {",
    "    try {",
    "      if (worker) {",
    "        worker.onmessage = null;",
    "        worker.onerror = null;",
    "        worker.onmessageerror = null;",
    "        worker.terminate();",
    "      }",
    "    } catch (e) {}",
    "    worker = null;",
    "    try { if (workerUrl) URL.revokeObjectURL(workerUrl); } catch (e) {}",
    "    workerUrl = null;",
    "  }",
    "  function settle(result) {",
    "    if (settled) return;",
    "    settled = true;",
    "    cleanupWorker();",
    '    sendToParent({ channel: CHANNEL, version: VERSION, nonce: NONCE, type: "result", result: result });',
    "  }",
    "  function settleError(message) {",
    "    settle({ ok: false, error: String(message).slice(0, 300) });",
    "  }",
    "  function makeMarker() {",
    '    var out = "";',
    "    try {",
    "      var bytes = new Uint8Array(16);",
    "      window.crypto.getRandomValues(bytes);",
    "      for (var i = 0; i < bytes.length; i += 1) {",
    '        out += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);',
    "      }",
    '    } catch (e) { out = ""; }',
    "    if (!/^[a-f0-9]{32}$/.test(out)) {",
    '      out = "";',
    "      for (var j = 0; j < 32; j += 1) out += Math.floor(Math.random() * 16).toString(16);",
    "    }",
    "    return out;",
    "  }",
    "  function startWorker(scriptSource, inputJson) {",
    "    var marker = makeMarker();",
    "    var source;",
    "    try { source = makeWorkerSource(scriptSource, marker); } catch (e) { settleError(\"沙箱 Worker 源码构造失败\"); return; }",
    "    try {",
    '      var blob = new Blob([source], { type: "text/javascript" });',
    "      workerUrl = URL.createObjectURL(blob);",
    "      worker = new Worker(workerUrl);",
    "    } catch (e2) {",
    "      cleanupWorker();",
    '      settleError("沙箱 Worker 创建失败");',
    "      return;",
    "    }",
    "    worker.onmessage = function (ev) {",
    "      if (settled || !ev || !ev.data || typeof ev.data !== \"object\") return;",
    "      if (ev.source && ev.source !== worker) return;",
    "      var data = ev.data;",
    "      if (data.marker !== marker || data.type !== WORKER_RESULT_TYPE) return;",
    "      var clean = validateWorkerResult(data.result);",
    "      if (!clean) { settleError(\"脚本返回了无效结果\"); return; }",
    "      settle(clean);",
    "    };",
    "    worker.onerror = function (ev) {",
    '      if (ev && typeof ev.preventDefault === "function") { try { ev.preventDefault(); } catch (e) {} }',
    "      settleError(\"脚本语法错误或无法执行\");",
    "    };",
    "    worker.onmessageerror = function () { settleError(\"脚本输出无法读取\"); };",
    "    try { worker.postMessage({ type: WORKER_INPUT_TYPE, inputJson: inputJson }); } catch (e3) { settleError(\"无法向沙箱 Worker 传递输入\"); }",
    "  }",
    '  window.addEventListener("message", function (ev) {',
    "    if (ev.source !== window.parent) return;",
    "    var data = ev.data;",
    "    if (!data || typeof data !== \"object\") return;",
    "    if (data.channel !== CHANNEL || data.version !== VERSION || data.nonce !== NONCE) return;",
    '    if (data.type !== "start") return;',
    "    if (started) return;",
    "    started = true;",
    "    if (typeof data.scriptSource !== \"string\" || data.scriptSource.length > MAX_SCRIPT_CHARS) { settleError(\"脚本超过 100000 字符上限\"); return; }",
    "    if (typeof data.inputJson !== \"string\" || data.inputJson.length > MAX_INPUT_JSON_CHARS) { settleError(\"沙箱输入超过上限\"); return; }",
    "    startWorker(data.scriptSource, data.inputJson);",
    "  });",
    "  sendReady();",
    "})();",
  ].join("\n");
  const csp =
    "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; connect-src 'none'; img-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";
  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="' + csp + '">',
    '<meta name="referrer" content="no-referrer">',
    "<title>NG+ 脚本沙箱</title>",
    "</head>",
    "<body>",
    "<script>",
    bridge,
    "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}
