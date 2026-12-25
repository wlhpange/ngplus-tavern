import { describe, it, expect, beforeEach, vi } from "vitest";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import type { Db } from "../../src/server/db";
import { createTestDb } from "../llm/helpers";
import { masters } from "../../src/server/db/schema";
import {
  activateWorldBook,
  assignBook,
  clampScanDepth,
  clampTokenBudget,
  createBook,
  DEFAULT_BUDGET_TOKENS,
  extractCharacterBookConfig,
  getWorldBook,
  listBookEntries,
  listBooksForMaster,
  listWorldBookEntries,
  listWorldBooks,
  MAX_SCAN_DEPTH,
  MAX_TOKEN_BUDGET,
  MAX_TOTAL_BUDGET,
  replaceBookEntries,
  replaceMasterBookFromCharacterBook,
  updateWorldBookConfig,
  type WorldBookConfig,
  type WorldBookEntry,
} from "../../src/server/worldbook";

// 路由测试用：把 bootstrap 指向每个用例独立的内存库（避免触碰真实 data/）。
const mockCtx = vi.hoisted(() => ({
  current: null as { db: unknown; userId: string } | null,
}));
vi.mock("@/server/bootstrap", () => ({
  bootstrap: () => mockCtx.current,
}));
import {
  GET as getWorldbookRoute,
  POST as postWorldbookRoute,
} from "../../src/app/api/worldbook/route";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
  mockCtx.current = { db, userId };
});

function entry(partial: Partial<WorldBookEntry>): WorldBookEntry {
  return {
    id: partial.id ?? Math.random().toString(36).slice(2),
    scope: 0,
    keys: [],
    secondaryKeys: [],
    content: "",
    enabled: true,
    constant: false,
    selective: false,
    insertionOrder: 100,
    position: "before",
    depth: 4,
    role: "system",
    priority: null,
    caseSensitive: false,
    useRegex: false,
    scanDepth: null,
    extensions: {},
    ...partial,
  };
}

/** 构造估算 token 恰为 cost 的正文（estimateTokens = ceil(len / 2)） */
function textForCost(cost: number): string {
  return "x".repeat(cost * 2);
}

function columnNames(table: string): string[] {
  const client = (db as unknown as { $client: Database.Database }).$client;
  return (
    client.prepare("PRAGMA table_info(" + table + ")").all() as { name: string }[]
  ).map((c) => c.name);
}

function postBody(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/worldbook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("P1-1 世界书书级配置 · 常量与提取", () => {
  it("常量与 clamp 边界（含非有限数回退）", () => {
    expect(DEFAULT_BUDGET_TOKENS).toBe(1500);
    expect(MAX_SCAN_DEPTH).toBe(100);
    expect(MAX_TOKEN_BUDGET).toBe(8192);
    expect(MAX_TOTAL_BUDGET).toBe(8192);

    expect(clampScanDepth(-3)).toBe(0);
    expect(clampScanDepth(12.9)).toBe(12);
    expect(clampScanDepth(100)).toBe(100);
    expect(clampScanDepth(999)).toBe(100);
    expect(clampScanDepth(Number.NaN)).toBe(2);
    expect(clampScanDepth(Number.POSITIVE_INFINITY)).toBe(2);

    expect(clampTokenBudget(-1)).toBe(0);
    expect(clampTokenBudget(8192)).toBe(8192);
    expect(clampTokenBudget(8193)).toBe(8192);
    expect(clampTokenBudget(Number.NaN)).toBe(DEFAULT_BUDGET_TOKENS);
    expect(clampTokenBudget(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_BUDGET_TOKENS);
  });

  it("extract：仅顶层 50 / 500 / false（真实斗罗形态）→ 全 null", () => {
    expect(
      extractCharacterBookConfig({
        scan_depth: 50,
        token_budget: 500,
        recursive_scanning: false,
        extensions: {},
        entries: [],
      }),
    ).toEqual({ scanDepth: null, tokenBudget: null, recursiveScanning: null });
  });

  it("extract：只认 extensions 的 scan_depth / token_budget / recursive_scanning", () => {
    expect(
      extractCharacterBookConfig({
        extensions: { scan_depth: 12, token_budget: 900, recursive_scanning: true },
      }),
    ).toEqual({ scanDepth: 12, tokenBudget: 900, recursiveScanning: true });
  });

  it("extract：extensions 优先于顶层 spec，extensions 越界夹取、非法为 null", () => {
    expect(
      extractCharacterBookConfig({
        scan_depth: 50,
        token_budget: 500,
        recursive_scanning: false,
        extensions: { scan_depth: 20, token_budget: 1000, recursive_scanning: true },
      }),
    ).toEqual({ scanDepth: 20, tokenBudget: 1000, recursiveScanning: true });

    expect(
      extractCharacterBookConfig({
        extensions: { scan_depth: 120, token_budget: -20, recursive_scanning: true },
      }),
    ).toEqual({ scanDepth: 100, tokenBudget: 0, recursiveScanning: true });

    expect(
      extractCharacterBookConfig({
        extensions: { scan_depth: 7.9, token_budget: 99999, recursive_scanning: 1 },
      }),
    ).toEqual({ scanDepth: 7, tokenBudget: 8192, recursiveScanning: null });

    expect(
      extractCharacterBookConfig({
        scan_depth: 50,
        token_budget: 500,
        recursive_scanning: false,
        extensions: { scan_depth: "bad", token_budget: null, recursive_scanning: "yes" },
      }),
    ).toEqual({ scanDepth: null, tokenBudget: null, recursiveScanning: null });
  });

  it("extract：空 / null / 非对象全 null", () => {
    const empty = { scanDepth: null, tokenBudget: null, recursiveScanning: null };
    for (const raw of [null, undefined, {}, [], "text", 42, { extensions: null }]) {
      expect(extractCharacterBookConfig(raw)).toEqual(empty);
    }
  });
});

describe("P1-1 世界书书级配置 · store 持久化", () => {
  it("createBook 可选 config：默认全 null，传入则落库且可读回", () => {
    const plain = createBook(db, userId, "无配置书");
    expect(getWorldBook(db, userId, plain)?.config).toEqual({
      scanDepth: null,
      tokenBudget: null,
      recursiveScanning: null,
    });

    const configured = createBook(db, userId, "配置书", {
      scanDepth: 50,
      tokenBudget: 500,
      recursiveScanning: false,
    });
    expect(getWorldBook(db, userId, configured)).toMatchObject({
      id: configured,
      name: "配置书",
      entryCount: 0,
      config: { scanDepth: 50, tokenBudget: 500, recursiveScanning: false },
    });

    replaceBookEntries(db, userId, configured, [{ keys: ["x"], content: "内容" }]);
    expect(getWorldBook(db, userId, configured)?.entryCount).toBe(1);
    expect(listWorldBooks(db, userId).find((b) => b.id === configured)).toMatchObject({
      entryCount: 1,
      config: { scanDepth: 50, tokenBudget: 500, recursiveScanning: false },
    });
  });

  it("createBook 的 config 也 floor + clamp", () => {
    const id = createBook(db, userId, "越界书", {
      scanDepth: 999,
      tokenBudget: 99999,
      recursiveScanning: true,
    });
    expect(getWorldBook(db, userId, id)?.config).toEqual({
      scanDepth: 100,
      tokenBudget: 8192,
      recursiveScanning: true,
    });
  });

  it("updateWorldBookConfig：部分更新 / 夹取 / 清空 / 不存在返回 null", () => {
    const id = createBook(db, userId, "可编辑书");

    expect(
      updateWorldBookConfig(db, userId, id, {
        scanDepth: 1000,
        tokenBudget: 99999,
        recursiveScanning: true,
      }),
    ).toEqual({ scanDepth: 100, tokenBudget: 8192, recursiveScanning: true });

    expect(updateWorldBookConfig(db, userId, id, { tokenBudget: 12.9 })).toEqual({
      scanDepth: 100,
      tokenBudget: 12,
      recursiveScanning: true,
    });
    expect(updateWorldBookConfig(db, userId, id, { scanDepth: 0 })).toEqual({
      scanDepth: 0,
      tokenBudget: 12,
      recursiveScanning: true,
    });
    expect(updateWorldBookConfig(db, userId, id, { scanDepth: null })).toEqual({
      scanDepth: null,
      tokenBudget: 12,
      recursiveScanning: true,
    });
    expect(updateWorldBookConfig(db, userId, id, { recursiveScanning: null })).toEqual({
      scanDepth: null,
      tokenBudget: 12,
      recursiveScanning: null,
    });
    expect(updateWorldBookConfig(db, userId, id, { tokenBudget: -10 })).toEqual({
      scanDepth: null,
      tokenBudget: 0,
      recursiveScanning: null,
    });
    expect(
      updateWorldBookConfig(db, userId, id, {
        scanDepth: Number.NaN,
        tokenBudget: Number.POSITIVE_INFINITY,
      }),
    ).toEqual({ scanDepth: null, tokenBudget: 0, recursiveScanning: null });

    expect(getWorldBook(db, userId, id)?.config).toEqual({
      scanDepth: null,
      tokenBudget: 0,
      recursiveScanning: null,
    });
    expect(updateWorldBookConfig(db, userId, "no-such-book", { scanDepth: 5 })).toBeNull();
    expect(getWorldBook(db, userId, "no-such-book")).toBeNull();
  });

  it("只处理 own property 的键；undefined 忽略；不泄露给别的用户", () => {
    const id = createBook(db, userId, "own 测试", {
      scanDepth: 20,
      tokenBudget: 100,
      recursiveScanning: true,
    });

    const inherited = Object.create({ scanDepth: 90 }) as Partial<WorldBookConfig>;
    inherited.tokenBudget = 200;
    expect(updateWorldBookConfig(db, userId, id, inherited)).toEqual({
      scanDepth: 20,
      tokenBudget: 200,
      recursiveScanning: true,
    });

    expect(
      updateWorldBookConfig(db, userId, id, { scanDepth: undefined, tokenBudget: null }),
    ).toEqual({ scanDepth: 20, tokenBudget: null, recursiveScanning: true });

    expect(updateWorldBookConfig(db, "another-user", id, { scanDepth: 1 })).toBeNull();
    expect(getWorldBook(db, "another-user", id)).toBeNull();
  });

  it("listBookEntries 的条目带上书级元数据", () => {
    const id = createBook(db, userId, "元数据书", {
      scanDepth: 50,
      tokenBudget: 500,
      recursiveScanning: false,
    });
    replaceBookEntries(db, userId, id, [{ keys: ["唐三"], content: "史莱克学院" }]);
    const [e] = listBookEntries(db, userId, id);
    expect(e).toMatchObject({
      bookId: id,
      bookScanDepth: 50,
      bookTokenBudget: 500,
      bookRecursiveScanning: false,
    });
  });
});

describe("P1-1 character_book 书级配置落库", () => {
  it("replaceMasterBookFromCharacterBook 落库 config，激活条目带书级元数据", () => {
    const r = replaceMasterBookFromCharacterBook(db, userId, "master_douluo", "斗罗", {
      extensions: { scan_depth: 50, token_budget: 500, recursive_scanning: false },
      entries: [{ keys: ["唐三"], content: "史莱克学院。" }],
    });
    expect(r.entries).toBe(1);
    expect(r.config).toEqual({ scanDepth: 50, tokenBudget: 500, recursiveScanning: false });
    expect(getWorldBook(db, userId, r.bookId)?.config).toEqual(r.config);

    const fromWorld = listWorldBookEntries(db, userId, "master_douluo");
    expect(fromWorld).toHaveLength(1);
    expect(fromWorld[0]).toMatchObject({
      bookId: r.bookId,
      bookScanDepth: 50,
      bookTokenBudget: 500,
      bookRecursiveScanning: false,
    });

    const fromBook = listBookEntries(db, userId, r.bookId);
    expect(fromBook[0]).toMatchObject({
      bookId: r.bookId,
      bookScanDepth: 50,
      bookTokenBudget: 500,
      bookRecursiveScanning: false,
    });
  });

  it("extensions 里的配置同样落库并随条目传出", () => {
    const r = replaceMasterBookFromCharacterBook(db, userId, "master_ext", "回退书", {
      extensions: { scan_depth: 30, token_budget: 600, recursive_scanning: true },
      entries: [{ keys: ["x"], content: "正文" }],
    });
    expect(getWorldBook(db, userId, r.bookId)?.config).toEqual({
      scanDepth: 30,
      tokenBudget: 600,
      recursiveScanning: true,
    });
    expect(listWorldBookEntries(db, userId, "master_ext")[0]).toMatchObject({
      bookScanDepth: 30,
      bookTokenBudget: 600,
      bookRecursiveScanning: true,
    });
  });

  it("真实斗罗形态（仅顶层 spec、extensions 为 {}）不自动写入书级配置", () => {
    const r = replaceMasterBookFromCharacterBook(db, userId, "master_douluo_top", "斗罗", {
      scan_depth: 50,
      token_budget: 500,
      recursive_scanning: false,
      extensions: {},
      entries: [{ keys: ["唐三"], content: "史莱克学院。" }],
    });
    expect(r.config).toEqual({ scanDepth: null, tokenBudget: null, recursiveScanning: null });
    expect(getWorldBook(db, userId, r.bookId)?.config).toEqual(r.config);
    expect(listWorldBookEntries(db, userId, "master_douluo_top")[0]).toMatchObject({
      bookId: r.bookId,
      bookScanDepth: null,
      bookTokenBudget: null,
      bookRecursiveScanning: null,
    });
  });
});

describe("P1-1 激活：书级 scanDepth", () => {
  const msgs = [
    { role: "user", content: "旧事" },
    { role: "user", content: "甲" },
    { role: "user", content: "乙" },
    { role: "user", content: "丙" },
    { role: "user", content: "丁" },
  ];

  it("bookScanDepth=5 可命中第 5 条前的消息，默认深度 2 不命中", () => {
    const e = entry({ keys: ["旧事"], content: "书级深度命中" });
    expect(activateWorldBook([e], { messages: msgs }).before).toBe("");
    expect(
      activateWorldBook([{ ...e, bookId: "book_depth", bookScanDepth: 5 }], { messages: msgs })
        .before,
    ).toBe("书级深度命中");
  });

  it("entry.scanDepth 覆盖书级；@@scan_depth 装饰器覆盖二者", () => {
    const byEntry = entry({
      keys: ["旧事"],
      content: "条目级深度",
      scanDepth: 1,
      bookScanDepth: 5,
    });
    expect(activateWorldBook([byEntry], { messages: msgs }).before).toBe("");

    const byDecorator = entry({
      keys: ["旧事"],
      content: "@@scan_depth 5\n装饰器深度",
      scanDepth: 0,
      bookScanDepth: 0,
    });
    expect(activateWorldBook([byDecorator], { messages: msgs }).before).toBe("装饰器深度");
  });

  it("扫描深度最终夹取到 0..100", () => {
    const many = [
      { role: "user", content: "旧事" },
      ...Array.from({ length: 100 }, (_, i) => ({ role: "user", content: "填" + i })),
    ];
    const e = entry({ keys: ["旧事"], content: "夹取验证", bookScanDepth: 999 });
    // 100 条只能覆盖索引 1..100，索引 0 的「旧事」不可见（不夹取的话 999 会命中）
    expect(activateWorldBook([e], { messages: many }).before).toBe("");
    const decorator = entry({ keys: ["旧事"], content: "@@scan_depth 999\n装饰器夹取" });
    expect(activateWorldBook([decorator], { messages: many }).before).toBe("");
  });
});

describe("P1-1 激活：书级 token 预算与全局上限", () => {
  it("书级 tokenBudget 只限制本书条目，其他书不受影响", () => {
    const cost50 = textForCost(50);
    const r = activateWorldBook(
      [
        entry({ id: "a1", bookId: "a", bookTokenBudget: 100, constant: true, content: cost50, insertionOrder: 1 }),
        entry({ id: "a2", bookId: "a", bookTokenBudget: 100, constant: true, content: cost50, insertionOrder: 2 }),
        entry({ id: "a3", bookId: "a", bookTokenBudget: 100, constant: true, content: cost50, insertionOrder: 3 }),
        entry({ id: "b1", bookId: "b", bookTokenBudget: 1500, constant: true, content: cost50, insertionOrder: 4 }),
      ],
      { messages: [] },
    );
    expect(r.activated).toEqual(["a1", "a2", "b1"]);
  });

  it("默认全局上限 = 所有桶预算之和，并封顶 MAX_TOTAL_BUDGET(8192)", () => {
    const cost1300 = textForCost(1300);
    const entries = Array.from({ length: 7 }, (_, i) =>
      entry({
        id: "b" + i,
        bookId: "book" + i,
        bookTokenBudget: 1500,
        constant: true,
        content: cost1300,
        insertionOrder: i + 1,
      }),
    );
    const r = activateWorldBook(entries, { messages: [] });
    // 每本书各自只放 1 条；7*1300=9100 > 8192 → 第 7 条被全局上限丢弃
    expect(r.activated).toEqual(["b0", "b1", "b2", "b3", "b4", "b5"]);
  });

  it("opts.budgetTokens 明确传入时限制全局（跨书累计）", () => {
    const cost100 = textForCost(100);
    const entries = [
      entry({ id: "a1", bookId: "a", bookTokenBudget: 1000, constant: true, content: cost100, insertionOrder: 1 }),
      entry({ id: "a2", bookId: "a", bookTokenBudget: 1000, constant: true, content: cost100, insertionOrder: 2 }),
      entry({ id: "b1", bookId: "b", bookTokenBudget: 1000, constant: true, content: cost100, insertionOrder: 3 }),
    ];
    expect(activateWorldBook(entries, { messages: [], budgetTokens: 250 }).activated).toEqual([
      "a1",
      "a2",
    ]);
    expect(activateWorldBook(entries, { messages: [], budgetTokens: 150 }).activated).toEqual([
      "a1",
    ]);
  });

  it("超预算跳过（低顺序先入）；ignore_budget 绕过两层预算检查", () => {
    const cost100 = textForCost(100);
    const skipped = activateWorldBook(
      [
        entry({ id: "x1", bookId: "a", bookTokenBudget: 100, constant: true, content: cost100, insertionOrder: 1 }),
        entry({ id: "x2", bookId: "a", bookTokenBudget: 100, constant: true, content: cost100, insertionOrder: 2 }),
      ],
      { messages: [] },
    );
    expect(skipped.activated).toEqual(["x1"]);

    const forced = activateWorldBook(
      [
        entry({
          id: "forced",
          bookId: "a",
          bookTokenBudget: 10,
          constant: true,
          content: textForCost(200),
          insertionOrder: 1,
          extensions: { ignore_budget: true },
        }),
      ],
      { messages: [], budgetTokens: 10 },
    );
    expect(forced.activated).toEqual(["forced"]);
  });
});

describe("P1-1 激活：书级递归扫描", () => {
  it("bookRecursiveScanning=false 的书不递归触发；另一本未禁的书仍可递归", () => {
    const entries = [
      entry({ id: "off1", bookId: "off", bookRecursiveScanning: false, keys: ["暗号"], content: "暗号指向密室", insertionOrder: 1 }),
      entry({ id: "off2", bookId: "off", bookRecursiveScanning: false, keys: ["密室"], content: "密室里的秘密", insertionOrder: 2 }),
      entry({ id: "on1", bookId: "on", keys: ["宝箱"], content: "宝箱里有钥匙", insertionOrder: 3 }),
      entry({ id: "on2", bookId: "on", keys: ["钥匙"], content: "钥匙上的字", insertionOrder: 4 }),
    ];
    const on = activateWorldBook(entries, { messages: [{ role: "user", content: "暗号 宝箱" }] });
    expect(on.activated).toEqual(["off1", "on1", "on2"]);
    expect(on.before).not.toContain("密室里的秘密");
  });

  it("opts.recursive=false 时完全禁用递归（同轮也不追加正文）", () => {
    const entries = [
      entry({ id: "r1", bookId: "on", keys: ["宝箱"], content: "宝箱里有钥匙", insertionOrder: 1 }),
      entry({ id: "r2", bookId: "on", keys: ["钥匙"], content: "钥匙上的字", insertionOrder: 2 }),
    ];
    const on = activateWorldBook(entries, { messages: [{ role: "user", content: "宝箱" }] });
    expect(on.activated).toEqual(["r1", "r2"]);

    const off = activateWorldBook(entries, {
      messages: [{ role: "user", content: "宝箱" }],
      recursive: false,
    });
    expect(off.activated).toEqual(["r1"]);
  });

  it("不传书级字段的旧 entry 行为不变：单桶默认 1500 预算、递归默认可", () => {
    const entries = Array.from({ length: 16 }, (_, i) =>
      entry({
        id: "e" + i,
        constant: true,
        content: textForCost(100),
        insertionOrder: i + 1,
      }),
    );
    const r = activateWorldBook(entries, { messages: [] });
    expect(r.activated).toHaveLength(15);
    expect(r.activated).not.toContain("e15");

    const rec = activateWorldBook(
      [
        entry({ id: "old1", keys: ["暗号"], content: "暗号指向酒窖" }),
        entry({ id: "old2", keys: ["酒窖"], content: "酒窖秘密" }),
      ],
      { messages: [{ role: "user", content: "暗号" }] },
    );
    expect(rec.activated).toContain("old2");
  });
});

describe("P1-1 迁移", () => {
  it("新建库 world_books 含三个可空列", () => {
    const cols = columnNames("world_books");
    expect(cols).toEqual(
      expect.arrayContaining(["scan_depth", "token_budget", "recursive_scanning"]),
    );
    const client = (db as unknown as { $client: Database.Database }).$client;
    const info = client.prepare("PRAGMA table_info(world_books)").all() as {
      name: string;
      notnull: number;
    }[];
    for (const name of ["scan_depth", "token_budget", "recursive_scanning"]) {
      expect(info.find((c) => c.name === name)?.notnull).toBe(0);
    }
  });
});

describe("P1-1 API /api/worldbook 书级配置", () => {
  it("GET ?bookId 返回 config 与条目元数据；列表 books 带 config", async () => {
    const id = createBook(db, userId, "API 配置书", {
      scanDepth: 50,
      tokenBudget: 500,
      recursiveScanning: false,
    });
    replaceBookEntries(db, userId, id, [{ keys: ["唐三"], content: "史莱克学院。" }]);

    const res = await getWorldbookRoute(
      new NextRequest("http://localhost/api/worldbook?bookId=" + encodeURIComponent(id)),
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.config).toEqual({ scanDepth: 50, tokenBudget: 500, recursiveScanning: false });
    expect(data.entries).toHaveLength(1);
    expect(data.entries[0]).toMatchObject({
      bookId: id,
      bookScanDepth: 50,
      bookTokenBudget: 500,
      bookRecursiveScanning: false,
    });
    expect(data.stats.count).toBe(1);

    const listRes = await getWorldbookRoute(new NextRequest("http://localhost/api/worldbook"));
    const listData = await listRes.json();
    expect(listData.books.find((b: { id: string }) => b.id === id)?.config).toEqual({
      scanDepth: 50,
      tokenBudget: 500,
      recursiveScanning: false,
    });
  });

  it("GET ?bookId 书不存在时 entries=[] 且 config 为全 null", async () => {
    const res = await getWorldbookRoute(
      new NextRequest("http://localhost/api/worldbook?bookId=no-such-book"),
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.entries).toEqual([]);
    expect(data.config).toEqual({ scanDepth: null, tokenBudget: null, recursiveScanning: null });
  });

  it("POST updateBookConfig：夹取、部分更新、清空", async () => {
    const id = createBook(db, userId, "POST 配置书");

    let res = await postWorldbookRoute(
      postBody({
        action: "updateBookConfig",
        bookId: id,
        config: { scanDepth: 1000, tokenBudget: 99999, recursiveScanning: false },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      config: { scanDepth: 100, tokenBudget: 8192, recursiveScanning: false },
    });

    res = await postWorldbookRoute(
      postBody({ action: "updateBookConfig", bookId: id, config: { tokenBudget: 12.9 } }),
    );
    expect(await res.json()).toEqual({
      ok: true,
      config: { scanDepth: 100, tokenBudget: 12, recursiveScanning: false },
    });

    res = await postWorldbookRoute(
      postBody({ action: "updateBookConfig", bookId: id, config: { scanDepth: null } }),
    );
    expect(await res.json()).toEqual({
      ok: true,
      config: { scanDepth: null, tokenBudget: 12, recursiveScanning: false },
    });

    res = await postWorldbookRoute(
      postBody({
        action: "updateBookConfig",
        bookId: id,
        config: { tokenBudget: null, recursiveScanning: null },
      }),
    );
    expect(await res.json()).toEqual({
      ok: true,
      config: { scanDepth: null, tokenBudget: null, recursiveScanning: null },
    });
    expect(getWorldBook(db, userId, id)?.config).toEqual({
      scanDepth: null,
      tokenBudget: null,
      recursiveScanning: null,
    });
  });

  it("POST updateBookConfig：config 非对象或字段类型不对返回 400；书不存在 400", async () => {
    const id = createBook(db, userId, "校验书");
    const badConfigs: unknown[] = [
      null,
      "not-an-object",
      [],
      { scanDepth: "50" },
      { scanDepth: true },
      { tokenBudget: "10" },
      { tokenBudget: false },
      { recursiveScanning: "false" },
      { recursiveScanning: 1 },
    ];
    for (const config of badConfigs) {
      const res = await postWorldbookRoute(
        postBody({ action: "updateBookConfig", bookId: id, config }),
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBeTruthy();
    }

    const missingConfig = await postWorldbookRoute(
      postBody({ action: "updateBookConfig", bookId: id }),
    );
    expect(missingConfig.status).toBe(400);

    const missingBook = await postWorldbookRoute(
      postBody({ action: "updateBookConfig", bookId: "no-such-book", config: { scanDepth: 5 } }),
    );
    expect(missingBook.status).toBe(400);
    expect((await missingBook.json()).error).toBe("世界书不存在");
    expect(getWorldBook(db, userId, id)?.config).toEqual({
      scanDepth: null,
      tokenBudget: null,
      recursiveScanning: null,
    });
  });

  it("POST cloneFromMaster 创建新书时继承源书 config", async () => {
    db.insert(masters)
      .values({ id: "p1_src_master", ownerId: userId, name: "源会长", personaJson: "{}", createdAt: Date.now() })
      .run();
    db.insert(masters)
      .values({ id: "p1_dst_master", ownerId: userId, name: "目标会长", personaJson: "{}", createdAt: Date.now() })
      .run();

    const src = createBook(db, userId, "源书", {
      scanDepth: 30,
      tokenBudget: 600,
      recursiveScanning: false,
    });
    replaceBookEntries(db, userId, src, [{ keys: ["x"], content: "内容" }]);
    assignBook(db, userId, "p1_src_master", src);

    const res = await postWorldbookRoute(
      postBody({
        action: "cloneFromMaster",
        masterId: "p1_dst_master",
        fromMasterId: "p1_src_master",
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, copied: 1 });

    const copies = listBooksForMaster(db, userId, "p1_dst_master");
    expect(copies).toHaveLength(1);
    expect(copies[0].id).not.toBe(src);
    expect(copies[0].entryCount).toBe(1);
    expect(copies[0].config).toEqual({ scanDepth: 30, tokenBudget: 600, recursiveScanning: false });
  });
});
