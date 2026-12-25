import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import { chatLog } from "../db/schema";
import { deriveGreeting } from "../cards";
import type { PersonaJson } from "../llm/prompts";
import {
  expandCardMacros,
  expandReplyMacros,
  type MacroRuntime,
} from "../llm/prompts";
import {
  extractStatusSnapshot,
  fillStatusPlaceholders,
  mergeStatusSnapshots,
  type StatusSnapshot,
} from "../../lib/tavern/status";
import type { VariableContext } from "../../lib/tavern/variables";

/**
 * 酒馆状态栏的 DB 辅助：从 chat_log 快照历史、从 mes_example 取初始状态、
 * 把开场白里的状态占位符填成真实值。
 *
 * 依赖方向：status.ts（纯逻辑）← prompts.ts ← statusService.ts ← chatTurn.ts；
 * cards.ts 不反向依赖这里，避免循环。
 */

/**
 * 取该用户 / mode='chat' / 该会话 / role='master' 最近 20 条消息，
 * 从新到旧提取快照并合并（新值优先）。
 */
export function loadLatestStatusSnapshot(
  db: Db,
  userId: string,
  sessionId: string,
  opts: { masterId?: string | null } = {},
): StatusSnapshot {
  const conds = [
    eq(chatLog.userId, userId),
    eq(chatLog.mode, "chat"),
    eq(chatLog.sessionId, sessionId),
    eq(chatLog.role, "master"),
  ];
  // P2-5 群聊：只看当前发言者自己的 master 消息快照（单聊不传 opts 完全不变）
  if (opts?.masterId) conds.push(eq(chatLog.masterId, opts.masterId));
  const rows = db
    .select({ content: chatLog.content })
    .from(chatLog)
    .where(and(...conds))
    .orderBy(desc(sql<number>`chat_log.rowid`))
    .limit(20)
    .all();
  let snapshot: StatusSnapshot = {};
  for (const row of rows.slice().reverse()) {
    snapshot = mergeStatusSnapshots(snapshot, extractStatusSnapshot(row.content));
  }
  return snapshot;
}

/**
 * 卡片 mes_example 的第一组示例状态即开场时的初始状态；
 * 只给首条开场白（greetingIndex === 0）使用。
 */
export function initialStatusSnapshot(
  card: PersonaJson,
  greetingIndex = 0,
): StatusSnapshot {
  if (greetingIndex !== 0) return {};
  const example = card.mes_example;
  if (typeof example !== "string" || example.trim().length === 0) return {};
  return extractStatusSnapshot(example);
}

/** 旧版开场白展开：只做 {{char}}/{{user}} 替换并删掉未知宏，不填状态占位符。 */
export function legacyGreetingText(
  greeting: string,
  masterName: string,
  userName?: string,
): string {
  return expandCardMacros(greeting, masterName, userName).replace(/\{\{[^{}]*\}\}/g, "");
}

/**
 * 解析一条开场白：卡面开场白（越界处理同 deriveGreeting）→
 * 合并初始状态与调用方快照（后者优先）→ 填状态占位符 → 宏替换 + 清理未知宏。
 */
export function resolveGreetingText(
  card: PersonaJson,
  masterName: string,
  index: number,
  opts: {
    userName?: string;
    snapshot?: StatusSnapshot;
    macroRuntime?: MacroRuntime;
    /** P2-1：显式会话变量（输出侧填全部字段；不传时行为不变） */
    variables?: VariableContext;
  } = {},
): string {
  const greeting = deriveGreeting(card, masterName, index);
  const snapshot = mergeStatusSnapshots(
    initialStatusSnapshot(card, index),
    opts.snapshot,
  );
  const filled = fillStatusPlaceholders(greeting, snapshot);
  return expandReplyMacros(
    filled,
    masterName,
    opts.userName,
    undefined,
    opts.macroRuntime,
    opts.variables,
  );
}
