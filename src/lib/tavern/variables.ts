/**
 * P2-1 显式会话变量：纯逻辑核心（无 DB / React 依赖）。
 *
 * 六个状态栏占位符（STATUS_PLACEHOLDER_KEYS）是内置字段；卡文本里出现
 * 的其他 {{name}} 占位符会自动注册为 text 字段（source=card），无需改
 * STATUS_PLACEHOLDER_KEYS。值持久化在 chat_session_variables，按会话隔离。
 */
import { STATUS_FALLBACKS, type StatusPlaceholderKey } from "./status";

export type VariableKind = "text" | "html-list" | "html-block";

export interface VariableFieldDef {
  key: string;
  label: string;
  kind: VariableKind;
  /** 值为空时的回退文本（内置字段取 STATUS_FALLBACKS；卡字段为 ""） */
  fallback: string;
  source: "builtin" | "card";
}

export interface VariableContext {
  fields: VariableFieldDef[];
  values: Record<string, string>;
}

export const MAX_VARIABLE_FIELDS = 64;
export const MAX_VARIABLE_KEY_LENGTH = 32;
export const MAX_VARIABLE_VALUE_LENGTH = 8000;
export const MAX_VARIABLE_PATCHES = 64;

/** 保留字（小写）：char/user/original 与 ST 宏名，不能注册为自定义变量。 */
export const RESERVED_VARIABLE_KEYS: readonly string[] = Object.freeze([
  "char",
  "user",
  "original",
  "random",
  "pick",
  "roll",
  "time",
  "date",
  "weekday",
  "newline",
]);

const RESERVED_VARIABLE_KEY_SET = new Set(RESERVED_VARIABLE_KEYS);

export function isReservedVariableKey(key: string): boolean {
  return typeof key === "string" && RESERVED_VARIABLE_KEY_SET.has(key.toLowerCase());
}

const BUILTIN_META: ReadonlyArray<{
  key: StatusPlaceholderKey;
  label: string;
  kind: VariableKind;
}> = [
  { key: "char_loc", label: "地点", kind: "text" },
  { key: "char_status", label: "当前状态", kind: "text" },
  { key: "system_status", label: "系统状态", kind: "text" },
  { key: "user_traits", label: "持有词条", kind: "html-list" },
  { key: "user_inventory", label: "装备/物品", kind: "html-list" },
  { key: "other_characters_status", label: "在场其他人物", kind: "html-block" },
];

/** 六个内置状态字段（顺序与 STATUS_PLACEHOLDER_KEYS 一致）。 */
export const BUILTIN_VARIABLE_FIELDS: readonly VariableFieldDef[] = Object.freeze(
  BUILTIN_META.map((m) =>
    Object.freeze({
      key: m.key,
      label: m.label,
      kind: m.kind,
      fallback: STATUS_FALLBACKS[m.key],
      source: "builtin" as const,
    }),
  ),
);

const BUILTIN_VARIABLE_KEY_SET = new Set<string>(
  BUILTIN_VARIABLE_FIELDS.map((f) => f.key),
);

export function isBuiltinVariableKey(key: string): boolean {
  return typeof key === "string" && BUILTIN_VARIABLE_KEY_SET.has(key);
}

const VARIABLE_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]{0,31})\s*\}\}/g;

/** 校验并规范化变量名：trim → 形状 → 长度 → 保留字；不合法返回 null。 */
export function normalizeVariableKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim();
  if (key.length === 0 || key.length > MAX_VARIABLE_KEY_LENGTH) return null;
  if (!VARIABLE_KEY_RE.test(key)) return null;
  if (isReservedVariableKey(key)) return null;
  return key;
}

/** 规范化变量值：必须 string，trim 后按字符（码点）计长 ≤8000；空串允许。 */
export function normalizeVariableValue(
  value: unknown,
  _field?: VariableFieldDef,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (Array.from(trimmed).length > MAX_VARIABLE_VALUE_LENGTH) return null;
  return trimmed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectStrings(value: unknown, sink: string[], depth = 0): void {
  if (depth > 6) return;
  if (typeof value === "string") {
    sink.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, sink, depth + 1);
    return;
  }
  if (isPlainRecord(value)) {
    for (const item of Object.values(value)) collectStrings(item, sink, depth + 1);
  }
}

/** 解析卡对象：支持 PersonaJson、V2/V3 的 {data} 包装、JSON 字符串；坏输入返回 null。 */
function unwrapCard(card: unknown): Record<string, unknown> | null {
  let raw = card;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isPlainRecord(raw)) return null;
  if (isPlainRecord(raw.data)) return raw.data;
  return raw;
}

const CARD_TEXT_FIELDS = [
  "description",
  "personality",
  "scenario",
  "first_mes",
  "mes_example",
  "system_prompt",
  "post_history_instructions",
  "creator_notes",
] as const;

function collectCardText(card: unknown): string[] {
  const obj = unwrapCard(card);
  if (!obj) return [];
  const texts: string[] = [];
  try {
    for (const field of CARD_TEXT_FIELDS) collectStrings(obj[field], texts);
    collectStrings(obj.alternate_greetings, texts);
    const book = obj.character_book;
    if (isPlainRecord(book) && Array.isArray(book.entries)) {
      for (const entry of book.entries) {
        if (isPlainRecord(entry)) collectStrings(entry.content, texts);
      }
    }
    // 可选：extensions 里的任意字符串（如 depth_prompt.prompt、regex 文字）也扫描。
    if (obj.extensions !== undefined) {
      try {
        collectStrings(obj.extensions, texts);
      } catch {
        // ignore malformed / circular-ish extensions (collectStrings has depth guard)
      }
    }
  } catch {
    return [];
  }
  return texts;
}

/**
 * 自动发现卡文本里的自定义 {{name}} 字段。
 * 六个内置字段总在最前；新字段按 key 字母序追加，source="card"。
 * 未知/坏结构不抛，只返回内置六字段。
 */
export function discoverVariableFields(card: unknown): VariableFieldDef[] {
  const out: VariableFieldDef[] = BUILTIN_VARIABLE_FIELDS.map((f) => ({ ...f }));
  let texts: string[] = [];
  try {
    texts = collectCardText(card);
  } catch {
    texts = [];
  }
  const seen = new Set(out.map((f) => f.key));
  const discovered = new Set<string>();
  for (const text of texts) {
    if (typeof text !== "string" || text.length === 0) continue;
    const re = new RegExp(PLACEHOLDER_RE.source, "g");
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const key = match[1];
      if (!key) continue;
      if (key.length > MAX_VARIABLE_KEY_LENGTH) continue;
      if (isReservedVariableKey(key)) continue;
      if (seen.has(key) || discovered.has(key)) continue;
      discovered.add(key);
    }
  }
  const sorted = [...discovered].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of sorted) {
    if (out.length >= MAX_VARIABLE_FIELDS) break;
    out.push({ key, label: key, kind: "text", fallback: "", source: "card" });
  }
  return out;
}

export interface NormalizedVariablePatch {
  key: string;
  /** null = reset（删除该 key 的持久化行） */
  value: string | null;
}

export type ValidateVariablePatchesResult =
  | { ok: true; patches: NormalizedVariablePatch[] }
  | { ok: false; error: string };

/**
 * 校验整笔 patch（全有或全无）。接受 {key,value} 或 {key,reset:true}；
 * key 必须在 fields 中；重复 key / reset 与 value 并存一律整笔拒绝。
 * 返回的 value 已 trim；reset 用 value:null 表示。
 */
export function validateVariablePatches(
  patches: unknown,
  fields: readonly VariableFieldDef[],
): ValidateVariablePatchesResult {
  if (!Array.isArray(patches)) return { ok: false, error: "变量修改必须是一个数组" };
  if (patches.length > MAX_VARIABLE_PATCHES) {
    return { ok: false, error: `一次最多提交 ${MAX_VARIABLE_PATCHES} 条变量修改` };
  }
  const fieldByKey = new Map(fields.map((f) => [f.key, f]));
  const seen = new Set<string>();
  const out: NormalizedVariablePatch[] = [];
  for (let i = 0; i < patches.length; i += 1) {
    const raw = patches[i];
    if (!isPlainRecord(raw)) {
      return { ok: false, error: `第 ${i + 1} 条变量修改格式无效` };
    }
    if (typeof raw.key !== "string" || raw.key.trim() === "") {
      return { ok: false, error: `第 ${i + 1} 条变量修改缺少 key` };
    }
    const key = raw.key;
    if (isReservedVariableKey(key)) {
      return { ok: false, error: `变量名 ${key} 是保留字，不能修改` };
    }
    if (!fieldByKey.has(key)) {
      return { ok: false, error: `变量 ${key} 未注册，不能修改` };
    }
    if (seen.has(key)) {
      return { ok: false, error: `变量 ${key} 在本次提交中重复出现` };
    }
    seen.add(key);
    const hasValue = Object.prototype.hasOwnProperty.call(raw, "value");
    const hasReset = Object.prototype.hasOwnProperty.call(raw, "reset");
    let isReset = false;
    if (hasReset) {
      if (raw.reset !== true && raw.reset !== false) {
        return { ok: false, error: `变量 ${key} 的 reset 必须是 true` };
      }
      isReset = raw.reset === true;
    }
    if (isReset && hasValue) {
      return { ok: false, error: `变量 ${key} 不能同时提供 value 与 reset:true` };
    }
    if (isReset) {
      out.push({ key, value: null });
      continue;
    }
    if (!hasValue) {
      return { ok: false, error: `变量 ${key} 缺少 value（重置请用 reset:true）` };
    }
    const normalized = normalizeVariableValue(raw.value, fieldByKey.get(key));
    if (normalized === null) {
      if (typeof raw.value !== "string") {
        return { ok: false, error: `变量 ${key} 的值必须是字符串` };
      }
      return {
        ok: false,
        error: `变量 ${key} 的值超过 ${MAX_VARIABLE_VALUE_LENGTH} 字符上限`,
      };
    }
    out.push({ key, value: normalized });
  }
  return { ok: true, patches: out };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 单遍填充 fields 对应的 {{key}}（允许花括号内空白）。
 * - value.trim() 非空 → 用原值（未 trim）；否则 → field.fallback。
 * - onlyCustom=true → 只替换 source="card" 字段，builtin 保持原样（提示词侧用）。
 * - 未知占位符保持不动；函数式 replacer（$& 等不会被当替换语法）；不递归。
 */
export function fillVariablePlaceholders(
  text: string,
  values: Record<string, string> | null | undefined,
  fields: readonly VariableFieldDef[] | null | undefined,
  opts: { onlyCustom?: boolean } = {},
): string {
  if (typeof text !== "string" || text.length === 0) return text;
  try {
    const list = Array.isArray(fields) ? fields : [];
    if (list.length === 0) return text;
    const fieldByKey = new Map<string, VariableFieldDef>();
    for (const field of list) {
      if (!field || typeof field.key !== "string" || field.key.length === 0) continue;
      if (opts.onlyCustom === true && field.source !== "card") continue;
      if (!fieldByKey.has(field.key)) fieldByKey.set(field.key, field);
    }
    if (fieldByKey.size === 0) return text;
    const keys = [...fieldByKey.keys()].sort((a, b) => b.length - a.length);
    const re = new RegExp(
      `\\{\\{\\s*(${keys.map(escapeRegExp).join("|")})\\s*\\}\\}` ,
      "g",
    );
    const lookup = values && typeof values === "object" ? values : {};
    return text.replace(re, (match, key: string) => {
      const field = fieldByKey.get(key);
      if (!field) return match;
      const raw = (lookup as Record<string, unknown>)[key];
      if (typeof raw === "string" && raw.trim().length > 0) return raw;
      return typeof field.fallback === "string" ? field.fallback : "";
    });
  } catch {
    return text;
  }
}
