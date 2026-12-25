import { describe, expect, it, vi } from "vitest";
import { expandTavernMacros, type MacroRuntime } from "@/lib/tavern/macros";

const at = (value: number): MacroRuntime => ({ random: () => value });

function sequence(values: number[]): () => number {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

const FIXED_NOW = new Date("2024-03-03T20:30:15.000Z");
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

describe("expandTavernMacros · random", () => {
  it("接受单冒号与双冒号、参数逐项 trim、宏名大小写不敏感", () => {
    expect(expandTavernMacros("{{random::a, b ,c}}", at(0))).toBe("a");
    expect(expandTavernMacros("{{random::a, b ,c}}", at(0.5))).toBe("b");
    expect(expandTavernMacros("{{random:a, b,c}}", at(0.999999))).toBe("c");
    expect(expandTavernMacros("{{RANDOM:: a , b }}", at(0.99))).toBe("b");
    expect(expandTavernMacros("前缀 {{random::甲,乙}} 后缀", at(0.9))).toBe("前缀 乙 后缀");
  });

  it("随机源边界：0 取第一个，0.999999 取最后一个；越界/非有限回退第一个", () => {
    for (const value of [-0.1, 1, 2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(expandTavernMacros("{{random::a,b,c}}", at(value))).toBe("a");
    }
    expect(expandTavernMacros("{{random::a,b,c}}", { random: () => { throw new Error("boom"); } })).toBe("a");
  });

  it("没有 random 运行时用 Math.random", () => {
    const spy = vi.spyOn(Math, "random").mockReturnValue(0.999999);
    try {
      expect(expandTavernMacros("{{random::a,b}}")).toBe("b");
    } finally {
      spy.mockRestore();
    }
  });

  it("保留空字符串候选，最多 50 个候选，超过保留原样", () => {
    expect(expandTavernMacros("{{random::a,,c}}", at(0.5))).toBe("");
    const fifty = Array.from({ length: 50 }, (_, i) => `c${i}`).join(",");
    expect(expandTavernMacros(`{{random::${fifty}}}`, at(0.999999))).toBe("c49");
    const fiftyOne = Array.from({ length: 51 }, (_, i) => `c${i}`).join(",");
    const tooMany = `{{random::${fiftyOne}}}`;
    expect(expandTavernMacros(tooMany, at(0.5))).toBe(tooMany);
  });

  it("非法/缺失参数/未知宏原样保留", () => {
    const invalid = [
      "{{random}}",
      "{{random:}}",
      "{{random::}}",
      "{{random:::a}}",
      "{{random::a,b",
      "{{ random }}",
      "{{foo}}",
      "{{user}}",
    ];
    for (const text of invalid) {
      expect(expandTavernMacros(text, at(0.5))).toBe(text);
    }
  });
});

describe("expandTavernMacros · pick", () => {
  it("同一 seed + 同一 args 始终得到同一结果（FNV-1a 32-bit）", () => {
    const args = "alpha,beta,gamma";
    const candidates = args.split(",");
    for (const seed of ["seed-1", "seed-2", "seed-3", "seed-4", "seed-5"]) {
      const expected = candidates[fnv1a32(`${seed}\u0000${args}`) % candidates.length];
      const runtime: MacroRuntime = {
        seed,
        random: () => { throw new Error("seed 命中时不应该调用 random"); },
      };
      expect(expandTavernMacros("{{pick::alpha,beta,gamma}}", runtime)).toBe(expected);
      expect(expandTavernMacros("{{pick:alpha,beta,gamma}}", runtime)).toBe(expected);
    }
  });

  it("不同 seed / 不同 args 会产生不同选择", () => {
    const bySeed = new Set(
      Array.from({ length: 60 }, (_, i) =>
        expandTavernMacros("{{pick::a,b,c}}", { seed: `s-${i}` }),
      ),
    );
    expect(bySeed.size).toBeGreaterThan(1);
    const byArgs = new Set(
      ["a,b,c", "x,y,z", "1,2,3", "red,green,blue"].map((args) =>
        expandTavernMacros(`{{pick:${args}}}`, { seed: "fixed-seed" }),
      ),
    );
    expect(byArgs.size).toBeGreaterThan(1);
  });

  it("seed 缺失或为空串时退化为 random；seed 存在时不调用 random", () => {
    const random = vi.fn(() => 0.999999);
    expect(expandTavernMacros("{{pick::a,b}}", { random })).toBe("b");
    expect(random).toHaveBeenCalledTimes(1);
    expect(expandTavernMacros("{{pick::a,b}}", { seed: "", random })).toBe("b");
    expect(random).toHaveBeenCalledTimes(2);
    const seedRuntime: MacroRuntime = {
      seed: "fixed",
      random: () => { throw new Error("不应调用"); },
    };
    expect(expandTavernMacros("{{pick::a,b}}", seedRuntime)).toMatch(/^[ab]$/);
  });

  it("pick 的非法用法与 random 相同（无参数/超过 50 个候选）", () => {
    expect(expandTavernMacros("{{pick}}", { seed: "s" })).toBe("{{pick}}");
    expect(expandTavernMacros("{{pick:}}", { seed: "s" })).toBe("{{pick:}}");
    const fiftyOne = Array.from({ length: 51 }, (_, i) => `c${i}`).join(",");
    const tooMany = `{{pick::${fiftyOne}}}`;
    expect(expandTavernMacros(tooMany, { seed: "s" })).toBe(tooMany);
  });
});

describe("expandTavernMacros · roll", () => {
  it("合法表达式：1d6 / 2d4+3 / 1d20-2 / 大写 D / 空白容忍", () => {
    expect(expandTavernMacros("{{roll:1d6}}", at(0))).toBe("1");
    expect(expandTavernMacros("{{roll:1d6}}", at(0.999999))).toBe("6");
    expect(expandTavernMacros("{{roll:2d4+3}}", { random: sequence([0, 0.999999]) })).toBe("8");
    expect(expandTavernMacros("{{roll:1d20-2}}", at(0.5))).toBe("9");
    expect(expandTavernMacros("{{roll: 2D4 + 3 }}", { random: sequence([0.5, 0.5]) })).toBe("9");
    expect(expandTavernMacros("{{ROLL: 1 d 6 }}", at(0))).toBe("1");
  });

  it("random 调用次数等于骰子数量，每个骰子单独使用随机值", () => {
    const random = vi.fn(() => 0);
    expect(expandTavernMacros("{{roll:3d6}}", { random })).toBe("3");
    expect(random).toHaveBeenCalledTimes(3);
    expect(
      expandTavernMacros("{{roll:2d4+3}}", { random: sequence([0, 0.999999]) }),
    ).toBe("8");
  });

  it("范围边界：100 颗骰、1000 面、修正 +1000/-1000 都合法", () => {
    expect(expandTavernMacros("{{roll:100d6}}", at(0))).toBe("100");
    expect(expandTavernMacros("{{roll:1d1000}}", at(0.999999))).toBe("1000");
    expect(expandTavernMacros("{{roll:1d6+1000}}", at(0))).toBe("1001");
    expect(expandTavernMacros("{{roll:1d6-1000}}", at(0))).toBe("-999");
    expect(expandTavernMacros("{{roll:1d6+0}}", at(0))).toBe("1");
    expect(expandTavernMacros("{{roll:1d2}}", at(0.5))).toBe("2");
  });

  it("非法/超限表达式保留原样且不调用 random", () => {
    const invalid = [
      "{{roll:1d0}}",
      "{{roll:0d6}}",
      "{{roll:101d6}}",
      "{{roll:1d1001}}",
      "{{roll:abc}}",
      "{{roll:1d6+9999}}",
      "{{roll:1d6-1001}}",
      "{{roll:1d1}}",
      "{{roll:1d6+}}",
      "{{roll:1d6+3+2}}",
      "{{roll:1d6*2}}",
      "{{roll:-1d6}}",
      "{{roll:1d6,2d6}}",
      "{{roll:}}",
      "{{roll}}",
      "{{roll:1e6}}",
    ];
    for (const text of invalid) {
      const random = vi.fn(() => 0.5);
      expect(expandTavernMacros(text, { random })).toBe(text);
      expect(random).not.toHaveBeenCalled();
    }
  });

  it("随机值 clamp 到 [0,1)：负数/NaN 取 0，>=1/Infinity 取最大面", () => {
    for (const value of [-10, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(expandTavernMacros("{{roll:1d6}}", at(value))).toBe("1");
    }
    for (const value of [1, Number.POSITIVE_INFINITY]) {
      expect(expandTavernMacros("{{roll:1d6}}", at(value))).toBe("6");
    }
    expect(expandTavernMacros("{{roll:1d6}}", { random: () => { throw new Error("boom"); } })).toBe("1");
  });
});

describe("expandTavernMacros · time / date / weekday", () => {
  it("timeZone UTC 与 Asia/Shanghai：格式与跨日切换正确", () => {
    const utc: MacroRuntime = { now: () => FIXED_NOW, timeZone: "UTC" };
    expect(expandTavernMacros("{{time}} {{date}} {{weekday}}", utc)).toBe(
      "20:30 2024-03-03 Sunday",
    );
    const shanghai: MacroRuntime = { now: () => FIXED_NOW, timeZone: "Asia/Shanghai" };
    expect(expandTavernMacros("{{TIME}} {{DATE}} {{WEEKDAY}}", shanghai)).toBe(
      "04:30 2024-03-04 Monday",
    );
  });

  it("午夜小时是 00（hourCycle h23 而非 24）", () => {
    const midnight = new Date("2024-01-01T00:00:00.000Z");
    expect(
      expandTavernMacros("{{time}} {{date}} {{weekday}}", {
        now: () => midnight,
        timeZone: "UTC",
      }),
    ).toBe("00:00 2024-01-01 Monday");
  });

  it("非法 timeZone 回退本地时间且不抛错", () => {
    const runtime: MacroRuntime = { now: () => FIXED_NOW, timeZone: "Not/AZone" };
    const d = FIXED_NOW;
    const localExpected = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}|${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}|${WEEKDAYS[d.getDay()]}`;
    expect(expandTavernMacros("{{time}}|{{date}}|{{weekday}}", runtime)).toBe(localExpected);
  });

  it("未提供 timeZone 走本地 Date getter，格式稳定", () => {
    const out = expandTavernMacros("{{time}}|{{date}}|{{weekday}}", { now: () => FIXED_NOW });
    expect(out).toMatch(
      /^\d{2}:\d{2}\|\d{4}-\d{2}-\d{2}\|(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)$/,
    );
    const expectedWeekday = WEEKDAYS[new Date(FIXED_NOW.getTime()).getDay()];
    expect(out.split("|")[2]).toBe(expectedWeekday);
  });

  it("now 在一次调用内只取一次；非法 now 不抛错并回退当前时间", () => {
    const now = vi.fn(() => FIXED_NOW);
    expandTavernMacros("{{time}} {{date}} {{weekday}}", { now, timeZone: "UTC" });
    expect(now).toHaveBeenCalledTimes(1);
    expect(() =>
      expandTavernMacros("{{time}}", { now: () => new Date("not-a-date"), timeZone: "UTC" }),
    ).not.toThrow();
    expect(expandTavernMacros("{{time}}", { now: () => { throw new Error("boom"); }, timeZone: "UTC" })).toMatch(
      /^\d{2}:\d{2}$/,
    );
  });

  it("time/date/weekday 带参数或带额外冒号时保留原样", () => {
    for (const text of ["{{time:x}}", "{{time:}}", "{{date:}}", "{{weekday:Monday}}", "{{date:x}}"]) {
      expect(expandTavernMacros(text, { now: () => FIXED_NOW, timeZone: "UTC" })).toBe(text);
    }
  });
});

describe("expandTavernMacros · newline / 边界 / 单遍扫描", () => {
  it("newline 展开为换行符，大小写不敏感", () => {
    expect(expandTavernMacros("a{{newline}}b{{NEWLINE}}c")).toBe("a\nb\nc");
    expect(expandTavernMacros("{{newline:x}}")).toBe("{{newline:x}}");
  });

  it("未知宏与畸形宏原样保留", () => {
    for (const text of ["{{char}}", "{{user}}", "{{foo}}", "{{unknown:a,b}}", "{{ original }}", "{{}}"]) {
      expect(expandTavernMacros(text, at(0.5))).toBe(text);
    }
  });

  it("嵌套文本不递归：{{random::{{user}},b}} 保持原样", () => {
    const nested = "{{random::{{user}},b}}";
    expect(expandTavernMacros(nested, at(0.5))).toBe(nested);
  });

  it("单遍扫描：内层展开结果拼成的新宏不会被再次求值", () => {
    const out = expandTavernMacros("{{random::{{time}},b}}", {
      random: () => 0.5,
      now: () => FIXED_NOW,
      timeZone: "UTC",
    });
    expect(out).toBe("{{random::20:30,b}}");
  });

  it("每次调用最多展开 64 个宏；非法宏不占名额", () => {
    const many = "{{newline}}".repeat(100);
    expect(expandTavernMacros(many)).toBe("\n".repeat(64) + "{{newline}}".repeat(36));
    const mixed = "{{foo}}".repeat(70) + "{{newline}}";
    expect(expandTavernMacros(mixed)).toBe("{{foo}}".repeat(70) + "\n");
  });

  it("输入超过 200k 字符直接原样返回；等于 200k 仍可展开", () => {
    const huge = "a".repeat(200_001) + "{{newline}}";
    expect(expandTavernMacros(huge)).toBe(huge);
    const atLimit = "a".repeat(199_989) + "{{newline}}";
    expect(atLimit.length).toBe(200_000);
    expect(expandTavernMacros(atLimit)).toBe("a".repeat(199_989) + "\n");
  });

  it("非字符串输入不抛错", () => {
    expect(expandTavernMacros(null as unknown as string)).toBe("");
    expect(expandTavernMacros(undefined as unknown as string)).toBe("");
  });
});
