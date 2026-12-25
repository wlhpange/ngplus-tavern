/**
 * SillyTavern 常用宏（P1-4）。
 *
 * 纯函数模块：无 Node / React 依赖。单遍扫描原文本——
 * - 只认下列注册宏；未注册 / 非法 / 畸形宏原样保留（输出侧由调用方再清未知宏）。
 * - 替换值不会再次进入扫描，不做递归 / 嵌套解析。
 * - 每次调用最多成功展开 64 个宏；输入超过 200k 字符时原样返回。
 *
 * 支持（宏名大小写不敏感，参数两端空白被忽略）：
 *   {{random::a,b,c}} / {{random:a,b,c}}
 *   {{pick::a,b,c}}   / {{pick:a,b,c}}   （有 seed 时按 FNV-1a 确定性选择）
 *   {{roll:2d4+3}} / {{roll: 1d20 - 2}} / {{roll:1D6}}
 *   {{time}} {{date}} {{weekday}} {{newline}}
 */

export interface MacroRuntime {
  random?: () => number;
  now?: () => Date;
  timeZone?: string;
  seed?: string;
}

const MAX_INPUT_LENGTH = 200_000;
const MAX_EXPANSIONS = 64;
const MAX_CANDIDATES = 50;
const MAX_DICE_COUNT = 100;
const MAX_DICE_FACES = 1000;
const MAX_MODIFIER = 1000;

const SUPPORTED_MACRO_NAMES = new Set([
  "random",
  "pick",
  "roll",
  "time",
  "date",
  "weekday",
  "newline",
]);

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

interface ParsedMacro {
  name: string;
  /** 冒号后的原文（整体 trim 过）；没有冒号时为 undefined。 */
  args: string | undefined;
}

function parseMacro(inner: string): ParsedMacro | null {
  const trimmed = inner.trim();
  if (!trimmed) return null;
  const colon = trimmed.indexOf(":");
  if (colon < 0) {
    const name = trimmed.toLowerCase();
    return SUPPORTED_MACRO_NAMES.has(name) ? { name, args: undefined } : null;
  }
  const name = trimmed.slice(0, colon).trim().toLowerCase();
  if (!SUPPORTED_MACRO_NAMES.has(name)) return null;
  let args = trimmed.slice(colon + 1);
  // 双冒号与单冒号都接受；三个及以上冒号视为畸形宏。
  if (args.startsWith(":")) args = args.slice(1);
  if (args.startsWith(":")) return null;
  return { name, args: args.trim() };
}

function splitCandidates(args: string): string[] | null {
  if (args.length === 0) return null;
  let count = 1;
  for (let i = 0; i < args.length; i++) {
    if (args.charCodeAt(i) === 44 && ++count > MAX_CANDIDATES) return null;
  }
  const parts = args.split(",");
  if (parts.length > MAX_CANDIDATES) return null;
  // 按 ST 行为保留 trim 后的空字符串候选项（例如 "a,,b"）。
  return parts.map((part) => part.trim());
}

function drawRandom(runtime?: MacroRuntime): number {
  const fn = runtime?.random;
  if (typeof fn === "function") {
    try {
      return fn();
    } catch {
      return Number.NaN;
    }
  }
  return Math.random();
}

/** 0 <= random < 1 才按比例选；越界 / 非有限值回退第一个候选。 */
function randomIndex(runtime: MacroRuntime | undefined, count: number): number {
  const value = drawRandom(runtime);
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value >= 1) {
    return 0;
  }
  const index = Math.floor(value * count);
  return Math.min(count - 1, Math.max(0, index));
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function expandRandom(args: string, runtime?: MacroRuntime): string | null {
  const candidates = splitCandidates(args);
  if (!candidates) return null;
  return candidates[randomIndex(runtime, candidates.length)];
}

function expandPick(args: string, runtime?: MacroRuntime): string | null {
  const candidates = splitCandidates(args);
  if (!candidates) return null;
  const seed = runtime?.seed;
  if (typeof seed === "string" && seed.length > 0) {
    const index = fnv1a32(seed + "\u0000" + args) % candidates.length;
    return candidates[index];
  }
  return candidates[randomIndex(runtime, candidates.length)];
}

function expandRoll(args: string, runtime?: MacroRuntime): string | null {
  if (!args) return null;
  const match = /^(\d{1,4})\s*[dD]\s*(\d{1,5})(?:\s*([+-])\s*(\d{1,5}))?$/.exec(args);
  if (!match) return null;
  const count = Number(match[1]);
  const faces = Number(match[2]);
  if (!Number.isInteger(count) || count < 1 || count > MAX_DICE_COUNT) return null;
  if (!Number.isInteger(faces) || faces < 2 || faces > MAX_DICE_FACES) return null;
  let modifier = 0;
  if (match[3]) {
    const absolute = Number(match[4]);
    if (!Number.isInteger(absolute) || absolute > MAX_MODIFIER) return null;
    modifier = match[3] === "-" ? -absolute : absolute;
  }
  let total = modifier;
  for (let i = 0; i < count; i++) {
    const value = drawRandom(runtime);
    let clamped = 0;
    if (typeof value === "number" && !Number.isNaN(value) && value > 0) {
      clamped = value >= 1 ? 1 - Number.EPSILON : value;
    }
    total += Math.floor(clamped * faces) + 1;
  }
  return String(total);
}

interface ClockInfo {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: string;
}

function localClock(date: Date): ClockInfo {
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
    weekday: WEEKDAY_NAMES[date.getDay()] ?? "Sunday",
  };
}

function validDate(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  return null;
}

/**
 * 取时钟。timeZone 提供时用 en-US 的 formatToParts 解析（不依赖进程 locale），
 * 非法 timeZone / 非法 now 都回退本地时间或默认 new Date()，绝不抛错。
 */
function buildClock(runtime?: MacroRuntime): ClockInfo {
  let date: Date | null = null;
  const nowFn = runtime?.now;
  if (typeof nowFn === "function") {
    try {
      date = validDate(nowFn());
    } catch {
      date = null;
    }
  } else {
    date = new Date();
  }
  if (!date) date = new Date();

  const timeZone = typeof runtime?.timeZone === "string" ? runtime.timeZone.trim() : "";
  if (timeZone) {
    try {
      const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        weekday: "long",
      });
      const parts = formatter.formatToParts(date);
      const values: Record<string, string> = {};
      for (const part of parts) {
        if (part.type !== "literal") values[part.type] = part.value;
      }
      const year = Number(values.year);
      const month = Number(values.month);
      const day = Number(values.day);
      let hour = Number(values.hour);
      const minute = Number(values.minute);
      const weekday = values.weekday;
      if (
        Number.isFinite(year) &&
        Number.isFinite(month) &&
        Number.isFinite(day) &&
        Number.isFinite(hour) &&
        Number.isFinite(minute) &&
        typeof weekday === "string" &&
        weekday.length > 0
      ) {
        if (hour === 24) hour = 0;
        return { year, month, day, hour, minute, weekday };
      }
    } catch {
      // timeZone 非法等：静默回退本地时间。
    }
  }
  return localClock(date);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function resolveMacro(
  inner: string,
  runtime: MacroRuntime | undefined,
  getClock: () => ClockInfo,
): string | null {
  const parsed = parseMacro(inner);
  if (!parsed) return null;
  const { name, args } = parsed;
  switch (name) {
    case "random":
      return args === undefined ? null : expandRandom(args, runtime);
    case "pick":
      return args === undefined ? null : expandPick(args, runtime);
    case "roll":
      return args === undefined ? null : expandRoll(args, runtime);
    case "newline":
      return args === undefined ? "\n" : null;
    case "time": {
      if (args !== undefined) return null;
      const clock = getClock();
      return `${pad2(clock.hour)}:${pad2(clock.minute)}`;
    }
    case "date": {
      if (args !== undefined) return null;
      const clock = getClock();
      return `${String(clock.year).padStart(4, "0")}-${pad2(clock.month)}-${pad2(clock.day)}`;
    }
    case "weekday":
      if (args !== undefined) return null;
      return getClock().weekday;
    default:
      return null;
  }
}

/**
 * 展开一行文本里的 ST 常用宏。
 * 共用的可选 cache（原始宏字面量 → 结果）供提示词组装在一次调用内复用，
 * 保证同一个 {{random::…}} 不会因分层 / 重复展开而被多次求值。
 */
export function expandTavernMacros(
  text: string,
  runtime?: MacroRuntime,
  cache?: Map<string, string>,
): string {
  if (typeof text !== "string") return "";
  if (text.length === 0) return text;
  if (text.length > MAX_INPUT_LENGTH) return text;

  let clock: ClockInfo | null = null;
  const getClock = (): ClockInfo => {
    if (!clock) clock = buildClock(runtime);
    return clock;
  };

  const pattern = /\{\{([^{}]*)\}\}/g;
  let out = "";
  let cursor = 0;
  let expanded = 0;
  let found: RegExpExecArray | null;
  while ((found = pattern.exec(text)) !== null) {
    if (expanded >= MAX_EXPANSIONS) break;
    const raw = found[0];
    let replacement: string | null;
    if (cache && cache.has(raw)) {
      const cached = cache.get(raw);
      replacement = typeof cached === "string" ? cached : null;
    } else {
      replacement = resolveMacro(found[1], runtime, getClock);
      if (replacement !== null && cache) cache.set(raw, replacement);
    }
    if (replacement === null) continue;
    out += text.slice(cursor, found.index) + replacement;
    cursor = found.index + raw.length;
    expanded += 1;
  }
  out += text.slice(cursor);
  return out;
}
