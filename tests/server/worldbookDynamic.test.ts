import { describe, it, expect, beforeEach, vi } from "vitest";
import Database from "better-sqlite3";
import type { Db } from "../../src/server/db";
import { chatLog, worldbookSessionState } from "../../src/server/db/schema";
import { createTestDb } from "../llm/helpers";
import {
  activateWorldBook,
  convertCharacterBook,
  normalizeWorldBookDuration,
  normalizeWorldBookGroup,
  normalizeWorldBookProbability,
  normalizeWorldBookSelectiveLogic,
  readWorldBookDynamics,
  type WorldBookEntry,
  type WorldBookEntryState,
} from "../../src/server/worldbook";
import {
  clearSessionWorldbookState,
  countSessionUserTurns,
  loadSessionWorldbookState,
  MAX_WORLDBOOK_SESSION_STATE,
  saveSessionWorldbookState,
} from "../../src/server/tavern/worldbookRuntime";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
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

const hit = (word = "暗号") => [{ role: "user", content: word }];
const miss = () => [{ role: "user", content: "无关的话" }];

describe("P1-2 动态世界书 · sticky", () => {
  it("sticky=2：turn0 触发，turn1/2 无 key 仍自动激活，turn3 不激活", () => {
    const e = entry({ id: "s", keys: ["暗号"], content: "STICKY_BODY", extensions: { sticky: 2 } });

    let r = activateWorldBook([e], { messages: hit(), turn: 0 });
    expect(r.activated).toEqual(["s"]);
    expect(r.state.s).toEqual({ lastTriggerTurn: 0, stickyUntilTurn: 2, cooldownUntilTurn: 2 });

    for (const turn of [1, 2]) {
      r = activateWorldBook([e], { messages: miss(), turn, state: r.state });
      expect(r.activated).toEqual(["s"]);
      // sticky 自动激活不改写 state（不延长）
      expect(r.state.s).toEqual({ lastTriggerTurn: 0, stickyUntilTurn: 2, cooldownUntilTurn: 2 });
    }

    r = activateWorldBook([e], { messages: miss(), turn: 3, state: r.state });
    expect(r.activated).toEqual([]);

    // 冷却为 0：turn3 再命中 key 可重新触发
    r = activateWorldBook([e], { messages: hit(), turn: 3, state: r.state });
    expect(r.activated).toEqual(["s"]);
    expect(r.state.s).toEqual({ lastTriggerTurn: 3, stickyUntilTurn: 5, cooldownUntilTurn: 5 });
  });

  it("sticky 自动激活仍受预算检查；下一轮预算恢复可再次激活", () => {
    // 100 字 → 估算 50 token
    const e = entry({
      id: "s",
      keys: ["暗号"],
      content: "x".repeat(100),
      extensions: { sticky: 2 },
    });
    let r = activateWorldBook([e], { messages: hit(), turn: 0, budgetTokens: 50 });
    expect(r.activated).toEqual(["s"]);

    r = activateWorldBook([e], { messages: [], turn: 1, state: r.state, budgetTokens: 10 });
    expect(r.activated).toEqual([]);

    r = activateWorldBook([e], { messages: [], turn: 2, state: r.state, budgetTokens: 50 });
    expect(r.activated).toEqual(["s"]);
  });

  it("sticky 期间再次命中 key 不延长 sticky", () => {
    const e = entry({ id: "s", keys: ["暗号"], content: "STICKY", extensions: { sticky: 2 } });
    let r = activateWorldBook([e], { messages: hit(), turn: 0 });
    r = activateWorldBook([e], { messages: hit(), turn: 1, state: r.state });
    expect(r.state.s).toEqual({ lastTriggerTurn: 0, stickyUntilTurn: 2, cooldownUntilTurn: 2 });
    // 若被延长到 turn3，这里应仍激活；实际不延长 → turn3 无 key 不激活
    expect(activateWorldBook([e], { messages: miss(), turn: 3, state: r.state }).activated).toEqual([]);
  });

  it("禁用条目不因 sticky 状态激活", () => {
    const e = entry({ id: "s", constant: true, content: "X", enabled: false });
    const state = { s: { lastTriggerTurn: 0, stickyUntilTurn: 5, cooldownUntilTurn: 5 } };
    expect(activateWorldBook([e], { messages: [], turn: 1, state }).activated).toEqual([]);
  });
});

describe("P1-2 动态世界书 · cooldown / delay", () => {
  it("cooldown=3：turn0 触发，turn1/2/3 命中 key 也不激活，turn4 可再次触发", () => {
    const e = entry({ id: "c", keys: ["暗号"], content: "COOL", extensions: { cooldown: 3 } });
    let r = activateWorldBook([e], { messages: hit(), turn: 0 });
    expect(r.activated).toEqual(["c"]);
    expect(r.state.c).toEqual({ lastTriggerTurn: 0, stickyUntilTurn: 0, cooldownUntilTurn: 3 });

    for (const turn of [1, 2, 3]) {
      r = activateWorldBook([e], { messages: hit(), turn, state: r.state });
      expect(r.activated).toEqual([]);
      expect(r.state.c).toEqual({ lastTriggerTurn: 0, stickyUntilTurn: 0, cooldownUntilTurn: 3 });
    }

    r = activateWorldBook([e], { messages: hit(), turn: 4, state: r.state });
    expect(r.activated).toEqual(["c"]);
    expect(r.state.c).toEqual({ lastTriggerTurn: 4, stickyUntilTurn: 4, cooldownUntilTurn: 7 });
  });

  it("sticky=2 + cooldown=3：sticky 2 回合 → 冷却 3 回合 → 再下一回合恢复", () => {
    const e = entry({
      id: "sc",
      keys: ["暗号"],
      content: "SC",
      extensions: { sticky: 2, cooldown: 3 },
    });
    let r = activateWorldBook([e], { messages: hit(), turn: 0 });
    expect(r.activated).toEqual(["sc"]);
    expect(r.state.sc).toEqual({ lastTriggerTurn: 0, stickyUntilTurn: 2, cooldownUntilTurn: 5 });

    for (const turn of [1, 2]) {
      r = activateWorldBook([e], { messages: miss(), turn, state: r.state });
      expect(r.activated).toEqual(["sc"]);
    }
    for (const turn of [3, 4, 5]) {
      r = activateWorldBook([e], { messages: hit(), turn, state: r.state });
      expect(r.activated).toEqual([]);
    }
    r = activateWorldBook([e], { messages: hit(), turn: 6, state: r.state });
    expect(r.activated).toEqual(["sc"]);
    expect(r.state.sc).toEqual({ lastTriggerTurn: 6, stickyUntilTurn: 8, cooldownUntilTurn: 11 });
  });

  it("delay=1：turn0 不激活（constant 也不行），turn1 可激活", () => {
    const e = entry({ id: "d", constant: true, content: "DELAYED", extensions: { delay: 1 } });
    let r = activateWorldBook([e], { messages: [], turn: 0 });
    expect(r.activated).toEqual([]);
    expect(r.state).toEqual({});

    r = activateWorldBook([e], { messages: [], turn: 1, state: r.state });
    expect(r.activated).toEqual(["d"]);
    expect(r.state.d).toEqual({ lastTriggerTurn: 1, stickyUntilTurn: 1, cooldownUntilTurn: 1 });
  });

  it("delay 只在从未触发（无 state）时生效：已有 sticky 状态时按 sticky 优先", () => {
    const e = entry({
      id: "d",
      constant: true,
      content: "D",
      extensions: { delay: 5, sticky: 2 },
    });
    const state = { d: { lastTriggerTurn: 0, stickyUntilTurn: 2, cooldownUntilTurn: 2 } };
    expect(activateWorldBook([e], { messages: [], turn: 1, state }).activated).toEqual(["d"]);
  });
});

describe("P1-2 动态世界书 · probability", () => {
  it("probability=0 从不过、100 恒过（即使 random 返回边界值）", () => {
    const zero = entry({ id: "z", constant: true, content: "Z", extensions: { probability: 0 } });
    let r = activateWorldBook([zero], { messages: [], turn: 0, random: () => 0 });
    expect(r.activated).toEqual([]);
    expect(r.state).toEqual({});

    const hundred = entry({ id: "h", constant: true, content: "H", extensions: { probability: 100 } });
    r = activateWorldBook([hundred], { messages: [], turn: 0, random: () => 1 });
    expect(r.activated).toEqual(["h"]);
  });

  it("中间值用 random()*100 < probability 判定边界；不触发的回合不写 state", () => {
    const e = entry({ id: "p", constant: true, content: "P", extensions: { probability: 50 } });
    expect(activateWorldBook([e], { messages: [], turn: 0, random: () => 0.4999 }).activated).toEqual([
      "p",
    ]);
    const fail = activateWorldBook([e], { messages: [], turn: 0, random: () => 0.5 });
    expect(fail.activated).toEqual([]);
    expect(fail.state).toEqual({});
    expect(activateWorldBook([e], { messages: [], turn: 0, random: () => 0.99 }).activated).toEqual(
      [],
    );
    expect(activateWorldBook([e], { messages: [], turn: 0, random: () => 0 }).activated).toEqual(["p"]);
  });

  it("probability 每回合每条目只掷一次（递归多轮不重掷）", () => {
    const p = entry({ id: "p", constant: true, content: "P", extensions: { probability: 50 } });
    const a = entry({ id: "a", keys: ["暗号"], content: "暗号 A", insertionOrder: 1 });
    const b = entry({ id: "b", keys: ["暗号"], content: "B", insertionOrder: 2 });
    let calls = 0;
    const r = activateWorldBook([a, p, b], {
      messages: hit(),
      turn: 0,
      random: () => {
        calls++;
        return 0.99; // 50% 判定失败
      },
    });
    expect(r.activated).toEqual(["a", "b"]);
    expect(calls).toBe(1);
  });

  it("sticky 自动激活不再掷 random", () => {
    const e = entry({
      id: "s",
      keys: ["暗号"],
      content: "S",
      extensions: { sticky: 1, probability: 50 },
    });
    let r = activateWorldBook([e], { messages: hit(), turn: 0, random: () => 0 });
    expect(r.activated).toEqual(["s"]);

    let calls = 0;
    r = activateWorldBook([e], {
      messages: miss(),
      turn: 1,
      state: r.state,
      random: () => {
        calls++;
        return 0.99;
      },
    });
    expect(r.activated).toEqual(["s"]);
    expect(calls).toBe(0);
  });

  it("random 未注入时默认值可用，旧行为不变（默认 probability=100 恒过）", () => {
    const spy = vi.spyOn(Math, "random");
    const e = entry({ id: "old", constant: true, content: "OLD" });
    const r = activateWorldBook([e], { messages: [] });
    expect(r.activated).toEqual(["old"]);
    expect(r.state.old).toEqual({ lastTriggerTurn: 0, stickyUntilTurn: 0, cooldownUntilTurn: 0 });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("P1-2 动态世界书 · group / priority", () => {
  it("同组只激活一个：priority 降序 → insertionOrder 升序 → id 升序", () => {
    const byPriority = activateWorldBook(
      [
        entry({ id: "low", constant: true, content: "LOW", priority: 1, extensions: { group: "g" } }),
        entry({ id: "high", constant: true, content: "HIGH", priority: 10, extensions: { group: "g" } }),
      ],
      { messages: [] },
    );
    expect(byPriority.activated).toEqual(["high"]);

    const byOrder = activateWorldBook(
      [
        entry({ id: "a", constant: true, content: "A", insertionOrder: 2, priority: 5, extensions: { group: "g" } }),
        entry({ id: "b", constant: true, content: "B", insertionOrder: 1, priority: 5, extensions: { group: "g" } }),
      ],
      { messages: [] },
    );
    expect(byOrder.activated).toEqual(["b"]);

    const byId = activateWorldBook(
      [
        entry({ id: "b", constant: true, content: "B", priority: 5, extensions: { group: "g" } }),
        entry({ id: "a", constant: true, content: "A", priority: 5, extensions: { group: "g" } }),
      ],
      { messages: [] },
    );
    expect(byId.activated).toEqual(["a"]);
  });

  it("extensions.priority 在 entry.priority 为 null 时生效", () => {
    const r = activateWorldBook(
      [
        entry({ id: "low", constant: true, content: "LOW", priority: null, extensions: { group: "g", priority: 1 } }),
        entry({ id: "high", constant: true, content: "HIGH", priority: null, extensions: { group: "g", priority: 9 } }),
      ],
      { messages: [] },
    );
    expect(r.activated).toEqual(["high"]);
  });

  it("组内首选超预算时尝试下一候选；全组都不满足则无激活", () => {
    const big = entry({
      id: "big",
      constant: true,
      content: "x".repeat(200), // cost 100
      priority: 100,
      extensions: { group: "g" },
    });
    const small = entry({
      id: "small",
      constant: true,
      content: "x".repeat(20), // cost 10
      priority: 1,
      extensions: { group: "g" },
    });
    expect(activateWorldBook([big, small], { messages: [], budgetTokens: 20 }).activated).toEqual([
      "small",
    ]);
    expect(activateWorldBook([big, small], { messages: [], budgetTokens: 5 }).activated).toEqual([]);
  });

  it("不同组互不影响；空 group 不分组（全部按原有顺序激活）", () => {
    const r = activateWorldBook(
      [
        entry({ id: "a1", constant: true, content: "A1", extensions: { group: "A" } }),
        entry({ id: "a2", constant: true, content: "A2", extensions: { group: "A" } }),
        entry({ id: "b1", constant: true, content: "B1", extensions: { group: "B" } }),
        entry({ id: "b2", constant: true, content: "B2", extensions: { group: "B" } }),
      ],
      { messages: [] },
    );
    expect(r.activated).toHaveLength(2);
    expect(r.activated.filter((id) => id.startsWith("a"))).toHaveLength(1);
    expect(r.activated.filter((id) => id.startsWith("b"))).toHaveLength(1);

    const ungrouped = activateWorldBook(
      [
        entry({ id: "u1", constant: true, content: "U1", extensions: { group: "   " } }),
        entry({ id: "u2", constant: true, content: "U2", extensions: { group: "" } }),
      ],
      { messages: [] },
    );
    expect(ungrouped.activated).toEqual(["u1", "u2"]);
  });

  it("每回合每组至多一个，跨递归轮次也成立", () => {
    const g1 = entry({
      id: "g1",
      keys: ["暗号"],
      content: "暗号提到宝箱",
      priority: 10,
      insertionOrder: 1,
      extensions: { group: "g" },
    });
    const g2 = entry({
      id: "g2",
      keys: ["宝箱"],
      content: "G2",
      priority: 1,
      insertionOrder: 2,
      extensions: { group: "g" },
    });
    const r = activateWorldBook([g1, g2], { messages: hit() });
    expect(r.activated).toEqual(["g1"]);
  });

  it("priority 不改变全局 insertion_order 顺序（未分组条目照常按原顺序）", () => {
    const r = activateWorldBook(
      [
        entry({ id: "first", constant: true, content: "FIRST", insertionOrder: 1, priority: 0 }),
        entry({ id: "second", constant: true, content: "SECOND", insertionOrder: 2, priority: 999 }),
      ],
      { messages: [] },
    );
    expect(r.activated).toEqual(["first", "second"]);
    expect(r.before).toBe("FIRST\nSECOND");
  });

  it("分组选择可复现（同输入同结果，不依赖随机）", () => {
    const entries = [
      entry({ id: "x", constant: true, content: "X", priority: 3, extensions: { group: "g" } }),
      entry({ id: "y", constant: true, content: "Y", priority: 3, extensions: { group: "g" } }),
    ];
    const a = activateWorldBook(entries, { messages: [] });
    const b = activateWorldBook(entries, { messages: [] });
    expect(a.activated).toEqual(b.activated);
    expect(a.activated).toEqual(["x"]);
  });
});

describe("P1-2 动态世界书 · selectiveLogic", () => {
  const cases: [number, string, boolean][] = [
    [0, "主", false],
    [0, "主 副A", true],
    [0, "主 副B", true],
    [0, "主 副A 副B", true],
    [1, "主", true],
    [1, "主 副A", false],
    [1, "主 副A 副B", false],
    [2, "主", true],
    [2, "主 副A", true],
    [2, "主 副B", true],
    [2, "主 副A 副B", false],
    [3, "主", false],
    [3, "主 副A", false],
    [3, "主 副A 副B", true],
  ];

  it.each(cases)("logic=%i，输入 %s → %s", (logic, content, expected) => {
    const e = entry({
      id: "e",
      keys: ["主"],
      secondaryKeys: ["副A", "副B"],
      selective: true,
      content: "HIT",
      extensions: { selectiveLogic: logic },
    });
    const r = activateWorldBook([e], { messages: [{ role: "user", content }] });
    expect(r.activated.includes("e")).toBe(expected);
  });

  it("无 secondary 时忽略 selectiveLogic；非 selective 时也忽略", () => {
    const noSecondary = entry({
      id: "ns",
      keys: ["主"],
      selective: true,
      secondaryKeys: [],
      content: "NS",
      extensions: { selectiveLogic: 3 },
    });
    expect(
      activateWorldBook([noSecondary], { messages: [{ role: "user", content: "主" }] }).activated,
    ).toEqual(["ns"]);

    const notSelective = entry({
      id: "nsel",
      keys: ["主"],
      selective: false,
      secondaryKeys: ["副A"],
      content: "N",
      extensions: { selectiveLogic: 3 },
    });
    expect(
      activateWorldBook([notSelective], { messages: [{ role: "user", content: "主" }] }).activated,
    ).toEqual(["nsel"]);
  });
});

describe("P1-2 动态世界书 · 非法配置与默认值", () => {
  it("归一化：probability / duration / selectiveLogic / group", () => {
    expect(normalizeWorldBookProbability(undefined)).toBe(100);
    expect(normalizeWorldBookProbability(NaN)).toBe(100);
    expect(normalizeWorldBookProbability(Infinity)).toBe(100);
    expect(normalizeWorldBookProbability("50")).toBe(100);
    expect(normalizeWorldBookProbability(-5)).toBe(0);
    expect(normalizeWorldBookProbability(200)).toBe(100);
    expect(normalizeWorldBookProbability(37.5)).toBe(37.5);

    expect(normalizeWorldBookDuration(undefined)).toBe(0);
    expect(normalizeWorldBookDuration(-1)).toBe(0);
    expect(normalizeWorldBookDuration("2")).toBe(0);
    expect(normalizeWorldBookDuration(NaN)).toBe(0);
    expect(normalizeWorldBookDuration(1.9)).toBe(1);
    expect(normalizeWorldBookDuration(99999)).toBe(1000);

    expect(normalizeWorldBookSelectiveLogic(0)).toBe(0);
    expect(normalizeWorldBookSelectiveLogic(3)).toBe(3);
    expect(normalizeWorldBookSelectiveLogic(4)).toBe(0);
    expect(normalizeWorldBookSelectiveLogic(1.5)).toBe(0);
    expect(normalizeWorldBookSelectiveLogic("2")).toBe(0);

    expect(normalizeWorldBookGroup(" g ")).toBe("g");
    expect(normalizeWorldBookGroup("   ")).toBe(null);
    expect(normalizeWorldBookGroup(123)).toBe(null);
  });

  it("readWorldBookDynamics 默认值；priority 兼容 entry/extensions", () => {
    expect(readWorldBookDynamics(entry({}))).toEqual({
      probability: 100,
      group: null,
      sticky: 0,
      cooldown: 0,
      delay: 0,
      selectiveLogic: 0,
      priority: 0,
    });
    expect(readWorldBookDynamics(entry({ priority: null, extensions: { priority: 7 } })).priority).toBe(7);
    expect(readWorldBookDynamics(entry({ priority: 3, extensions: { priority: 7 } })).priority).toBe(3);
    expect(readWorldBookDynamics(entry({ priority: null, extensions: { priority: "7" } })).priority).toBe(0);
  });

  it("非法配置不抛且按默认/clamp 处理", () => {
    const weird = entry({
      id: "w",
      constant: true,
      content: "W",
      extensions: {
        probability: NaN,
        group: 123,
        sticky: -1,
        cooldown: "3",
        delay: "abc",
        selectiveLogic: 99,
      },
    });
    expect(() => activateWorldBook([weird], { messages: [] })).not.toThrow();
    const r = activateWorldBook([weird], { messages: [] });
    expect(r.activated).toEqual(["w"]); // probability NaN→100；group 非 string→不分组；sticky -1→0
    expect(r.state.w).toEqual({ lastTriggerTurn: 0, stickyUntilTurn: 0, cooldownUntilTurn: 0 });

    const p200 = entry({ id: "p200", constant: true, content: "P", extensions: { probability: 200 } });
    expect(activateWorldBook([p200], { messages: [] }).activated).toEqual(["p200"]);
    const pneg = entry({ id: "pneg", constant: true, content: "P", extensions: { probability: -10 } });
    expect(activateWorldBook([pneg], { messages: [] }).activated).toEqual([]);
    const sticky = entry({ id: "st", constant: true, content: "S", extensions: { sticky: 99999 } });
    expect(activateWorldBook([sticky], { messages: [] }).state.st.stickyUntilTurn).toBe(1000);
  });

  it("convertCharacterBook：顶层动态字段在 extensions 缺失时补入，已有值优先，其他行为不变", () => {
    const inserts = convertCharacterBook({
      entries: [
        {
          keys: ["k"],
          content: "c",
          priority: 12,
          probability: 40,
          group: " 群 ",
          sticky: 2,
          cooldown: 3,
          delay: 1,
          selectiveLogic: 2,
          extensions: { probability: 80, keep: true, depth: 6 },
        },
        { keys: ["k2"], content: "c2", sticky: 1 },
      ],
    });
    expect(inserts[0].extensions).toMatchObject({
      probability: 80, // extensions 已有值优先，不被顶层 40 覆盖
      group: " 群 ",
      sticky: 2,
      cooldown: 3,
      delay: 1,
      selectiveLogic: 2,
      keep: true,
      depth: 6,
      cc_index: 0,
    });
    expect(inserts[0].priority).toBe(12);
    expect(inserts[0].depth).toBe(6);
    expect(inserts[1].extensions).toMatchObject({ sticky: 1, cc_index: 1 });
    expect(inserts[1].extensions?.probability).toBeUndefined();

    const dyn = readWorldBookDynamics({ priority: null, extensions: inserts[0].extensions! });
    expect(dyn).toMatchObject({
      probability: 80,
      group: "群",
      sticky: 2,
      cooldown: 3,
      delay: 1,
      selectiveLogic: 2,
    });
  });
});

describe("P1-2 会话状态 · DB service", () => {
  it("表存在：列、联合主键与 user/session 索引", () => {
    const client = (db as unknown as { $client: Database.Database }).$client;
    const cols = client.prepare("PRAGMA table_info(worldbook_session_state)").all() as {
      name: string;
      pk: number;
    }[];
    expect(cols.map((c) => c.name)).toEqual([
      "session_id",
      "user_id",
      "entry_id",
      "last_trigger_turn",
      "sticky_until_turn",
      "cooldown_until_turn",
      "updated_at",
    ]);
    expect(cols.filter((c) => c.pk > 0).map((c) => c.name)).toEqual(["session_id", "entry_id"]);
    const idx = client.prepare("PRAGMA index_list(worldbook_session_state)").all() as {
      name: string;
    }[];
    expect(idx.some((i) => i.name === "idx_worldbook_session_state_user_session")).toBe(true);
  });

  it("save/load roundtrip 且幂等；同 entryId 在两个 session 互不影响", () => {
    const s1: WorldBookEntryState = {
      lastTriggerTurn: 1,
      stickyUntilTurn: 3,
      cooldownUntilTurn: 5,
    };
    saveSessionWorldbookState(db, userId, "s1", { e1: s1 }, 1);
    saveSessionWorldbookState(
      db,
      userId,
      "s2",
      { e1: { lastTriggerTurn: 0, stickyUntilTurn: 0, cooldownUntilTurn: 0 } },
      0,
    );
    expect(loadSessionWorldbookState(db, userId, "s1")).toEqual({ e1: s1 });
    expect(loadSessionWorldbookState(db, userId, "s2")).toEqual({
      e1: { lastTriggerTurn: 0, stickyUntilTurn: 0, cooldownUntilTurn: 0 },
    });
    // 另一个 user 读不到
    expect(loadSessionWorldbookState(db, "other-user", "s1")).toEqual({});

    // 幂等 upsert（不新增行）
    const s1b: WorldBookEntryState = {
      lastTriggerTurn: 2,
      stickyUntilTurn: 4,
      cooldownUntilTurn: 6,
    };
    saveSessionWorldbookState(db, userId, "s1", { e1: s1b }, 2);
    saveSessionWorldbookState(db, userId, "s1", { e1: s1b }, 2);
    expect(loadSessionWorldbookState(db, userId, "s1")).toEqual({ e1: s1b });
    expect(db.select().from(worldbookSessionState).all()).toHaveLength(2);
  });

  it("过期清理：sticky/cooldown 都结束且非本轮触发的旧条目被清；本轮触发的保留", () => {
    saveSessionWorldbookState(
      db,
      userId,
      "s",
      {
        expired: { lastTriggerTurn: 0, stickyUntilTurn: 2, cooldownUntilTurn: 2 },
        cooled: { lastTriggerTurn: 0, stickyUntilTurn: 0, cooldownUntilTurn: 5 },
        fresh: { lastTriggerTurn: 3, stickyUntilTurn: 3, cooldownUntilTurn: 3 },
      },
      3,
    );
    const got = loadSessionWorldbookState(db, userId, "s");
    expect(got.expired).toBeUndefined();
    expect(got.cooled).toBeDefined();
    expect(got.fresh).toBeDefined(); // lastTriggerTurn === turn → 本轮触发，保留
  });

  it("next 中不再出现的条目会被删掉（权威覆盖）", () => {
    const s: WorldBookEntryState = {
      lastTriggerTurn: 5,
      stickyUntilTurn: 10,
      cooldownUntilTurn: 10,
    };
    saveSessionWorldbookState(db, userId, "s", { a: s, b: s }, 5);
    saveSessionWorldbookState(db, userId, "s", { a: s }, 5);
    expect(loadSessionWorldbookState(db, userId, "s")).toEqual({ a: s });
  });

  it("每会话最多保留 500 条，超出按最近触发保留", () => {
    const next: Record<string, WorldBookEntryState> = {};
    for (let i = 0; i < 510; i++) {
      next["e" + i] = {
        lastTriggerTurn: i,
        stickyUntilTurn: i + 1000,
        cooldownUntilTurn: i + 1000,
      };
    }
    saveSessionWorldbookState(db, userId, "s", next, 600);
    const got = loadSessionWorldbookState(db, userId, "s");
    expect(Object.keys(got)).toHaveLength(MAX_WORLDBOOK_SESSION_STATE);
    expect(got.e0).toBeUndefined();
    expect(got.e9).toBeUndefined();
    expect(got.e10).toBeDefined();
    expect(got.e509).toBeDefined();
  });

  it("clear 只清当前 user+session", () => {
    const s: WorldBookEntryState = {
      lastTriggerTurn: 0,
      stickyUntilTurn: 5,
      cooldownUntilTurn: 5,
    };
    saveSessionWorldbookState(db, userId, "s1", { e: s }, 0);
    saveSessionWorldbookState(db, userId, "s2", { e: s }, 0);
    expect(clearSessionWorldbookState(db, userId, "s1")).toBe(1);
    expect(loadSessionWorldbookState(db, userId, "s1")).toEqual({});
    expect(loadSessionWorldbookState(db, userId, "s2")).toEqual({ e: s });
  });

  it("countSessionUserTurns：只数该 user + mode=chat + session + role=user", () => {
    const now = Date.now();
    db.insert(chatLog)
      .values([
        { id: "m1", userId, role: "user", content: "u1", mode: "chat", sessionId: "s1", createdAt: now },
        { id: "m2", userId, role: "master", content: "a", mode: "chat", sessionId: "s1", createdAt: now },
        { id: "m3", userId, role: "user", content: "u2", mode: "chat", sessionId: "s1", createdAt: now },
        { id: "m4", userId, role: "user", content: "u3", mode: "chat", sessionId: "s2", createdAt: now },
        { id: "m5", userId, role: "user", content: "q", mode: "quest", sessionId: null, createdAt: now },
        { id: "m6", userId, role: "user", content: "q2", mode: "quest", sessionId: "s1", createdAt: now },
        { id: "m7", userId: "other", role: "user", content: "o", mode: "chat", sessionId: "s1", createdAt: now },
      ])
      .run();
    expect(countSessionUserTurns(db, userId, "s1")).toBe(2);
    expect(countSessionUserTurns(db, userId, "s2")).toBe(1);
    expect(countSessionUserTurns(db, userId, "nope")).toBe(0);
  });

  it("activation.state 可直接 save，下一回合 load 后继续 sticky", () => {
    const e = entry({ id: "s", keys: ["暗号"], content: "S", extensions: { sticky: 2 } });
    let r = activateWorldBook([e], { messages: hit(), turn: 0 });
    saveSessionWorldbookState(db, userId, "sess", r.state, 0);
    r = activateWorldBook([e], {
      messages: miss(),
      turn: 1,
      state: loadSessionWorldbookState(db, userId, "sess"),
    });
    expect(r.activated).toEqual(["s"]);
  });
});
