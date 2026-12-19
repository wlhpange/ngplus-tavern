import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { createTestDb } from "../llm/helpers";
import type { Db } from "../../src/server/db";
import { chatLog, masterDarkImages, masters } from "../../src/server/db/schema";
import { createSession, deleteSession } from "../../src/server/chatSessions";
import { archiveMaster, createCustomMaster } from "../../src/server/masters";
import {
  deleteAllDarkSceneImagesForMaster,
  deleteDarkSceneImages,
  listDarkSceneImages,
  prepareDarkSceneSource,
} from "../../src/server/image/darkScenes";

let tmp: string;
let previousDbPath: string | undefined;
let db: Db;
let userId: string;
let masterId: string;
let sessionId: string;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ngplus-dark-delete-"));
  previousDbPath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(tmp, "test.db");
  fs.mkdirSync(path.join(tmp, "dark-scenes"), { recursive: true });
});

afterAll(() => {
  if (previousDbPath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = previousDbPath;
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  ({ db, userId } = createTestDb());
  masterId = "master_dark_test";
  sessionId = createSession(db, userId, masterId, "暗面删除测试");
});

function putFile(name: string): string {
  fs.writeFileSync(path.join(tmp, "dark-scenes", name), "fake-image");
  return name;
}

function addDark(id: string, opts: { masterId?: string; userId?: string; filename?: string; createdAt?: number } = {}) {
  const filename = opts.filename ?? (id + ".webp");
  putFile(filename);
  db.insert(masterDarkImages).values({
    id,
    userId: opts.userId ?? userId,
    masterId: opts.masterId ?? masterId,
    sessionId,
    sourceMessageId: "m1",
    filename,
    prompt: "第 " + id + " 张暗面时刻",
    createdAt: opts.createdAt ?? 100,
  }).run();
  return filename;
}

function exists(filename: string): boolean {
  return fs.existsSync(path.join(tmp, "dark-scenes", filename));
}

describe("暗面时刻图库 · 指定 id 删除", () => {
  it("只删当前用户、当前会长的指定图；其它图/其它会长/其它用户不受影响；文件一起删", () => {
    addDark("d1");
    addDark("d2");
    addDark("d3");
    addDark("other-master", { masterId: "master_other" });
    addDark("other-user", { userId: "user_other" });

    const out = deleteDarkSceneImages(db, userId, masterId, ["d1", "d3", "no-such-id", "other-master", "other-user"]);
    expect(out.deletedIds.sort()).toEqual(["d1", "d3"]);
    expect(out.deletedFiles).toBe(2);
    expect(exists("d1.webp")).toBe(false);
    expect(exists("d3.webp")).toBe(false);
    expect(exists("d2.webp")).toBe(true);
    expect(exists("other-master.webp")).toBe(true);
    expect(exists("other-user.webp")).toBe(true);
    expect(listDarkSceneImages(db, userId, masterId).map((r) => r.id)).toEqual(["d2"]);
    expect(listDarkSceneImages(db, "user_other", masterId).map((r) => r.id)).toEqual(["other-user"]);
    expect(listDarkSceneImages(db, userId, "master_other").map((r) => r.id)).toEqual(["other-master"]);
  });

  it("空数组 / 不存在的 id 幂等返回空", () => {
    addDark("keep");
    expect(deleteDarkSceneImages(db, userId, masterId, [])).toEqual({ deletedIds: [], deletedFiles: 0 });
    expect(deleteDarkSceneImages(db, userId, masterId, ["nope"])).toEqual({ deletedIds: [], deletedFiles: 0 });
    expect(exists("keep.webp")).toBe(true);
  });

  it("deleteAllDarkSceneImagesForMaster 只清该会长并返回数量", () => {
    addDark("a1");
    addDark("a2");
    addDark("b1", { masterId: "master_other" });
    expect(deleteAllDarkSceneImagesForMaster(db, userId, masterId)).toBe(2);
    expect(listDarkSceneImages(db, userId, masterId)).toHaveLength(0);
    expect(exists("a1.webp")).toBe(false);
    expect(exists("a2.webp")).toBe(false);
    expect(listDarkSceneImages(db, userId, "master_other")).toHaveLength(1);
    expect(exists("b1.webp")).toBe(true);
  });
});

describe("暗面时刻图库 · 与会话/会长的关系", () => {
  it("删除会话不会删暗面时刻（仍按会长保留）", () => {
    addDark("survive", { createdAt: 500 });
    db.insert(chatLog).values({ id: "m1", userId, role: "master", content: "她在窗边回头。", masterId, mode: "chat", sessionId, createdAt: 1000 }).run();

    expect(deleteSession(db, userId, sessionId)).toBe(true);
    // 会话和消息没了，暗面时刻记录与文件都在
    expect(listDarkSceneImages(db, userId, masterId).map((r) => r.id)).toEqual(["survive"]);
    expect(exists("survive.webp")).toBe(true);
  });

  it("archiveMaster 默认保留暗面图并返回 kept 数量（不删文件）", () => {
    const created = createCustomMaster(db, userId, { name: "老周", brief: "一段足够长的描述文本超过五字", persona: {} });
    addDark("keep1", { masterId: created.id });
    addDark("keep2", { masterId: created.id });
    const out = archiveMaster(db, userId, created.id);
    expect(out).toEqual({ ok: true, darkImagesDeleted: 0, darkImagesKept: 2 });
    expect(listDarkSceneImages(db, userId, created.id).map((r) => r.id).sort()).toEqual(["keep1", "keep2"]);
    expect(exists("keep1.webp")).toBe(true);
    expect(exists("keep2.webp")).toBe(true);
    // 归档后不能再以它生成新的暗面时刻
    expect(() => prepareDarkSceneSource(db, userId, created.id)).toThrow(/找不到这位会长/);
  });

  it("archiveMaster 传入 deleteDarkImages:true 会删记录和文件，并返回 deleted 数量", () => {
    const created = createCustomMaster(db, userId, { name: "老周", brief: "一段足够长的描述文本超过五字", persona: {} });
    addDark("gone1", { masterId: created.id });
    addDark("gone2", { masterId: created.id });
    addDark("stay", { masterId: "master_other" });
    const out = archiveMaster(db, userId, created.id, Date.now(), { deleteDarkImages: true });
    expect(out).toEqual({ ok: true, darkImagesDeleted: 2, darkImagesKept: 0 });
    expect(listDarkSceneImages(db, userId, created.id)).toHaveLength(0);
    expect(exists("gone1.webp")).toBe(false);
    expect(exists("gone2.webp")).toBe(false);
    expect(exists("stay.webp")).toBe(true);
    const row = db.select().from(masters).where(eq(masters.id, created.id)).get();
    expect(row?.archivedAt).not.toBeNull();
  });
});
