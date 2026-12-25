/** 酒馆（chat）回复字数档位：共享给前后端（纯常量/纯函数，不引入 server 依赖）。 */

export type ReplyLengthTier = 1 | 2 | 3 | 4;

export interface ReplyLengthSpec {
  tier: ReplyLengthTier;
  key: "short" | "medium" | "long" | "unlimited";
  /** 一档 / 二档 / 三档 / 四档 */
  label: string;
  /** 轻聊 / 标准 / 长篇 / 不限制 */
  name: string;
  /** 展示用：100–1000 字 … / 不限字数 */
  rangeText: string;
  min: number;
  max: number;
  /** 给模型的目标区间（落在硬边界内，降低贴边概率） */
  targetMin: number;
  targetMax: number;
  /** 该档位生成长回复的 maxOutputTokens 上限；第 4 档为 null = 不传该字段、不设应用层输出上限 */
  maxOutputTokens: number | null;
  /** 是否不设字数上限（第 4 档）。true 时跳过全部字数校验/重试/截断 */
  unlimited: boolean;
  hint: string;
}

export const REPLY_LENGTH_TIERS: readonly ReplyLengthSpec[] = [
  {
    tier: 1,
    key: "short",
    label: "一档",
    name: "轻聊",
    rangeText: "100–1000 字",
    min: 100,
    max: 1000,
    targetMin: 300,
    targetMax: 800,
    maxOutputTokens: 2048,
    unlimited: false,
    hint: "短一些，节奏轻快",
  },
  {
    tier: 2,
    key: "medium",
    label: "二档",
    name: "标准",
    rangeText: "1000–2000 字",
    min: 1000,
    max: 2000,
    targetMin: 1200,
    targetMax: 1800,
    maxOutputTokens: 4096,
    unlimited: false,
    hint: "适中篇幅，日常长聊",
  },
  {
    tier: 3,
    key: "long",
    label: "三档",
    name: "长篇",
    rangeText: "2000–5000 字",
    min: 2000,
    max: 5000,
    targetMin: 2500,
    targetMax: 4200,
    maxOutputTokens: 8000,
    unlimited: false,
    hint: "长场景 / 需要一次写很多",
  },
  {
    tier: 4,
    key: "unlimited",
    label: "不限制",
    name: "不限制",
    rangeText: "不限字数",
    min: 0,
    max: Number.POSITIVE_INFINITY,
    targetMin: 0,
    targetMax: 0,
    maxOutputTokens: null,
    unlimited: true,
    hint: "不设字数上限，长短由剧情自然决定",
  },
] as const;

export const DEFAULT_REPLY_LENGTH_TIER: ReplyLengthTier = 2;

export function getReplyLengthSpec(tier: ReplyLengthTier): ReplyLengthSpec {
  return REPLY_LENGTH_TIERS[tier - 1] ?? REPLY_LENGTH_TIERS[1];
}

/** 只接受 1 / 2 / 3 / 4；其它值（含 null/字符串）返回 null。 */
export function parseReplyLengthTier(value: unknown): ReplyLengthTier | null {
  if (value === 1 || value === 2 || value === 3 || value === 4) return value;
  if (typeof value === "string" && /^[1-4]$/.test(value.trim())) {
    return Number(value) as ReplyLengthTier;
  }
  return null;
}

/** 字数统计口径：去掉所有空白（空格 / 换行 / tab）后的字符数，标点算字。 */
export function countReplyChars(text: string): number {
  return Array.from(text.replace(/\s+/gu, "")).length;
}

/** 第 4 档「不限制」：不设字数上限，任何文本都算落在区间内。 */
export function isUnlimitedReplyLength(tier: ReplyLengthTier): boolean {
  return getReplyLengthSpec(tier).unlimited === true;
}

export function isReplyLengthInRange(text: string, tier: ReplyLengthTier): boolean {
  if (isUnlimitedReplyLength(tier)) return true;
  const n = countReplyChars(text);
  return n >= getReplyLengthSpec(tier).min && n <= getReplyLengthSpec(tier).max;
}

const SENTENCE_END_RE = /^[。！？!?…~～]$/u;
const CLOSING_QUOTE_RE = /^[”’」』）》\]\)]$/u;

/**
 * 当模型重试后依然超出档位上限时的确定性兜底：
 * 优先在 [0.75 * maxChars, maxChars] 内最后一个完整句末（含紧随的后引号/右括号）截断；
 * 若无句末标点，则精确截到第 maxChars 个非空白字符。
 */
export function clampReplyToMax(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (countReplyChars(text) <= maxChars) return text;
  const chars = Array.from(text);
  const minSentenceCut = Math.floor(maxChars * 0.75);
  let nonWs = 0;
  let hardCutIdx = chars.length;
  let sentenceCutIdx = -1;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (!/^\s$/u.test(ch)) nonWs += 1;
    if (nonWs <= maxChars && SENTENCE_END_RE.test(ch) && nonWs >= minSentenceCut) {
      let end = i + 1;
      let extraNonWs = 0;
      while (end < chars.length && CLOSING_QUOTE_RE.test(chars[end]) && nonWs + extraNonWs + 1 <= maxChars) {
        extraNonWs += 1;
        end += 1;
      }
      sentenceCutIdx = end;
    }
    if (nonWs === maxChars) {
      hardCutIdx = i + 1;
      break;
    }
  }
  const cut = sentenceCutIdx > 0 ? sentenceCutIdx : hardCutIdx;
  return chars.slice(0, cut).join("").trimEnd();
}

/**
 * 追加在聊天 system prompt 最末尾的硬性字数规则（优先级最高，覆盖 R18 旧的 2k~5k 说法）。
 */
export function buildReplyLengthRule(tier: ReplyLengthTier): string {
  // 第 4 档不追加任何字数规则（调用方按空串跳过，避免多插空行）。
  if (isUnlimitedReplyLength(tier)) return "";
  const s = getReplyLengthSpec(tier);
  return [
    "【本轮回复字数 · 最高优先级】",
    `本轮会长回复的正文必须严格控制在 ${s.min}–${s.max} 字（按去掉空格、换行后的字符数计算，含标点；下同），目标落在 ${s.targetMin}–${s.targetMax} 字。`,
    "这是硬性字数要求，优先于上文任何关于篇幅、长度或简略的指示；若发生冲突，一律以本轮区间为准。",
    `尽量在区间中段内自然收束：不要短于 ${s.min} 字，也不要超过 ${s.max} 字；不要为了凑字数重复、灌水或出戏解释规则。`,
    "只输出角色回复正文，不要提及这条字数规则，也不要自行统计字数。",
  ].join("\n");
}

export function buildReplyLengthRetryRule(tier: ReplyLengthTier, actualChars: number): string {
  // 第 4 档不重写、不追加校验规则。
  if (isUnlimitedReplyLength(tier)) return "";
  const s = getReplyLengthSpec(tier);
  return [
    "【字数校验未通过 · 必须重写】",
    `你上一次回复去掉空白后是 ${actualChars} 字，不在本轮要求的 ${s.min}–${s.max} 字区间内。`,
    `请重写整条回复，使字数落入 ${s.min}–${s.max} 字（目标 ${s.targetMin}–${s.targetMax} 字）。不要只补一句，也不要解释。`,
  ].join("\n");
}
