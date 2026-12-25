import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db } from "./db";
import { chatGroupParticipants, chatSessions, chatLog, memory } from "./db/schema";
import { deleteMemoriesForSessions } from "./memory";
import { clearSessionWorldbookState } from "./tavern/worldbookRuntime";
import { clearSessionVariables } from "./tavern/variableService";
import {
  isGroupSession,
  listGroupParticipants,
  type GroupParticipant,
} from "./tavern/groupChat";
import { DEFAULT_REPLY_LENGTH_TIER, type ReplyLengthTier } from "../lib/chatReplyLength";

/**
 * P10 聊天会话（酒馆式多会话）。
 *
 * 一家会长一张卡，但可以开多条互不干扰的对话；每段会话有自己的历史。
 * - 亲密度仍全局共享（两模式通用）。
 * - 换会长后旧会话仍归原会长（在该会长任内可见），不会串到新会长。
 * - scene 字段为后续立绘/背景预留。
 */

export type ChatSessionParticipant = GroupParticipant;

export interface ChatSession {
  id: string;
  masterId: string;
  title: string;
  scene: string | null;
  createdAt: number;
  updatedAt: number;
  /** 该会话的消息条数（列表展示用） */
  messageCount: number;
  /** 酒馆回复字数档位（每段会话独立） */
  replyLengthTier: ReplyLengthTier;
  /** P2-5 群聊会话（有参与者行）；单聊 false */
  isGroup: boolean;
  /** P2-5 群聊参与者（position asc，host 0）；单聊 [] */
  participants: GroupParticipant[];
}

function groupMeta(
  db: Db,
  userId: string,
  sessionId: string,
): { isGroup: boolean; participants: GroupParticipant[] } {
  const isGroup = isGroupSession(db, userId, sessionId);
  return {
    isGroup,
    participants: isGroup ? listGroupParticipants(db, userId, sessionId) : [],
  };
}

/** 某会长当前的会话列表（不含已归档），按最近更新倒序 */
export function listSessions(db: Db, userId: string, masterId: string): ChatSession[] {
  const rows = db
    .select()
    .from(chatSessions)
    .where(
      and(
        eq(chatSessions.userId, userId),
        eq(chatSessions.masterId, masterId),
        isNull(chatSessions.archivedAt),
      ),
    )
    .all();
  return rows
    .map((s) => ({
      id: s.id,
      masterId: s.masterId,
      title: s.title,
      scene: s.scene,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      messageCount: countMessages(db, userId, s.id),
      replyLengthTier: (s.replyLengthTier ?? DEFAULT_REPLY_LENGTH_TIER) as ReplyLengthTier,
      ...groupMeta(db, userId, s.id),
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function countMessages(db: Db, userId: string, sessionId: string): number {
  return db
    .select({ id: chatLog.id })
    .from(chatLog)
    .where(and(eq(chatLog.userId, userId), eq(chatLog.sessionId, sessionId)))
    .all().length;
}

export function getSession(db: Db, userId: string, sessionId: string): ChatSession | null {
  const s = db
    .select()
    .from(chatSessions)
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .get();
  if (!s) return null;
  return {
    id: s.id,
    masterId: s.masterId,
    title: s.title,
    scene: s.scene,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    messageCount: countMessages(db, userId, s.id),
    replyLengthTier: (s.replyLengthTier ?? DEFAULT_REPLY_LENGTH_TIER) as ReplyLengthTier,
    ...groupMeta(db, userId, s.id),
  };
}

export function createSession(
  db: Db,
  userId: string,
  masterId: string,
  title = "新的对话",
  replyLengthTier: ReplyLengthTier = DEFAULT_REPLY_LENGTH_TIER,
): string {
  const id = randomUUID();
  const now = Date.now();
  db.insert(chatSessions)
    .values({ id, userId, masterId, title: title.trim() || "新的对话", scene: null, createdAt: now, updatedAt: now, replyLengthTier })
    .run();
  return id;
}

export function renameSession(db: Db, userId: string, sessionId: string, title: string): boolean {
  const res = db
    .update(chatSessions)
    .set({ title: title.trim().slice(0, 40) || "未命名对话", updatedAt: Date.now() })
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .run();
  return res.changes > 0;
}

/** 更新某段对话的回复字数档位（不触碰 updatedAt，避免把会话顶到最前）。 */
export function setSessionReplyLengthTier(
  db: Db,
  userId: string,
  sessionId: string,
  tier: ReplyLengthTier,
): boolean {
  const res = db
    .update(chatSessions)
    .set({ replyLengthTier: tier })
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .run();
  return res.changes > 0;
}

/**
 * 设置 / 清除会话背景图。
 * scene 字段本就为「场景 / 立绘」预留，这里先存背景文件名（null = 无背景）。
 * 刻意不动 updatedAt：换背景不该把会话顶到列表最前。
 */
export function setSessionScene(
  db: Db,
  userId: string,
  sessionId: string,
  scene: string | null,
): boolean {
  const res = db
    .update(chatSessions)
    .set({ scene })
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .run();
  return res.changes > 0;
}

/** 归档（软删除）会话，连带其消息与对话记忆（记忆随会话一起消失，不污染别处） */
export function deleteSession(db: Db, userId: string, sessionId: string): boolean {
  const s = db
    .select({ id: chatSessions.id })
    .from(chatSessions)
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .get();
  if (!s) return false;
  db.delete(chatLog)
    .where(and(eq(chatLog.userId, userId), eq(chatLog.sessionId, sessionId)))
    .run();
  db.delete(chatSessions).where(eq(chatSessions.id, sessionId)).run();
  // P2-5 群聊：参与者行随会话一并删除（所有 user，按 session_id 清理）
  db.delete(chatGroupParticipants)
    .where(eq(chatGroupParticipants.sessionId, sessionId))
    .run();
  deleteMemoriesForSessions(db, userId, [sessionId]);
  // P1-2：会话没了，世界书动态状态也一起清掉（按 userId + sessionId 隔离）
  clearSessionWorldbookState(db, userId, sessionId);
  // P2-1：显式会话变量同样随会话删除而清理
  clearSessionVariables(db, userId, sessionId);
  return true;
}

/** 某会长的全部会话 id（归档会长时连带清理用） */
export function listSessionIdsForMaster(
  db: Db,
  userId: string,
  masterId: string,
): string[] {
  return db
    .select({ id: chatSessions.id })
    .from(chatSessions)
    .where(and(eq(chatSessions.userId, userId), eq(chatSessions.masterId, masterId)))
    .all()
    .map((r) => r.id);
}

export interface PurgedMasterChatData {
  sessions: number;
  messages: number;
  memories: number;
  /** 被删消息的 id（调用方可据此清理消息配图等派生资产） */
  messageIds: string[];
}

/**
 * 彻底清除某会长名下的全部对话数据（归档 / 删除会长时调用）。
 *
 * 两条管线都要覆盖：
 * - 任务模式（mode=quest）：用户与会长消息都带 master_id → 按 master_id 删；
 * - 酒馆模式（mode=chat）：用户消息只带 session_id、不带 master_id → 按会话删。
 * 另外清掉会长级永久记忆（session_id 为空）与各会话的私有记忆。
 */
export function purgeMasterChatData(
  db: Db,
  userId: string,
  masterId: string,
): PurgedMasterChatData {
  const sessionIds = listSessionIdsForMaster(db, userId, masterId);
  // P2-5：该会长作为参与者出现的其它群会话（host 是别的会长）也需退出清理。
  const participantSessionIds = db
    .select({ sessionId: chatGroupParticipants.sessionId })
    .from(chatGroupParticipants)
    .where(
      and(
        eq(chatGroupParticipants.userId, userId),
        eq(chatGroupParticipants.masterId, masterId),
      ),
    )
    .all()
    .map((r) => r.sessionId)
    .filter((id) => !sessionIds.includes(id));

  const messageCond = sessionIds.length
    ? or(eq(chatLog.masterId, masterId), inArray(chatLog.sessionId, sessionIds))
    : eq(chatLog.masterId, masterId);
  const messageIds = db
    .select({ id: chatLog.id })
    .from(chatLog)
    .where(and(eq(chatLog.userId, userId), messageCond))
    .all()
    .map((r) => r.id);
  const messages = messageIds.length
    ? db
        .delete(chatLog)
        .where(and(eq(chatLog.userId, userId), inArray(chatLog.id, messageIds)))
        .run().changes
    : 0;

  const sessions = sessionIds.length
    ? db
        .delete(chatSessions)
        .where(and(eq(chatSessions.userId, userId), inArray(chatSessions.id, sessionIds)))
        .run().changes
    : 0;

  // P2-5 群聊：host 名下会话的参与者行全删（按 session_id，不挑 user）；
  // 该会长在别 host 群里的参与行也移除，防止「幽灵发言者」。
  if (sessionIds.length) {
    db.delete(chatGroupParticipants)
      .where(inArray(chatGroupParticipants.sessionId, sessionIds))
      .run();
  }
  for (const sid of participantSessionIds) {
    db.delete(chatGroupParticipants)
      .where(
        and(
          eq(chatGroupParticipants.sessionId, sid),
          eq(chatGroupParticipants.masterId, masterId),
        ),
      )
      .run();
    // 只清该发言者 scope 的变量，不碰同群其它人的变量
    clearSessionVariables(db, userId, sid, masterId);
  }

  // P1-2：会长名下的会话全部删除 → 逐会话清空世界书动态状态（userId + sessionId 隔离）
  for (const sessionId of sessionIds) {
    clearSessionWorldbookState(db, userId, sessionId);
    // P2-1：逐会话清空显式变量
    clearSessionVariables(db, userId, sessionId);
  }

  const memoryCond = sessionIds.length
    ? or(eq(memory.masterId, masterId), inArray(memory.sessionId, sessionIds))
    : eq(memory.masterId, masterId);
  const memories = db
    .delete(memory)
    .where(and(eq(memory.userId, userId), memoryCond))
    .run().changes;

  return { sessions, messages, memories, messageIds };
}

export function touchSession(db: Db, userId: string, sessionId: string): void {
  db.update(chatSessions)
    .set({ updatedAt: Date.now() })
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .run();
}

/**
 * 取当前会长最近的会话；没有则新建一条。
 * 聊天页进入时调用：保证"总有一段可以说话"的会话。
 */
export function ensureActiveSession(db: Db, userId: string, masterId: string): string {
  const existing = db
    .select({ id: chatSessions.id })
    .from(chatSessions)
    .where(
      and(
        eq(chatSessions.userId, userId),
        eq(chatSessions.masterId, masterId),
        isNull(chatSessions.archivedAt),
      ),
    )
    .orderBy(desc(chatSessions.updatedAt))
    .get();
  if (existing) return existing.id;
  return createSession(db, userId, masterId);
}

/** 会话消息数 > 0 时是否已有用户发言（决定开场白能不能换） */
export function sessionHasUserMessage(db: Db, userId: string, sessionId: string): boolean {
  const row = db
    .select({ id: chatLog.id })
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.sessionId, sessionId),
        eq(chatLog.role, "user"),
      ),
    )
    .limit(1)
    .get();
  return Boolean(row);
}
