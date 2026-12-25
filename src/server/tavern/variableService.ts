/**
 * P2-1 显式会话变量的 DB 服务：会话隔离、legacy 迁移、revision 乐观并发、
 * 用户 patch 与模型状态栏快照同步。
 *
 * 依赖方向：lib/tavern/variables.ts（纯逻辑）← 本文件 ← chatTurn / route / chatSessions。
 * 本文件不 import chatSessions 的函数，避免循环依赖。
 */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  chatLog,
  chatSessions,
  chatSessionVariables,
  masters,
} from "../db/schema";
import { tx } from "../db/tx";
import { parseCard } from "../cards";
import type { PersonaJson } from "../llm/prompts";
import {
  isStatusFallbackValue,
  type StatusPlaceholderKey,
  type StatusSnapshot,
} from "../../lib/tavern/status";
import {
  BUILTIN_VARIABLE_FIELDS,
  discoverVariableFields,
  isBuiltinVariableKey,
  validateVariablePatches,
  type NormalizedVariablePatch,
  type VariableFieldDef,
} from "../../lib/tavern/variables";
import {
  initialStatusSnapshot,
  loadLatestStatusSnapshot,
} from "./statusService";
import { MAX_RESULT_PATCHES } from "../../lib/tavern/scriptSandbox";

export interface SessionVariableState {
  sessionId: string;
  revision: number;
  fields: VariableFieldDef[];
  values: Record<string, string>;
  /** 值的来源：snapshot | model | user；没有持久化行为 "default" */
  sources: Record<string, string>;
  /** P2-5 群聊发言者 scope；单聊恒为 "" */
  scopeMasterId?: string;
}

export interface GetSessionVariableOptions {
  persona?: PersonaJson;
  masterId?: string | null;
  /** P2-5 群聊：按发言者 masterId 隔离作用域；默认 ""（单聊） */
  scopeMasterId?: string | null;
}

export interface UserVariablePatchInput {
  expectedRevision: number;
  patches?: unknown;
  action?: "resetAll";
  /** P2-5 群聊发言者 scope；缺省 ""（单聊） */
  scopeMasterId?: string | null;
}

export type ApplyUserVariablePatchResult =
  | { ok: true; state: SessionVariableState }
  | {
      ok: false;
      code: "conflict";
      error: string;
      revision: number;
      state: SessionVariableState;
    }
  | { ok: false; code: "invalid" | "not_found" | "error"; error: string };

const CONFLICT_ERROR = "变量已被更新，请刷新后重试";
const PLACEHOLDER_ONLY_RE = /^\s*\{\{[^{}]*\}\}\s*$/;

type VariableRow = typeof chatSessionVariables.$inferSelect;
type ChatSessionRow = typeof chatSessions.$inferSelect;

/** 非空、非 fallback、非纯 {@code {{...}}} 占位 —— 只有真实状态才值得持久化。 */
function isRealSnapshotValue(key: string, value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.trim().length === 0) return false;
  if (PLACEHOLDER_ONLY_RE.test(value)) return false;
  if (isStatusFallbackValue(key as StatusPlaceholderKey, value)) return false;
  return true;
}

function normalizeScope(scopeMasterId?: string | null): string {
  return typeof scopeMasterId === "string" ? scopeMasterId : "";
}

function loadVariableRows(
  db: Db,
  userId: string,
  sessionId: string,
  scopeMasterId = "",
): VariableRow[] {
  return db
    .select()
    .from(chatSessionVariables)
    .where(
      and(
        eq(chatSessionVariables.userId, userId),
        eq(chatSessionVariables.sessionId, sessionId),
        eq(chatSessionVariables.scopeMasterId, scopeMasterId),
      ),
    )
    .all();
}

function findOwnedSession(
  db: Db,
  userId: string,
  sessionId: string,
): ChatSessionRow | undefined {
  return db
    .select()
    .from(chatSessions)
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .get();
}

/** opts.persona 优先；否则取 opts.masterId / session.masterId 的 masters.personaJson。 */
function cardForSession(
  db: Db,
  session: ChatSessionRow,
  opts: GetSessionVariableOptions = {},
): PersonaJson {
  if (opts.persona) return opts.persona;
  const masterId = opts.masterId ?? session.masterId;
  if (!masterId) return {};
  try {
    const row = db
      .select({ personaJson: masters.personaJson })
      .from(masters)
      .where(eq(masters.id, masterId))
      .get();
    return row ? parseCard(row.personaJson) : {};
  } catch {
    return {};
  }
}

/** fields = discover(card) + 已存未知 rows 的 key（合成 card text 字段防丢）。 */
function fieldsForRows(card: PersonaJson, rows: VariableRow[]): VariableFieldDef[] {
  const fields = discoverVariableFields(card);
  const known = new Set(fields.map((f) => f.key));
  const extras: VariableFieldDef[] = [];
  for (const row of rows) {
    const key = row.fieldKey;
    if (typeof key !== "string" || key.length === 0) continue;
    if (known.has(key)) continue;
    known.add(key);
    extras.push({ key, label: key, kind: "text", fallback: "", source: "card" });
  }
  extras.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return [...fields, ...extras];
}

function buildValuesAndSources(
  fields: VariableFieldDef[],
  rows: VariableRow[],
): { values: Record<string, string>; sources: Record<string, string> } {
  const byKey = new Map(rows.map((r) => [r.fieldKey, r]));
  const values: Record<string, string> = {};
  const sources: Record<string, string> = {};
  for (const field of fields) {
    const row = byKey.get(field.key);
    const hasValue = row && typeof row.value === "string" && row.value.trim().length > 0;
    if (hasValue) values[field.key] = row!.value;
    else values[field.key] = typeof field.fallback === "string" ? field.fallback : "";
    sources[field.key] = row ? row.source : "default";
  }
  return { values, sources };
}

function stateFromParts(
  sessionId: string,
  revision: number,
  fields: VariableFieldDef[],
  rows: VariableRow[],
  scopeMasterId = "",
): SessionVariableState {
  const { values, sources } = buildValuesAndSources(fields, rows);
  return { sessionId, revision, fields, values, sources, scopeMasterId };
}

/** 不做 legacy 迁移的只读读取（写完 patch 后返回 state 用，避免 reset 后立刻被迁移回填）。 */
function readStateWithoutMigration(
  db: Db,
  userId: string,
  sessionId: string,
  opts: { masterId?: string | null; scopeMasterId?: string | null } = {},
): SessionVariableState | null {
  const session = findOwnedSession(db, userId, sessionId);
  if (!session) return null;
  const scope = normalizeScope(opts.scopeMasterId);
  const card = cardForSession(db, session, {
    ...(opts.masterId !== undefined ? { masterId: opts.masterId } : {}),
    scopeMasterId: scope,
  });
  const rows = loadVariableRows(db, userId, sessionId, scope);
  return stateFromParts(
    sessionId,
    Number(session.varsRevision ?? 0),
    fieldsForRows(card, rows),
    rows,
    scope,
  );
}

/**
 * 取会话变量状态（必要时从 legacy 状态栏快照幂等迁移）。
 * - 只迁移六个 builtin：有 chat_log 消息 → loadLatestStatusSnapshot；
 *   完全没有消息 → initialStatusSnapshot(card, 0)（只对 index0 种子，alternate 不套用）。
 * - 只写入非空 / 非 fallback / 非纯占位的值，source="snapshot"。
 * - 已存在任意 builtin row 则不迁移；重复调用不重复写，revision 不变。
 */
export function getOrMigrateSessionVariables(
  db: Db,
  userId: string,
  sessionId: string,
  opts: GetSessionVariableOptions = {},
): SessionVariableState {
  const session = findOwnedSession(db, userId, sessionId);
  if (!session) throw new Error("会话不存在或不属于当前用户");
  const scope = normalizeScope(opts.scopeMasterId);
  const card = cardForSession(db, session, opts);
  let rows = loadVariableRows(db, userId, sessionId, scope);

  const hasAnyBuiltinRow = rows.some((r) => isBuiltinVariableKey(r.fieldKey));
  if (!hasAnyBuiltinRow) {
    // P2-5 群聊：该 scope 的发言者还没有任何消息 → 用自己的 mes_example
    // 初始状态播种（各自卡独立）。单聊 scope="" 不加该条件，保持旧行为。
    const anyMessageConds = [
      eq(chatLog.userId, userId),
      eq(chatLog.sessionId, sessionId),
    ];
    if (scope) anyMessageConds.push(eq(chatLog.masterId, scope));
    const anyMessage = db
      .select({ id: chatLog.id })
      .from(chatLog)
      .where(and(...anyMessageConds))
      .limit(1)
      .get();
    let snapshot: StatusSnapshot;
    if (anyMessage) {
      snapshot = scope
        ? loadLatestStatusSnapshot(db, userId, sessionId, { masterId: scope })
        : loadLatestStatusSnapshot(db, userId, sessionId);
    } else {
      snapshot = initialStatusSnapshot(card, 0);
    }
    const snap = snapshot as Record<string, unknown>;
    const now = Date.now();
    const toInsert = BUILTIN_VARIABLE_FIELDS.filter((def) =>
      isRealSnapshotValue(def.key, snap[def.key]),
    ).map((def) => ({
      sessionId,
      userId,
      scopeMasterId: scope,
      fieldKey: def.key,
      value: snap[def.key] as string,
      source: "snapshot",
      updatedAt: now,
    }));
    if (toInsert.length > 0) {
      tx(db, () => {
        for (const row of toInsert) {
          db.insert(chatSessionVariables).values(row).onConflictDoNothing().run();
        }
      });
      rows = loadVariableRows(db, userId, sessionId, scope);
    }
  }

  const fields = fieldsForRows(card, rows);
  return stateFromParts(
    sessionId,
    Number(session.varsRevision ?? 0),
    fields,
    rows,
    scope,
  );
}

/**
 * 模型回复里的状态栏快照 → builtin rows。
 * - 只处理六个 builtin；非空 / 非 fallback / 非纯占位；
 * - source="user" 的现有行跳过（用户手动值优先）；
 * - 有变化才 vars_revision += 1 并返回 true；不碰 custom、不删旧值；异常返回 false。
 */
export function syncVariablesFromSnapshot(
  db: Db,
  userId: string,
  sessionId: string,
  snapshot: StatusSnapshot | null | undefined,
  opts: { scopeMasterId?: string | null } = {},
): boolean {
  try {
    if (!snapshot || typeof snapshot !== "object") return false;
    const session = findOwnedSession(db, userId, sessionId);
    if (!session) return false;
    const scope = normalizeScope(opts.scopeMasterId);
    let changed = false;
    const now = Date.now();
    tx(db, () => {
      const rows = loadVariableRows(db, userId, sessionId, scope);
      const byKey = new Map(rows.map((r) => [r.fieldKey, r]));
      const snap = snapshot as Record<string, unknown>;
      for (const def of BUILTIN_VARIABLE_FIELDS) {
        const value = snap[def.key];
        if (!isRealSnapshotValue(def.key, value)) continue;
        const existing = byKey.get(def.key);
        if (existing && existing.source === "user") continue;
        if (existing && existing.value === value) continue;
        db.insert(chatSessionVariables)
          .values({
            sessionId,
            userId,
            scopeMasterId: scope,
            fieldKey: def.key,
            value,
            source: "model",
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              chatSessionVariables.sessionId,
              chatSessionVariables.scopeMasterId,
              chatSessionVariables.fieldKey,
            ],
            set: { value, source: "model", updatedAt: now },
          })
          .run();
        changed = true;
      }
      if (changed) {
        db.update(chatSessions)
          .set({ varsRevision: sql`${chatSessions.varsRevision} + 1` })
          .where(
            and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)),
          )
          .run();
      }
    });
    return changed;
  } catch {
    return false;
  }
}

/**
 * 用户变量 patch：revision 乐观并发 + 全有或全无。
 * 校验（类型 / fields / 长度 / 重复）与 revision 冲突判断都在事务外完成；
 * 事务内用 vars_revision CAS 再确认一次。空 patches 是 no-op（不改 revision）。
 */
export function applyUserVariablePatch(
  db: Db,
  userId: string,
  sessionId: string,
  input: UserVariablePatchInput,
): ApplyUserVariablePatchResult {
  try {
    const expectedRevision = input?.expectedRevision;
    if (
      typeof expectedRevision !== "number" ||
      !Number.isInteger(expectedRevision) ||
      expectedRevision < 0
    ) {
      return { ok: false, code: "invalid", error: "expectedRevision 必须是非负整数" };
    }
    const action = input?.action;
    if (action !== undefined && action !== "resetAll") {
      return { ok: false, code: "invalid", error: `未知的 action：${String(action)}` };
    }
    if (action === "resetAll" && input?.patches !== undefined) {
      return { ok: false, code: "invalid", error: "resetAll 不能同时提交 patches" };
    }
    // P2-5 群聊发言者 scope：所有读写都限定在该 scope；缺省 "" = 旧单聊。
    const scope = normalizeScope(input?.scopeMasterId);
    const scopeOpts = scope ? { scopeMasterId: scope, masterId: scope } : { scopeMasterId: scope };

    // 先读只读状态（不做 legacy 迁移）做 revision / patch 校验：失败路径必须零写入。
    const readOnly = readStateWithoutMigration(db, userId, sessionId, scopeOpts);
    if (!readOnly) {
      return { ok: false, code: "not_found", error: "会话不存在或不属于当前用户" };
    }
    if (readOnly.revision !== expectedRevision) {
      return {
        ok: false,
        code: "conflict",
        error: CONFLICT_ERROR,
        revision: readOnly.revision,
        state: readOnly,
      };
    }

    let validated: NormalizedVariablePatch[] | null = null;
    if (action !== "resetAll") {
      const check = validateVariablePatches(input?.patches ?? [], readOnly.fields);
      if (!check.ok) return { ok: false, code: "invalid", error: check.error };
      if (check.patches.length === 0) return { ok: true, state: readOnly };
      validated = check.patches;
    }

    // 校验全部通过后才做 legacy 迁移（幂等，不改 revision），再进入写事务。
    const state = getOrMigrateSessionVariables(db, userId, sessionId, scopeOpts);
    if (state.revision !== expectedRevision) {
      return {
        ok: false,
        code: "conflict",
        error: CONFLICT_ERROR,
        revision: state.revision,
        state,
      };
    }

    let raced = false;
    tx(db, () => {
      // CAS：只有 revision 仍是 expectedRevision 时才推进。
      const bump = db
        .update(chatSessions)
        .set({ varsRevision: sql`${chatSessions.varsRevision} + 1` })
        .where(
          and(
            eq(chatSessions.id, sessionId),
            eq(chatSessions.userId, userId),
            eq(chatSessions.varsRevision, expectedRevision),
          ),
        )
        .run();
      if (bump.changes !== 1) {
        raced = true;
        return;
      }
      const now = Date.now();
      if (action === "resetAll") {
        db.delete(chatSessionVariables)
          .where(
            and(
              eq(chatSessionVariables.userId, userId),
              eq(chatSessionVariables.sessionId, sessionId),
              eq(chatSessionVariables.scopeMasterId, scope),
            ),
          )
          .run();
        return;
      }
      for (const patch of validated ?? []) {
        if (patch.value === null) {
          db.delete(chatSessionVariables)
            .where(
              and(
                eq(chatSessionVariables.userId, userId),
                eq(chatSessionVariables.sessionId, sessionId),
                eq(chatSessionVariables.scopeMasterId, scope),
                eq(chatSessionVariables.fieldKey, patch.key),
              ),
            )
            .run();
          continue;
        }
        db.insert(chatSessionVariables)
          .values({
            sessionId,
            userId,
            scopeMasterId: scope,
            fieldKey: patch.key,
            value: patch.value,
            source: "user",
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              chatSessionVariables.sessionId,
              chatSessionVariables.scopeMasterId,
              chatSessionVariables.fieldKey,
            ],
            set: { value: patch.value, source: "user", updatedAt: now },
          })
          .run();
      }
    });

    if (raced) {
      const fresh = readStateWithoutMigration(db, userId, sessionId, scopeOpts);
      if (!fresh) return { ok: false, code: "not_found", error: "会话不存在" };
      return {
        ok: false,
        code: "conflict",
        error: CONFLICT_ERROR,
        revision: fresh.revision,
        state: fresh,
      };
    }

    const next = readStateWithoutMigration(db, userId, sessionId, scopeOpts);
    if (!next) return { ok: false, code: "not_found", error: "会话不存在" };
    return { ok: true, state: next };
  } catch (e) {
    return {
      ok: false,
      code: "error",
      error: e instanceof Error ? e.message : "变量更新失败",
    };
  }
}

/**
 * P2-2 脚本变量 patch（仅由 /api/chat/sandbox 在权限与归属校验通过后调用）：
 * - 整笔校验：validateVariablePatches（未知 key / 保留字 / 重复 / 非法类型 / 超限一律整笔拒绝，
 *   无任何写入）；expectedRevision 必须等于当前 varsRevision；
 * - 事务内 CAS（varsRevision 精确匹配才推进）并逐条写入：value 写入 source="script" 并 +1 revision；
 *   reset:true 可删除已有非用户行（同样推进 revision）；
 * - source="user" 的现有行受保护：既不能覆盖也不能被脚本 reset；跳过并在 skipped 中返回 key；
 * - 只有真正发生写入（ops 非空）才把 revision +1；空 patches / 全 skipped / 全为相同脚本值 no-op 时不 +1；
 * - 全部改动在一个事务里，失败整体回滚。不在此处做 legacy 迁移（避免在失败路径产生副作用）。
 */
export interface ScriptVariablePatchInput {
  expectedRevision: number;
  patches?: unknown;
  /** P2-5 群聊发言者 scope；缺省 ""（单聊）。也支持第 5 参 opts.scopeMasterId。 */
  scopeMasterId?: string | null;
}

export interface ScriptVariablePatchOptions {
  scopeMasterId?: string | null;
}

export type ApplyScriptVariablePatchResult =
  | { ok: true; state: SessionVariableState; skipped: string[] }
  | {
      ok: false;
      code: "conflict";
      error: string;
      revision: number;
      state: SessionVariableState;
    }
  | { ok: false; code: "validation" | "not_found" | "error"; error: string };

export function applyScriptVariablePatch(
  db: Db,
  userId: string,
  sessionId: string,
  input: ScriptVariablePatchInput,
  opts: ScriptVariablePatchOptions = {},
): ApplyScriptVariablePatchResult {
  try {
    const expectedRevision = input?.expectedRevision;
    if (
      typeof expectedRevision !== "number" ||
      !Number.isInteger(expectedRevision) ||
      expectedRevision < 0
    ) {
      return { ok: false, code: "validation", error: "expectedRevision 必须是非负整数" };
    }
    const scope = normalizeScope(opts?.scopeMasterId ?? input?.scopeMasterId);
    const scopeOpts = scope ? { scopeMasterId: scope, masterId: scope } : { scopeMasterId: scope };

    // 只读读取（不迁移、不写入）做会话归属 / revision / 整笔校验。
    const readOnly = readStateWithoutMigration(db, userId, sessionId, scopeOpts);
    if (!readOnly) {
      return { ok: false, code: "not_found", error: "会话不存在或不属于当前用户" };
    }
    if (readOnly.revision !== expectedRevision) {
      return {
        ok: false,
        code: "conflict",
        error: CONFLICT_ERROR,
        revision: readOnly.revision,
        state: readOnly,
      };
    }
    const check = validateVariablePatches(input?.patches, readOnly.fields);
    if (!check.ok) return { ok: false, code: "validation", error: check.error };
    // 权威数量上限：即使绕过浏览器协议直接调 API，也不能超过脚本单次 16 条 patch。
    if (check.patches.length > MAX_RESULT_PATCHES) {
      return {
        ok: false,
        code: "validation",
        error: "一次最多提交 " + MAX_RESULT_PATCHES + " 条脚本变量修改",
      };
    }
    if (check.patches.length === 0) {
      return { ok: true, state: readOnly, skipped: [] };
    }

    let conflict = false;
    let missing = false;
    let skipped: string[] = [];

    tx(db, () => {
      const current = db
        .select({ varsRevision: chatSessions.varsRevision })
        .from(chatSessions)
        .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
        .get();
      if (!current) {
        missing = true;
        return;
      }
      if (Number(current.varsRevision ?? 0) !== expectedRevision) {
        conflict = true;
        return;
      }

      const rows = loadVariableRows(db, userId, sessionId, scope);
      const existingByKey = new Map(rows.map((r) => [r.fieldKey, r]));
      const ops: NormalizedVariablePatch[] = [];
      const localSkipped: string[] = [];
      for (const patch of check.patches) {
        const existing = existingByKey.get(patch.key);
        // 保护用户手动值：source=user 的行脚本既不能覆盖也不能删除。
        if (existing && existing.source === "user") {
          localSkipped.push(patch.key);
          continue;
        }
        if (patch.value === null) {
          // reset：已有非用户行才删除；本来就没有行是 no-op。
          if (!existing) continue;
          ops.push(patch);
          continue;
        }
        // 已经是相同脚本值：无意义写入，不推进 revision。
        if (existing && existing.source === "script" && existing.value === patch.value) continue;
        ops.push(patch);
      }
      skipped = localSkipped;
      if (ops.length === 0) return;

      const bump = db
        .update(chatSessions)
        .set({ varsRevision: expectedRevision + 1 })
        .where(
          and(
            eq(chatSessions.id, sessionId),
            eq(chatSessions.userId, userId),
            eq(chatSessions.varsRevision, expectedRevision),
          ),
        )
        .run();
      if (bump.changes !== 1) {
        conflict = true;
        return;
      }

      const now = Date.now();
      for (const op of ops) {
        if (op.value === null) {
          db.delete(chatSessionVariables)
            .where(
              and(
                eq(chatSessionVariables.userId, userId),
                eq(chatSessionVariables.sessionId, sessionId),
                eq(chatSessionVariables.scopeMasterId, scope),
                eq(chatSessionVariables.fieldKey, op.key),
              ),
            )
            .run();
          continue;
        }
        db.insert(chatSessionVariables)
          .values({
            sessionId,
            userId,
            scopeMasterId: scope,
            fieldKey: op.key,
            value: op.value,
            source: "script",
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              chatSessionVariables.sessionId,
              chatSessionVariables.scopeMasterId,
              chatSessionVariables.fieldKey,
            ],
            set: { value: op.value, source: "script", updatedAt: now },
          })
          .run();
      }
    });

    if (missing) {
      return { ok: false, code: "not_found", error: "会话不存在或不属于当前用户" };
    }
    if (conflict) {
      const fresh = readStateWithoutMigration(db, userId, sessionId, scopeOpts);
      if (!fresh) {
        return { ok: false, code: "not_found", error: "会话不存在或不属于当前用户" };
      }
      return {
        ok: false,
        code: "conflict",
        error: CONFLICT_ERROR,
        revision: fresh.revision,
        state: fresh,
      };
    }
    const next = readStateWithoutMigration(db, userId, sessionId, scopeOpts);
    if (!next) {
      return { ok: false, code: "not_found", error: "会话不存在或不属于当前用户" };
    }
    return { ok: true, state: next, skipped };
  } catch (e) {
    return {
      ok: false,
      code: "error",
      error: e instanceof Error ? e.message : "脚本变量更新失败",
    };
  }
}

/**
 * 清理会话变量（删除会话 / 换开场白 / 空会话重落开场白）；返回删除的行数。
 * P2-5：给了 scopeMasterId（含 ""）→ 只删该发言者 scope；
 * 省略 / undefined / null → 删该会话所有 scope（旧单人删除语义不变）。
 */
export function clearSessionVariables(
  db: Db,
  userId: string,
  sessionId: string,
  scopeMasterId?: string | null,
): number {
  try {
    const hasScope = scopeMasterId !== undefined && scopeMasterId !== null;
    let deleted = 0;
    tx(db, () => {
      deleted = db
        .delete(chatSessionVariables)
        .where(
          and(
            eq(chatSessionVariables.userId, userId),
            eq(chatSessionVariables.sessionId, sessionId),
            ...(hasScope
              ? [eq(chatSessionVariables.scopeMasterId, scopeMasterId as string)]
              : []),
          ),
        )
        .run().changes;
      // 整会话清空（旧语义）才把 revision 归零；只清一个发言者 scope 时
      // 其它 scope 仍在，保留全局 revision 不动（不破坏其它发言者的乐观并发）。
      if (!hasScope) {
        db.update(chatSessions)
          .set({ varsRevision: 0 })
          .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
          .run();
      }
    });
    return deleted;
  } catch {
    return 0;
  }
}
