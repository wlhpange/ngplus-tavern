/**
 * P2-5 多角色群聊后端：参与者管理、群会话创建/更新、确定性轮转、
 * 群专属开场白（group_only_greetings）与移除/删除清理。
 *
 * 不变量：
 * - chat_sessions.master_id = host（发起者）；chat_group_participants 仅群聊有行，
 *   host 恒为 position 0。单聊不写参与者表，行为与之前逐字节一致。
 * - 每位参与者的卡/世界书/变量 scope/状态/记忆按 masterId 隔离。
 * - 群开场白只读 host 卡的 group_only_greetings，绝不复用 first_mes。
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db } from "../db";
import { chatGroupParticipants, chatLog, chatSessions, masters } from "../db/schema";
import { tx } from "../db/tx";
import { expandReplyMacros } from "../llm/prompts";
import { getUserPersona } from "../userPersona";
import { deleteMemoriesForSessionMaster } from "../memory";
import { listWorldBookEntries } from "../worldbook";
import { clearSessionVariables } from "./variableService";
import {
  countSessionUserTurns,
  loadSessionWorldbookState,
  saveSessionWorldbookState,
} from "./worldbookRuntime";
import { DEFAULT_REPLY_LENGTH_TIER } from "../../lib/chatReplyLength";

export const MIN_GROUP_PARTICIPANTS = 2;
export const MAX_GROUP_PARTICIPANTS = 4;
/** 群聊世界书全局预算帽（合法 0..8192）；单聊不传，仍用原预算逻辑。 */
export const GROUP_WORLDBOOK_BUDGET_TOKENS = 4096;
export const GROUP_DEFAULT_TITLE = "群聊";
export const GROUP_TITLE_MAX_LENGTH = 40;

export interface GroupParticipant {
  masterId: string;
  name: string;
  position: number;
  isHost: boolean;
}

export type CreateGroupSessionResult =
  | { ok: true; sessionId: string; participants: GroupParticipant[] }
  | { ok: false; error: string; status?: number };

export type UpdateGroupParticipantsResult =
  | { ok: true; participants: GroupParticipant[] }
  | { ok: false; error: string; status?: number };

function fail(error: string, status = 400): { ok: false; error: string; status: number } {
  return { ok: false, error, status };
}

interface UsableMasterRow {
  id: string;
  name: string;
  personaJson: string;
  cardRawJson: string | null;
  ownerId: string | null;
  isOfficial: number;
  archivedAt: number | null;
}

/** 角色可用 = 存在 + 未归档 + 属于当前用户（官方卡对所有用户可见）。 */
function usableMaster(
  db: Db,
  userId: string,
  masterId: string,
): UsableMasterRow | null {
  if (typeof masterId !== "string" || !masterId) return null;
  const row = db
    .select({
      id: masters.id,
      name: masters.name,
      personaJson: masters.personaJson,
      cardRawJson: masters.cardRawJson,
      ownerId: masters.ownerId,
      isOfficial: masters.isOfficial,
      archivedAt: masters.archivedAt,
    })
    .from(masters)
    .where(eq(masters.id, masterId))
    .get();
  if (!row) return null;
  if (row.archivedAt != null) return null;
  if (row.ownerId !== userId && row.isOfficial !== 1) return null;
  return row;
}

/** 仅有参与者行即视为群聊（单聊绝不写参与者表）。 */
export function isGroupSession(db: Db, userId: string, sessionId: string): boolean {
  if (!userId || !sessionId) return false;
  const row = db
    .select({ sessionId: chatGroupParticipants.sessionId })
    .from(chatGroupParticipants)
    .where(
      and(
        eq(chatGroupParticipants.userId, userId),
        eq(chatGroupParticipants.sessionId, sessionId),
      ),
    )
    .limit(1)
    .get();
  return Boolean(row);
}

/**
 * 列出群参与者（position asc）。校验会话 + master 归属；坏行安全跳过。
 * 无行 → []（单聊）。name 缺失时回退 "会长"。
 * opts.includeMeta 预留给调用方询问额外元数据（当前返回结构固定）。
 */
export function listGroupParticipants(
  db: Db,
  userId: string,
  sessionId: string,
  _opts?: { includeMeta?: boolean },
): GroupParticipant[] {
  if (!userId || !sessionId) return [];
  const session = db
    .select({ masterId: chatSessions.masterId })
    .from(chatSessions)
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .get();
  if (!session) return [];
  const rows = db
    .select()
    .from(chatGroupParticipants)
    .where(
      and(
        eq(chatGroupParticipants.userId, userId),
        eq(chatGroupParticipants.sessionId, sessionId),
      ),
    )
    .orderBy(asc(chatGroupParticipants.position), asc(chatGroupParticipants.createdAt))
    .all();
  const out: GroupParticipant[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.masterId || seen.has(row.masterId)) continue;
    const master = db
      .select({
        id: masters.id,
        name: masters.name,
        ownerId: masters.ownerId,
        isOfficial: masters.isOfficial,
      })
      .from(masters)
      .where(eq(masters.id, row.masterId))
      .get();
    if (!master) continue;
    if (master.ownerId !== userId && master.isOfficial !== 1) continue;
    seen.add(row.masterId);
    out.push({
      masterId: row.masterId,
      name: (master.name ?? "").trim() || "会长",
      position: row.position,
      isHost: row.masterId === session.masterId,
    });
  }
  return out;
}

function firstNonEmptyGreeting(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) return item;
  }
  return null;
}

/** 从已解析的卡 JSON 读 group_only_greetings：data 下优先，其次顶层。只取第一条非空。 */
function firstGroupGreetingInObject(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const rec = parsed as Record<string, unknown>;
  const data = rec.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const fromData = firstNonEmptyGreeting(
      (data as Record<string, unknown>).group_only_greetings,
    );
    if (fromData) return fromData;
  }
  return firstNonEmptyGreeting(rec.group_only_greetings);
}

/**
 * 读取卡 raw JSON（masters.card_raw_json，坏 JSON 忽略）的 group_only_greetings；
 * 无 raw 时兼容 personaJson。返回第一条非空字符串或 null。
 */
export function readGroupOnlyGreeting(row: {
  cardRawJson?: string | null;
  personaJson?: string | null;
}): string | null {
  for (const json of [row.cardRawJson, row.personaJson]) {
    if (typeof json !== "string" || json.trim().length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(json);
      const found = firstGroupGreetingInObject(parsed);
      if (found) return found;
    } catch {
      // 坏 JSON 忽略，继续尝试下一来源
    }
  }
  return null;
}

/** 取某会长的群聊专属开场白（校验归属）。 */
export function getGroupOnlyGreeting(
  db: Db,
  userId: string,
  masterId: string,
): string | null {
  const master = usableMaster(db, userId, masterId);
  if (!master) return null;
  return readGroupOnlyGreeting({
    cardRawJson: master.cardRawJson,
    personaJson: master.personaJson,
  });
}

function normalizeGroupTitle(title: unknown): string {
  if (typeof title === "string") {
    const trimmed = title.trim();
    if (trimmed) return trimmed.slice(0, GROUP_TITLE_MAX_LENGTH);
  }
  return GROUP_DEFAULT_TITLE;
}

function dedupeIds(ids: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * 创建群聊会话：host = 发起者（chat_sessions.master_id），participants 含 host。
 * participantIds 中的 host 会被提到 position 0（重复项去重）；总数 2..4。
 * 创建时只读 host 卡的 group_only_greetings（有则写入一条 host 开场白），
 * 绝不调用单人 first_mes / ensureChatGreeting 逻辑。
 */
export function createGroupSession(
  db: Db,
  userId: string,
  hostMasterId: string,
  participantIds: string[],
  title?: string,
): CreateGroupSessionResult {
  if (typeof userId !== "string" || !userId.trim()) return fail("缺少用户");
  if (typeof hostMasterId !== "string" || !hostMasterId.trim()) {
    return fail("缺少 hostMasterId");
  }
  if (!Array.isArray(participantIds) || participantIds.some((id) => typeof id !== "string")) {
    return fail("participantIds 必须是字符串数组");
  }
  const hostId = hostMasterId.trim();
  const host = usableMaster(db, userId, hostId);
  if (!host) return fail("发起者不存在、已归档或不属于当前用户");

  const ordered = [hostId, ...dedupeIds(participantIds).filter((id) => id !== hostId)];
  if (ordered.length < MIN_GROUP_PARTICIPANTS) {
    return fail(`群聊至少需要 ${MIN_GROUP_PARTICIPANTS} 位参与者`);
  }
  if (ordered.length > MAX_GROUP_PARTICIPANTS) {
    return fail(`群聊最多 ${MAX_GROUP_PARTICIPANTS} 位参与者`);
  }
  for (const id of ordered.slice(1)) {
    if (!usableMaster(db, userId, id)) {
      return fail(`参与者不存在、已归档或不属于当前用户：${id}`);
    }
  }

  const sessionId = randomUUID();
  const now = Date.now();
  const sessionTitle = normalizeGroupTitle(title);
  // 早于任何后续消息的群开场白（有且仅有 group_only_greetings）。
  const greeting = readGroupOnlyGreeting({
    cardRawJson: host.cardRawJson,
    personaJson: host.personaJson,
  });
  tx(db, () => {
    db.insert(chatSessions)
      .values({
        id: sessionId,
        userId,
        masterId: hostId,
        title: sessionTitle,
        scene: null,
        createdAt: now,
        updatedAt: now,
        replyLengthTier: DEFAULT_REPLY_LENGTH_TIER,
        varsRevision: 0,
      })
      .run();
    for (let i = 0; i < ordered.length; i++) {
      db.insert(chatGroupParticipants)
        .values({
          sessionId,
          userId,
          masterId: ordered[i],
          position: i,
          createdAt: now,
        })
        .run();
    }
    if (greeting) {
      const userName = getUserPersona(db).name;
      const expanded = expandReplyMacros(greeting, host.name, userName);
      db.insert(chatLog)
        .values({
          id: randomUUID(),
          userId,
          role: "master",
          content: expanded,
          masterId: hostId,
          mode: "chat",
          sessionId,
          createdAt: now,
        })
        .run();
    }
  });

  return {
    ok: true,
    sessionId,
    participants: listGroupParticipants(db, userId, sessionId),
  };
}

/** 确定性轮转：按 position 顺序取「最近一条 master 消息的发言者」的下一位；否则 position 0。 */
export function pickGroupSpeaker(db: Db, userId: string, sessionId: string): string | null {
  const participants = listGroupParticipants(db, userId, sessionId);
  if (participants.length === 0) return null;
  const last = db
    .select({ masterId: chatLog.masterId })
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.mode, "chat"),
        eq(chatLog.sessionId, sessionId),
        eq(chatLog.role, "master"),
      ),
    )
    .orderBy(desc(chatLog.createdAt), desc(sql<number>`chat_log.rowid`))
    .limit(1)
    .get();
  if (last?.masterId) {
    const idx = participants.findIndex((p) => p.masterId === last.masterId);
    if (idx >= 0) return participants[(idx + 1) % participants.length].masterId;
  }
  return participants[0].masterId;
}

/** 移除参与者后，清掉只属于被移除者世界书条目的会话动态状态（共享书条目保留）。 */
function clearRemovedWorldbookStates(
  db: Db,
  userId: string,
  sessionId: string,
  removedMasterIds: string[],
  remainingMasterIds: string[],
): void {
  if (removedMasterIds.length === 0) return;
  try {
    const keepEntries = new Set<string>();
    for (const id of remainingMasterIds) {
      for (const e of listWorldBookEntries(db, userId, id)) keepEntries.add(e.id);
    }
    const dropEntries = new Set<string>();
    for (const id of removedMasterIds) {
      for (const e of listWorldBookEntries(db, userId, id)) {
        if (!keepEntries.has(e.id)) dropEntries.add(e.id);
      }
    }
    if (dropEntries.size === 0) return;
    const state = loadSessionWorldbookState(db, userId, sessionId);
    let changed = false;
    for (const id of dropEntries) {
      if (id in state) {
        delete state[id];
        changed = true;
      }
    }
    if (!changed) return;
    saveSessionWorldbookState(
      db,
      userId,
      sessionId,
      state,
      countSessionUserTurns(db, userId, sessionId),
    );
  } catch {
    // 动态状态清理是附带保洁，不阻断参与者更新
  }
}

/**
 * 更新群参与者：整笔校验（含 host、2..4、有效未归档）先于任何写入；
 * 按传入顺序重排 position（host 恒 0）。移除者清理本会话变量 scope、私有记忆、
 * 其专属世界书条目的会话状态；历史消息保留。
 */
export function updateGroupParticipants(
  db: Db,
  userId: string,
  sessionId: string,
  participantIds: string[],
): UpdateGroupParticipantsResult {
  const session = db
    .select({ id: chatSessions.id, masterId: chatSessions.masterId })
    .from(chatSessions)
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .get();
  if (!session) return fail("群聊会话不存在或不属于当前用户", 404);
  if (!isGroupSession(db, userId, sessionId)) return fail("该会话不是群聊");
  if (!Array.isArray(participantIds) || participantIds.some((id) => typeof id !== "string")) {
    return fail("participantIds 必须是字符串数组");
  }
  const hostId = session.masterId;
  const deduped = dedupeIds(participantIds);
  if (!deduped.includes(hostId)) {
    return fail("群聊参与者必须包含发起者（host）");
  }
  if (deduped.length < MIN_GROUP_PARTICIPANTS) {
    return fail(`群聊至少需要 ${MIN_GROUP_PARTICIPANTS} 位参与者`);
  }
  if (deduped.length > MAX_GROUP_PARTICIPANTS) {
    return fail(`群聊最多 ${MAX_GROUP_PARTICIPANTS} 位参与者`);
  }
  // host 保持第一；其余按传入顺序。
  const ordered = [hostId, ...deduped.filter((id) => id !== hostId)];
  for (const id of ordered) {
    if (!usableMaster(db, userId, id)) {
      return fail(`参与者不存在、已归档或不属于当前用户：${id}`);
    }
  }

  const oldRows = db
    .select({ masterId: chatGroupParticipants.masterId })
    .from(chatGroupParticipants)
    .where(
      and(
        eq(chatGroupParticipants.userId, userId),
        eq(chatGroupParticipants.sessionId, sessionId),
      ),
    )
    .all();
  const newSet = new Set(ordered);
  const removed = oldRows.map((r) => r.masterId).filter((id) => !newSet.has(id));
  const now = Date.now();

  tx(db, () => {
    db.delete(chatGroupParticipants)
      .where(
        and(
          eq(chatGroupParticipants.userId, userId),
          eq(chatGroupParticipants.sessionId, sessionId),
        ),
      )
      .run();
    for (let i = 0; i < ordered.length; i++) {
      db.insert(chatGroupParticipants)
        .values({
          sessionId,
          userId,
          masterId: ordered[i],
          position: i,
          createdAt: now,
        })
        .run();
    }
    for (const removedId of removed) {
      // 移除者：该会话变量（该 speaker 的 scope）与私有记忆一并清理。
      clearSessionVariables(db, userId, sessionId, removedId);
      deleteMemoriesForSessionMaster(db, userId, sessionId, removedId);
    }
    if (removed.length > 0) {
      clearRemovedWorldbookStates(db, userId, sessionId, removed, ordered);
    }
    db.update(chatSessions)
      .set({ updatedAt: now })
      .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
      .run();
  });

  return { ok: true, participants: listGroupParticipants(db, userId, sessionId) };
}

/** 兼容别名：语义同上（旧命名习惯）。 */
export const updateGroupSessionParticipants = updateGroupParticipants;
