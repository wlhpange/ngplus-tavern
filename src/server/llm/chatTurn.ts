import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { generateText, streamText, type ModelMessage } from "ai";
import type { Db } from "../db";
import { chatLog, chatSessions, masters } from "../db/schema";
import { allGreetings, parseCard } from "../cards";
import { modelFromDb } from "../modelConfig";
import { getRpSettings } from "../rp";
import { getChatMasterId } from "../masters";
import { getUserPersona } from "../userPersona";
import { activateWorldBook, listWorldBookEntries } from "../worldbook";
import { saveExtractedMemories } from "../memory";
import { sessionHasUserMessage, touchSession } from "../chatSessions";
import {
  clearSessionWorldbookState,
  countSessionUserTurns,
  loadSessionWorldbookState,
  saveSessionWorldbookState,
} from "../tavern/worldbookRuntime";
import { buildChatPrompt, expandPromptMacros, expandReplyMacros, type PersonaJson } from "./prompts";
import { extractDepthPrompt } from "../tavern/cardCompat";
import {
  applyRegexScripts,
  compileRegexScripts,
  extractRegexScripts,
} from "../../lib/tavern/regexScripts";
import {
  legacyGreetingText,
  loadLatestStatusSnapshot,
  resolveGreetingText,
} from "../tavern/statusService";
import {
  clearSessionVariables,
  getOrMigrateSessionVariables,
  syncVariablesFromSnapshot,
} from "../tavern/variableService";
import {
  GROUP_WORLDBOOK_BUDGET_TOKENS,
  isGroupSession,
  listGroupParticipants,
  pickGroupSpeaker,
} from "../tavern/groupChat";
import { extractStatusSnapshot } from "../../lib/tavern/status";
import { pickMissingStatusTemplates } from "../../lib/tavern/statusTemplates";
import type { VariableContext } from "../../lib/tavern/variables";
import {
  buildReplyLengthRetryRule,
  buildReplyLengthRule,
  clampReplyToMax,
  countReplyChars,
  getReplyLengthSpec,
  isUnlimitedReplyLength,
} from "../../lib/chatReplyLength";
import {
  defaultMemoryExtractor,
  insertChat,
  loadChatPromptContext,
  loadHistory,
} from "./promptContext";
import {
  LLM_CALL_TIMEOUT_MS,
  isTimeoutError,
  type ConversationOptions,
} from "./turnShared";
import type { MemoryExtractor } from "./reviewer";

/**
 * P0 聊天（酒馆）管线：与任务管线完全隔离。
 *
 * 无工具、无结算/签到/成就/事件/复核等一切任务引擎副作用、不过 sanitizeReply
 * （那套清洗是习惯场景的，会破坏 RP）。P11：只共享会长卡/记忆/冒险者卡，
 * 亲密度与送礼完全是任务页的事，聊天不再推进亲密度、也不注入关系阶段。
 */

// ============================================================================
// P0 聊天（酒馆）管线：与任务管线完全隔离
//
// 无工具、无结算/签到/成就/事件/复核等一切任务引擎副作用、不过 sanitizeReply
// （那套清洗是习惯场景的，会破坏 RP）。P11：只共享会长卡/记忆/冒险者卡，
// 亲密度与送礼完全是任务页的事，聊天不再推进亲密度、也不注入关系阶段。
// ============================================================================

export interface ChatConversationResult {
  replyText: string;
  userMessageId: string;
  masterMessageId: string;
  /** P2-5 本轮实际发言者（单聊 = 会话所属会长） */
  speakerId: string;
  speakerName: string;
}

/**
 * chatTurn 的会话选项：在 ConversationOptions 上补世界书随机源（测试注入）。
 * ConversationOptions 定义在 turnShared.ts（本轮不允许改那个文件），故用扩展接口。
 */
export interface ChatConversationOptions extends ConversationOptions {
  /** 世界书 probability 判定随机源；不传则 activateWorldBook 默认 Math.random */
  worldbookRandom?: () => number;
  /** P2-5：群聊显式指定发言人；必须是该会话参与者（未指定走确定性轮转） */
  speakerId?: string;
}

/** P2-5：显式 speakerId 不是该会话可发言者时抛出（路由层转 HTTP 400「未知发言人」）。 */
export class GroupSpeakerError extends Error {
  constructor(message = "未知发言人") {
    super(message);
    this.name = "GroupSpeakerError";
  }
}

export { GROUP_WORLDBOOK_BUDGET_TOKENS };

/**
 * 判断落库的首条 master 内容是否匹配第 i 条开场白的任一历史形态：
 * - 旧版展开（{{user}}→你，状态占位符被清空）
 * - 上一版无 userName 的 resolved（{{user}}→你，状态已填）
 * - 当前带 userName 的 resolved
 */
function greetingMatchesContent(
  card: PersonaJson,
  masterName: string,
  userName: string,
  greeting: string,
  index: number,
  content: string,
): boolean {
  if (resolveGreetingText(card, masterName, index, { userName }) === content) return true;
  if (resolveGreetingText(card, masterName, index) === content) return true;
  return legacyGreetingText(greeting, masterName) === content;
}

/**
 * 聊天开场白（P1/P10）：进入某段会话且它还是空的时，把卡面 first_mes 作为
 * 第一条消息落库（幂等）。会话 id 由调用方保证（ensureActiveSession）。
 */
export function ensureChatGreeting(db: Db, userId: string, sessionId: string): void {
  const session = db
    .select()
    .from(chatSessions)
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .get();
  if (!session) return;

  // P2-5 群聊只使用 group_only_greetings（创建时写入）；不会走单人 first_mes 的
  // 落库/修复逻辑，直接 no-op。
  if (isGroupSession(db, userId, sessionId)) return;

  const existing = db
    .select({ id: chatLog.id })
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.mode, "chat"),
        eq(chatLog.sessionId, sessionId),
        inArray(chatLog.role, ["user", "master"]),
      ),
    )
    .limit(1)
    .all();

  const master = db
    .select()
    .from(masters)
    .where(eq(masters.id, session.masterId))
    .get();
  if (!master) return;
  const card = parseCard(master.personaJson);
  const userName = getUserPersona(db).name;

  if (existing.length === 0) {
    // 空会话重新落开场白 = 从零开始：世界书动态状态与显式变量也归零
    clearSessionWorldbookState(db, userId, sessionId);
    clearSessionVariables(db, userId, sessionId);
    insertChat(
      db,
      userId,
      "master",
      resolveGreetingText(card, master.name, 0, { userName }),
      master.id,
      "chat",
      sessionId,
    );
    return;
  }

  // 旧数据兼容修复：老版本用 expandReplyMacros 落库，状态占位符被清成了空白。
  // 只在「还没有用户发言、只有会长开场白」时，把首条 master 消息按同一
  // index 重新解析成新版文本；已是新版（或匹配不上）则不动。
  if (sessionHasUserMessage(db, userId, sessionId)) return;
  const firstMaster = db
    .select({ id: chatLog.id, content: chatLog.content })
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.mode, "chat"),
        eq(chatLog.sessionId, sessionId),
        eq(chatLog.role, "master"),
      ),
    )
    .orderBy(chatLog.createdAt, sql<number>`chat_log.rowid`)
    .limit(1)
    .get();
  if (!firstMaster) return;
  const greetings = allGreetings(card);
  const legacyIndex = greetings.findIndex((g, i) =>
    greetingMatchesContent(card, master.name, userName, g, i, firstMaster.content),
  );
  if (legacyIndex < 0) return;
  const resolved = resolveGreetingText(card, master.name, legacyIndex, { userName });
  if (resolved !== firstMaster.content) {
    db.update(chatLog)
      .set({ content: resolved })
      .where(eq(chatLog.id, firstMaster.id))
      .run();
  }
}

/** 开场白候选 + 当前用的是第几条（聊天页「换一条」按钮用） */
export function chatGreetingOptions(
  db: Db,
  userId: string,
  sessionId: string,
): { greetings: string[]; currentIndex: number } {
  const session = db
  .select()
  .from(chatSessions)
  .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
  .get();
  if (!session) return { greetings: [], currentIndex: 0 };
  // P2-5 群聊没有单人开场白可切换
  if (isGroupSession(db, userId, sessionId)) return { greetings: [], currentIndex: 0 };
  const master = db
  .select()
  .from(masters)
  .where(eq(masters.id, session.masterId))
  .get();
  if (!master) return { greetings: [], currentIndex: 0 };
  const card = parseCard(master.personaJson);
  const greetings = allGreetings(card);
  return {
  greetings,
  currentIndex: greetingIndexOf(db, userId, sessionId, card, master.name, getUserPersona(db).name),
  };
}

/**
 * 当前开场白在候选里的下标（找不到则 0）。
 *
 * 落库的开场白已过 expandReplyMacros（{{char}}/{{user}} 被替换、未知宏被清），
 * 所以要用同样的宏展开去比对卡面原文——直接 indexOf 原文会因宏差异恒返回 0，
 * 导致「换一条开场白」永远停在第 2 条（只在卡里含宏时爆发）。
 */
function greetingIndexOf(
  db: Db,
  userId: string,
  sessionId: string,
  card: PersonaJson,
  masterName: string,
  userName: string,
): number {
  const greetings = allGreetings(card);
  if (greetings.length === 0) return 0;
  const first = db
    .select({ content: chatLog.content })
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.mode, "chat"),
        eq(chatLog.sessionId, sessionId),
        eq(chatLog.role, "master"),
      ),
    )
    .orderBy(chatLog.createdAt, sql<number>`chat_log.rowid`)
    .limit(1)
    .get();
  if (!first) return 0;
  // 旧版展开 / 上一版无 userName 的 resolved / 新版 resolved 都要能定位到同一条 index。
  const idx = greetings.findIndex((g, i) =>
    greetingMatchesContent(card, masterName, userName, g, i, first.content),
  );
  return idx >= 0 ? idx : 0;
}

/**
 * 换一条开场白（P9 swipe，P10 会话内）：删掉本会话的会长开场白，换成下一条。
 * 只在「用户还没开始说话」时可用。
 */
export function cycleChatGreeting(
  db: Db,
  userId: string,
  sessionId: string,
): { ok: boolean; reason?: string; greeting?: string; index?: number; total?: number } {
  const session = db
  .select()
  .from(chatSessions)
  .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
  .get();
  if (!session) return { ok: false, reason: "会话不存在" };
  // P2-5 群聊：不删消息、不清变量，直接拒绝单人开场白 swipe
  if (isGroupSession(db, userId, sessionId)) {
    return { ok: false, reason: "群聊不支持切换单人开场白" };
  }
  const master = db
  .select()
  .from(masters)
  .where(eq(masters.id, session.masterId))
  .get();
  if (!master) return { ok: false, reason: "会长不存在" };

  if (sessionHasUserMessage(db, userId, sessionId)) {
  return { ok: false, reason: "这段对话已经开始了，开场白不能再换" };
  }

  const card = parseCard(master.personaJson);
  const greetings = allGreetings(card);
  if (greetings.length <= 1) {
  return { ok: false, reason: "这位会长只有一条开场白" };
  }
  const userName = getUserPersona(db).name;
  const nextIndex = (greetingIndexOf(db, userId, sessionId, card, master.name, userName) + 1) % greetings.length;

  db.delete(chatLog)
  .where(
  and(
  eq(chatLog.userId, userId),
  eq(chatLog.mode, "chat"),
  eq(chatLog.sessionId, sessionId),
  eq(chatLog.role, "master"),
  ),
  )
  .run();
  const nextGreeting = resolveGreetingText(card, master.name, nextIndex, { userName });
  insertChat(db, userId, "master", nextGreeting, master.id, "chat", sessionId);
  // P1-2：换开场白 = 重置场景 → 清空该会话的世界书动态状态（按 userId + sessionId 隔离）
  clearSessionWorldbookState(db, userId, sessionId);
  // P2-1：换开场白也重置显式会话变量（随后从新开场白消息重新迁移 builtin）
  clearSessionVariables(db, userId, sessionId);

  return { ok: true, greeting: nextGreeting, index: nextIndex, total: greetings.length };
}

/**
 * 聊天模式单轮：会长卡系统提示词 + 最近 20 轮聊天历史 → LLM 纯文本回复。
 * 历史按 mode='chat' 且限定在当前会长任期内，任务管线的消息不会串进来。
 */
export async function runChatConversation(
  db: Db,
  userId: string,
  userMessage: string,
  sessionId: string,
  opts: ChatConversationOptions = {},
): Promise<ChatConversationResult> {
  // P2-5：先定会话 / 发言者；显式 speakerId 必须在参与者内（校验在写库前）。
  const sessionRow = db
    .select()
    .from(chatSessions)
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .get();
  const group = isGroupSession(db, userId, sessionId);
  const participants = group ? listGroupParticipants(db, userId, sessionId) : [];
  let speakerId: string;
  if (group) {
    if (opts.speakerId !== undefined) {
      const explicit = typeof opts.speakerId === "string" ? opts.speakerId.trim() : "";
      if (!explicit || !participants.some((p) => p.masterId === explicit)) {
        throw new GroupSpeakerError("未知发言人");
      }
      speakerId = explicit;
    } else {
      const picked = pickGroupSpeaker(db, userId, sessionId);
      if (!picked) throw new GroupSpeakerError("未知发言人");
      speakerId = picked;
    }
  } else {
    if (opts.speakerId !== undefined) {
      const explicit = typeof opts.speakerId === "string" ? opts.speakerId.trim() : "";
      if (explicit !== (sessionRow?.masterId ?? "")) {
        throw new GroupSpeakerError("未知发言人");
      }
    }
    speakerId = sessionRow?.masterId ?? getChatMasterId(db, userId) ?? "";
  }
  const ctx = loadChatPromptContext(db, userId, sessionId, speakerId || undefined);
  const speakerName = ctx.masterName;
  const history = loadHistory(db, userId, "chat", sessionId);
  // P2-1：显式会话变量（必要时从旧消息 / mes_example 种子迁移）。
  // 读取失败只回退 undefined（旧行为），不拖垮聊天。
  let variables: VariableContext | undefined;
  try {
    // P2-5 群聊变量 scope=当前发言者；单聊不传 scope（""）保持旧行为。
    const variableState = group
      ? getOrMigrateSessionVariables(db, userId, sessionId, {
          persona: ctx.persona,
          scopeMasterId: speakerId,
          masterId: speakerId,
        })
      : getOrMigrateSessionVariables(db, userId, sessionId, {
          persona: ctx.persona,
        });
    variables = { fields: variableState.fields, values: variableState.values };
  } catch (e) {
    console.warn(
      "[chat] 会话变量加载失败，回退为无变量：",
      e instanceof Error ? e.message : e,
    );
  }
  // 本轮生成回复前先取状态快照：只从当前会话已有 master 消息的状态栏 HTML
  // 抽取（新值优先）。不再无条件合并 initialStatusSnapshot(persona, 0)：index>0
  // 的 alternate 开场白由 resolveGreetingText 写入的是 fallback，extractStatusSnapshot
  // 会过滤 fallback，不至于把 mes_example 的 index0 种子错套到 alternate 剧情上。
  // index0 开场白已用真实种子填充落库，可从 greeting 消息自然抽到；没有 master
  // 消息/没有快照时就空快照走 fallback。只用于本轮提示词/输出展开，不落库。
  const priorSnapshot = group
    ? loadLatestStatusSnapshot(db, userId, sessionId, { masterId: speakerId })
    : loadLatestStatusSnapshot(db, userId, sessionId);

  // P2 世界书：按最近历史扫描激活；before/after 进系统提示词，at_depth 注入历史。
  // P2-5 群聊：只取当前发言者自己的书；单聊仍取 session.masterId 的书。
  const entries = listWorldBookEntries(db, userId, speakerId);
  // P1-2 动态世界书：turn = 本轮生成前该会话 role='user' 消息数（0-based）；
  // state 按 user_id + session_id 读取（删消息/回滚后 turn 按新计数自然重算）。
  const worldbookTurn = countSessionUserTurns(db, userId, sessionId);
  const worldbookState = loadSessionWorldbookState(db, userId, sessionId);
  const activation = activateWorldBook(entries, {
    messages: history.map((m) => ({
      role: m.role,
      content: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
    })),
    turn: worldbookTurn,
    state: worldbookState,
    ...(group ? { budgetTokens: GROUP_WORLDBOOK_BUDGET_TOKENS } : {}),
    ...(opts.worldbookRandom ? { random: opts.worldbookRandom } : {}),
  });
  // 本轮触发即持久化（含 sticky/cooldown 窗口）：即使随后 LLM 调用失败也保留，
  // 同一回合重试不会重新掷 probability；下一轮 turn 仍按 user 消息数重算。
  if (entries.length > 0 || Object.keys(worldbookState).length > 0) {
    saveSessionWorldbookState(db, userId, sessionId, activation.state, worldbookTurn);
  }

  const lengthTier = opts.replyLengthTier;
  const systemPrompt = buildChatPrompt({
    ...ctx,
    variables,
    worldInfoBefore: activation.before,
    worldInfoAfter: activation.after,
    adultContent: getRpSettings(db).enabled,
    replyLengthTier: lengthTier,
  });

  const messages: ModelMessage[] = [...history];
  // at_depth：system 角色并入系统提示词（AI SDK 不允许 messages 里出现 system）；
  // user/assistant 角色插到倒数第 depth 条之前。仅本回合提示词，不落库。
  const depthSystemParts: string[] = [];
  const inserts: { index: number; role: "user" | "assistant"; content: string }[] = [];
  for (const d of activation.depth) {
    // 与 before/after（buildChatPrompt 内 expand）及 depth_prompt 同口径：
    // at_depth 内容同样做 {{char}}/{{user}} 与 ST 常用宏展开，仅本轮提示词生效。
    const content = expandPromptMacros(
      d.content,
      ctx.masterName,
      ctx.userName,
      undefined,
      variables,
    );
    if (d.role === "system") {
      depthSystemParts.push(content);
    } else {
      inserts.push({
        index: Math.max(0, messages.length - d.depth),
        role: d.role,
        content,
      });
    }
  }
  // CC 卡 extensions.depth_prompt：与 at_depth 世界书同一套深度插入逻辑，
  // 仅本回合请求有效，不写回 chat_log。system 并入系统提示词。
  const depthPrompt = extractDepthPrompt(ctx.persona);
  if (depthPrompt) {
    const content = expandPromptMacros(
      depthPrompt.prompt,
      ctx.masterName,
      ctx.userName,
      undefined,
      variables,
    );
    if (depthPrompt.role === "system") {
      depthSystemParts.push(content);
    } else {
      inserts.push({
        index: Math.max(0, messages.length - depthPrompt.depth),
        role: depthPrompt.role,
        content,
      });
    }
  }
  inserts.sort((a, b) => a.index - b.index);
  let offset = 0;
  for (const ins of inserts) {
    messages.splice(ins.index + offset, 0, { role: ins.role, content: ins.content });
    offset++;
  }
  messages.push({ role: "user", content: userMessage });

  const promptParts = [systemPrompt];
  if (depthSystemParts.length) promptParts.push(depthSystemParts.join("\n"));
  // 第 4 档 buildReplyLengthRule 返回 ""：不追加字数规则，也不多插一个空行。
  const replyLengthRule = lengthTier ? buildReplyLengthRule(lengthTier) : "";
  if (replyLengthRule) promptParts.push(replyLengthRule);
  // 第二层守护 · 提示词侧：有 at-depth system（可能是状态栏/在场人物 HTML 模板）
  // 时在系统提示词最末尾追加输出格式约束；放在字数规则之后，且不涉及任何字数
  // 要求，tier1–4 一致生效。无 depthSystemParts 时提示词与旧版逐字节一致。
  if (depthSystemParts.length) {
    promptParts.push(
      "【输出格式约束 · 必须遵守】上方 at-depth 系统内容里如果给出了 HTML 模板块（例如状态栏／在场人物面板），写完正文后必须按模板原有结构和 id 完整输出它，并用最新状态替换其中占位内容；不要省略、不要只在思考里更新、不要改成纯文字说明。",
    );
  }
  const baseSystemPrompt = promptParts.join("\n\n");

  // P1-3 regex_scripts（声明式子集）：仅作用于发送给模型的 system / messages 副本，
  // 不改变落库原文（userMessage / 模型回复）与世界书 activation 扫描输入。
  // 脚本来自当前聊天会长卡的 extensions.regex_scripts；无有效脚本时零开销跳过，
  // system 与 messages 与未接入前逐字节一致。
  const regexScripts = compileRegexScripts(
    extractRegexScripts(ctx.persona.extensions),
  ).compiled;
  const fullSystemPrompt =
    regexScripts.length > 0
      ? applyRegexScripts(baseSystemPrompt, regexScripts, {
          scope: "prompt",
          target: "world",
          depth: null,
        })
      : baseSystemPrompt;
  if (regexScripts.length > 0) {
    // 深度 = 距最终 messages 末尾的条数：本轮 user 消息 depth 0，紧邻历史 depth 1…
    // at_depth / depth_prompt 插入的 user/assistant 消息也按最终位置一并处理。
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      if (msg.role !== "user" && msg.role !== "assistant") continue;
      if (typeof msg.content !== "string") continue;
      const target = msg.role === "assistant" ? "assistant" : "user";
      const content = applyRegexScripts(msg.content, regexScripts, {
        scope: "prompt",
        target,
        depth: messages.length - 1 - i,
      });
      if (content !== msg.content) messages[i] = { ...msg, content };
    }
  }

  // 先生成、后落库：失败/重发不会在库里留下重复的用户消息
  const model = opts.model ?? modelFromDb(db);
  // 1–3 档用该档位的 maxOutputTokens；第 4 档是 null（调用时完全不传该字段，
  // 不设应用层输出上限，由模型/接口决定）；无档位保持旧默认 8000。
  const maxOutputTokens = lengthTier ? getReplyLengthSpec(lengthTier).maxOutputTokens : 8000;

  async function generateChatReply(system: string): Promise<string> {
    const onEvent = opts.onEvent;
    let text = "";
    try {
      if (onEvent) {
        // 流式：边生成边把增量文本推给前端
        const stream = streamText({
          model,
          system,
          messages,
          ...(maxOutputTokens != null ? { maxOutputTokens } : {}),
          abortSignal: AbortSignal.timeout(LLM_CALL_TIMEOUT_MS),
        });
        for await (const part of stream.stream) {
          if (part.type === "text-delta") {
            onEvent({ type: "delta", text: part.text });
          } else if (part.type === "error") {
            throw part.error;
          }
        }
        text = await stream.text;
      } else {
        const result = await generateText({
          model,
          system,
          messages,
          ...(maxOutputTokens != null ? { maxOutputTokens } : {}),
          abortSignal: AbortSignal.timeout(LLM_CALL_TIMEOUT_MS),
        });
        text = result.text;
      }
    } catch (e) {
      // 超时走兜底文本/沿用首轮；其余错误（含 Key 无效）抛给路由层
      if (!isTimeoutError(e)) throw e;
    }
    // 先展开/清理卡宏（{{user}}/{{char}}），保证字数统计与落库一致
    return text
      ? expandReplyMacros(
          text,
          ctx.masterName,
          ctx.userName,
          priorSnapshot,
          undefined,
          variables,
        )
      : "";
  }

  let replyText = await generateChatReply(fullSystemPrompt);

  // 字数档位只约束 1–3 档；第 4 档「不限制」跳过全部校验/重试/截断，长短原文落库。
  // - 流式（opts.onEvent 存在）：绝不自动重试，也绝不 emit reset（reset 会清空已
  //   显示的草稿、让用户看到「从头重新生成」）。超出上限时只对成品做确定性
  //   clampReplyToMax 静默收束——不再补发 delta；太短/空则接受原文（空文本由
  //   下方兜底句接管）。delta 拼接可能仍是收束前的原文，done/落库是收束后成品。
  // - 非流式：保持旧行为，越界自动重试一次；重试失败沿用首次，最终超上限再收束。
  if (lengthTier && !isUnlimitedReplyLength(lengthTier)) {
    const firstCount = replyText.trim() ? countReplyChars(replyText) : 0;
    const spec = getReplyLengthSpec(lengthTier);

    if (opts.onEvent) {
      if (firstCount > spec.max) {
        console.warn("[chat] 第" + lengthTier + "档流式回复 " + firstCount + " 字，超出 " + spec.max + "，按句末静默收束（不重置流）。");
        replyText = clampReplyToMax(replyText, spec.max);
      } else if (firstCount > 0 && firstCount < spec.min) {
        console.warn("[chat] 第" + lengthTier + "档流式回复 " + firstCount + " 字，低于 " + spec.min + "，接受原文（不重试）。");
      }
    } else if (firstCount < spec.min || firstCount > spec.max) {
      console.warn("[chat] 第" + lengthTier + "档回复 " + firstCount + " 字，不在 " + spec.min + "–" + spec.max + " 区间，重试一次。");
      const retryPrompt = firstCount > 0
        ? fullSystemPrompt + "\n\n" + buildReplyLengthRetryRule(lengthTier, firstCount)
        : fullSystemPrompt;
      try {
        const retry = await generateChatReply(retryPrompt);
        if (retry.trim()) replyText = retry;
      } catch (e) {
        console.warn("[chat] 字数重试失败，沿用第一次回复：", e instanceof Error ? e.message : e);
      }
      if (replyText.trim()) {
        const finalCount = countReplyChars(replyText);
        if (finalCount > spec.max) {
          console.warn("[chat] 重试后仍超出上限（" + finalCount + " > " + spec.max + "），按句末截断收束。");
          replyText = clampReplyToMax(replyText, spec.max);
        } else if (finalCount < spec.min) {
          console.warn("[chat] 重试后仍为 " + finalCount + " 字（目标 " + spec.min + "–" + spec.max + "），按原文落库。");
        }
      }
    }
  }

  // 第二层守护 · 确定性补回：模型漏掉 at-depth HTML 状态模板时，按当前变量补回。
  // 判定看 history 全部 assistant 消息（不只最后一条：最近一轮/两轮也可能已经
  // 漏了模板，更早的历史里仍带过同一模板 id 就应继续补）。必须在字数校验/
  // clamp 之后执行：补回的 HTML 不计入字数、也不会被 clamp 截断；不重置流、
  // 不补发 delta，done/落库使用最终补回后的 replyText。
  const assistantHistoryContents: string[] = [];
  for (const m of history) {
    if (m.role === "assistant" && typeof m.content === "string") {
      assistantHistoryContents.push(m.content);
    }
  }
  const missingStatusTemplates = pickMissingStatusTemplates(
    depthSystemParts,
    assistantHistoryContents,
    replyText,
  );
  if (missingStatusTemplates.length > 0 && replyText.trim()) {
    const baseReply = replyText.trimEnd();
    const restored: string[] = [];
    for (const template of missingStatusTemplates) {
      // 模板已在 depthSystemParts 阶段过 expandPromptMacros（自定义字段已填、
      // builtin 占位符保留），这里用当前变量 + 快照渲染并清理未知宏；替换值
      // 不再二次展开。
      const rendered = expandReplyMacros(
        template,
        ctx.masterName,
        ctx.userName,
        priorSnapshot,
        ctx.macroRuntime,
        variables,
      );
      if (rendered.trim()) restored.push(rendered.trim());
    }
    if (restored.length > 0) {
      replyText = baseReply + "\n\n" + restored.join("\n\n");
      console.warn(
        "[chat] 本轮回复漏了 HTML 状态模板，已按当前变量补回 " +
          restored.length +
          " 块（不重置流）。",
      );
    }
  }

  if (!replyText) {
    replyText = expandReplyMacros(
      `（${ctx.masterName}顿了一下，没接上话。你再说一次？）`,
      ctx.masterName,
      ctx.userName,
      undefined,
      undefined,
      variables,
    );
  }

  const userMessageId = insertChat(db, userId, "user", userMessage, undefined, "chat", sessionId);
  touchSession(db, userId, sessionId);

  // 刻意不做 sanitizeReply：RP 语境里清洗破折号/markdown 是破坏性的
  // P2-5 群聊回复归属当前发言者；单聊仍旧 session.masterId。
  const replyMasterId = group ? speakerId : sessionRow?.masterId ?? undefined;
  const masterMessageId = insertChat(
  db,
  userId,
  "master",
  replyText,
  replyMasterId,
  "chat",
  sessionId,
  );
  touchSession(db, userId, sessionId);

  // P2-1：本轮回复状态栏快照写回 builtin 变量（source=user 的行不覆盖）。
  // 下一轮 runChatConversation 会重新 getOrMigrate 读到新值。
  try {
    syncVariablesFromSnapshot(
      db,
      userId,
      sessionId,
      extractStatusSnapshot(replyText),
      group ? { scopeMasterId: speakerId } : undefined,
    );
  } catch (e) {
    console.warn("[chat] 会话变量同步失败：", e instanceof Error ? e.message : e);
  }

  // P12 每轮后台抽取长期记忆（不阻塞回复；无判定模型时跳过）。
  // 抽取结果写入当前（聊天）会长的记忆书，供以后的任务/聊天注入。
  const extractor =
    opts.memoryExtractor !== undefined ? opts.memoryExtractor : defaultMemoryExtractor(db);
  if (extractor && replyMasterId) {
    const masterId = replyMasterId;
    void extractChatMemories(db, userId, masterId, sessionId, ctx.masterName, {
      extractor,
    }).catch((e) =>
      console.error("[memory-extract] 后台抽取失败：", e instanceof Error ? e.message : e),
    );
  }

  return { replyText, userMessageId, masterMessageId, speakerId, speakerName };
}

/**
 * P12 聊天记忆抽取：取最近若干条会话消息，交给抽取员产出候选记忆，
 * 查重后写入当前会长的记忆书，返回新增条数。纯编排，可单测。
 */
export async function extractChatMemories(
  db: Db,
  userId: string,
  masterId: string,
  sessionId: string,
  masterName: string,
  opts: { extractor: MemoryExtractor; limit?: number },
): Promise<number> {
  const limit = opts.limit ?? 12;
  const rows = db
    .select()
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.mode, "chat"),
        eq(chatLog.sessionId, sessionId),
        inArray(chatLog.role, ["user", "master"]),
      ),
    )
    .orderBy(desc(chatLog.createdAt), desc(sql<number>`chat_log.rowid`))
    .limit(limit)
    .all()
    .reverse();
  if (rows.length === 0) return 0;
  const transcript = rows
    .map((r) => `${r.role === "user" ? "冒险者" : masterName}：${r.content}`)
    .join("\n");
  const items = await opts.extractor.extract({ masterName, transcript });
  if (items.length === 0) return 0;
  return saveExtractedMemories(db, userId, masterId, items, sessionId);
}
