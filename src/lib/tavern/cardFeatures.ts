/**
 * 酒馆（SillyTavern）角色卡支持度静态分析。
 *
 * 导入预览时，把卡片里「当前版本直接用不了 / 只能用一部分」的特性静态列出来，
 * 让用户确认导入之前就有预期。这里只做静态分析（字符串 / 正则，并复用 scopedCss
 * 等纯函数解析）：不执行卡内任何内容，不依赖 Node 或 React，和卡片的原始 JSON
 * 形态（V1 平铺 / V2、V3 的 data）解耦。
 */

import { extractCardScripts } from "./cardScripts";
import { splitTavernFrameBlocks } from "./iframeSandbox";
import { ALLOWED_PROPERTIES, sanitizeStyleValue } from "./inlineStyle";
import { extractStyleBlocks, makeScopedCss } from "./scopedCss";
import { isReservedVariableKey } from "./variables";

export type CardSupportSeverity = "partial" | "unsupported";

export interface CardSupportFinding {
  id: string;
  label: string;
  severity: CardSupportSeverity;
  count: number;
  detail: string;
  examples?: string[];
}

export interface CardSupportReport {
  findings: CardSupportFinding[];
  supported: string[];
}

type Dict = Record<string, unknown>;

const MAX_EXAMPLES = 3;
const MAX_EXAMPLE_CHARS = 40;

const TEXT_FIELDS = [
  "description",
  "personality",
  "scenario",
  "first_mes",
  "mes_example",
  "system_prompt",
  "post_history_instructions",
  "creator_notes",
] as const;

/** 第三轮已支持的 SillyTavern 常用宏（宏名大小写不敏感，参数用 : / :: 分隔）。 */
const SUPPORTED_TAVERN_MACRO_NAMES = new Set<string>([
  "random",
  "pick",
  "roll",
  "time",
  "date",
  "weekday",
  "newline",
]);

/** 当前提示词 / 状态栏认识的双花括号宏（取 head，trim 后比较）。 */
const KNOWN_MACROS = new Set<string>([
  "char",
  "user",
  "original",
  "char_loc",
  "char_status",
  "system_status",
  "user_traits",
  "user_inventory",
  "other_characters_status",
  ...SUPPORTED_TAVERN_MACRO_NAMES,
]);

/** 已知的六个状态占位符（同时属于 KNOWN_MACROS）。 */
const STATE_PLACEHOLDER_RE =
  /\{\{\s*(?:char_loc|char_status|system_status|user_traits|user_inventory|other_characters_status)\s*\}\}/;

/** 明确指向「需要 JS 运行时」的扩展 token；MVU 用边界避免误伤普通英文。 */
const JS_TOKEN_RE =
  /tavern[_ -]?helper|js[_ -]?slash[_ -]?runner|(?<![a-z0-9])mvu(?![a-z0-9])|updatevariable|statusplaceholderimpl/i;

/** P2-2：只有 extensions 里的这些声明键（及 tavern_helper.scripts）走隔离脚本沙箱。 */
const SUPPORTED_SCRIPT_CONTAINER_KEYS = new Set<string>([
  "TavernHelper_characterScripts",
  "TavernHelper_globalScripts",
  "tavern_helper_scripts",
  "character_scripts",
  "scripts",
]);

/** P2-1：自动注册会话变量的合法 key 形状（与 variables.ts 的发现规则一致）。 */
const CUSTOM_VARIABLE_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;

function isDict(value: unknown): value is Dict {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringifySafe(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? text : "";
  } catch {
    return "";
  }
}

function sameSerialized(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return stringifySafe(a) === stringifySafe(b);
}

function cleanSnippet(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function clipExample(value: string): string {
  const clean = cleanSnippet(value);
  if (clean.length <= MAX_EXAMPLE_CHARS) return clean;
  return clean.slice(0, MAX_EXAMPLE_CHARS - 1) + "…";
}

/** 最多 3 条、每条 ≤40 字、去重、按出现顺序。 */
class ExampleBag {
  readonly list: string[] = [];
  private readonly seen = new Set<string>();

  add(value: string): void {
    if (this.list.length >= MAX_EXAMPLES) return;
    const snippet = clipExample(value);
    if (!snippet || this.seen.has(snippet)) return;
    this.seen.add(snippet);
    this.list.push(snippet);
  }
}

function addStrings(out: string[], value: unknown, depth = 0, seen = new WeakSet<object>()): void {
  if (depth > 24) return;
  if (typeof value === "string") {
    if (value.length > 0) out.push(value);
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) addStrings(out, item, depth + 1, seen);
    return;
  }
  for (const child of Object.values(value as Dict)) addStrings(out, child, depth + 1, seen);
}

/** data.extensions 为主，raw.extensions 为旧卡兼容；相同内容只算一次。 */
function getExtensions(data: Dict, raw: Dict): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<string>();
  const push = (value: unknown) => {
    if (value === undefined || value === null) return;
    const sig = stringifySafe(value);
    if (sig) {
      if (seen.has(sig)) return;
      seen.add(sig);
    }
    out.push(value);
  };
  push(data.extensions);
  if (raw !== data) push(raw.extensions);
  return out;
}

function getBook(data: Dict, raw: Dict): Dict | null {
  if (isDict(data.character_book)) return data.character_book;
  if (raw !== data && isDict(raw.character_book)) return raw.character_book;
  return null;
}

/** 与检测项同样的文本范围：卡文本字段 + 世界书条目正文 + extensions 的所有字符串值。 */
function collectTextSegments(data: Dict, raw: Dict): string[] {
  const parts: string[] = [];
  for (const field of TEXT_FIELDS) addStrings(parts, data[field]);
  addStrings(parts, data.alternate_greetings);

  const book = getBook(data, raw);
  if (book && Array.isArray(book.entries)) {
    for (const entry of book.entries) {
      if (isDict(entry)) addStrings(parts, entry.content);
    }
  }

  const seen = new Set<string>();
  for (const ext of getExtensions(data, raw)) {
    const sig = stringifySafe(ext);
    if (sig) {
      if (seen.has(sig)) continue;
      seen.add(sig);
    }
    addStrings(parts, ext);
  }
  return parts;
}

function countMatches(segments: string[], source: string, flags: string): number {
  let count = 0;
  for (const text of segments) {
    const re = new RegExp(source, flags.includes("g") ? flags : flags + "g");
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      count += 1;
      if (match[0].length === 0) re.lastIndex += 1;
    }
  }
  return count;
}

function regexScriptCount(data: Dict, raw: Dict): number {
  for (const ext of getExtensions(data, raw)) {
    if (!isDict(ext)) continue;
    const scripts = ext.regex_scripts;
    if (Array.isArray(scripts) && scripts.length > 0) return scripts.length;
  }
  return 0;
}

function scanJsExtensions(data: Dict, raw: Dict): {
  count: number;
  examples: string[];
  hasSupportedScripts: boolean;
} {
  const bag = new ExampleBag();
  const seen = new WeakSet<object>();
  let count = 0;

  let hasSupportedScripts = false;
  try {
    hasSupportedScripts = extractCardScripts(raw).length > 0;
  } catch {
    hasSupportedScripts = false;
  }

  // 只有 data.extensions / raw.extensions 里的声明键才算「受支持的脚本键」；
  // 嵌套在别的对象里的同名 key 仍按普通 JS 扩展处理。
  const extensionObjects = new Set<object>();
  if (isDict(data.extensions)) extensionObjects.add(data.extensions);
  if (raw !== data && isDict(raw.extensions)) extensionObjects.add(raw.extensions);

  const visit = (value: unknown, depth: number): void => {
    if (depth > 30) return;
    if (typeof value === "string") {
      const match = JS_TOKEN_RE.exec(value);
      if (!match) return;
      count += 1;
      const from = Math.max(0, match.index - 10);
      const to = Math.min(value.length, match.index + match[0].length + 14);
      bag.add(value.slice(from, to));
      return;
    }
    if (value === null || typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const inExtensions = extensionObjects.has(value);
    for (const [key, child] of Object.entries(value as Dict)) {
      // 受支持的脚本声明容器整块跳过：里面的代码是否含 MVU/TavernHelper 字样
      // 不应再算成「未知脚本扩展」。是否真的可执行由用户逐个显式开启决定。
      if (inExtensions && SUPPORTED_SCRIPT_CONTAINER_KEYS.has(key)) continue;
      if (
        inExtensions &&
        key === "tavern_helper" &&
        isDict(child) &&
        child.scripts !== undefined
      ) {
        // extensions.tavern_helper.scripts 是受支持声明路径；tavern_helper 这个
        // 命名空间本身不再算未知，仍检查它的其它子键。
        for (const [helperKey, helperChild] of Object.entries(child)) {
          if (helperKey === "scripts") continue;
          if (JS_TOKEN_RE.test(helperKey)) {
            count += 1;
            bag.add(helperKey);
          } else {
            visit(helperChild, depth + 1);
          }
        }
        continue;
      }
      if (JS_TOKEN_RE.test(key)) {
        count += 1;
        bag.add(key);
      } else {
        visit(child, depth + 1);
      }
    }
  };

  visit(data, 0);
  // V2 的 data.extensions 已在 data 里扫过；另外兼容挂在 raw 顶层的 extensions。
  if (raw !== data && raw.extensions !== undefined && !sameSerialized(data.extensions, raw.extensions)) {
    visit(raw.extensions, 0);
  }
  return { count, examples: bag.list, hasSupportedScripts };
}

function scanActiveHtml(segments: string[]): { count: number; examples: string[] } {
  const bag = new ExampleBag();
  let count = 0;
  const source = /<\s*(?:script|iframe|object|embed)\b/gi.source;
  for (const text of segments) {
    const re = new RegExp(source, "gi");
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      count += 1;
      bag.add(text.slice(match.index, match.index + MAX_EXAMPLE_CHARS));
      if (match[0].length === 0) re.lastIndex += 1;
    }

    // 普通内联事件属性（onclick / onerror / onload …）也属于可执行 HTML，
    // 不因为有了 tavern-frame 围栏沙箱就声称通用 JS HTML 已受支持。
    const tagRe = /<[A-Za-z][^<>]*>/g;
    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = tagRe.exec(text)) !== null) {
      const tag = tagMatch[0];
      const eventRe = /[\s"'/]on[a-z][a-z0-9_-]*\s*=/gi;
      let eventMatch: RegExpExecArray | null;
      while ((eventMatch = eventRe.exec(tag)) !== null) {
        count += 1;
        const start = tagMatch.index + eventMatch.index;
        bag.add(text.slice(start, start + MAX_EXAMPLE_CHARS));
      }
    }
  }
  return { count, examples: bag.list };
}

const CSS_SCAN_SCOPE_ID = "twfeature0";

/** 与 inlineStyle 的 splitDeclarations 同规则：忽略引号/括号里的分号。 */
function splitCssDeclarations(style: string): string[] {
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

/** 内联 style 声明会不会被 inlineStyle 白名单（含值校验）丢弃。 */
function isRejectedInlineDeclaration(declaration: string): boolean {
  const colon = declaration.indexOf(":");
  if (colon < 0) return false;
  const property = declaration.slice(0, colon).trim().toLowerCase();
  if (!property) return false;
  if (!ALLOWED_PROPERTIES.has(property)) return true;
  if (!/^[a-z][a-z-]*$/.test(property)) return true;
  return sanitizeStyleValue(property, declaration.slice(colon + 1)) === null;
}

/** 展示给用户的危险 CSS 片段（不是解析器，只用于 examples）。 */
function addCssDangerExamples(bag: ExampleBag, block: string): void {
  const patterns: RegExp[] = [
    /@import\b[^;{}]{0,80}/i,
    /@font-face\b[^{]{0,80}/i,
    /url\s*\([^)]{0,80}/i,
    /expression\s*\([^)]{0,80}/i,
    /position\s*:\s*(?:fixed|absolute|sticky)\b/i,
    /!\s*important\b/i,
  ];
  for (const re of patterns) {
    const match = re.exec(block);
    if (match) bag.add(match[0]);
  }
}

/**
 * P2-4：普通 class / 安全内联 style / 安全 style 块由 scoped CSS 安全子集支持，
 * 不再报 inline-css；只有真实会被过滤丢弃的危险声明 / at-rule / 选择器才计入。
 * count = 被过滤的危险模式/位置数；hasScopedCss = 是否出现 class / style / style 块。
 */
function scanInlineCss(segments: string[]): {
  count: number;
  examples: string[];
  hasScopedCss: boolean;
} {
  const bag = new ExampleBag();
  let count = 0;
  let hasScopedCss = false;

  for (const text of segments) {
    let strippedText = text;
    if (/<style\b/i.test(text)) {
      const extracted = extractStyleBlocks(text);
      strippedText = extracted.strippedText;
      if (extracted.blocks.length > 0 || extracted.errors.length > 0) hasScopedCss = true;
      for (const error of extracted.errors) {
        count += 1;
        bag.add(error);
      }
      for (const block of extracted.blocks) {
        // 用真实 scoped CSS 过滤器决定是否有会被丢掉的东西，避免普通 style 块误报。
        const scoped = makeScopedCss(block, CSS_SCAN_SCOPE_ID);
        // `rule dropped: no safe declarations` 是声明被过滤后的结果，不是
        // 独立危险位置；空规则 / 全被丢弃的规则不应重复计数或单独报 finding。
        const errors = scoped.errors.filter(
          (error) => error !== "rule dropped: no safe declarations",
        );
        if (errors.length === 0) continue;
        count += errors.length;
        addCssDangerExamples(bag, block);
        for (const error of errors) bag.add(error);
      }
    }

    if (/(?:^|[\s"'<>/])class\s*=/i.test(strippedText)) hasScopedCss = true;

    const styleAttrs =
      /(?:^|[\s"'<>/])style\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi;
    let match: RegExpExecArray | null;
    while ((match = styleAttrs.exec(strippedText)) !== null) {
      hasScopedCss = true;
      const style = match[1] ?? match[2] ?? match[3] ?? "";
      for (const declaration of splitCssDeclarations(style)) {
        if (!isRejectedInlineDeclaration(declaration)) continue;
        count += 1;
        bag.add(declaration.trim());
      }
    }
  }

  return { count, examples: bag.list, hasScopedCss };
}

/** 宏名 head：`{{random::a,b}}` → random，`{{roll:1d6}}` → roll。 */
function macroHead(name: string): string {
  return name.split(/::|:/)[0].trim();
}

/** 返回示例里的宏名（去掉 :: 参数），方便用户读懂；计数仍是完整出现次数。 */
function macroDisplay(name: string): string {
  return "{{" + (macroHead(name) || name) + "}}";
}

function scanUnknownMacros(segments: string[]): {
  count: number;
  examples: string[];
  hasTavernMacro: boolean;
  hasCustomVariable: boolean;
} {
  const bag = new ExampleBag();
  let count = 0;
  let hasTavernMacro = false;
  let hasCustomVariable = false;
  for (const text of segments) {
    const re = /\{\{([^{}]*)\}\}/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const name = match[1].trim();
      if (!name) continue;
      const head = macroHead(name);
      // ST 宏实现本身大小写不敏感；已支持的常用宏不算未知宏。
      if (SUPPORTED_TAVERN_MACRO_NAMES.has(head.toLowerCase())) {
        hasTavernMacro = true;
        continue;
      }
      if (KNOWN_MACROS.has(head)) continue;
      // P2-1：卡文本里合法的 {{key}} 会自动注册为自定义会话变量，
      // 不再算未知宏。带参数 / 非法名 / 保留字（大写形态）仍按未知宏处理。
      if (CUSTOM_VARIABLE_KEY_RE.test(name) && !isReservedVariableKey(name)) {
        hasCustomVariable = true;
        continue;
      }
      count += 1;
      bag.add(macroDisplay(name));
    }
  }
  return { count, examples: bag.list, hasTavernMacro, hasCustomVariable };
}

function scanWorldbookDynamic(book: Dict | null): { count: number; examples: string[] } {
  const bag = new ExampleBag();
  if (!book || !Array.isArray(book.entries)) return { count: 0, examples: [] };
  let count = 0;
  book.entries.forEach((entry, index) => {
    if (!isDict(entry)) return;
    const ext = isDict(entry.extensions) ? entry.extensions : {};
    let affected = false;
    // CC 导出有时把 ST 的动态字段放在顶层，有时放进 extensions；两处都看。
    for (const probability of [entry.probability, ext.probability]) {
      if (typeof probability === "number" && Number.isFinite(probability) && probability !== 100) {
        affected = true;
      }
    }
    for (const group of [entry.group, ext.group]) {
      if (typeof group === "string" && group.trim() !== "") affected = true;
    }
    for (const key of ["sticky", "cooldown", "delay"] as const) {
      for (const value of [entry[key], ext[key]]) {
        if (typeof value === "number" && Number.isFinite(value) && value > 0) affected = true;
      }
    }
    for (const selective of [entry.selectiveLogic, ext.selectiveLogic]) {
      if (typeof selective === "number" && Number.isFinite(selective) && selective !== 0) affected = true;
    }
    // priority 只在分组内排序用；默认 0，非 0 才算使用了动态字段。
    for (const priority of [entry.priority, ext.priority]) {
      if (typeof priority === "number" && Number.isFinite(priority) && priority !== 0) affected = true;
    }
    if (!affected) return;
    count += 1;
    const name =
      (typeof entry.name === "string" && entry.name.trim()) ||
      (typeof entry.comment === "string" && entry.comment.trim()) ||
      "#" + (index + 1);
    bag.add(String(name));
  });
  return { count, examples: bag.list };
}

function nonEmptyField(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return false;
}

const BOOK_CONFIG_KEYS = ["scan_depth", "token_budget", "recursive_scanning"] as const;

function hasDefinedKey(obj: Dict, key: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(obj, key) &&
    obj[key] !== undefined &&
    obj[key] !== null
  );
}

/** 书级配置只在 character_book.extensions 中才真正生效（与 SillyTavern 一致）。 */
function hasExtensionBookLevelConfig(book: Dict): boolean {
  const ext = book.extensions;
  return isDict(ext) && BOOK_CONFIG_KEYS.some((key) => hasDefinedKey(ext, key));
}

/** character_book 顶层出现的书级配置键：只算声明，不算生效。 */
function declaredBookConfigKeys(book: Dict): string[] {
  return BOOK_CONFIG_KEYS.filter((key) => hasDefinedKey(book, key));
}

function hasDepthPrompt(data: Dict, raw: Dict): boolean {
  for (const ext of getExtensions(data, raw)) {
    if (!isDict(ext)) continue;
    const depthPrompt = ext.depth_prompt;
    if (isDict(depthPrompt) && typeof depthPrompt.prompt === "string" && depthPrompt.prompt.trim() !== "") {
      return true;
    }
  }
  return false;
}

/** data 顶层里已经映射 / 已单独处理，不算 unmapped 的 CC 字段。 */
const KNOWN_CARD_DATA_FIELDS = new Set<string>([
  ...TEXT_FIELDS,
  "data",
  "name",
  "alternate_greetings",
  "character_book",
  "extensions",
  "tags",
  "creator",
  "character_version",
  "group_only_greetings",
  "nickname",
  "assets",
  "creation_date",
  "modification_date",
  "spec",
  "spec_version",
  "chat",
]);

/**
 * 未被提示词 / 渲染使用的 CC 字段：nickname、assets 与未识别的自定义顶层字段。
 * group_only_greetings 现在由群聊首条开场白使用，不再算 unmapped。
 */
function collectUnmappedFields(data: Dict): string[] {
  const out: string[] = [];
  for (const field of ["nickname", "assets"]) {
    if (nonEmptyField(data[field])) out.push(field);
  }
  const unknown: string[] = [];
  let keys: string[] = [];
  try {
    keys = Object.keys(data);
  } catch {
    keys = [];
  }
  for (const key of keys) {
    if (out.includes(key) || KNOWN_CARD_DATA_FIELDS.has(key)) continue;
    if (nonEmptyField(data[key])) unknown.push(key);
  }
  unknown.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  out.push(...unknown);
  return out;
}

/** P2-3：把 tavern-frame / tavern-iframe 围栏块从普通 HTML/CSS 扫描中整块剔除。 */
function stripTavernFrames(text: string): { text: string; frames: number } {
  if (!/tavern-(?:frame|iframe)/i.test(text)) return { text, frames: 0 };
  try {
    const split = splitTavernFrameBlocks(text);
    let frames = 0;
    const kept: string[] = [];
    for (const segment of split.segments) {
      if (segment.kind === "frame") frames += 1;
      else if (segment.text) kept.push(segment.text);
    }
    if (frames === 0) return { text, frames: 0 };
    return { text: kept.join("\n"), frames };
  } catch {
    return { text, frames: 0 };
  }
}

interface SupportSignals {
  hasTavernMacro: boolean;
  hasCustomVariable: boolean;
  hasScopedCss: boolean;
  hasTavernFrame: boolean;
  hasSupportedScripts: boolean;
  hasGroupOnlyGreeting: boolean;
}

/**
 * 已支持特性顺序固定：HTML 状态栏 → 状态占位符 → 自定义会话变量 → 作用域 CSS →
 * 沙箱 iframe → mes_example → depth_prompt → 世界书书级配置 → 动态世界书 →
 * 正则脚本 → 隔离脚本沙箱 → 酒馆常用宏 → 备选开场白 → 群聊专用开场白 →
 * system_prompt {{original}}。
 */
function detectSupported(
  data: Dict,
  raw: Dict,
  segments: string[],
  signals: SupportSignals,
): string[] {
  const supported: string[] = [];

  if (segments.some((text) => /stci_/i.test(text) || /<details\b/i.test(text))) {
    supported.push("HTML 状态栏（安全渲染）");
  }
  if (segments.some((text) => STATE_PLACEHOLDER_RE.test(text))) {
    supported.push("状态占位符（6 个）");
  }
  if (signals.hasCustomVariable) supported.push("自定义会话变量（自动注册）");
  if (signals.hasScopedCss) supported.push("作用域自定义 CSS（class / style 安全子集）");
  if (signals.hasTavernFrame) supported.push("沙箱 iframe 前端卡（tavern-frame 代码块）");
  if (typeof data.mes_example === "string" && data.mes_example.trim() !== "") {
    supported.push("mes_example 样例注入");
  }
  if (hasDepthPrompt(data, raw)) supported.push("depth_prompt 深度指令");
  const book = getBook(data, raw);
  if (book && hasExtensionBookLevelConfig(book)) supported.push("世界书书级配置");
  if (book && scanWorldbookDynamic(book).count > 0) {
    supported.push("动态世界书（probability / 分组 / sticky / cooldown / delay）");
  }
  if (regexScriptCount(data, raw) > 0) supported.push("正则脚本（声明式子集）");
  if (signals.hasSupportedScripts) {
    supported.push("隔离脚本沙箱（需显式启用，受限协议）");
  }
  if (signals.hasTavernMacro) supported.push("酒馆常用宏（random / pick / roll / time 等）");
  if (nonEmptyField(data.alternate_greetings)) supported.push("备选开场白");
  if (signals.hasGroupOnlyGreeting) supported.push("群聊专用开场白");
  if (typeof data.system_prompt === "string" && data.system_prompt.includes("{{original}}")) {
    supported.push("system_prompt {{original}}");
  }
  return supported;
}

/**
 * 静态分析一张原始角色卡（parseCardBytes 的结果）的支持度。
 * 永远不抛：非法 / 未知输入返回空报告。findings 顺序固定：
 * js-extensions → active-html → inline-css → unknown-macros →
 * book-config-declared → ejs-template → unmapped-card-fields。
 */
export function analyzeCardSupport(rawCard: unknown): CardSupportReport {
  try {
    if (!isDict(rawCard)) return { findings: [], supported: [] };
    const data = isDict(rawCard.data) ? rawCard.data : rawCard;
    const findings: CardSupportFinding[] = [];
    const segments = collectTextSegments(data, rawCard);

    // P2-3：tavern-frame / tavern-iframe 围栏块走沙箱 iframe，其源码不是普通 HTML，
    // 不参与 active-html / CSS / EJS 等普通文本扫描。
    const visibleSegments: string[] = [];
    let tavernFrameCount = 0;
    for (const segment of segments) {
      const stripped = stripTavernFrames(segment);
      tavernFrameCount += stripped.frames;
      if (stripped.text.length > 0) visibleSegments.push(stripped.text);
    }

    const js = scanJsExtensions(data, rawCard);
    if (js.count > 0) {
      findings.push({
        id: "js-extensions",
        label: "酒馆助手 / MVU 等脚本扩展",
        severity: "unsupported",
        count: js.count,
        detail:
          "仅显式声明且被用户逐个开启的脚本才会进入隔离 iframe + Worker 沙箱（受限协议，并非完整 MVU/TavernHelper API）；其余脚本扩展不会执行，HTML 仅按静态安全白名单渲染",
        examples: js.examples,
      });
    }

    const html = scanActiveHtml(visibleSegments);
    if (html.count > 0) {
      findings.push({
        id: "active-html",
        label: "可执行/内嵌 HTML（script / iframe / on* 事件属性）",
        severity: "unsupported",
        count: html.count,
        detail: "这些标签连同内容与内联事件属性（onclick / onerror 等）会被安全过滤剥离，不会渲染或执行",
        examples: html.examples,
      });
    }

    const css = scanInlineCss(visibleSegments);
    if (css.count > 0) {
      findings.push({
        id: "inline-css",
        label: "会被过滤的不安全 CSS（at-rule / 危险声明）",
        severity: "partial",
        count: css.count,
        detail:
          "作用域 CSS 只支持安全子集：@import、@font-face、url()、expression()、position:fixed、!important 及白名单外的声明 / 选择器会被过滤丢弃，部分样式可能不生效",
        examples: css.examples,
      });
    }

    const macros = scanUnknownMacros(visibleSegments);
    if (macros.count > 0) {
      findings.push({
        id: "unknown-macros",
        label: "尚未支持的角色卡宏",
        severity: "partial",
        count: macros.count,
        detail:
          "开场白/回复中未识别的宏会被清理；提示词中保留原文；random、pick、roll、time 等常用宏与合法自定义会话变量已支持，其余未识别宏暂不支持",
        examples: macros.examples,
      });
    }

    const book = getBook(data, rawCard);
    const declaredBookConfig = book ? declaredBookConfigKeys(book) : [];
    if (declaredBookConfig.length > 0) {
      findings.push({
        id: "book-config-declared",
        label: "书级世界书配置（仅顶层声明）",
        severity: "partial",
        count: declaredBookConfig.length,
        detail:
          "顶层 scan_depth/token_budget/recursive_scanning 在 SillyTavern 中只是声明、不自动生效；本应用也不自动套用，可在世界书页面手动设置本书的扫描深度/预算/递归覆盖。",
        examples: declaredBookConfig,
      });
    }

    const ejs = countMatches(visibleSegments, "<%", "g");
    if (ejs > 0) {
      findings.push({
        id: "ejs-template",
        label: "模板脚本（EJS / <% %>）",
        severity: "unsupported",
        count: ejs,
        detail: "模板不会执行，只会按原文字面保留或清理",
      });
    }

    const unmappedFields = collectUnmappedFields(data);
    if (unmappedFields.length > 0) {
      findings.push({
        id: "unmapped-card-fields",
        label: "未参与提示词/渲染的 CC 字段",
        severity: "partial",
        count: unmappedFields.length,
        detail:
          "这些字段已随原始卡/书级元数据原样存档，但不会进入提示词或界面渲染（如昵称、素材与未识别的自定义顶层字段）",
        examples: unmappedFields,
      });
    }

    return {
      findings,
      supported: detectSupported(data, rawCard, visibleSegments, {
        hasTavernMacro: macros.hasTavernMacro,
        hasCustomVariable: macros.hasCustomVariable,
        hasScopedCss: css.hasScopedCss,
        hasTavernFrame: tavernFrameCount > 0,
        hasSupportedScripts: js.hasSupportedScripts,
        hasGroupOnlyGreeting: nonEmptyField(data.group_only_greetings),
      }),
    };
  } catch {
    return { findings: [], supported: [] };
  }
}
