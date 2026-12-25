import { describe, expect, it } from "vitest";
import { STATUS_FALLBACKS, STATUS_PLACEHOLDER_KEYS } from "../../src/lib/tavern/status";
import {
  BUILTIN_VARIABLE_FIELDS,
  MAX_VARIABLE_FIELDS,
  MAX_VARIABLE_KEY_LENGTH,
  MAX_VARIABLE_PATCHES,
  MAX_VARIABLE_VALUE_LENGTH,
  RESERVED_VARIABLE_KEYS,
  discoverVariableFields,
  fillVariablePlaceholders,
  isBuiltinVariableKey,
  normalizeVariableKey,
  normalizeVariableValue,
  validateVariablePatches,
  type VariableContext,
  type VariableFieldDef,
} from "../../src/lib/tavern/variables";

const BUILTIN_KEYS = [...STATUS_PLACEHOLDER_KEYS];

function cardField(key: string): VariableFieldDef {
  return { key, label: key, kind: "text", fallback: "", source: "card" };
}

describe("内置变量字段", () => {
  it("六键顺序、kind、fallback、source 与 STATUS 常量一致", () => {
    expect(BUILTIN_VARIABLE_FIELDS.map((f) => f.key)).toEqual(BUILTIN_KEYS);
    expect(BUILTIN_VARIABLE_FIELDS.map((f) => f.kind)).toEqual([
      "text",
      "text",
      "text",
      "html-list",
      "html-list",
      "html-block",
    ]);
    for (const f of BUILTIN_VARIABLE_FIELDS) {
      expect(f.fallback).toBe(STATUS_FALLBACKS[f.key as keyof typeof STATUS_FALLBACKS]);
      expect(f.source).toBe("builtin");
      expect(isBuiltinVariableKey(f.key)).toBe(true);
    }
    expect(isBuiltinVariableKey("my_field")).toBe(false);
    expect(RESERVED_VARIABLE_KEYS).toEqual([
      "char",
      "user",
      "original",
      "random",
      "pick",
      "roll",
      "time",
      "date",
      "weekday",
      "newline",
    ]);
  });
});

describe("discoverVariableFields", () => {
  const CARD = {
    description: "DDD {{my_field}} {{char}} {{char_loc}}",
    personality: ["a {{alpha}}", "b {{my_field}}"],
    scenario: "S {{zeta}}",
    first_mes: "F {{first_extra}}",
    mes_example: "M {{example}} {{my_field}}",
    system_prompt: "SP {{sys_extra}}",
    post_history_instructions: "PHI {{post_extra}}",
    creator_notes: "CN {{note_extra}}",
    alternate_greetings: ["A1 {{alt_one}}", "A2 {{alt_two}}"],
    character_book: {
      entries: [{ content: "book1 {{book_one}}" }, { content: "book2 {{book_two}}" }],
    },
    extensions: { depth_prompt: { prompt: "ext {{ext_one}}" } },
  };

  it("内置六字段在前，卡文本自定义字段字母序追加（text / 空 fallback / card）", () => {
    const fields = discoverVariableFields(CARD);
    expect(fields.slice(0, 6).map((f) => f.key)).toEqual(BUILTIN_KEYS);
    const custom = fields.slice(6);
    expect(custom.map((f) => f.key)).toEqual([
      "alpha",
      "alt_one",
      "alt_two",
      "book_one",
      "book_two",
      "example",
      "ext_one",
      "first_extra",
      "my_field",
      "note_extra",
      "post_extra",
      "sys_extra",
      "zeta",
    ]);
    for (const f of custom) {
      expect(f).toEqual({ key: f.key, label: f.key, kind: "text", fallback: "", source: "card" });
    }
    // 不重复内置，也不重复出现同一自定义 key
    expect(fields.filter((f) => f.key === "my_field")).toHaveLength(1);
    expect(fields.filter((f) => f.key === "char_loc")).toHaveLength(1);
    expect(fields.some((f) => f.key === "char")).toBe(false);
  });

  it("支持 JSON 字符串与 V2/V3 {data} 包装；unknown/坏结构不抛只回内置", () => {
    expect(discoverVariableFields(JSON.stringify(CARD)).map((f) => f.key)).toEqual(
      discoverVariableFields(CARD).map((f) => f.key),
    );
    expect(discoverVariableFields({ data: CARD }).map((f) => f.key)).toEqual(
      discoverVariableFields(CARD).map((f) => f.key),
    );
    const badInputs: unknown[] = [
      null,
      undefined,
      42,
      true,
      "not json",
      "[]",
      [],
      { data: null },
      { data: {} },
      { description: 123 },
      { character_book: { entries: "oops" } },
    ];
    for (const bad of badInputs) {
      expect(() => discoverVariableFields(bad)).not.toThrow();
      expect(discoverVariableFields(bad).map((f) => f.key)).toEqual(BUILTIN_KEYS);
    }
  });

  it("跳过保留字/非法 key；不重复参数大小写不变的原 key", () => {
    const card = {
      description: [
        "{{char}} {{user}} {{original}} {{random}} {{pick}} {{roll}}",
        "{{time}} {{date}} {{weekday}} {{newline}}",
        "{{1bad}} {{a-b}} {{a b}} {{bad.dot}}",
        "{{" + "a".repeat(33) + "}}",
        "{{" + "b".repeat(32) + "}}",
        "{{ok_1}} {{ok_1}} {{ok_1}}",
        "{{Upper_Case}}",
      ].join(" "),
    };
    const keys = discoverVariableFields(card).map((f) => f.key);
    for (const reserved of RESERVED_VARIABLE_KEYS) expect(keys).not.toContain(reserved);
    expect(keys).toContain("ok_1");
    expect(keys).toContain("Upper_Case");
    expect(keys).toContain("b".repeat(32));
    expect(keys).not.toContain("a".repeat(33));
    expect(keys).not.toContain("1bad");
    expect(keys.filter((k) => k === "ok_1")).toHaveLength(1);
  });

  it(`字段总数上限 ${MAX_VARIABLE_FIELDS}（内置六 + 字母序前 58 个自定义）`, () => {
    const many = Array.from({ length: 100 }, (_, i) => `f_${String(i).padStart(3, "0")}`);
    const fields = discoverVariableFields({ description: many.map((k) => `{{${k}}}`).join(" ") });
    expect(fields).toHaveLength(MAX_VARIABLE_FIELDS);
    expect(fields.slice(6)).toHaveLength(58);
    expect(fields[6].key).toBe("f_000");
    expect(fields[63].key).toBe("f_057");
    expect(fields.some((f) => f.key === "f_058")).toBe(false);
    expect(new Set(fields.map((f) => f.key)).size).toBe(MAX_VARIABLE_FIELDS);
  });
});

describe("normalizeVariableKey / normalizeVariableValue", () => {
  it("trim 后校验形状、32 长度上限、保留字（小写比较）", () => {
    expect(normalizeVariableKey(" my_field ")).toBe("my_field");
    expect(normalizeVariableKey("My_Field")).toBe("My_Field");
    expect(normalizeVariableKey("_private_1")).toBe("_private_1");
    expect(normalizeVariableKey("a".repeat(MAX_VARIABLE_KEY_LENGTH))).toBe("a".repeat(32));
    for (const bad of [
      "",
      "   ",
      "1abc",
      "a-b",
      "a b",
      "中文",
      "a".repeat(MAX_VARIABLE_KEY_LENGTH + 1),
      "char",
      "CHAR",
      "User",
      "original",
      "newline",
      null,
      undefined,
      42,
    ]) {
      expect(normalizeVariableKey(bad)).toBeNull();
    }
  });

  it("trim、字符（码点）长度 ≤8000、空串允许、非 string → null", () => {
    expect(normalizeVariableValue("  hello  ")).toBe("hello");
    expect(normalizeVariableValue("")).toBe("");
    expect(normalizeVariableValue("   ")).toBe("");
    expect(normalizeVariableValue(null)).toBeNull();
    expect(normalizeVariableValue(12)).toBeNull();
    expect(normalizeVariableValue({})).toBeNull();
    expect(normalizeVariableValue("a".repeat(MAX_VARIABLE_VALUE_LENGTH))).toHaveLength(8000);
    expect(normalizeVariableValue("a".repeat(MAX_VARIABLE_VALUE_LENGTH + 1))).toBeNull();
    expect(normalizeVariableValue("😀".repeat(8000))).not.toBeNull();
    expect(normalizeVariableValue("😀".repeat(8001))).toBeNull();
    expect(normalizeVariableValue("  " + "a".repeat(8000) + "  ")).toHaveLength(8000);
  });
});

describe("validateVariablePatches", () => {
  const fields = [...BUILTIN_VARIABLE_FIELDS, cardField("my_field")];

  it("接受 value/reset；value trim；reset 用 null 表示；原数组不变", () => {
    const input = [
      { key: "char_loc", value: "  新地点  " },
      { key: "my_field", value: "" },
      { key: "char_status", reset: true },
      { key: "system_status", reset: false, value: "abc" },
    ];
    const result = validateVariablePatches(input, fields);
    expect(result).toEqual({
      ok: true,
      patches: [
        { key: "char_loc", value: "新地点" },
        { key: "my_field", value: "" },
        { key: "char_status", value: null },
        { key: "system_status", value: "abc" },
      ],
    });
    expect(input[0]).toEqual({ key: "char_loc", value: "  新地点  " });
    expect(validateVariablePatches([], fields)).toEqual({ ok: true, patches: [] });
  });

  it("未知 key / 保留字 / 超长 / 类型错 / 缺值 → 整笔拒绝（中文错误）", () => {
    const unknown = validateVariablePatches(
      [{ key: "char_loc", value: "ok" }, { key: "nope", value: "x" }],
      fields,
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error).toMatch(/未注册/);

    const reserved = validateVariablePatches([{ key: "char", value: "x" }], fields);
    expect(reserved.ok).toBe(false);
    if (!reserved.ok) expect(reserved.error).toMatch(/保留字/);

    const tooLong = validateVariablePatches(
      [{ key: "my_field", value: "a".repeat(MAX_VARIABLE_VALUE_LENGTH + 1) }],
      fields,
    );
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.error).toMatch(/8000/);

    for (const bad of [
      [{ key: "my_field", value: 123 }],
      [{ key: "my_field", value: null }],
      [{ key: "my_field" }],
      [{ key: "my_field", reset: "yes" }],
      [{ value: "x" }],
      [{ key: 42, value: "x" }],
      [null],
      "not-array",
      null,
    ]) {
      const r = validateVariablePatches(bad, fields);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
    }
  });

  it("重复 key 与 reset/value 冲突整笔拒绝；数组长度上限 64", () => {
    const dup = validateVariablePatches(
      [
        { key: "my_field", value: "a" },
        { key: "my_field", value: "b" },
      ],
      fields,
    );
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error).toMatch(/重复/);

    const conflict = validateVariablePatches(
      [{ key: "my_field", value: "a", reset: true }],
      fields,
    );
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error).toMatch(/同时/);

    const tooMany = validateVariablePatches(
      Array.from({ length: MAX_VARIABLE_PATCHES + 1 }, () => ({ key: "my_field", value: "x" })),
      fields,
    );
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.error).toMatch(/最多/);
    expect(
      validateVariablePatches(
        Array.from({ length: MAX_VARIABLE_PATCHES }, () => ({ key: "my_field", value: "x" })),
        fields,
      ).ok,
    ).toBe(false); // 超过上限前，重复 key 仍会被拒绝
  });
});

describe("fillVariablePlaceholders", () => {
  const fields: VariableFieldDef[] = [
    ...BUILTIN_VARIABLE_FIELDS,
    cardField("my_field"),
    cardField("other"),
    cardField("empty_card"),
  ];
  const values = {
    char_loc: "水晶城",
    char_status: "正常",
    user_traits: "<li>勇者</li>",
    my_field: "自定义值",
    other: "{{my_field}}",
  };

  it("all 模式：内置 + 自定义都替换，允许空白，未知保持", () => {
    const text = "{{char_loc}}|{{ char_loc }}|{{my_field}}|{{ my_field }}|{{unknown}}";
    expect(fillVariablePlaceholders(text, values, fields)).toBe(
      "水晶城|水晶城|自定义值|自定义值|{{unknown}}",
    );
  });

  it("onlyCustom：只替换 source=card，builtin 占位符保持原样（含空白）", () => {
    const text = "{{char_loc}}|{{ char_status }}|{{my_field}}|{{ empty_card }}";
    expect(fillVariablePlaceholders(text, values, fields, { onlyCustom: true })).toBe(
      "{{char_loc}}|{{ char_status }}|自定义值|",
    );
  });

  it("空 / 空白值走 fallback（内置 STATUS_FALLBACKS，自定义空串）；原值不 trim", () => {
    expect(
      fillVariablePlaceholders(
        "{{char_status}}|{{system_status}}|{{user_inventory}}|{{other_characters_status}}",
        { ...values, char_status: "   ", other_characters_status: "" },
        fields,
      ),
    ).toBe(`${STATUS_FALLBACKS.char_status}|${STATUS_FALLBACKS.system_status}|${STATUS_FALLBACKS.user_inventory}|${STATUS_FALLBACKS.other_characters_status}`);
    expect(fillVariablePlaceholders("{{my_field}}", { my_field: "  spaced  " }, fields)).toBe(
      "  spaced  ",
    );
    expect(fillVariablePlaceholders("{{empty_card}}", { empty_card: "   " }, fields)).toBe("");
  });

  it("$& / $1 值为字面量（函数式 replacer）；不递归、单遍", () => {
    expect(
      fillVariablePlaceholders("{{my_field}}", { my_field: "$& $1 $$ $`" }, fields),
    ).toBe("$& $1 $$ $`");
    expect(fillVariablePlaceholders("{{other}}", values, fields)).toBe("{{my_field}}");
  });

  it("未知 / 空文本 / 空 fields / 坏 values 不抛且保持", () => {
    expect(fillVariablePlaceholders("hello", values, fields)).toBe("hello");
    expect(fillVariablePlaceholders("", values, fields)).toBe("");
    expect(fillVariablePlaceholders("{{my_field}}", null, fields)).toBe("");
    expect(fillVariablePlaceholders("{{my_field}}", values, [])).toBe("{{my_field}}");
    expect(fillVariablePlaceholders("{{unknown}}", values, fields)).toBe("{{unknown}}");
    expect(() =>
      fillVariablePlaceholders("{{my_field}}", values, [null as unknown as VariableFieldDef]),
    ).not.toThrow();
  });

  it("VariableContext 形状可用", () => {
    const ctx: VariableContext = { fields, values };
    expect(fillVariablePlaceholders("{{my_field}}", ctx.values, ctx.fields)).toBe("自定义值");
  });
});
