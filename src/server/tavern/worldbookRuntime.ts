/**
 * P1-2 世界书动态语义：会话级条目状态（DB 辅助）。
 *
 * 回合 turn = 本轮生成前该会话 role='user' 的 chat 消息数（0-based，绝对回合号）。
 * 状态按 (user_id, session_id, entry_id) 隔离；所有读写都同时带 user_id + session_id。
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import { chatLog, worldbookSessionState } from "../db/schema";
import { tx } from "../db/tx";
import type { WorldBookEntryState } from "../worldbook/core";

/** 每个会话最多保留的状态条目数（超出按最近触发保留） */
export const MAX_WORLDBOOK_SESSION_STATE = 500;

/** 该会话的 user 回合数：chat_log 里 mode=chat + role=user 的消息数（0-based turn） */
export function countSessionUserTurns(db: Db, userId: string, sessionId: string): number {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.mode, "chat"),
        eq(chatLog.sessionId, sessionId),
        eq(chatLog.role, "user"),
      ),
    )
    .get();
  return Number(row?.count ?? 0);
}

/** 读取某会话的世界书条目状态（按 user_id + session_id 隔离；无则空对象） */
export function loadSessionWorldbookState(
  db: Db,
  userId: string,
  sessionId: string,
): Record<string, WorldBookEntryState> {
  const rows = db
    .select()
    .from(worldbookSessionState)
    .where(
      and(
        eq(worldbookSessionState.userId, userId),
        eq(worldbookSessionState.sessionId, sessionId),
      ),
    )
    .all();
  const out: Record<string, WorldBookEntryState> = {};
  for (const row of rows) {
    out[row.entryId] = {
      lastTriggerTurn: row.lastTriggerTurn,
      stickyUntilTurn: row.stickyUntilTurn,
      cooldownUntilTurn: row.cooldownUntilTurn,
    };
  }
  return out;
}

function isExpiredState(state: WorldBookEntryState, turn: number): boolean {
  // 过期 = sticky 与 cooldown 都已结束，且不是本轮触发的（本轮触发的留到下一轮再清）
  return (
    state.stickyUntilTurn <= turn &&
    state.cooldownUntilTurn <= turn &&
    state.lastTriggerTurn !== turn
  );
}

/**
 * 幂等保存某会话的世界书状态（next 是完整的新映射，权威覆盖）。
 * - 过期条目（stickyUntil<=turn && cooldownUntil<=turn && lastTriggerTurn!==turn）清掉；
 * - 不在 next 里的旧条目删掉；
 * - upsert 每条（on conflict(session_id, entry_id) do update）；
 * - 每会话最多保留 MAX_WORLDBOOK_SESSION_STATE 条，超出按最近触发保留。
 * 全部在同步事务里完成；只按 user_id + session_id 操作，绝不跨会话。
 */
export function saveSessionWorldbookState(
  db: Db,
  userId: string,
  sessionId: string,
  next: Record<string, WorldBookEntryState>,
  turn: number,
): void {
  const safeTurn = Number.isFinite(turn) ? Math.floor(turn) : 0;
  const now = Date.now();
  const entries: { entryId: string; state: WorldBookEntryState }[] = [];
  for (const [entryId, s] of Object.entries(next ?? {})) {
    if (!entryId || !s) continue;
    if (
      !Number.isFinite(s.lastTriggerTurn) ||
      !Number.isFinite(s.stickyUntilTurn) ||
      !Number.isFinite(s.cooldownUntilTurn)
    ) {
      continue;
    }
    const state: WorldBookEntryState = {
      lastTriggerTurn: Math.floor(s.lastTriggerTurn),
      stickyUntilTurn: Math.floor(s.stickyUntilTurn),
      cooldownUntilTurn: Math.floor(s.cooldownUntilTurn),
    };
    if (isExpiredState(state, safeTurn)) continue;
    entries.push({ entryId, state });
  }

  tx(db, () => {
    const keep = new Set(entries.map((e) => e.entryId));
    const existing = db
      .select({ entryId: worldbookSessionState.entryId })
      .from(worldbookSessionState)
      .where(
        and(
          eq(worldbookSessionState.userId, userId),
          eq(worldbookSessionState.sessionId, sessionId),
        ),
      )
      .all();
    for (const row of existing) {
      if (keep.has(row.entryId)) continue;
      db.delete(worldbookSessionState)
        .where(
          and(
            eq(worldbookSessionState.userId, userId),
            eq(worldbookSessionState.sessionId, sessionId),
            eq(worldbookSessionState.entryId, row.entryId),
          ),
        )
        .run();
    }
    for (const { entryId, state } of entries) {
      db.insert(worldbookSessionState)
        .values({
          sessionId,
          userId,
          entryId,
          lastTriggerTurn: state.lastTriggerTurn,
          stickyUntilTurn: state.stickyUntilTurn,
          cooldownUntilTurn: state.cooldownUntilTurn,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [worldbookSessionState.sessionId, worldbookSessionState.entryId],
          set: {
            userId,
            lastTriggerTurn: state.lastTriggerTurn,
            stickyUntilTurn: state.stickyUntilTurn,
            cooldownUntilTurn: state.cooldownUntilTurn,
            updatedAt: now,
          },
        })
        .run();
    }
    const all = db
      .select({ entryId: worldbookSessionState.entryId })
      .from(worldbookSessionState)
      .where(
        and(
          eq(worldbookSessionState.userId, userId),
          eq(worldbookSessionState.sessionId, sessionId),
        ),
      )
      .orderBy(
        desc(worldbookSessionState.lastTriggerTurn),
        desc(worldbookSessionState.updatedAt),
        asc(worldbookSessionState.entryId),
      )
      .all();
    for (const row of all.slice(MAX_WORLDBOOK_SESSION_STATE)) {
      db.delete(worldbookSessionState)
        .where(
          and(
            eq(worldbookSessionState.userId, userId),
            eq(worldbookSessionState.sessionId, sessionId),
            eq(worldbookSessionState.entryId, row.entryId),
          ),
        )
        .run();
    }
  });
}

/** 清空某会话的世界书状态（删除会话 / 换开场白时调用）；返回删除行数 */
export function clearSessionWorldbookState(db: Db, userId: string, sessionId: string): number {
  const res = db
    .delete(worldbookSessionState)
    .where(
      and(
        eq(worldbookSessionState.userId, userId),
        eq(worldbookSessionState.sessionId, sessionId),
      ),
    )
    .run();
  return res.changes;
}
