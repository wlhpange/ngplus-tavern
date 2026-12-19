import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { generateText, type LanguageModel } from "ai";
import { createHash } from "node:crypto";
import type { Db } from "../db";
import { chatLog, chatSessions, masters } from "../db/schema";
import { modelFromDb } from "../modelConfig";
import { parseCard } from "../cards";
import { getUserPersona } from "../userPersona";
import { activateWorldBook, activatedWorldBookText, listWorldBookEntries } from "../worldbook";
import { expandReplyMacros } from "./prompts";
import type { ReplyOption } from "@/components/chat/types";

/**
 * AI 风月式「回复选项」：每一轮会长回复后，按当前场景给玩家生成 6–8 条
 * 可直接点击发送的回复；风格/行为各不相同（前 6 条固定 正常/搞怪/幽默/神人/调情/流氓）。
 *
 * - 生成用普通 generateText + JSON 文本解析（兼容 opencode-go / local 等
 *   OpenAI 兼容渠道；不用 generateObject，避免 responseFormat 不兼容）。
 * - 以 sessionId + 最新一条会长消息 id 为缓存键；最新消息变了自动换新。
 * - force=true（「换一批」）跳过缓存重新生成。
 */

export const REPLY_OPTION_MIN = 6;
export const REPLY_OPTION_MAX = 8;
export const REPLY_OPTION_BASE_STYLES = ["正常", "搞怪", "幽默", "神人", "调情", "流氓"] as const;
/** 回复选项的世界书预算：比聊天默认 1500 高一倍，提高世界书参与比例。 */
export const REPLY_OPTIONS_WORLD_BOOK_BUDGET_TOKENS = 3000;

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 80;

interface OptionsCacheEntry {
  options: ReplyOption[];
  at: number;
}

const optionsCache = new Map<string, OptionsCacheEntry>();

/** 测试隔离用 */
export function __resetReplyOptionsCache(): void {
  optionsCache.clear();
}

export function buildReplyOptionsSystemPrompt(): string {
  return [
    "你是《二周目协会》互动小说的「回复选项编剧」。任务：根据最近对话和会长（角色）的最新发言，替玩家（user）写 6–8 条可以直接发送的回复选项。",
    "",
    "【内容权重 · 必须遵守】",
    "· 以上文对话（尤其最新一条会长发言）为最主要依据：每条选项都要接住当前情境、语气与未说完的话，不得脱离当前对话。",
    "· 本轮特意提高世界书设定的参与比例：明显更多地运用【世界书设定】里的身份、关系、规矩、地点、信物、往事或语言习惯，自然融进每条回复的措辞、态度与行动（约三分之一的信息密度来自世界书，但不得压过当前对话）。",
    "· 若世界书与当前对话冲突，以上文当前情境为准；世界书没提到的不要强行编造，也不要整段照抄设定原文。",
    "",
    "硬性规则：",
    "1. 前 6 条必须按顺序使用这些风格标签：「正常」「搞怪」「幽默」「神人」「调情」「流氓」。前 6 条必须全部给出，顺序不变。",
    "2. 可以再追加 1–2 条（总共最多 8 条），style 按当前场景自由写新的行为或说话方式（如：主动、温柔、直球、抽象、阴阳怪气、病娇、撒娇、试探、退缩）。",
    "3. 每条都必须是玩家第一人称可以直接发出去的回复；可以带括号动作或神态，但不要替会长决定反应、不要写会长的台词，也不要续写下一段剧情。",
    "4. 必须扣住最新一条会长发言与当前场景，前后连贯。各条内容要明显不同，不能只换几个词。",
    "5. 每条 15–120 字（中文含标点），口语自然、短促好读，不写解释。",
    "6. 成人向的调情可以直白；「流氓」是强势/直白/占便宜的调戏，不是仇恨、侮辱或现实伤害。",
    "7. 只输出一个 JSON 对象，不要 Markdown 代码块或任何额外文字。格式：{\"options\":[{\"style\":\"正常\",\"text\":\"...\"}]}",
    "8. 玩家看到的字母 A/B/C… 由系统按数组顺序生成，不要把字母、编号或风格标签写进 text。",
  ].join("\n");
}

export function buildReplyOptionsUserPrompt(input: {
  masterName: string;
  cardSummary?: string;
  transcript: string;
  worldBook?: string;
  fresh?: boolean;
}): string {
  const parts = [
    "【会长】" + input.masterName,
    "【最高权重 · 最近对话（以上文为主）】\n" + input.transcript,
    input.worldBook
      ? "【高权重 · 世界书设定（本轮提高参与比例，请自然融入每条回复选项）】\n" + input.worldBook
      : "",
    input.cardSummary ? "【角色卡摘要（补充）】\n" + input.cardSummary : "",
    input.fresh
      ? "【换一批】这是一次重新生成。请换明显不同的角度和措辞（更大胆或更冷门），不要复读常见套路。"
      : "",
    "【任务】最后一条是 " + input.masterName + " 的发言。请替玩家写 6–8 条回复选项，只输出 JSON。",
  ];
  return parts.filter((p) => p.length > 0).join("\n\n");
}

function inline(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * 解析模型返回的 JSON（允许被代码围栏包住或夹带前后说明）。
 * 输出规整为 {style,text}[]；少于 4 条视作生成失败（交给界面「换一批」重试）。
 */
export function parseReplyOptionsJson(raw: string): ReplyOption[] {
  let s = (raw ?? "").trim();
  if (!s) throw new Error("回复选项是空的，换一批试试。");
  const fence = s.match(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i);
  if (fence) s = fence[1].trim();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(s);
  } catch {
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(s.slice(start, end + 1));
      } catch {
        parsed = null;
      }
    }
  }
  if (parsed === null) {
    const start = s.indexOf("[");
    const end = s.lastIndexOf("]");
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(s.slice(start, end + 1));
      } catch {
        parsed = null;
      }
    }
  }
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { options?: unknown }).options)
      ? ((parsed as { options: unknown[] }).options)
      : null;
  if (!arr) throw new Error("回复选项格式不对，换一批试试。");

  const seen = new Set<string>();
  const out: ReplyOption[] = [];
  for (const it of arr) {
    if (!it || typeof it !== "object") continue;
    const rec = it as { style?: unknown; text?: unknown };
    let style = inline(typeof rec.style === "string" ? rec.style : "").replace(/^[「【\[]|[」】\]]$/g, "");
    let text = typeof rec.text === "string" ? rec.text.trim() : "";
    text = text.replace(/^[A-Ha-h]\s*[：:.\、．]\s*/, "");
    text = inline(text);
    if (!text) continue;
    if (style.length > 14) style = style.slice(0, 14);
    if (text.length > 300) text = text.slice(0, 300) + "…";
    if (seen.has(text)) continue;
    seen.add(text);
    const fallbackStyle = REPLY_OPTION_BASE_STYLES[out.length] ?? "自由";
    out.push({ style: style || fallbackStyle, text });
    if (out.length >= REPLY_OPTION_MAX) break;
  }
  if (out.length < 4) throw new Error("回复选项生成得不完整，换一批试试。");
  return out;
}

export interface GenerateReplyOptionsOptions {
  model?: LanguageModel;
  /** 「换一批」：跳过缓存重新生成 */
  force?: boolean;
  /** 测试可注入时间 */
  now?: number;
}

export interface ReplyOptionsResult {
  forMessageId: string;
  options: ReplyOption[];
}

/**
 * 为当前会话生成/读取回复选项。最新一条必须是会长消息，否则抛出中文错误。
 */
export async function generateReplyOptions(
  db: Db,
  userId: string,
  sessionId: string,
  opts: GenerateReplyOptionsOptions = {},
): Promise<ReplyOptionsResult> {
  const session = db
    .select()
    .from(chatSessions)
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .get();
  if (!session) throw new Error("找不到这段对话。");

  const rows = db
    .select({ id: chatLog.id, role: chatLog.role, content: chatLog.content })
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.mode, "chat"),
        eq(chatLog.sessionId, sessionId),
        inArray(chatLog.role, ["user", "master"]),
      ),
    )
    // 同毫秒的 user→master 用插入顺序（rowid）区分；随机 UUID 不能当时间 tie-break。
    .orderBy(desc(chatLog.createdAt), desc(sql<number>`chat_log.rowid`))
    .limit(10)
    .all()
    .reverse();
  const last = rows[rows.length - 1];
  if (!last) throw new Error("这段对话还没有内容。");
  if (last.role !== "master") throw new Error("等会长回复这一轮后，再看看新的回复选项。");

  const master = db.select().from(masters).where(eq(masters.id, session.masterId)).get();
  if (!master) throw new Error("找不到这位会长。");
  const persona = parseCard(master.personaJson);
  const cardSummary = [persona.scenario ?? "", persona.description ?? ""]
    .filter((s) => s.trim())
    .join("\n")
    .slice(0, 900);

  const transcript = rows
    .map((r, i) => {
      const idxFromEnd = rows.length - 1 - i;
      const cap = idxFromEnd === 0 ? 4200 : idxFromEnd <= 2 ? 700 : 350;
      const content = r.content.replace(/\s+/g, " ").trim();
      const clipped = content.length > cap ? content.slice(0, cap) + "…" : content;
      return (r.role === "user" ? "你" : master.name) + "：" + clipped;
    })
    .join("\n");

  // 世界书：把最近 10 条完整对话 + 会长卡一起当扫描上下文（聊天默认只看末尾几条），
  // 预算提高到 3000 tokens，让回复选项明显更多地用上世界书设定。
  const worldEntries = listWorldBookEntries(db, userId, session.masterId);
  let worldBookText = "";
  if (worldEntries.length > 0) {
    const scanContext = [
      "会长：" + master.name,
      cardSummary,
      ...rows.map((r) => (r.role === "user" ? "你：" : master.name + "：") + r.content),
    ]
      .filter((s) => s.trim().length > 0)
      .join("\n")
      .slice(0, 24000);
    const activation = activateWorldBook(worldEntries, {
      messages: [{ role: "user", content: scanContext }],
      budgetTokens: REPLY_OPTIONS_WORLD_BOOK_BUDGET_TOKENS,
      recursive: true,
    });
    const rawWorld = activatedWorldBookText(activation).trim();
    if (rawWorld) {
      worldBookText = expandReplyMacros(rawWorld, master.name, getUserPersona(db).name).slice(0, 6500);
    }
  }

  // 缓存键带上角色卡/世界书指纹：世界书或会长卡改了以后，同一最新消息也会重新生成。
  const worldFingerprint = createHash("sha1")
    .update(cardSummary)
    .update("\u0000")
    .update(worldBookText)
    .digest("hex")
    .slice(0, 16);
  const cacheKey = [userId, sessionId, last.id, worldFingerprint].join(":");
  const now = opts.now ?? Date.now();
  if (!opts.force) {
    const hit = optionsCache.get(cacheKey);
    if (hit && now - hit.at < CACHE_TTL_MS) {
      return { forMessageId: last.id, options: hit.options.map((o) => ({ ...o })) };
    }
  }

  const model = opts.model ?? modelFromDb(db);
  const result = await generateText({
    model,
    system: buildReplyOptionsSystemPrompt(),
    prompt: buildReplyOptionsUserPrompt({
      masterName: master.name,
      cardSummary,
      transcript,
      worldBook: worldBookText,
      fresh: Boolean(opts.force),
    }),
    temperature: opts.force ? 1.0 : 0.95,
    maxOutputTokens: 2500,
    abortSignal: AbortSignal.timeout(45_000),
  });
  const options = parseReplyOptionsJson(result.text);

  optionsCache.set(cacheKey, { options, at: now });
  if (optionsCache.size > CACHE_MAX) {
    const firstKey = optionsCache.keys().next().value;
    if (firstKey) optionsCache.delete(firstKey);
  }
  return { forMessageId: last.id, options: options.map((o) => ({ ...o })) };
}
