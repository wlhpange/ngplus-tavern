/**
 * 酒馆角色卡状态栏：纯解析 / 合并 / 占位符填充逻辑。
 *
 * 真实导入的 CC 卡（如《斗罗：神级金词条》）在 first_mes / alternate_greetings /
 * mes_example / 世界书条目里内嵌了 SillyTavern 风格状态栏 HTML，其中带有
 * {{char_loc}} 等自定义占位符。这里只做纯字符串处理，不依赖 DB / React，
 * 渲染端自行消毒。
 */

export interface StatusSnapshot {
  char_loc?: string;
  char_status?: string;
  system_status?: string;
  user_traits?: string;
  user_inventory?: string;
  other_characters_status?: string;
}

export const STATUS_PLACEHOLDER_KEYS = [
  "char_loc",
  "char_status",
  "system_status",
  "user_traits",
  "user_inventory",
  "other_characters_status",
] as const;

export type StatusPlaceholderKey = (typeof STATUS_PLACEHOLDER_KEYS)[number];

/** 快照缺失某字段时用于填充的兜底值（列表项保留 HTML 形态）。 */
export const STATUS_FALLBACKS: Readonly<Record<StatusPlaceholderKey, string>> =
  Object.freeze({
    char_loc: "未知",
    char_status: "暂无记录",
    system_status: "暂无记录",
    user_traits: "<li>暂无词条</li>",
    user_inventory: "<li>暂无物品</li>",
    other_characters_status: "暂无其他人物",
  });

/** 整个值只是一个未展开的 {{...}} 宏（模板占位），不算真实状态。 */
const PLACEHOLDER_ONLY_RE = /^\s*\{\{[^{}]*\}\}\s*$/;

/**
 * 该值是否只是 fillStatusPlaceholders 在缺失时写入的兜底文案。
 * 简单字段按压缩空白后的字符串比较；列表/其他人物 HTML 按 trim 后比较。
 * 抽取快照时兜底文案不能当真实状态，否则已回填的开场白会被当成快照回灌。
 */
export function isStatusFallbackValue(
  key: StatusPlaceholderKey,
  value: string | null | undefined,
): boolean {
  if (typeof value !== "string") return false;
  const fallback = STATUS_FALLBACKS[key];
  const isSimple = key === "char_loc" || key === "char_status" || key === "system_status";
  return isSimple
    ? value.replace(/\s+/g, " ").trim() === fallback
    : value.trim() === fallback;
}

interface TagBlock {
  start: number;
  /** 闭合标签之后的位置 */
  end: number;
  inner: string;
}

/**
 * 标签计数法配对同名标签：返回每个配对块的开头位置与内部 HTML。
 * 支持嵌套（如 li 里的 ul/li、others 里的多个 div.character-entry）。
 */
function scanTagBlocks(html: string, tag: string): TagBlock[] {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  const stack: number[] = [];
  const blocks: TagBlock[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    if (match[1] === "/") {
      const start = stack.pop();
      if (start === undefined) continue;
      const openEnd = html.indexOf(">", start) + 1;
      blocks.push({ start, end: re.lastIndex, inner: html.slice(openEnd, match.index) });
    } else if (!/\/\s*>$/.test(match[0])) {
      stack.push(match.index);
    }
  }
  blocks.sort((a, b) => a.start - b.start);
  return blocks;
}

function normalizeLabel(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, "")
    .replace(/[:：]+$/u, "");
}

const SIMPLE_LABEL_TO_KEY: Record<string, "char_loc" | "char_status" | "system_status"> = {
  地点: "char_loc",
  当前状态: "char_status",
  系统状态: "system_status",
};

const INVENTORY_LABELS = new Set(["装备/物品", "物品/装备"]);

function extractOthers(html: string): string | undefined {
  const openRe =
    /<div\b[^>]*\sid\s*=\s*(?:"stci_others_content"|'stci_others_content'|stci_others_content)(?=[\s/>])[^>]*>/i;
  const match = openRe.exec(html);
  if (!match) return undefined;
  const block = scanTagBlocks(html, "div").find((b) => b.start === match.index);
  if (!block) return undefined;
  const value = block.inner.trim();
  if (!value || PLACEHOLDER_ONLY_RE.test(value)) return undefined;
  return value;
}

/**
 * 从状态栏 HTML 中提取快照。同名标签出现多次时取第一组（mes_example 的第一组
 * 示例状态即初始状态）。匹配不到返回 {}，永不抛异常。
 * 等于 STATUS_FALLBACKS 的兜底值不算真实状态，不写入快照。
 */
export function extractStatusSnapshot(text: string): StatusSnapshot {
  if (typeof text !== "string" || text.trim() === "") return {};
  try {
    // 注释里的模板（真实卡在末尾附带 character-entry 模板）不能参与匹配。
    const html = text.replace(/<!--[\s\S]*?-->/g, "");
    const out: StatusSnapshot = {};

    for (const block of scanTagBlocks(html, "li")) {
      const inner = block.inner;
      const strong = scanTagBlocks(inner, "strong")[0];
      if (!strong) continue;
      const label = normalizeLabel(strong.inner);
      const rest = inner.slice(strong.end);

      const simpleKey = SIMPLE_LABEL_TO_KEY[label];
      if (simpleKey) {
        if (out[simpleKey] !== undefined) continue;
        const span = scanTagBlocks(rest, "span")[0];
        if (!span) continue;
        const value = span.inner.replace(/\s+/g, " ").trim();
        if (value && !PLACEHOLDER_ONLY_RE.test(value) && !isStatusFallbackValue(simpleKey, value)) {
          out[simpleKey] = value;
        }
        continue;
      }

      const normalized = label.replace(/／/g, "/");
      const listKey = normalized === "持有词条"
        ? "user_traits"
        : INVENTORY_LABELS.has(normalized)
          ? "user_inventory"
          : null;
      if (!listKey) continue;
      if (out[listKey] !== undefined) continue;
      const ulBlocks = scanTagBlocks(rest, "ul");
      if (ulBlocks.length === 0) continue;
      const value = ulBlocks[0].inner.trim();
      if (value && !PLACEHOLDER_ONLY_RE.test(value) && !isStatusFallbackValue(listKey, value)) {
        out[listKey] = value;
      }
    }

    const others = extractOthers(html);
    if (others !== undefined && !isStatusFallbackValue("other_characters_status", others)) {
      out.other_characters_status = others;
    }
    return out;
  } catch {
    return {};
  }
}

export function hasStatusData(snapshot: StatusSnapshot | null | undefined): boolean {
  if (!snapshot) return false;
  return STATUS_PLACEHOLDER_KEYS.some((key) => {
    const value = snapshot[key];
    return typeof value === "string" && value.trim().length > 0;
  });
}

/** 后者覆盖前者；null/undefined/空串/纯空白一律忽略。 */
export function mergeStatusSnapshots(
  ...snapshots: (StatusSnapshot | null | undefined)[]
): StatusSnapshot {
  const out: StatusSnapshot = {};
  for (const snapshot of snapshots) {
    if (!snapshot) continue;
    for (const key of STATUS_PLACEHOLDER_KEYS) {
      const value = snapshot[key];
      if (typeof value === "string" && value.trim().length > 0) out[key] = value;
    }
  }
  return out;
}

/**
 * 把六个已知 {{key}} 占位符替换为快照值，缺失则走兜底。
 * 未知 {{...}} 原样保留；用函数式 replace，值里的 $& / $1 等不会被当成替换语法。
 */
export function fillStatusPlaceholders(
  text: string,
  snapshot?: StatusSnapshot | null,
): string {
  if (typeof text !== "string" || text.length === 0) return text;
  return text.replace(
    /\{\{(char_loc|char_status|system_status|user_traits|user_inventory|other_characters_status)\}\}/g,
    (_match, key: string) => {
      const value = snapshot?.[key as StatusPlaceholderKey];
      return typeof value === "string" && value.trim().length > 0
        ? value
        : STATUS_FALLBACKS[key as StatusPlaceholderKey];
    },
  );
}
