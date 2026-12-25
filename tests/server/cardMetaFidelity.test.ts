import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import Database from "better-sqlite3";
import { MockLanguageModelV4 } from "ai/test";
import type { LanguageModel } from "ai";
import type { Db } from "../../src/server/db";
import { createTestDb } from "../llm/helpers";
import { DDL } from "../../src/server/db/ddl";
import { applyMigrations } from "../../src/server/db/migrations";
import { masters, worldBooks, worldBookEntries } from "../../src/server/db/schema";
import { toImportedCard, type ImportedCard } from "../../src/server/cardImport";
import { translateImportedCard } from "../../src/server/translate";
import {
  CARD_RAW_MAX_CHARS,
  archiveMaster,
  createMasterFromCard,
  listSelectableMasters,
} from "../../src/server/masters";
import {
  SOURCE_META_MAX_CHARS,
  extractCharacterBookMeta,
  getWorldBook,
  getWorldBookSourceMeta,
  listBookEntries,
  listWorldBookEntries,
  listWorldBooks,
  replaceMasterBookFromCharacterBook,
} from "../../src/server/worldbook";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
});

const RAW_MARKER = "RAW-ONLY-MARKER-P16";

/** V3 卡：含未映射的根级/data 字段、assets、group_only_greetings 与带书级元数据的 character_book */
function makeV3Raw() {
  return {
    spec: "chara_card_v3",
    spec_version: "3.0",
    nickname: "小夜",
    assets: [{ type: "icon", uri: "data:image/png;base64,AAAA" }],
    group_only_greetings: ["群聊开场白"],
    creation_date: 1700000000,
    modification_date: 1700000001,
    customRootField: { secretRawMarker: RAW_MARKER, nested: [1, 2, 3] },
    data: {
      name: "夜巡者V3",
      description: "守夜的人。",
      personality: "冷静\n寡言",
      scenario: "午夜的城墙上。",
      first_mes: "又一个睡不着的？",
      alternate_greetings: ["你也是来看星星的？"],
      mes_example: "{{user}}: 你是谁\n{{char}}: 不重要。",
      system_prompt: "保持沉默。",
      post_history_instructions: "保持角色。",
      creator_notes: "作者注",
      tags: ["守卫"],
      creator: "作者",
      character_version: "1.2",
      nickname: "小夜",
      assets: [{ type: "icon", uri: "data:image/png;base64,AAAA" }],
      group_only_greetings: ["群聊开场白"],
      customUnknownField: { deep: ["keep", 42], flag: true },
      extensions: { foo: "bar", unknownExt: 1 },
      character_book: {
        name: "原始书",
        description: "书描述",
        scan_depth: 12,
        token_budget: 1600,
        recursive_scanning: true,
        extensions: { foo: 1 },
        customField: "x",
        entries: [
          { keys: ["城墙"], content: "城墙是旧时代留下的。", insertion_order: 3 },
          {
            keys: ["星"],
            secondary_keys: ["夜"],
            content: "星空很亮。",
            enabled: false,
            insertion_order: 4,
          },
        ],
      },
    },
  };
}

function masterRow(id: string) {
  return db.select().from(masters).where(eq(masters.id, id)).get();
}

function bookRows() {
  return db.select().from(worldBooks).where(eq(worldBooks.userId, userId)).all();
}

/** 手工构造的 ImportedCard（可无 rawCard / specVersion） */
function manualCard(overrides: Partial<ImportedCard> = {}): ImportedCard {
  const base = toImportedCard(makeV3Raw());
  return {
    name: "手工会长",
    persona: base.persona,
    characterBook: null,
    spec: "v1",
    ...overrides,
  };
}

describe("P1-6 toImportedCard · rawCard/specVersion 保留", () => {
  it("V3：rawCard 保留未映射字段与原始引用，persona 仍只含已知映射", () => {
    const raw = makeV3Raw();
    const card = toImportedCard(raw);

    expect(card.spec).toBe("v3");
    expect(card.specVersion).toBe("3.0");
    expect(card.rawCard).toBe(raw);
    expect(JSON.parse(JSON.stringify(card.rawCard))).toEqual(raw);

    const rawObj = card.rawCard as typeof raw;
    expect(rawObj.nickname).toBe("小夜");
    expect(rawObj.assets).toEqual([{ type: "icon", uri: "data:image/png;base64,AAAA" }]);
    expect(rawObj.group_only_greetings).toEqual(["群聊开场白"]);
    expect(rawObj.data.customUnknownField).toEqual({ deep: ["keep", 42], flag: true });
    expect(rawObj.data.extensions.unknownExt).toBe(1);
    expect(rawObj.customRootField.secretRawMarker).toBe(RAW_MARKER);

    // 现有映射不变
    expect(card.name).toBe("夜巡者V3");
    expect(card.persona.description).toBe("守夜的人。");
    expect(card.persona.personality).toEqual(["冷静", "寡言"]);
    expect(card.persona.scenario).toBe("午夜的城墙上。");
    expect(card.persona.first_mes).toBe("又一个睡不着的？");
    expect(card.persona.alternate_greetings).toEqual(["你也是来看星星的？"]);
    expect(card.persona.mes_example).toContain("{{user}}");
    expect(card.persona.system_prompt).toBe("保持沉默。");
    expect(card.persona.post_history_instructions).toBe("保持角色。");
    expect(card.persona.creator_notes).toBe("作者注");
    expect(card.persona.tags).toEqual(["守卫"]);
    expect(card.persona.creator).toBe("作者");
    expect(card.persona.character_version).toBe("1.2");
    expect(card.persona.extensions?.foo).toBe("bar");
    expect(card.characterBook).toEqual(raw.data.character_book);

    // 未知字段不进入 persona
    const persona = card.persona as unknown as Record<string, unknown>;
    expect(persona).not.toHaveProperty("nickname");
    expect(persona).not.toHaveProperty("assets");
    expect(persona).not.toHaveProperty("group_only_greetings");
    expect(persona).not.toHaveProperty("customUnknownField");
    expect(persona).not.toHaveProperty("character_book");
    const personaJson = JSON.stringify(card.persona);
    expect(personaJson).not.toContain(RAW_MARKER);
    expect(personaJson).not.toContain("customUnknownField");
    expect(personaJson).not.toContain("group_only_greetings");
  });

  it("V2/V1：specVersion 与 rawCard；非字符串 spec_version 不保留", () => {
    const v2 = {
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: { name: "V2会长", description: "d" },
      rootUnknown: 1,
    };
    const c2 = toImportedCard(v2);
    expect(c2.spec).toBe("v2");
    expect(c2.specVersion).toBe("2.0");
    expect(c2.rawCard).toBe(v2);

    const v1 = { name: "V1会长", description: "d", spec_version: 2 };
    const c1 = toImportedCard(v1);
    expect(c1.spec).toBe("v1");
    expect(c1.specVersion).toBeUndefined();
    expect(c1.rawCard).toBe(v1);

    const noVersion = { name: "无版本", description: "d" };
    const c0 = toImportedCard(noVersion);
    expect(c0.spec).toBe("v1");
    expect(c0.specVersion).toBeUndefined();
    expect(c0.rawCard).toBe(noVersion);
  });
});

describe("P1-6 落库 · masters 原始卡与导入元数据", () => {
  it("V3 落库：rawCard、spec/spec_version/importedAt；persona 不含未知字段；列表不回传原始副本", () => {
    const raw = makeV3Raw();
    const card = toImportedCard(raw);
    const before = Date.now();
    const created = createMasterFromCard(db, userId, card);
    const after = Date.now();

    const row = masterRow(created.id)!;
    expect(row.cardSpec).toBe("v3");
    expect(row.cardSpecVersion).toBe("3.0");
    expect(typeof row.cardImportedAt).toBe("number");
    expect(row.cardImportedAt!).toBeGreaterThanOrEqual(before);
    expect(row.cardImportedAt!).toBeLessThanOrEqual(after);
    expect(row.cardRawJson).toBe(JSON.stringify(raw));

    const storedRaw = JSON.parse(row.cardRawJson!) as typeof raw;
    expect(storedRaw).toEqual(raw);
    expect(storedRaw.nickname).toBe("小夜");
    expect(storedRaw.assets).toEqual([{ type: "icon", uri: "data:image/png;base64,AAAA" }]);
    expect(storedRaw.group_only_greetings).toEqual(["群聊开场白"]);
    expect(storedRaw.data.customUnknownField).toEqual({ deep: ["keep", 42], flag: true });
    expect(storedRaw.data.extensions).toEqual({ foo: "bar", unknownExt: 1 });

    // persona_json 仍是已知结构，不含原始副本/未知字段
    expect(row.personaJson).not.toContain(RAW_MARKER);
    expect(row.personaJson).not.toContain("customUnknownField");
    expect(row.personaJson).not.toContain("group_only_greetings");
    expect(row.personaJson).not.toContain("data:image/png;base64,AAAA");
    const persona = JSON.parse(row.personaJson) as Record<string, unknown>;
    expect(persona).not.toHaveProperty("nickname");
    expect(persona).not.toHaveProperty("assets");
    expect(persona).not.toHaveProperty("customUnknownField");
    expect(persona.first_mes).toBe("又一个睡不着的？");
    expect((persona.extensions as Record<string, unknown>).foo).toBe("bar");

    // 列表接口只返回既有 MasterCard 字段，不带原始副本
    const listed = listSelectableMasters(db, userId).find((m) => m.id === created.id)!;
    expect(listed).toBeTruthy();
    expect(listed).not.toHaveProperty("cardRawJson");
    expect(listed).not.toHaveProperty("rawCard");
    expect(JSON.stringify(listed)).not.toContain(RAW_MARKER);
  });

  it("rawCard 缺失 / 不可序列化 → card_raw_json 为 null 且不抛错", () => {
    const noRaw = createMasterFromCard(db, userId, manualCard());
    const r0 = masterRow(noRaw.id)!;
    expect(r0.cardRawJson).toBeNull();
    expect(r0.cardSpec).toBe("v1");
    expect(r0.cardSpecVersion).toBeNull();
    expect(typeof r0.cardImportedAt).toBe("number");

    const withUndefined = createMasterFromCard(
      db,
      userId,
      manualCard({ rawCard: undefined, spec: "v2", specVersion: "2.0" }),
    );
    const r1 = masterRow(withUndefined.id)!;
    expect(r1.cardRawJson).toBeNull();
    expect(r1.cardSpec).toBe("v2");
    expect(r1.cardSpecVersion).toBe("2.0");

    const circular: Record<string, unknown> = { name: "环" };
    circular.self = circular;
    const withCircular = createMasterFromCard(db, userId, manualCard({ rawCard: circular }));
    expect(masterRow(withCircular.id)!.cardRawJson).toBeNull();

    const withBigInt = createMasterFromCard(
      db,
      userId,
      manualCard({ rawCard: { name: "大数", n: BigInt(1) } }),
    );
    expect(masterRow(withBigInt.id)!.cardRawJson).toBeNull();

    const withFn = createMasterFromCard(db, userId, manualCard({ rawCard: () => 1 }));
    expect(masterRow(withFn.id)!.cardRawJson).toBeNull();
  });

  it("超过 2MB → 只存省略占位 JSON；上限内（含临界）完整保存", () => {
    const overRaw = {
      spec: "chara_card_v3",
      spec_version: "3.0",
      nickname: "大卡",
      data: { name: "超限卡", huge: "x".repeat(CARD_RAW_MAX_CHARS + 100) },
    };
    const overJson = JSON.stringify(overRaw);
    expect(overJson.length).toBeGreaterThan(CARD_RAW_MAX_CHARS);
    const overCreated = createMasterFromCard(db, userId, toImportedCard(overRaw));
    const overRow = masterRow(overCreated.id)!;
    expect(typeof overRow.cardRawJson).toBe("string");
    expect(overRow.cardRawJson!.length).toBeLessThan(1000);
    expect(JSON.parse(overRow.cardRawJson!)).toEqual({
      __ngplus_omitted: true,
      spec: "v3",
      specVersion: "3.0",
      bytes: overJson.length,
    });
    expect(JSON.parse(overRow.cardRawJson!).bytes).toBeGreaterThan(CARD_RAW_MAX_CHARS);

    // 临界：恰好等于上限时完整保存
    const near: { spec: string; spec_version: string; data: { name: string; huge: string } } = {
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: { name: "临界卡", huge: "" },
    };
    const overhead = JSON.stringify(near).length;
    near.data.huge = "a".repeat(CARD_RAW_MAX_CHARS - overhead);
    const nearJson = JSON.stringify(near);
    expect(nearJson.length).toBe(CARD_RAW_MAX_CHARS);
    const nearCreated = createMasterFromCard(db, userId, toImportedCard(near));
    const nearRow = masterRow(nearCreated.id)!;
    expect(nearRow.cardRawJson).toBe(nearJson);
    expect(JSON.parse(nearRow.cardRawJson!).data.huge).toHaveLength(
      CARD_RAW_MAX_CHARS - overhead,
    );

    // 超过上限 1 个字符即省略
    const justOver = {
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: { name: "刚超限", huge: "a".repeat(CARD_RAW_MAX_CHARS - overhead + 1) },
    };
    const justOverJson = JSON.stringify(justOver);
    expect(justOverJson.length).toBe(CARD_RAW_MAX_CHARS + 1);
    const justOverCreated = createMasterFromCard(db, userId, toImportedCard(justOver));
    const justOverRow = masterRow(justOverCreated.id)!;
    expect(JSON.parse(justOverRow.cardRawJson!)).toEqual({
      __ngplus_omitted: true,
      spec: "v2",
      specVersion: "2.0",
      bytes: justOverJson.length,
    });
  });

  it("V2/V1 落库元数据与 rawCard", () => {
    const v2Raw = {
      spec: "chara_card_v2",
      spec_version: "2.0",
      rootUnknown: "keep",
      data: { name: "V2会长", description: "d", nickname: "v2nick" },
    };
    const v2 = createMasterFromCard(db, userId, toImportedCard(v2Raw));
    const r2 = masterRow(v2.id)!;
    expect(r2.cardSpec).toBe("v2");
    expect(r2.cardSpecVersion).toBe("2.0");
    expect(JSON.parse(r2.cardRawJson!)).toEqual(v2Raw);

    const v1Raw = { name: "V1会长", description: "d", rootUnknown: { a: 1 } };
    const v1 = createMasterFromCard(db, userId, toImportedCard(v1Raw));
    const r1 = masterRow(v1.id)!;
    expect(r1.cardSpec).toBe("v1");
    expect(r1.cardSpecVersion).toBeNull();
    expect(JSON.parse(r1.cardRawJson!)).toEqual(v1Raw);
  });
});

describe("P1-6 落库 · character_book 书级元数据", () => {
  it("source_meta_json 等于原书去掉 entries；条目与书级 config 口径不变", () => {
    const raw = makeV3Raw();
    const created = createMasterFromCard(db, userId, toImportedCard(raw));
    expect(created.worldBookEntries).toBe(2);

    const bookRow = bookRows().find((b) => b.name === "夜巡者V3的世界书")!;
    expect(bookRow).toBeDefined();
    expect(bookRow.sourceMetaJson).toBeTruthy();
    const expectedMeta = {
      name: "原始书",
      description: "书描述",
      scan_depth: 12,
      token_budget: 1600,
      recursive_scanning: true,
      extensions: { foo: 1 },
      customField: "x",
    };
    const parsedMeta = JSON.parse(bookRow.sourceMetaJson!) as Record<string, unknown>;
    expect(parsedMeta).toEqual(expectedMeta);
    expect(parsedMeta).not.toHaveProperty("entries");
    expect(getWorldBookSourceMeta(db, userId, bookRow.id)).toEqual(expectedMeta);

    // entries 仍正确落到 world_book_entries
    const entryRows = db
      .select()
      .from(worldBookEntries)
      .where(eq(worldBookEntries.bookId, bookRow.id))
      .all();
    expect(entryRows).toHaveLength(2);
    const wb = listWorldBookEntries(db, userId, created.id);
    expect(wb).toHaveLength(2);
    const wall = wb.find((e) => e.content === "城墙是旧时代留下的。")!;
    expect(wall).toBeDefined();
    expect(wall.keys).toEqual(["城墙"]);
    const star = wb.find((e) => e.content === "星空很亮。")!;
    expect(star).toBeDefined();
    expect(star.enabled).toBe(false);
    expect(star.keys).toEqual(["星"]);
    expect(star.secondaryKeys).toEqual(["夜"]);

    // P1-1 口径不变：只从 extensions 读书级配置；顶层 scan_depth 等只作为元数据保留、不自动生效
    const book = getWorldBook(db, userId, bookRow.id)!;
    expect(book.config).toEqual({ scanDepth: null, tokenBudget: null, recursiveScanning: null });
    for (const e of wb) {
      expect(e.bookScanDepth).toBeNull();
      expect(e.bookTokenBudget).toBeNull();
      expect(e.bookRecursiveScanning).toBeNull();
    }

    // getWorldBook / listWorldBooks 返回结构不新增 sourceMeta 字段
    expect(Object.keys(book).sort()).toEqual(["config", "entryCount", "id", "name"]);
    const listed = listWorldBooks(db, userId).find((b) => b.id === bookRow.id)!;
    expect(Object.keys(listed).sort()).toEqual(["config", "entryCount", "id", "name"]);
    expect(listed).not.toHaveProperty("sourceMeta");
  });

  it("extractCharacterBookMeta：非对象/空返回 null；保留未知顶层字段且不修改原对象/不深拷贝 entries", () => {
    expect(extractCharacterBookMeta(null)).toBeNull();
    expect(extractCharacterBookMeta(undefined)).toBeNull();
    expect(extractCharacterBookMeta("x")).toBeNull();
    expect(extractCharacterBookMeta(42)).toBeNull();
    expect(extractCharacterBookMeta([])).toBeNull();
    expect(extractCharacterBookMeta({})).toBeNull();
    expect(extractCharacterBookMeta({ entries: [] })).toBeNull();
    expect(extractCharacterBookMeta({ entries: [{ content: "x" }] })).toBeNull();

    const book = {
      name: "书",
      description: "描述",
      extensions: { a: 1 },
      custom: { nested: [1, 2] },
      entries: [{ content: "entry", nested: { keep: true } }],
    };
    const meta = extractCharacterBookMeta(book);
    expect(meta).toEqual({ name: "书", description: "描述", extensions: { a: 1 }, custom: { nested: [1, 2] } });
    expect(meta).not.toHaveProperty("entries");
    expect(meta!.extensions).toBe(book.extensions);
    // 不修改原对象
    expect(book.entries).toHaveLength(1);
    expect(Object.keys(book)).toContain("entries");

    // entries 内的循环引用不影响元数据提取（从不序列化 entries）
    const circularBook: Record<string, unknown> = { name: "圆环书", customField: "y" };
    circularBook.entries = [circularBook];
    expect(extractCharacterBookMeta(circularBook)).toEqual({ name: "圆环书", customField: "y" });

    // 不可 JSON 序列化的元数据字段：安全降级，丢弃坏字段、保留好字段，不抛错
    const weird = { name: "怪书", bad: BigInt(1), good: "ok" };
    expect(extractCharacterBookMeta(weird)).toEqual({ name: "怪书", good: "ok" });
    const circularMeta: Record<string, unknown> = { name: "循环元数据" };
    circularMeta.self = circularMeta;
    expect(extractCharacterBookMeta(circularMeta)).toEqual({ name: "循环元数据" });
  });

  it("extensions 里的 scan_depth/token_budget/recursive_scanning 仍驱动书级 config，同时保留元数据", () => {
    const raw = {
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: {
        name: "配置书会长",
        description: "d",
        character_book: {
          name: "配置书",
          description: "带配置",
          scan_depth: 50,
          token_budget: 500,
          recursive_scanning: false,
          extensions: {
            scan_depth: 7,
            token_budget: 800,
            recursive_scanning: false,
            foo: "bar",
          },
          entries: [],
        },
      },
    };
    createMasterFromCard(db, userId, toImportedCard(raw));
    const book = listWorldBooks(db, userId).find((b) => b.name === "配置书会长的世界书")!;
    expect(book.config).toEqual({ scanDepth: 7, tokenBudget: 800, recursiveScanning: false });
    const row = db.select().from(worldBooks).where(eq(worldBooks.id, book.id)).get()!;
    expect(JSON.parse(row.sourceMetaJson!)).toEqual({
      name: "配置书",
      description: "带配置",
      scan_depth: 50,
      token_budget: 500,
      recursive_scanning: false,
      extensions: {
        scan_depth: 7,
        token_budget: 800,
        recursive_scanning: false,
        foo: "bar",
      },
    });
  });

  it("超过上限的书级元数据存省略占位 JSON，不抛错，条目照常落库", () => {
    const m = createMasterFromCard(db, userId, manualCard({ name: "元数据大卡" }));
    const hugeBook = {
      name: "巨大元数据",
      hugeField: "x".repeat(SOURCE_META_MAX_CHARS + 10),
      entries: [{ keys: ["触发"], content: "条目内容" }],
    };
    const r = replaceMasterBookFromCharacterBook(db, userId, m.id, m.name, hugeBook);
    expect(r.entries).toBe(1);
    expect(r.config).toEqual({ scanDepth: null, tokenBudget: null, recursiveScanning: null });
    const row = db.select().from(worldBooks).where(eq(worldBooks.id, r.bookId)).get()!;
    const parsed = JSON.parse(row.sourceMetaJson!) as Record<string, unknown>;
    expect(parsed.__ngplus_omitted).toBe(true);
    expect(parsed.kind).toBe("character_book_meta");
    expect(parsed.bytes as number).toBeGreaterThan(SOURCE_META_MAX_CHARS);
    expect(row.sourceMetaJson!.length).toBeLessThan(1000);
    expect(listBookEntries(db, userId, r.bookId)).toHaveLength(1);
  });
});

describe("P1-6 删除 / 归档", () => {
  it("归档（软删除）保留 masters 行与原始元数据；仅属于它的世界书及 source_meta 随原逻辑清理", () => {
    const raw = makeV3Raw();
    const created = createMasterFromCard(db, userId, toImportedCard(raw));
    const before = masterRow(created.id)!;
    const bookRow = bookRows().find((b) => b.name === "夜巡者V3的世界书")!;
    expect(bookRow).toBeDefined();

    const res = archiveMaster(db, userId, created.id);
    expect(res.ok).toBe(true);

    // 软删除：masters 行保留，原始副本/元数据跟随行
    const after = masterRow(created.id)!;
    expect(after).toBeDefined();
    expect(after.archivedAt).not.toBeNull();
    expect(after.cardRawJson).toBe(before.cardRawJson);
    expect(after.cardSpec).toBe("v3");
    expect(after.cardSpecVersion).toBe("3.0");
    expect(after.cardImportedAt).toBe(before.cardImportedAt);
    expect(JSON.parse(after.cardRawJson!)).toEqual(raw);
    expect(listSelectableMasters(db, userId).some((m) => m.id === created.id)).toBe(false);

    // 归档会按现有逻辑删除只属于它的世界书（连同 source_meta_json 与条目）
    expect(db.select().from(worldBooks).where(eq(worldBooks.id, bookRow.id)).get()).toBeUndefined();
    expect(getWorldBookSourceMeta(db, userId, bookRow.id)).toBeNull();
    expect(
      db.select().from(worldBookEntries).where(eq(worldBookEntries.bookId, bookRow.id)).all(),
    ).toHaveLength(0);
  });

  it("永久删除 masters 行后原始副本随行消失（无额外表保存）", () => {
    const raw = makeV3Raw();
    const created = createMasterFromCard(db, userId, toImportedCard(raw));
    const rawJson = masterRow(created.id)!.cardRawJson!;
    expect(rawJson).toBe(JSON.stringify(raw));

    db.delete(masters).where(eq(masters.id, created.id)).run();
    expect(masterRow(created.id)).toBeUndefined();

    // 没有额外表/列留存原始副本：全库扫描不再出现该原始 JSON
    const client = (db as unknown as { $client: Database.Database }).$client;
    const tables = client
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as { name: string }[];
    for (const t of tables) {
      const cols = client.prepare("PRAGMA table_info(" + t.name + ")").all() as { name: string }[];
      for (const col of cols) {
        const hit = client
          .prepare(
            "SELECT COUNT(*) AS n FROM " + t.name + " WHERE CAST(" + col.name + " AS TEXT) = ?",
          )
          .get(rawJson) as { n: number };
        expect(hit.n).toBe(0);
      }
    }
  });
});

describe("P1-6 翻译链路", () => {
  it("translateImportedCard 重建对象时保留 rawCard/specVersion，原始副本不被译文覆盖", async () => {
    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    };
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: "译文" }],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      }),
    }) as unknown as LanguageModel;
    const raw = {
      spec: "chara_card_v3",
      spec_version: "3.0",
      nickname: "Nick",
      assets: [{ type: "icon", uri: "data:image/png;base64,AAAA" }],
      group_only_greetings: ["Group hello"],
      data: {
        name: "Seraphina",
        description: "A guardian of the night.",
        extensions: { foo: "bar" },
        character_book: {
          name: "Book",
          description: "Book desc",
          extensions: { foo: 1 },
          entries: [{ keys: ["night"], content: "The night is cold." }],
        },
      },
    };
    const card = toImportedCard(raw);
    const out = await translateImportedCard(model, card);
    expect(out.card.rawCard).toBe(raw);
    expect(out.card.specVersion).toBe("3.0");
    expect(out.card.spec).toBe("v3");
    expect(out.card.persona.description).toBe("译文");
    const book = out.card.characterBook as {
      name: string;
      description: string;
      entries: { content: string }[];
    };
    expect(book).not.toBe(card.characterBook);
    expect(book.name).toBe("Book");
    expect(book.description).toBe("Book desc");
    expect(book.entries[0].content).toBe("译文");
    // opaque 原始副本保持导入时的原值，不随译文改写
    expect((out.card.rawCard as typeof raw).data.description).toBe("A guardian of the night.");
    expect((out.card.rawCard as typeof raw).data.character_book.entries[0].content).toBe(
      "The night is cold.",
    );
    expect(JSON.stringify(out.card.rawCard)).toEqual(JSON.stringify(raw));
  });
});

describe("P1-6 迁移", () => {
  it("旧库幂等迁移补齐可空列、老数据为 NULL，且保留既有 wb 三列", () => {
    const oldDdl = DDL.replace(
      "  -- P1-6 原始卡 opaque 副本（JSON；超限为省略占位对象）\n  card_raw_json TEXT,\n  -- P1-6 原始卡 spec（v1/v2/v3）、顶层 spec_version、导入毫秒时间戳\n  card_spec TEXT,\n  card_spec_version TEXT,\n  card_imported_at INTEGER,\n",
      "",
    ).replace(
      "  -- P1-6 原始 character_book 书级元数据（去掉 entries 的 JSON）\n  source_meta_json TEXT,\n",
      "",
    );
    expect(oldDdl).not.toContain("card_raw_json");
    expect(oldDdl).not.toContain("source_meta_json");

    const sqlite = new Database(":memory:");
    try {
      sqlite.exec(oldDdl);
      sqlite
        .prepare("INSERT INTO masters (id, name, persona_json, created_at) VALUES (?, ?, ?, ?)")
        .run("legacy_master", "旧会长", "{}", Date.now());
      sqlite
        .prepare("INSERT INTO world_books (id, user_id, name, scan_depth, created_at) VALUES (?, ?, ?, ?, ?)")
        .run("legacy_book", "u", "旧书", 9, Date.now());

      applyMigrations(sqlite);
      expect(() => applyMigrations(sqlite)).not.toThrow();

      const masterInfo = sqlite.prepare("PRAGMA table_info(masters)").all() as {
        name: string;
        notnull: number;
      }[];
      for (const col of ["card_raw_json", "card_spec", "card_spec_version", "card_imported_at"]) {
        const info = masterInfo.filter((c) => c.name === col);
        expect(info).toHaveLength(1);
        expect(info[0].notnull).toBe(0);
      }
      const bookInfo = sqlite.prepare("PRAGMA table_info(world_books)").all() as {
        name: string;
        notnull: number;
      }[];
      expect(bookInfo.find((c) => c.name === "source_meta_json")?.notnull).toBe(0);
      for (const col of ["scan_depth", "token_budget", "recursive_scanning"]) {
        expect(bookInfo.some((c) => c.name === col)).toBe(true);
      }

      const legacyMaster = sqlite
        .prepare(
          "SELECT card_raw_json, card_spec, card_spec_version, card_imported_at FROM masters WHERE id = ?",
        )
        .get("legacy_master") as Record<string, unknown>;
      expect(legacyMaster).toEqual({
        card_raw_json: null,
        card_spec: null,
        card_spec_version: null,
        card_imported_at: null,
      });
      const legacyBook = sqlite
        .prepare("SELECT scan_depth, source_meta_json FROM world_books WHERE id = ?")
        .get("legacy_book") as { scan_depth: number | null; source_meta_json: string | null };
      expect(legacyBook.scan_depth).toBe(9);
      expect(legacyBook.source_meta_json).toBeNull();
    } finally {
      sqlite.close();
    }
  });
});
