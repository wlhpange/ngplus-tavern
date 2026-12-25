/**
 * 酒馆 scoped 自定义 CSS：纯函数核心（无 DOM / React 依赖）。
 *
 * 目标：把角色卡/消息里的 <style> 块与 class 样式限制在本条消息的容器内，
 * 不影响宿主界面与其他卡。所有校验失败都只丢弃对应部分（畸形整块丢弃），
 * 不抛异常、不使用 innerHTML。
 *
 * 安全边界：
 * - 选择器用 postcss-selector-parser 解析，每条最外层 selector 都以
 *   [data-tavern-scope=<scopeId>] 开头；class 改写成 tw-<scopeId>-<name>；
 *   :root / html / body / :host / 未知伪类等直接丢弃该选择器。
 * - 声明复用 inlineStyle 的属性/值白名单；额外允许作用域内 CSS 变量，
 *   自定义属性名与 var() 引用一并改写成 --tw-<scopeId>-<name>。
 * - 只允许 @media 一个 at-rule；@import/@font-face/@keyframes 等一律丢弃。
 *
 * SSR 说明：MarkdownBody 把 CSS 作为 React 文本子节点放进 <style>。React 的
 * SSR 文本转义会转义 " ' < > &，而 <style> 是 raw-text 元素不会解码 HTML 实体，
 * 所以这里输出的 CSS 必须自带这些字符的 CSS 转义：作用域属性值用无引号形式
 * （值做 CSS ident escape），属性选择器里的带引号值也改成 ident escape，
 * 字符串字面量转为 CSS 转义 ident，子代 combinator > 降级为后代 combinator。
 * 其余选择器（+ ~ :hover 等）不受影响。
 */

import postcss, { type AtRule, type ChildNode, type Declaration, type Rule } from "postcss";
import selectorParser from "postcss-selector-parser";
import { ALLOWED_PROPERTIES, sanitizeStyleValue } from "./inlineStyle";

export const CSS_SCOPE_ATTR = "data-tavern-scope";

/** 输入 CSS 总长上限（extractStyleBlocks 与 makeScopedCss 共用） */
export const MAX_CSS_INPUT_LENGTH = 100_000;
/** scoped CSS 输出总长上限 */
export const MAX_SCOPED_CSS_LENGTH = 200_000;
export const MAX_CSS_RULES = 500;
export const MAX_SELECTORS_PER_RULE = 50;
export const MAX_DECLARATIONS_PER_RULE = 200;
export const MAX_VAR_FALLBACK_LENGTH = 300;
const MAX_VAR_DEPTH = 4;
const MAX_ERRORS = 200;

/** scopeId 只允许短安全字符；hashScopeKey 的输出是 tw + 8 位十六进制 */
const SCOPE_ID_PATTERN = /^[a-z0-9_-]{1,64}$/;
const CLASS_TOKEN_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const CUSTOM_PROPERTY_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** sanitize schema 用的 class 前缀白名单（scopeId = hashScopeKey 输出） */
export const SCOPED_CLASS_NAME_PATTERN = /^tw-[a-z0-9]{4,12}-[A-Za-z0-9_-]+$/;

/** 稳定短哈希：FNV-1a 32-bit，返回带 tw 前缀的 10 字符 scopeId */
export function hashScopeKey(input: string): string {
  const text = typeof input === "string" ? input : String(input ?? "");
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return "tw" + hash.toString(16).padStart(8, "0");
}

export function isValidScopeId(scopeId: string): boolean {
  return typeof scopeId === "string" && SCOPE_ID_PATTERN.test(scopeId);
}

/** class 前缀（tw-<scopeId>-）；scopeId 非法时返回空串 */
export function scopeClassPrefix(scopeId: string): string {
  return isValidScopeId(scopeId) ? "tw-" + scopeId + "-" : "";
}

/** 单个 class token → tw-<scopeId>-<token>；非法 token/scope 返回 null */
export function prefixClassToken(token: string, scopeId: string): string | null {
  if (typeof token !== "string" || !CLASS_TOKEN_PATTERN.test(token)) return null;
  const prefix = scopeClassPrefix(scopeId);
  if (!prefix) return null;
  return prefix + token;
}

/** 把 raw HTML 的 class 属性按空白拆 token，只留合法类并加 scope 前缀 */
export function rewriteClassValue(raw: string, scopeId: string): string {
  if (typeof raw !== "string" || !raw || !isValidScopeId(scopeId)) return "";
  const tokens = raw.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (const token of tokens) {
    const prefixed = prefixClassToken(token, scopeId);
    if (prefixed) out.push(prefixed);
  }
  return out.join(" ");
}

export interface ExtractStyleBlocksResult {
  strippedText: string;
  blocks: string[];
  errors: string[];
}

/** 从 from 开始找当前 HTML 开标签的结束 >（尊重引号里的 >）。找不到返回 -1。 */
function findTagClose(text: string, from: number): number {
  let quote: string | null = null;
  for (let index = from; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ">") return index;
    // 未加引号的 < 说明这个“标签”其实已经断了，别吞掉后续正文。
    if (char === "<") return -1;
  }
  return -1;
}

/** 标记 Markdown 围栏代码块（``` / ~~~，最多 3 个前导空格；闭合需同字符且不短于开头）*/
function markFencedCode(text: string, mask: Uint8Array): void {
  const lines: Array<{ start: number; end: number; value: string }> = [];
  let start = 0;
  while (start <= text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline;
    lines.push({ start, end, value: text.slice(start, end).replace(/\r$/, "") });
    if (newline < 0) break;
    start = newline + 1;
  }

  let index = 0;
  while (index < lines.length) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(lines[index].value);
    if (!open) {
      index += 1;
      continue;
    }
    const fenceChar = open[1][0];
    const fenceLength = open[1].length;
    let closeIndex = index + 1;
    for (; closeIndex < lines.length; closeIndex += 1) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[closeIndex].value);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLength) break;
    }
    const rangeEnd = closeIndex < lines.length ? lines[closeIndex].end : text.length;
    for (let offset = lines[index].start; offset < rangeEnd; offset += 1) mask[offset] = 1;
    index = closeIndex < lines.length ? closeIndex + 1 : lines.length;
  }
}

/** 标记行内代码 span（同长度反引号闭合；跳过围栏代码块区域）*/
function markInlineCode(text: string, mask: Uint8Array): void {
  let index = 0;
  while (index < text.length) {
    if (mask[index]) {
      index += 1;
      continue;
    }
    if (text[index] !== "`") {
      index += 1;
      continue;
    }
    let runEnd = index;
    while (runEnd < text.length && text[runEnd] === "`") runEnd += 1;
    const runLength = runEnd - index;
    let cursor = runEnd;
    let closeEnd = -1;
    while (cursor < text.length) {
      if (mask[cursor]) {
        cursor += 1;
        continue;
      }
      if (text[cursor] === "`") {
        let candidateEnd = cursor;
        while (candidateEnd < text.length && text[candidateEnd] === "`") candidateEnd += 1;
        if (candidateEnd - cursor === runLength) {
          closeEnd = candidateEnd;
          break;
        }
        cursor = candidateEnd;
      } else {
        cursor += 1;
      }
    }
    if (closeEnd > 0) {
      for (let offset = index; offset < closeEnd; offset += 1) mask[offset] = 1;
      index = closeEnd;
    } else {
      index = runEnd;
    }
  }
}

/**
 * 从原始消息文本提取顶层 HTML <style> 块（大小写不敏感、可多块、可带属性）。
 * 围栏/行内代码中的 style 字面量、HTML 注释与别的标签属性里的 style 不提取；
 * 未闭合/畸形 style 原样留在 strippedText（交给现有 sanitize 丢弃）。
 * 超过单块/总 CSS 上限的块被丢弃并报告 errors，但仍从正文移除。
 */
export function extractStyleBlocks(text: string): ExtractStyleBlocksResult {
  if (typeof text !== "string") {
    return { strippedText: "", blocks: [], errors: ["style extraction skipped: text is not a string"] };
  }
  if (!text) return { strippedText: text, blocks: [], errors: [] };

  const mask = new Uint8Array(text.length);
  markFencedCode(text, mask);
  markInlineCode(text, mask);

  const blocks: string[] = [];
  const errors: string[] = [];
  const removed: Array<[number, number]> = [];
  let totalCssLength = 0;
  let index = 0;

  while (index < text.length) {
    if (mask[index]) {
      index += 1;
      continue;
    }
    if (text[index] !== "<") {
      index += 1;
      continue;
    }
    if (text.startsWith("<!--", index)) {
      const commentEnd = text.indexOf("-->", index + 4);
      index = commentEnd < 0 ? text.length : commentEnd + 3;
      continue;
    }
    const isStyleOpen =
      index + 6 <= text.length &&
      text.slice(index, index + 6).toLowerCase() === "<style" &&
      (index + 6 === text.length || /[\s/>]/.test(text[index + 6] ?? ""));
    if (isStyleOpen) {
      const openEnd = findTagClose(text, index + 6);
      if (openEnd < 0) {
        index += 6;
        continue;
      }
      const openTag = text.slice(index, openEnd + 1);
      if (/\/\s*>$/.test(openTag)) {
        index = openEnd + 1;
        continue;
      }
      const closePattern = /<\/style\s*>/gi;
      closePattern.lastIndex = openEnd + 1;
      const closeMatch = closePattern.exec(text);
      if (!closeMatch) {
        // 未闭合 style 在 HTML 里会吞到 EOF：保持原样，交给 sanitize 整段丢弃。
        break;
      }
      const css = text.slice(openEnd + 1, closeMatch.index);
      if (css.length > MAX_CSS_INPUT_LENGTH || totalCssLength + css.length > MAX_CSS_INPUT_LENGTH) {
        errors.push("style block dropped: CSS length limit exceeded");
      } else {
        blocks.push(css);
        totalCssLength += css.length;
      }
      const blockEnd = closeMatch.index + closeMatch[0].length;
      removed.push([index, blockEnd]);
      index = blockEnd;
      continue;
    }
    const nextChar = text[index + 1] ?? "";
    if (/[A-Za-z!/]/.test(nextChar)) {
      const tagEnd = findTagClose(text, index + 1);
      index = tagEnd >= 0 ? tagEnd + 1 : index + 1;
      continue;
    }
    index += 1;
  }

  let strippedText = "";
  let cursor = 0;
  for (const [start, end] of removed) {
    strippedText += text.slice(cursor, start);
    cursor = end;
  }
  strippedText += text.slice(cursor);
  return { strippedText, blocks, errors };
}

export interface ScopedCssResult {
  css: string;
  errors: string[];
}

interface ScopeContext {
  scopeId: string;
  errors: string[];
  ruleCount: number;
  overflow: boolean;
}

function pushError(ctx: ScopeContext, message: string): void {
  if (ctx.errors.length < MAX_ERRORS) ctx.errors.push(message);
}

/** 把任意字符串编码成 CSS ident（用于属性选择器的无引号值 / HTML 字符串字面量）*/
function escapeCssIdentifier(value: string): string | null {
  if (!value) return null;
  let out = "";
  let first = true;
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    const isSafeStart = /[A-Za-z_]/.test(char) || codePoint >= 0x80;
    const isSafeRest = /[A-Za-z0-9_-]/.test(char) || codePoint >= 0x80;
    if ((first && isSafeStart) || (!first && isSafeRest)) {
      out += char;
    } else {
      out += "\\" + codePoint.toString(16) + " ";
    }
    first = false;
  }
  return out;
}

const SAFE_PSEUDO_ELEMENTS = new Set([
  "before",
  "after",
  "first-line",
  "first-letter",
  "selection",
  "marker",
  "placeholder",
]);

const SAFE_PSEUDO_CLASSES = new Set([
  "hover",
  "focus",
  "focus-visible",
  "focus-within",
  "active",
  "visited",
  "link",
  "any-link",
  "disabled",
  "enabled",
  "checked",
  "indeterminate",
  "default",
  "required",
  "optional",
  "valid",
  "invalid",
  "in-range",
  "out-of-range",
  "read-only",
  "read-write",
  "placeholder-shown",
  "autofill",
  "user-valid",
  "user-invalid",
  "first-child",
  "last-child",
  "only-child",
  "first-of-type",
  "last-of-type",
  "only-of-type",
  "empty",
  "target",
  "target-within",
  "open",
  "closed",
  "modal",
  "fullscreen",
  "popover-open",
  "defined",
  "dir",
  "lang",
]);

const SELECTOR_LIST_PSEUDO_CLASSES = new Set(["not", "is", "where", "has"]);
const NTH_PSEUDO_CLASSES = new Set([
  "nth-child",
  "nth-last-child",
  "nth-of-type",
  "nth-last-of-type",
]);

function rewritePseudo(pseudo: selectorParser.Pseudo, ctx: ScopeContext): boolean {
  const rawName = String(pseudo.value ?? "").toLowerCase();
  const children = pseudo.nodes;
  if (rawName.startsWith("::")) {
    if (children.length > 0) return false;
    return SAFE_PSEUDO_ELEMENTS.has(rawName.slice(2));
  }
  if (!rawName.startsWith(":")) return false;
  const name = rawName.slice(1);

  if (children.length > 0) {
    if (SELECTOR_LIST_PSEUDO_CLASSES.has(name)) {
      for (const child of children) {
        if (!child || child.nodes.length === 0) return false;
        // :has() 的参数是 relative selector，允许以 combinator 开头。
        if (!rewriteSelectorTree(child, ctx, name === "has")) return false;
      }
      return true;
    }
    if (NTH_PSEUDO_CLASSES.has(name)) {
      for (const child of children) {
        if (!child || child.nodes.length === 0) return false;
        if (!rewriteSelectorTree(child, ctx, false)) return false;
      }
      return true;
    }
    if (name === "lang" || name === "dir") {
      const argument = children.map((child) => child.toString()).join(",").trim();
      if (name === "dir") return /^(?:ltr|rtl|auto)$/i.test(argument);
      return /^[A-Za-z0-9_-]+(?:\s*,\s*[A-Za-z0-9_-]+)*$/.test(argument);
    }
    return false;
  }

  if (name === "root" || name === "host" || name === "host-context" || name === "scope") {
    return false;
  }
  return SAFE_PSEUDO_CLASSES.has(name) || SAFE_PSEUDO_ELEMENTS.has(name);
}

/**
 * 递归校验并改写一个 selector 树：class 改成 tw-<scope>-class；html/body/:root 等丢弃。
 * 仅最外层 selector 会由 buildRuleCss 加 [data-tavern-scope] 前缀；伪类内部的
 * selector 只做 class 改写与校验（:has(> .x) 允许 relative 开头 combinator）。
 */
function rewriteSelectorTree(
  selector: selectorParser.Selector,
  ctx: ScopeContext,
  allowLeadingCombinator: boolean,
): boolean {
  if (selector.toString().includes("\\")) return false;
  const nodes = selector.nodes;
  if (nodes.length === 0) return false;
  let previousWasCombinator = false;
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (node.type === "combinator") {
      const value = node.value;
      if (value === ">" || value === "+" || value === "~") {
        // allowed below
      } else if (value.trim() === "") {
        node.value = " ";
      } else {
        return false;
      }
      if (index === 0 && !allowLeadingCombinator) return false;
      if (index === nodes.length - 1) return false;
      if (previousWasCombinator) return false;
      // React SSR 会转义 style 文本里的 >，而 <style> 不解码 HTML 实体；
      // 为让 SSR 与客户端一致，子代 combinator 统一降级为后代 combinator。
      if (value === ">") node.value = " ";
      previousWasCombinator = true;
      continue;
    }
    previousWasCombinator = false;
    if (node.type === "class") {
      if (!CLASS_TOKEN_PATTERN.test(node.value)) return false;
      const prefixed = prefixClassToken(node.value, ctx.scopeId);
      if (!prefixed) return false;
      node.value = prefixed;
      continue;
    }
    if (node.type === "tag") {
      if (node.namespace) return false;
      const tagName = node.value.toLowerCase();
      if (tagName === "html" || tagName === "body") return false;
      continue;
    }
    if (node.type === "id" || node.type === "universal") {
      if ((node as { namespace?: unknown }).namespace) return false;
      continue;
    }
    if (node.type === "attribute") {
      if (node.namespace) return false;
      if (node.value !== undefined) {
        if (!node.value) return false; // 空字符串值无法无引号表示
        // setValue + quoteMark:null 会生成合法的 CSS ident escape（无引号），
        // 这样 React SSR 不会把引号转义成 HTML 实体。
        node.setValue(node.value, { quoteMark: null });
      }
      continue;
    }
    if (node.type === "pseudo") {
      if (!rewritePseudo(node, ctx)) return false;
      continue;
    }
    return false;
  }
  return !previousWasCombinator;
}

const MEDIA_PARAM_CHARS = /^[A-Za-z0-9\s(),:._/+%\-]+$/;

function isSafeMediaParams(params: string): boolean {
  if (typeof params !== "string") return false;
  const trimmed = params.trim();
  if (!trimmed || trimmed.length > 300) return false;
  if (!MEDIA_PARAM_CHARS.test(trimmed)) return false;
  if (trimmed.includes("/*") || trimmed.includes("*/")) return false;
  const compact = trimmed.toLowerCase().replace(/\s+/g, "");
  return !(
    compact.includes("url(") ||
    compact.includes("expression") ||
    compact.includes("script") ||
    compact.includes("javascript") ||
    compact.includes("vbscript") ||
    compact.includes("data:")
  );
}

function findTopLevelComma(input: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) return index;
  }
  return -1;
}

function rewriteVarValue(input: string, scopeId: string, depth: number): string | null {
  if (depth > MAX_VAR_DEPTH) return null;
  let out = "";
  let index = 0;
  while (index < input.length) {
    const char = input[index];
    if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < input.length && input[end] !== char) {
        if (input[end] === "\\") return null;
        end += 1;
      }
      if (end >= input.length) return null;
      out += input.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    if (char === "\\") return null;
    if (/[A-Za-z_-]/.test(char)) {
      let end = index;
      while (end < input.length && /[A-Za-z0-9_-]/.test(input[end])) end += 1;
      const identifier = input.slice(index, end);
      const previous = index > 0 ? input[index - 1] : "";
      const boundaryOk = !/[A-Za-z0-9_-]/.test(previous);
      if (identifier.toLowerCase() === "var" && input[end] === "(" && boundaryOk) {
        const open = end;
        let close = open + 1;
        let parenDepth = 1;
        let quote: string | null = null;
        while (close < input.length) {
          const inner = input[close];
          if (quote) {
            if (inner === quote) quote = null;
            else if (inner === "\\") return null;
            close += 1;
            continue;
          }
          if (inner === '"' || inner === "'") {
            quote = inner;
            close += 1;
            continue;
          }
          if (inner === "\\") return null;
          if (inner === "(") parenDepth += 1;
          else if (inner === ")") {
            parenDepth -= 1;
            if (parenDepth === 0) break;
          }
          close += 1;
        }
        if (parenDepth !== 0) return null;
        const innerText = input.slice(open + 1, close);
        const comma = findTopLevelComma(innerText);
        const namePart = (comma < 0 ? innerText : innerText.slice(0, comma)).trim();
        const match = /^--([A-Za-z_][A-Za-z0-9_-]*)$/.exec(namePart);
        if (!match) return null;
        let replacement = "var(--tw-" + scopeId + "-" + match[1];
        if (comma >= 0) {
          const fallback = innerText.slice(comma + 1).trim();
          if (fallback.length > MAX_VAR_FALLBACK_LENGTH) return null;
          const rewrittenFallback = rewriteVarValue(fallback, scopeId, depth + 1);
          if (rewrittenFallback === null) return null;
          replacement += ", " + rewrittenFallback;
        }
        replacement += ")";
        out += replacement;
        index = close + 1;
        continue;
      }
      out += identifier;
      index = end;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/** 把值里所有 var(--x[, fallback]) 改写成 var(--tw-<scope>-x ...)，递归处理 fallback */
function rewriteVarReferences(rawValue: string, scopeId: string): string | null {
  return rewriteVarValue(rawValue, scopeId, 0);
}

/** 把声明值里带引号的 CSS 字符串转成 CSS ident 转义形式（SSR 不能出现引号）*/
function unquoteCssStrings(value: string): string | null {
  let out = "";
  let index = 0;
  while (index < value.length) {
    const char = value[index];
    if (char !== '"' && char !== "'") {
      out += char;
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < value.length && value[end] !== char) {
      if (value[end] === "\\") return null;
      end += 1;
    }
    if (end >= value.length) return null;
    const escaped = escapeCssIdentifier(value.slice(index + 1, end));
    if (!escaped) return null;
    out += escaped + " ";
    index = end + 1;
  }
  if (/["'<>&]/.test(out)) return null;
  return out.trim();
}

function sanitizeScopedDeclaration(decl: Declaration, ctx: ScopeContext): [string, string] | null {
  if (decl.important) {
    pushError(ctx, "declaration dropped: !important is not allowed");
    return null;
  }
  // PostCSS 会把值/属性之间与末尾的注释收进 raws（decl.value 反而看不到注释），
  // 因此以完整声明文本为准检查 CSS 注释（契约：值含注释即丢弃）。
  if (decl.toString().includes("/*") || decl.toString().includes("*/")) {
    pushError(ctx, "declaration dropped: comment in declaration");
    return null;
  }
  const property = decl.prop;
  if (typeof property !== "string" || !property) return null;
  let outputProperty: string;
  let propertyForValueCheck: string;
  if (property.startsWith("--")) {
    const customName = property.slice(2);
    if (!CUSTOM_PROPERTY_NAME_PATTERN.test(customName)) {
      pushError(ctx, "declaration dropped: invalid custom property name");
      return null;
    }
    // 自定义属性名与引用一起进作用域内部命名空间，宿主 / 其它卡无法匹配。
    outputProperty = "--tw-" + ctx.scopeId + "-" + customName;
    propertyForValueCheck = property;
  } else {
    const lower = property.toLowerCase();
    if (!ALLOWED_PROPERTIES.has(lower)) {
      pushError(ctx, "declaration dropped: property " + lower.slice(0, 40));
      return null;
    }
    outputProperty = lower;
    propertyForValueCheck = lower;
  }

  const rewritten = rewriteVarReferences(decl.value, ctx.scopeId);
  if (rewritten === null) {
    pushError(ctx, "declaration dropped: invalid var() in " + outputProperty);
    return null;
  }
  const safeValue = sanitizeStyleValue(propertyForValueCheck, rewritten, { allowVars: true });
  if (safeValue === null) {
    pushError(ctx, "declaration dropped: unsafe value for " + outputProperty);
    return null;
  }
  const finalValue = unquoteCssStrings(safeValue);
  if (finalValue === null || !finalValue) {
    pushError(ctx, "declaration dropped: unsafe string in " + outputProperty);
    return null;
  }
  return [outputProperty, finalValue];
}

function buildRuleCss(rule: Rule, ctx: ScopeContext): string | null {
  const rawSelector = rule.selector;
  if (typeof rawSelector !== "string" || !rawSelector.trim()) {
    pushError(ctx, "rule dropped: empty selector");
    return null;
  }

  let selectorRoot: selectorParser.Root;
  try {
    selectorRoot = selectorParser().astSync(rawSelector);
  } catch {
    pushError(ctx, "rule dropped: invalid selector");
    return null;
  }
  if (selectorRoot.nodes.length === 0) {
    pushError(ctx, "rule dropped: empty selector");
    return null;
  }
  if (selectorRoot.nodes.length > MAX_SELECTORS_PER_RULE) {
    pushError(ctx, "rule dropped: too many selectors");
    return null;
  }

  const safeSelectors: string[] = [];
  const attrValue = escapeCssIdentifier(ctx.scopeId);
  if (!attrValue) {
    pushError(ctx, "rule dropped: invalid scope id");
    return null;
  }
  for (const selector of selectorRoot.nodes) {
    const original = selector.toString();
    if (!rewriteSelectorTree(selector, ctx, false)) {
      pushError(ctx, "selector dropped: " + original.trim().slice(0, 100));
      continue;
    }
    const rewritten = selector.toString().replace(/\s+/g, " ").trim();
    if (!rewritten) continue;
    safeSelectors.push("[" + CSS_SCOPE_ATTR + "=" + attrValue + "] " + rewritten);
  }
  if (safeSelectors.length === 0) return null;

  const declarations = new Map<string, string>();
  let declarationCount = 0;
  for (const child of rule.nodes) {
    if (child.type === "comment") continue;
    if (child.type !== "decl") {
      // CSS nesting / 规则内 at-rule 不是本功能支持的“普通规则集”。
      pushError(ctx, "rule dropped: nested rules are not supported");
      return null;
    }
    declarationCount += 1;
    if (declarationCount > MAX_DECLARATIONS_PER_RULE) {
      pushError(ctx, "rule dropped: too many declarations");
      return null;
    }
    const safe = sanitizeScopedDeclaration(child, ctx);
    if (safe) declarations.set(safe[0], safe[1]);
  }
  if (declarations.size === 0) {
    pushError(ctx, "rule dropped: no safe declarations");
    return null;
  }

  const body = Array.from(declarations.entries())
    .map(([property, value]) => "  " + property + ": " + value + ";")
    .join("\n");
  return safeSelectors.join(",\n") + " {\n" + body + "\n}";
}

function indentCss(css: string): string {
  return css
    .split("\n")
    .map((line) => (line ? "  " + line : line))
    .join("\n");
}

function processNodes(nodes: ChildNode[], out: string[], ctx: ScopeContext): void {
  for (const node of nodes) {
    if (ctx.overflow) return;
    if (node.type === "comment") continue;
    if (node.type === "rule") {
      ctx.ruleCount += 1;
      if (ctx.ruleCount > MAX_CSS_RULES) {
        ctx.overflow = true;
        pushError(ctx, "CSS dropped: rule count limit exceeded");
        return;
      }
      const css = buildRuleCss(node, ctx);
      if (css) out.push(css);
      continue;
    }
    if (node.type === "atrule") {
      processAtRule(node, out, ctx);
      continue;
    }
    pushError(ctx, "declaration dropped: outside a rule");
  }
}

function processAtRule(node: AtRule, out: string[], ctx: ScopeContext): void {
  const name = node.name.toLowerCase();
  if (name !== "media") {
    pushError(ctx, "at-rule dropped: @" + name.slice(0, 40));
    return;
  }
  if (!node.nodes || node.nodes.length === 0) {
    pushError(ctx, "at-rule dropped: empty @media");
    return;
  }
  if (!isSafeMediaParams(node.params)) {
    pushError(ctx, "at-rule dropped: unsafe @media params");
    return;
  }
  const inner: string[] = [];
  processNodes(node.nodes, inner, ctx);
  if (ctx.overflow || inner.length === 0) return;
  out.push("@media " + node.params.trim() + " {\n" + indentCss(inner.join("\n")) + "\n}");
}

export function makeScopedCss(rawCss: string, scopeId: string): ScopedCssResult {
  const errors: string[] = [];
  if (typeof rawCss !== "string" || !rawCss.trim()) return { css: "", errors };
  if (typeof scopeId !== "string" || !isValidScopeId(scopeId)) {
    return { css: "", errors: ["CSS dropped: invalid scope id"] };
  }
  if (rawCss.length > MAX_CSS_INPUT_LENGTH) {
    return { css: "", errors: ["CSS dropped: input length limit exceeded"] };
  }

  let root: postcss.Root;
  try {
    root = postcss.parse(rawCss);
  } catch {
    return { css: "", errors: ["CSS dropped: parse error"] };
  }

  const ctx: ScopeContext = { scopeId, errors, ruleCount: 0, overflow: false };
  try {
    const chunks: string[] = [];
    processNodes(root.nodes, chunks, ctx);
    if (ctx.overflow) return { css: "", errors };
    const css = chunks.join("\n");
    if (css.length > MAX_SCOPED_CSS_LENGTH) {
      pushError(ctx, "CSS dropped: output length limit exceeded");
      return { css: "", errors };
    }
    return { css, errors };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown";
    return { css: "", errors: errors.concat(["CSS dropped: processing error: " + message.slice(0, 200)]) };
  }
}
