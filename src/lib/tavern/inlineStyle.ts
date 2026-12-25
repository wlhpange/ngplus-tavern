/**
 * 内联 style 白名单清洗：供酒馆（SillyTavern）风格状态栏等不可信原始 HTML 使用。
 *
 * 只保留排版/配色/列表类安全属性；禁止定位、层叠、动画、滤镜、外部资源引用与
 * CSS 变量/函数钩连，避免状态栏覆盖整个应用界面、加载任意外部 URL 或注入脚本。
 * 纯函数、无 DOM 依赖，可同时在服务端渲染与客户端使用。
 */

export const ALLOWED_PROPERTIES = new Set<string>([
  "color",
  "background",
  "background-color",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-color",
  "border-style",
  "border-width",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-top-style",
  "border-right-style",
  "border-bottom-style",
  "border-left-style",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-radius",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "border-collapse",
  "border-spacing",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "font",
  "font-size",
  "font-weight",
  "font-style",
  "font-family",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-decoration",
  "text-shadow",
  "text-transform",
  "white-space",
  "word-break",
  "overflow-wrap",
  "list-style",
  "list-style-type",
  "list-style-position",
  "display",
  "gap",
  "row-gap",
  "column-gap",
  "flex",
  "flex-direction",
  "flex-wrap",
  "align-items",
  "justify-content",
  "width",
  "min-width",
  "max-width",
  "height",
  "min-height",
  "max-height",
  "opacity",
  "vertical-align",
  "overflow",
  "overflow-x",
  "overflow-y",
  "box-shadow",
  "box-sizing",
  "cursor",
]);

const DISPLAY_KEYWORDS = new Set<string>([
  "block",
  "inline",
  "inline-block",
  "flex",
  "inline-flex",
  "grid",
  "inline-grid",
  "none",
  "list-item",
  "table",
  "table-cell",
  "table-row",
  "flow-root",
]);

const WHITE_SPACE_KEYWORDS = new Set<string>([
  "normal",
  "nowrap",
  "pre",
  "pre-wrap",
  "pre-line",
  "break-spaces",
]);

const CURSOR_KEYWORDS = new Set<string>([
  "auto",
  "default",
  "pointer",
  "text",
  "move",
  "wait",
  "help",
  "progress",
  "not-allowed",
  "grab",
  "grabbing",
  "crosshair",
  "vertical-text",
  "cell",
  "copy",
  "alias",
  "all-scroll",
  "context-menu",
  "none",
  "zoom-in",
  "zoom-out",
  "col-resize",
  "row-resize",
  "n-resize",
  "e-resize",
  "s-resize",
  "w-resize",
  "ne-resize",
  "nw-resize",
  "se-resize",
  "sw-resize",
  "ew-resize",
  "ns-resize",
  "nesw-resize",
  "nwse-resize",
]);

const LIST_STYLE_TYPE_KEYWORDS = new Set<string>([
  "none",
  "disc",
  "circle",
  "square",
  "decimal",
  "decimal-leading-zero",
  "lower-roman",
  "upper-roman",
  "lower-greek",
  "lower-alpha",
  "upper-alpha",
  "lower-latin",
  "upper-latin",
  "armenian",
  "georgian",
  "hebrew",
  "cjk-ideographic",
  "hiragana",
  "hiragana-iroha",
  "katakana",
  "katakana-iroha",
  "disclosure-open",
  "disclosure-closed",
  "simp-chinese-informal",
  "simp-chinese-formal",
  "trad-chinese-informal",
  "trad-chinese-formal",
  "korean-hangul-formal",
  "korean-hanja-informal",
  "korean-hanja-formal",
]);

/** 仅放行不会加载外部资源、也不会读取/写入 CSS 变量或宿主环境的 CSS 函数 */
export const SAFE_FUNCTIONS = new Set<string>([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
  "color-mix",
  "linear-gradient",
  "radial-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "conic-gradient",
  "calc",
  "min",
  "max",
  "clamp",
]);

export const MAX_VALUE_LENGTH = 300;

/** 控制字符、换行、Unicode 行/段分隔符：一律视为危险值 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** 这些字符在安全的声明值里都不需要；直接拒绝可堵住注释/协议/转义/at 规则等注入面 */
const FORBIDDEN_VALUE_CHARS = /[\\<>{};:@!\x60&]/;

const DANGEROUS_COMPACT_TOKENS = [
  "url(",
  "expression(",
  "javascript:",
  "vbscript:",
  "data:",
  "@import",
  "/*",
  "*/",
  "var(",
  "env(",
  "!important",
];

const PROPERTY_NAME = /^[a-z][a-z-]*$/;

/**
 * 按分号拆分声明；忽略引号与括号内的分号，避免被 CSS 字符串里的分号绕过。
 * 反斜杠与未配对引号会在后续校验中被拒绝。
 */
function splitDeclarations(style: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote: string | null = null;
  let depth = 0;

  for (let index = 0; index < style.length; index += 1) {
    const char = style[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "(") {
      depth += 1;
      continue;
    }
    if (char === ")") {
      if (depth > 0) depth -= 1;
      continue;
    }
    if (char === ";" && depth === 0) {
      parts.push(style.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(style.slice(start));
  return parts;
}

/** 检查引号/括号闭合，并确保所有函数调用都在安全函数白名单内 */
function hasOnlySafeFunctions(value: string, allowVars = false): boolean {
  let quote: string | null = null;
  let depth = 0;

  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "(") {
      let nameStart = index - 1;
      while (nameStart >= 0 && /[a-zA-Z0-9_-]/.test(value[nameStart] ?? "")) {
        nameStart -= 1;
      }
      const functionName = value.slice(nameStart + 1, index).toLowerCase();
      if (functionName && !SAFE_FUNCTIONS.has(functionName) && !(allowVars && functionName === "var")) {
        return false;
      }
      depth += 1;
      continue;
    }
    if (char === ")") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }

  return quote === null && depth === 0;
}

function sanitizeKeywordValue(value: string, allowed: Set<string>): string | null {
  const keyword = value.toLowerCase();
  return allowed.has(keyword) ? keyword : null;
}

/**
 * list-style-type 允许常见关键字、短的带引号字符串（如 '🌟'）或未加引号的
 * 单个/组合 emoji（如 🌟）。长度限制避免超长内容撑爆样式。
 */
function sanitizeListStyleType(value: string): string | null {
  const trimmed = value.trim();
  const keyword = trimmed.toLowerCase();
  if (LIST_STYLE_TYPE_KEYWORDS.has(keyword)) return keyword;

  const first = trimmed[0];
  if (first === "'" || first === '"') {
    if (trimmed.length < 3 || trimmed[trimmed.length - 1] !== first) return null;
    const inner = trimmed.slice(1, -1);
    if (!inner || inner.length > 16) return null;
    if (inner.includes(first)) return null;
    return trimmed;
  }

  // 未加引号的 emoji/符号：要求全部为非 ASCII 字符，且码点数量有限。
  if (/^[^\x00-\x7f]+$/.test(trimmed) && Array.from(trimmed).length <= 16) {
    return trimmed;
  }
  return null;
}

export interface StyleValueOptions {
  /** 仅 scoped CSS 使用：放行 var()（引用在调用方已改写为作用域内变量名） */
  allowVars?: boolean;
}

/**
 * 校验并规范化单个声明的值（不检查属性是否在白名单内：caller 决定）。
 * 默认行为与 inline style 完全一致；allowVars 只给 scoped CSS 的组件内变量引用使用。
 */
export function sanitizeStyleValue(
  property: string,
  rawValue: string,
  options: StyleValueOptions = {},
): string | null {
  // 注意：先于 trim 检查，行尾换行/制表符等也视为危险值。
  if (CONTROL_CHARS.test(rawValue)) return null;

  const trimmedRawValue = rawValue.trim();
  if (trimmedRawValue.length > MAX_VALUE_LENGTH) return null;
  const value = trimmedRawValue.replace(/\s+/g, " ");
  if (!value || value.length > MAX_VALUE_LENGTH) return null;
  if (FORBIDDEN_VALUE_CHARS.test(value)) return null;

  const compact = value.toLowerCase().replace(/\s+/g, "");
  const dangerous = options.allowVars
    ? DANGEROUS_COMPACT_TOKENS.filter((token) => token !== "var(")
    : DANGEROUS_COMPACT_TOKENS;
  if (dangerous.some((token) => compact.includes(token))) return null;
  if (!hasOnlySafeFunctions(value, Boolean(options.allowVars))) return null;

  switch (property) {
    case "display":
      return sanitizeKeywordValue(value, DISPLAY_KEYWORDS);
    case "white-space":
      return sanitizeKeywordValue(value, WHITE_SPACE_KEYWORDS);
    case "cursor":
      return sanitizeKeywordValue(value, CURSOR_KEYWORDS);
    case "list-style-type":
      return sanitizeListStyleType(value);
    default:
      return value;
  }
}

/**
 * 清洗 style 字符串，返回规范化后的安全声明（prop: value 以 "; " 连接）。
 * 任一属性/值不合法就只丢弃该声明；没有合法声明时返回空串。
 */
export function sanitizeInlineStyle(style: string): string {
  if (typeof style !== "string" || !style) return "";

  const safe = new Map<string, string>();

  for (const declaration of splitDeclarations(style)) {
    const colon = declaration.indexOf(":");
    if (colon < 0) continue;

    const property = declaration.slice(0, colon).trim().toLowerCase();
    if (!ALLOWED_PROPERTIES.has(property) || !PROPERTY_NAME.test(property)) continue;

    const normalized = sanitizeStyleValue(property, declaration.slice(colon + 1));
    if (normalized === null) continue;

    // 同名声明后者覆盖前者，保持第一次出现的顺序（与浏览器层叠结果一致）。
    safe.set(property, normalized);
  }

  return Array.from(safe.entries())
    .map(([property, value]) => property + ": " + value)
    .join("; ");
}
