/**
 * P2-2 卡脚本清单与显式权限服务。
 * 可见范围与现有角色卡接口一致：本人自有卡（owner_id = userId）或官方卡（owner_id IS NULL）；
 * 他人自定义卡一律按不存在处理。脚本默认关闭，只有 DB 中 enabled=1 才视为允许执行。
 * 本文件不执行任何脚本。
 */
import { and, eq, isNull, or } from "drizzle-orm";
import type { Db } from "../db";
import { masters, tavernScriptPermissions } from "../db/schema";
import { extractCardScripts, type CardScript } from "../../lib/tavern/cardScripts";

export interface MasterScript extends CardScript {
  enabled: boolean;
}

export type ScriptServiceErrorCode = "not_found" | "invalid" | "error";

export type MasterScriptsResult =
  | { ok: true; masterId: string; masterName: string; scripts: MasterScript[] }
  | { ok: false; code: ScriptServiceErrorCode; error: string };

function notFound(): { ok: false; code: "not_found"; error: string } {
  return { ok: false, code: "not_found", error: "角色卡不存在或不属于当前用户" };
}

/**
 * 读一张卡的受支持脚本（含完整 content，仅返回给已通过归属校验的调用方）与当前用户的权限开关。
 * card_raw_json 为空 / 非法 JSON / 省略占位 → 脚本列表为空；永不抛。
 */
export function listMasterScripts(
  db: Db,
  userId: string,
  masterId: string,
): MasterScriptsResult {
  try {
    if (typeof masterId !== "string" || masterId.trim().length === 0) return notFound();
    const master = db
      .select({
        id: masters.id,
        name: masters.name,
        cardRawJson: masters.cardRawJson,
      })
      .from(masters)
      .where(
        and(
          eq(masters.id, masterId),
          or(eq(masters.ownerId, userId), isNull(masters.ownerId)),
        ),
      )
      .get();
    if (!master) return notFound();

    let raw: unknown = undefined;
    if (typeof master.cardRawJson === "string" && master.cardRawJson.length > 0) {
      try {
        raw = JSON.parse(master.cardRawJson);
      } catch {
        raw = undefined;
      }
    }
    const scripts = extractCardScripts(raw);

    const rows = db
      .select({
        scriptId: tavernScriptPermissions.scriptId,
        enabled: tavernScriptPermissions.enabled,
      })
      .from(tavernScriptPermissions)
      .where(
        and(
          eq(tavernScriptPermissions.userId, userId),
          eq(tavernScriptPermissions.masterId, masterId),
        ),
      )
      .all();
    const enabledById = new Map<string, boolean>();
    for (const row of rows) enabledById.set(row.scriptId, row.enabled === 1);

    return {
      ok: true,
      masterId: master.id,
      masterName: master.name,
      scripts: scripts.map((script) => ({
        ...script,
        enabled: enabledById.get(script.id) === true,
      })),
    };
  } catch {
    return { ok: false, code: "error", error: "读取角色卡脚本失败" };
  }
}

/**
 * 设置某张卡某个脚本的显式开关（upsert）。scriptId 必须仍存在于当前卡提取结果中，
 * 否则拒绝（避免给已变更/不存在的脚本留下陈旧授权）。
 */
export function setMasterScriptEnabled(
  db: Db,
  userId: string,
  masterId: string,
  scriptId: string,
  enabled: boolean,
): MasterScriptsResult {
  try {
    if (typeof scriptId !== "string" || scriptId.length === 0) {
      return { ok: false, code: "invalid", error: "缺少脚本 id" };
    }
    if (typeof enabled !== "boolean") {
      return { ok: false, code: "invalid", error: "enabled 必须是布尔值" };
    }
    const before = listMasterScripts(db, userId, masterId);
    if (!before.ok) return before;
    if (!before.scripts.some((script) => script.id === scriptId)) {
      return { ok: false, code: "invalid", error: "脚本不存在或不受支持" };
    }
    const now = Date.now();
    db.insert(tavernScriptPermissions)
      .values({
        userId,
        masterId,
        scriptId,
        enabled: enabled ? 1 : 0,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          tavernScriptPermissions.userId,
          tavernScriptPermissions.masterId,
          tavernScriptPermissions.scriptId,
        ],
        set: { enabled: enabled ? 1 : 0, updatedAt: now },
      })
      .run();
    return listMasterScripts(db, userId, masterId);
  } catch {
    return { ok: false, code: "error", error: "保存脚本权限失败" };
  }
}

/** 某用户在某张卡上是否显式开启了某个脚本；无权限行 / 异常一律 false。 */
export function isScriptEnabled(
  db: Db,
  userId: string,
  masterId: string,
  scriptId: string,
): boolean {
  try {
    const row = db
      .select({ enabled: tavernScriptPermissions.enabled })
      .from(tavernScriptPermissions)
      .where(
        and(
          eq(tavernScriptPermissions.userId, userId),
          eq(tavernScriptPermissions.masterId, masterId),
          eq(tavernScriptPermissions.scriptId, scriptId),
        ),
      )
      .get();
    return row?.enabled === 1;
  } catch {
    return false;
  }
}
