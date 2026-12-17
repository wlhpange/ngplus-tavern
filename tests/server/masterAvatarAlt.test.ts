import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { createTestDb } from "../llm/helpers";
import {
  archiveMaster,
  createCustomMaster,
  listSelectableMasters,
  setMasterAvatar,
  setMasterAvatarAlt,
} from "../../src/server/masters";
import { masters } from "../../src/server/db/schema";
import { DDL } from "../../src/server/db/ddl";
import { applyMigrations } from "../../src/server/db/migrations";
import { VILA_MASTER_ID } from "../../src/server/db/seed";

// 路由测试用：把 bootstrap 指向每个用例独立的内存库（避免触碰真实 data/）。
const mockCtx = vi.hoisted(() => ({
  current: null as { db: unknown; userId: string } | null,
}));
vi.mock("@/server/bootstrap", () => ({
  bootstrap: () => mockCtx.current,
}));
import { POST as postAvatar } from "../../src/app/api/masters/avatar/route";
import { GET as getMasters } from "../../src/app/api/masters/route";

let tmp: string;
let previousDbPath: string | undefined;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ngplus-avatar-alt-"));
  previousDbPath = process.env.DATABASE_PATH;
  // dataDir() = dirname(DATABASE_PATH)，测试资产写进临时目录
  process.env.DATABASE_PATH = path.join(tmp, "test.db");
  fs.mkdirSync(path.join(tmp, "avatars"), { recursive: true });
});

afterAll(() => {
  if (previousDbPath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = previousDbPath;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** 在临时 avatars/ 目录里放一个占位文件（路由只校验存在性） */
function touchAvatar(name: string): string {
  fs.writeFileSync(path.join(tmp, "avatars", name), "fake-image");
  return name;
}

function avatarRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/masters/avatar", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function masterRow(db: ReturnType<typeof createTestDb>["db"], id: string) {
  return db.select().from(masters).all().find((m) => m.id === id)!;
}

function tableColumns(db: unknown, table: string): string[] {
  const client = (db as { $client: Database.Database }).$client;
  return (
    client.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  ).map((c) => c.name);
}

describe("avatar_alt 建表与迁移", () => {
  it("新库：DDL 建出 avatar_alt，默认 NULL，列表返回 avatarAlt=null", () => {
    const { db, userId } = createTestDb();
    expect(tableColumns(db, "masters")).toContain("avatar_alt");
    const rows = db.select().from(masters).all();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((m) => m.avatarAlt === null)).toBe(true);
    const cards = listSelectableMasters(db, userId);
    expect(cards.every((m) => m.avatarAlt === null)).toBe(true);
  });

  it("旧库（无 avatar_alt）迁移补列且幂等，老数据默认 NULL", () => {
    const oldDdl = DDL.replace(
      "  -- 暗面立绘（R18 备选肖像，头像文件名）；NULL = 未设置\n  avatar_alt TEXT,\n",
      "",
    );
    expect(oldDdl).not.toContain("avatar_alt");

    const sqlite = new Database(":memory:");
    try {
      sqlite.exec(oldDdl);
      const before = sqlite
        .prepare("PRAGMA table_info(masters)")
        .all() as { name: string }[];
      expect(before.some((c) => c.name === "avatar_alt")).toBe(false);
      // 老库里先有一行数据
      sqlite
        .prepare(
          "INSERT INTO masters (id, name, persona_json, created_at) VALUES (?, ?, ?, ?)",
        )
        .run("legacy_master", "旧会长", "{}", Date.now());

      applyMigrations(sqlite);
      const after = sqlite
        .prepare("PRAGMA table_info(masters)")
        .all() as { name: string; notnull: number; dflt_value: string | null }[];
      const col = after.find((c) => c.name === "avatar_alt");
      expect(col).toBeDefined();
      expect(col!.notnull).toBe(0);
      expect(col!.dflt_value).toBeNull();
      const legacy = sqlite
        .prepare("SELECT avatar_alt FROM masters WHERE id = ?")
        .get("legacy_master") as { avatar_alt: string | null };
      expect(legacy.avatar_alt).toBeNull();

      // 幂等：再跑一遍不抛错，列不重复
      expect(() => applyMigrations(sqlite)).not.toThrow();
      const twice = sqlite
        .prepare("PRAGMA table_info(masters)")
        .all() as { name: string }[];
      expect(twice.filter((c) => c.name === "avatar_alt")).toHaveLength(1);
    } finally {
      sqlite.close();
    }
  });
});

describe("setMasterAvatarAlt", () => {
  it("设置/清除暗面立绘且不影响普通头像，列表映射一致", () => {
    const { db, userId } = createTestDb();
    expect(setMasterAvatar(db, userId, VILA_MASTER_ID, "vila.webp")).toBe(true);
    expect(setMasterAvatarAlt(db, userId, VILA_MASTER_ID, "vila-alt.webp")).toBe(true);

    const row = masterRow(db, VILA_MASTER_ID);
    expect(row.avatar).toBe("vila.webp");
    expect(row.avatarAlt).toBe("vila-alt.webp");
    const cards = listSelectableMasters(db, userId);
    expect(cards.find((m) => m.id === VILA_MASTER_ID)!.avatarAlt).toBe("vila-alt.webp");
    expect(
      cards.filter((m) => m.id !== VILA_MASTER_ID).every((m) => m.avatarAlt === null),
    ).toBe(true);

    expect(setMasterAvatarAlt(db, userId, VILA_MASTER_ID, null)).toBe(true);
    const after = masterRow(db, VILA_MASTER_ID);
    expect(after.avatarAlt).toBeNull();
    expect(after.avatar).toBe("vila.webp");
  });

  it("未知/已归档会长返回 false；不安全文件名按清除处理", () => {
    const { db, userId } = createTestDb();
    expect(setMasterAvatarAlt(db, userId, "master_ghost", "x.webp")).toBe(false);

    const created = createCustomMaster(db, userId, {
      name: "暗面测试",
      brief: "一段足够长的描述文本超过五字",
      persona: {},
    });
    expect(setMasterAvatarAlt(db, userId, created.id, "dark.webp")).toBe(true);
    archiveMaster(db, userId, created.id);
    expect(setMasterAvatarAlt(db, userId, created.id, "next.webp")).toBe(false);

    // 与 setMasterAvatar 相同的文件名兜底：不安全的文件名收敛为 null
    expect(setMasterAvatarAlt(db, userId, VILA_MASTER_ID, "../evil.webp")).toBe(true);
    expect(masterRow(db, VILA_MASTER_ID).avatarAlt).toBeNull();
  });

  it("归档会长时同时删除普通头像与暗面立绘文件，不影响其他会长", () => {
    const { db, userId } = createTestDb();
    const created = createCustomMaster(db, userId, {
      name: "隐面会长",
      brief: "一段足够长的描述文本超过五字",
      persona: {},
    });
    const mainFile = touchAvatar("archive-main.png");
    const altFile = touchAvatar("archive-alt.png");
    const keepFile = touchAvatar("archive-keep.png");
    setMasterAvatar(db, userId, created.id, mainFile);
    setMasterAvatarAlt(db, userId, created.id, altFile);
    setMasterAvatarAlt(db, userId, VILA_MASTER_ID, keepFile);

    archiveMaster(db, userId, created.id);

    expect(fs.existsSync(path.join(tmp, "avatars", mainFile))).toBe(false);
    expect(fs.existsSync(path.join(tmp, "avatars", altFile))).toBe(false);
    expect(fs.existsSync(path.join(tmp, "avatars", keepFile))).toBe(true);
  });
});

describe("GET /api/masters avatarAlt 字段", () => {
  it("返回普通头像与暗面立绘的 asset URL；未设置暗面立绘时为 null", async () => {
    const { db, userId } = createTestDb();
    mockCtx.current = { db, userId };
    const mainFile = touchAvatar("get-main.webp");
    const altFile = touchAvatar("get-alt.webp");
    setMasterAvatar(db, userId, VILA_MASTER_ID, mainFile);
    setMasterAvatarAlt(db, userId, VILA_MASTER_ID, altFile);

    const res = await getMasters();
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      masters: { id: string; avatar: string | null; avatarAlt: string | null }[];
    };
    const vila = data.masters.find((m) => m.id === VILA_MASTER_ID)!;
    expect(vila.avatar).toBe(`/api/assets/avatar/${mainFile}`);
    expect(vila.avatarAlt).toBe(`/api/assets/avatar/${altFile}`);
    const others = data.masters.filter((m) => m.id !== VILA_MASTER_ID);
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((m) => m.avatarAlt === null)).toBe(true);
  });
});
describe("POST /api/masters/avatar variant 契约", () => {
  let db: ReturnType<typeof createTestDb>["db"];
  let userId: string;

  beforeEach(() => {
    const ctx = createTestDb();
    db = ctx.db;
    userId = ctx.userId;
    mockCtx.current = { db, userId };
  });

  it("默认写 avatar；variant=alt 写 avatarAlt；响应 { ok: true }", async () => {
    const mainFile = touchAvatar("route-main.webp");
    const altFile = touchAvatar("route-alt.webp");

    let res = await postAvatar(avatarRequest({ masterId: VILA_MASTER_ID, file: mainFile }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    res = await postAvatar(
      avatarRequest({ masterId: VILA_MASTER_ID, file: altFile, variant: "alt" }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    let row = masterRow(db, VILA_MASTER_ID);
    expect(row.avatar).toBe(mainFile);
    expect(row.avatarAlt).toBe(altFile);

    // 非 alt 的 variant 仍走默认头像（兼容旧客户端 / 未知值）
    const another = touchAvatar("route-main-2.webp");
    res = await postAvatar(
      avatarRequest({ masterId: VILA_MASTER_ID, file: another, variant: "normal" }),
    );
    expect(res.status).toBe(200);
    row = masterRow(db, VILA_MASTER_ID);
    expect(row.avatar).toBe(another);
    expect(row.avatarAlt).toBe(altFile);
  });

  it("variant=alt 校验文件存在；file=null 可清除；未知会长 404", async () => {
    const altFile = touchAvatar("route-alt-2.webp");
    await postAvatar(
      avatarRequest({ masterId: VILA_MASTER_ID, file: altFile, variant: "alt" }),
    );

    let res = await postAvatar(
      avatarRequest({ masterId: VILA_MASTER_ID, file: "missing-alt.webp", variant: "alt" }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("不存在");
    expect(masterRow(db, VILA_MASTER_ID).avatarAlt).toBe(altFile);

    res = await postAvatar(
      avatarRequest({ masterId: VILA_MASTER_ID, file: "missing-main.webp" }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("头像文件不存在");

    res = await postAvatar(
      avatarRequest({ masterId: VILA_MASTER_ID, file: null, variant: "alt" }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(masterRow(db, VILA_MASTER_ID).avatarAlt).toBeNull();

    res = await postAvatar(
      avatarRequest({ masterId: "master_ghost", file: altFile, variant: "alt" }),
    );
    expect(res.status).toBe(404);
  });
});
