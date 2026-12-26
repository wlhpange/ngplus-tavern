/**
 * 状态模板漏输的确定性守护（纯逻辑，不依赖 server / React）。
 *
 * 背景：斗罗卡在「不限制」字数档时，模型偶尔不遵守 PHI 的「必须附加 HTML
 * 状态栏」，整块 HTML 模板从回复里消失。这里用保守启发式识别 at-depth system
 * 内容里的 HTML 模板块，并在「上一轮（或历史中任一 assistant 消息）曾带该
 * 模板 id，但本轮回复整块缺失」时把它挑出来交给 chatTurn 补回。
 */

const ID_ATTR_RE =
  /(?:\s)id\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const OPEN_TAG_RE = /<([a-zA-Z][a-zA-Z0-9:_-]*)(\s[^<>]*?)?\/?>/g;
const CLOSING_TAG_RE = /<\s*\/\s*[a-zA-Z][a-zA-Z0-9:_-]*\s*>/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 提取 HTML 起始标签里的 id 属性（单双引号 / 无引号、属性名与标签名大小写均支持）。
 * 只认标签内独立的 `id=`，不会把 `data-id=` 当成 id。返回去重后的 id 列表。
 */
export function extractHtmlElementIds(text: string): string[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  OPEN_TAG_RE.lastIndex = 0;
  let tag: RegExpExecArray | null;
  while ((tag = OPEN_TAG_RE.exec(text)) !== null) {
    const attrs = tag[2];
    if (!attrs) continue;
    ID_ATTR_RE.lastIndex = 0;
    let attr: RegExpExecArray | null;
    while ((attr = ID_ATTR_RE.exec(attrs)) !== null) {
      const raw = attr[1] ?? attr[2] ?? attr[3] ?? "";
      const id = raw.trim();
      if (!id) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

/**
 * 保守判定一个 depth system part 是否是 HTML 模板块：
 * trim 后必须以 `<` 开头、含 id 属性、含闭合标签；普通文字指令不算模板。
 */
export function isHtmlTemplateBlock(part: string): boolean {
  if (typeof part !== "string") return false;
  const trimmed = part.trim();
  if (!trimmed.startsWith("<")) return false;
  if (!CLOSING_TAG_RE.test(trimmed)) return false;
  return extractHtmlElementIds(trimmed).length > 0;
}

function containsElementId(text: string, id: string): boolean {
  if (typeof text !== "string" || text.length === 0 || !id) return false;
  // 按 HTML id 边界匹配（大小写不敏感），避免短 id 命中更长 id 的子串。
  const re = new RegExp(
    "(?<![A-Za-z0-9_-])" + escapeRegExp(id) + "(?![A-Za-z0-9_-])",
    "i",
  );
  return re.test(text);
}

export type PreviousAssistantContent =
  | string
  | null
  | undefined
  | readonly (string | null | undefined)[];

/**
 * 从 depthSystemParts 中挑出「本轮整块漏掉」的 HTML 状态模板。
 *
 * 规则（逐 part 独立判断）：
 * - part 必须是保守判定的 HTML 模板块且能提取出至少一个 element id；
 * - 历史 assistant 消息中至少有一条（从新到旧找最近一条）包含该 part 的任一 id；
 *   previousAssistantContent 也可以传按历史顺序排列的 assistant 内容数组
 *   （判定等价于「历史中存在含 id 的消息」，不会只看最后一条）；
 * - 本轮 replyText 不含该 part 的任一 id（整块缺失）才返回该 part；
 * - replyText 已含任一 id → 不补（防重复）；历史为空 / 无 id → 不补。
 * 空值/坏值不抛异常。返回去重后的原模板字符串数组。
 */
export function pickMissingStatusTemplates(
  depthSystemParts: readonly string[],
  previousAssistantContent: PreviousAssistantContent,
  replyText: string,
): string[] {
  try {
    if (!Array.isArray(depthSystemParts) || depthSystemParts.length === 0) return [];
    if (typeof replyText !== "string" || replyText.trim() === "") return [];
    const historyContents: readonly (string | null | undefined)[] =
      typeof previousAssistantContent === "string"
        ? [previousAssistantContent]
        : Array.isArray(previousAssistantContent)
          ? previousAssistantContent
          : [];

    const missing: string[] = [];
    const seen = new Set<string>();
    for (const part of depthSystemParts) {
      if (typeof part !== "string" || seen.has(part)) continue;
      if (!isHtmlTemplateBlock(part)) continue;
      const ids = extractHtmlElementIds(part);
      if (ids.length === 0) continue;

      // 从新到旧找最近一条含该 part 任一 id 的 assistant 消息。
      let seenInHistory = false;
      for (let i = historyContents.length - 1; i >= 0; i--) {
        const content = historyContents[i];
        if (typeof content !== "string" || content.length === 0) continue;
        if (ids.some((id) => containsElementId(content, id))) {
          seenInHistory = true;
          break;
        }
      }
      if (!seenInHistory) continue;
      // 本轮已含该 part 任一 id：不补，防重复。
      if (ids.some((id) => containsElementId(replyText, id))) continue;

      seen.add(part);
      missing.push(part);
    }
    return missing;
  } catch {
    return [];
  }
}
