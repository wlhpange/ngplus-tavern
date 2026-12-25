/**
 * 酒馆（SillyTavern）角色卡支持度静态分析。
 *
 * 导入预览时，把卡片里「当前版本直接用不了 / 只能用一部分」的特性静态列出来，
 * 让用户确认导入之前就有预期。这里只做字符串 / 正则检查：不执行卡内任何内容，
 * 不依赖 Node 或 React，和卡片的原始 JSON 形态（V1 平铺 / V2、V3 的 data）解耦。
 */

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

/** 与 inlineStyle.ts 白名单不一致的常见声明属性（vendor 前缀会先剥掉）。 */
const REJECTED_CSS_PROPERTIES = new Set<string>([
  "z-index",
  "transform",
  "animation",
  "transition",
  "filter",
  "background-image",
]);

const POSITION_VALUE_RE = /\b(?:absolute|fixed|sticky)\b/i;
const BAD_CSS_FUNCTION_RE = /(?:var|url)\s*\(/i;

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

function scanJsExtensions(data: Dict, raw: Dict): { count: number; examples: string[] } {
  const bag = new ExampleBag();
  const seen = new WeakSet<object>();
  let count = 0;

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
    for (const [key, child] of Object.entries(value as Dict)) {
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
  return { count, examples: bag.list };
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
  }
  return { count, examples: bag.list };
}

function isRejectedCssProperty(property: string): boolean {
  if (REJECTED_CSS_PROPERTIES.has(property)) return true;
  return property.startsWith("animation-") || property.startsWith("transition-");
}

function scanInlineCss(segments: string[]): { count: number; examples: string[] } {
  const bag = new ExampleBag();
  let count = 0;

  for (const text of segments) {
    const styleTags = /<style\b/gi;
    let match: RegExpExecArray | null;
    while ((match = styleTags.exec(text)) !== null) {
      count += 1;
      bag.add(text.slice(match.index, match.index + MAX_EXAMPLE_CHARS));
    }

    const classAttrs = /\bclass\s*=/gi;
    while ((match = classAttrs.exec(text)) !== null) {
      count += 1;
      bag.add(text.slice(match.index, match.index + 24));
    }

    const styleAttrs = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi;
    while ((match = styleAttrs.exec(text)) !== null) {
      const style = match[1] ?? match[2] ?? match[3] ?? "";
      for (const declaration of style.split(";")) {
        const colon = declaration.indexOf(":");
        if (colon < 0) continue;
        const rawProperty = declaration.slice(0, colon).trim().toLowerCase();
        if (!rawProperty) continue;
        const property = rawProperty.replace(/^-(?:webkit|moz|ms|o)-/, "");
        const value = declaration.slice(colon + 1).trim();
        const rejected =
          isRejectedCssProperty(property) ||
          (property === "position" && POSITION_VALUE_RE.test(value)) ||
          BAD_CSS_FUNCTION_RE.test(value);
        if (!rejected) continue;
        count += 1;
        bag.add(declaration.trim());
      }
    }
  }

  return { count, examples: bag.list };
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
} {
  const bag = new ExampleBag();
  let count = 0;
  let hasTavernMacro = false;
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
      count += 1;
      bag.add(macroDisplay(name));
    }
  }
  return { count, examples: bag.list, hasTavernMacro };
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

/**
 * 已支持特性顺序固定：HTML 状态栏 → 状态占位符 → mes_example → depth_prompt →
 * 世界书书级配置 → 动态世界书 → 正则脚本 → 酒馆常用宏 → 备选开场白 → system_prompt {{original}}。
 */
function detectSupported(
  data: Dict,
  raw: Dict,
  segments: string[],
  hasTavernMacro: boolean,
): string[] {
  const supported: string[] = [];

  if (segments.some((text) => /stci_/i.test(text) || /<details\b/i.test(text))) {
    supported.push("HTML 状态栏（安全渲染）");
  }
  if (segments.some((text) => STATE_PLACEHOLDER_RE.test(text))) {
    supported.push("状态占位符（6 个）");
  }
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
  if (hasTavernMacro) supported.push("酒馆常用宏（random / pick / roll / time 等）");
  if (nonEmptyField(data.alternate_greetings)) supported.push("备选开场白");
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

    const js = scanJsExtensions(data, rawCard);
    if (js.count > 0) {
      findings.push({
        id: "js-extensions",
        label: "酒馆助手 / MVU 等脚本扩展",
        severity: "unsupported",
        count: js.count,
        detail: "依赖脚本运行的能力不会执行；HTML 仅按静态安全白名单渲染",
        examples: js.examples,
      });
    }

    const html = scanActiveHtml(segments);
    if (html.count > 0) {
      findings.push({
        id: "active-html",
        label: "可执行/内嵌 HTML（script / iframe）",
        severity: "unsupported",
        count: html.count,
        detail: "这些标签连同内容会被安全过滤剥离，不会渲染或执行",
        examples: html.examples,
      });
    }

    const css = scanInlineCss(segments);
    if (css.count > 0) {
      findings.push({
        id: "inline-css",
        label: "超出白名单的 CSS（style 标签 / class / 定位动画等）",
        severity: "partial",
        count: css.count,
        detail:
          "安全渲染只保留内联 style 白名单；style 标签、class 与定位/动画/外部 URL 等声明会被过滤，换主题或复杂布局的卡可能变样",
        examples: css.examples,
      });
    }

    const macros = scanUnknownMacros(segments);
    if (macros.count > 0) {
      findings.push({
        id: "unknown-macros",
        label: "尚未支持的角色卡宏",
        severity: "partial",
        count: macros.count,
        detail: "开场白/回复中未识别的宏会被清理；提示词中保留原文；random、pick、roll、time 等常用宏已支持，其余未注册宏暂不支持",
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

    const ejs = countMatches(segments, "<%", "g");
    if (ejs > 0) {
      findings.push({
        id: "ejs-template",
        label: "模板脚本（EJS / <% %>）",
        severity: "unsupported",
        count: ejs,
        detail: "模板不会执行，只会按原文字面保留或清理",
      });
    }

    const unmappedFields = ["nickname", "assets", "group_only_greetings"].filter((field) =>
      nonEmptyField(data[field]),
    );
    if (unmappedFields.length > 0) {
      findings.push({
        id: "unmapped-card-fields",
        label: "未参与提示词/渲染的 CC 字段",
        severity: "partial",
        count: unmappedFields.length,
        detail: "这些字段已随原始卡/书级元数据原样存档，但不会进入提示词或界面渲染（如昵称/素材/群聊专用开场白）",
        examples: unmappedFields,
      });
    }

    return { findings, supported: detectSupported(data, rawCard, segments, macros.hasTavernMacro) };
  } catch {
    return { findings: [], supported: [] };
  }
}
