import { describe, expect, it } from "vitest";
import {
  applyRegexScripts,
  compileRegexScripts,
  extractRegexScripts,
  MAX_REGEX_INPUT_LENGTH,
  MAX_REGEX_OUTPUT_LENGTH,
  MAX_REGEX_PATTERN_LENGTH,
  MAX_REGEX_REPLACEMENTS,
  MAX_REGEX_REPLACE_LENGTH,
  MAX_REGEX_SCRIPTS,
  MAX_REGEX_TRIM_STRING_LENGTH,
  MAX_REGEX_TRIM_STRINGS,
  safeRegex,
  type CardRegexScript,
} from "../../src/lib/tavern/regexScripts";

function card(
  input: Partial<CardRegexScript> & { findRegex: string },
): CardRegexScript {
  return {
    id: input.id ?? "s1",
    name: input.name ?? "脚本",
    findRegex: input.findRegex,
    replaceString: input.replaceString ?? "",
    placement: input.placement ?? [1, 2],
    disabled: input.disabled ?? false,
    markdownOnly: input.markdownOnly ?? false,
    promptOnly: input.promptOnly ?? false,
    minDepth: input.minDepth ?? null,
    maxDepth: input.maxDepth ?? null,
    trimStrings: input.trimStrings ?? [],
    ...(input.substituteRegex !== undefined ? { substituteRegex: input.substituteRegex } : {}),
  };
}

function compiled(script: CardRegexScript) {
  const result = compileRegexScripts([script]);
  expect(result.errors).toEqual([]);
  expect(result.compiled).toHaveLength(1);
  return result.compiled[0]!;
}

function apply(
  text: string,
  scripts: CardRegexScript[],
  opts: {
    scope: "prompt" | "display";
    target: "user" | "assistant" | "world";
    depth?: number | null;
  } = { scope: "prompt", target: "assistant" },
) {
  return applyRegexScripts(text, scripts, opts);
}

describe("extractRegexScripts：容错归一与上限", () => {
  it("非对象/非数组/空输入返回空数组且不抛错", () => {
    expect(extractRegexScripts(null)).toEqual([]);
    expect(extractRegexScripts(undefined)).toEqual([]);
    expect(extractRegexScripts({} as Record<string, unknown>)).toEqual([]);
    expect(extractRegexScripts({ regex_scripts: "oops" })).toEqual([]);
    expect(extractRegexScripts({ regex_scripts: { a: 1 } })).toEqual([]);
    expect(extractRegexScripts([] as unknown as Record<string, unknown>)).toEqual([]);
  });

  it("归一 ST 字段并给缺省值兜底", () => {
    const out = extractRegexScripts({
      regex_scripts: [
        {
          id: "r1",
          scriptName: "去 think",
          findRegex: "/<\/think>/g",
          replaceString: "",
          placement: [2, 5],
          disabled: true,
          markdownOnly: true,
          promptOnly: false,
          minDepth: 1,
          maxDepth: 4,
          trimStrings: ["foo", 3, "bar"],
          substituteRegex: 0,
          runOnEdit: true,
        },
        { findRegex: "abc", replaceString: "x" },
      ],
    });
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      id: "r1",
      name: "去 think",
      findRegex: "/<\/think>/g",
      replaceString: "",
      placement: [2, 5],
      disabled: true,
      markdownOnly: true,
      promptOnly: false,
      minDepth: 1,
      maxDepth: 4,
      trimStrings: ["foo", "bar"],
      substituteRegex: 0,
    });
    expect(out[1]).toMatchObject({
      id: "script-1",
      name: "script-1",
      placement: [1, 2],
      disabled: false,
      markdownOnly: false,
      promptOnly: false,
      minDepth: null,
      maxDepth: null,
      trimStrings: [],
    });
    expect("substituteRegex" in out[1]!).toBe(false);
  });

  it("跳过非法条目与非法类型字段", () => {
    const out = extractRegexScripts({
      regex_scripts: [
        null,
        42,
        [],
        { findRegex: "", replaceString: "x" },
        { findRegex: "   ", replaceString: "x" },
        { findRegex: 123, replaceString: "x" },
        { findRegex: "a", replaceString: 123 },
        { findRegex: "a" },
        {
          id: 7,
          findRegex: "/a/g",
          replaceString: "b",
          placement: "[1,2]",
          disabled: "true",
          markdownOnly: 1,
          promptOnly: "yes",
          minDepth: -5,
          maxDepth: "3",
          trimStrings: "oops",
        },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: "7",
      name: "7",
      findRegex: "/a/g",
      placement: [1, 2],
      disabled: false,
      markdownOnly: false,
      promptOnly: false,
      minDepth: 0,
      maxDepth: null,
      trimStrings: [],
    });
  });

  it("placement 过滤非数字并去重，空数组回退 [1,2]", () => {
    const out = extractRegexScripts({
      regex_scripts: [
        { findRegex: "a", replaceString: "", placement: [1, "2", NaN, 5, 5] },
        { findRegex: "b", replaceString: "", placement: [] },
      ],
    });
    expect(out[0]!.placement).toEqual([1, 5]);
    expect(out[1]!.placement).toEqual([1, 2]);
  });

  it("最多保留 50 条", () => {
    const list = Array.from({ length: 80 }, (_, i) => ({
      id: "r" + i,
      scriptName: "n" + i,
      findRegex: "/" + i + "/g",
      replaceString: "x",
    }));
    const out = extractRegexScripts({ regex_scripts: list });
    expect(out).toHaveLength(MAX_REGEX_SCRIPTS);
    expect(out[0]!.id).toBe("r0");
    expect(out[MAX_REGEX_SCRIPTS - 1]!.id).toBe("r" + (MAX_REGEX_SCRIPTS - 1));
  });
});

describe("compileRegexScripts：解析与安全子集", () => {
  it("解析 /pattern/flags 与裸 pattern", () => {
    const slash = compileRegexScripts([
      card({ findRegex: "/hello/gi", replaceString: "x" }),
    ]);
    expect(slash.errors).toEqual([]);
    expect(slash.compiled[0]!.regex.source).toBe("hello");
    expect(slash.compiled[0]!.regex.flags).toBe("gi");

    const bare = compileRegexScripts([
      card({ findRegex: "a+b", replaceString: "x" }),
    ]);
    expect(bare.errors).toEqual([]);
    expect(bare.compiled[0]!.regex.source).toBe("a+b");
    expect(bare.compiled[0]!.regex.flags).toBe("");
  });

  it("支持转义斜杠，拒绝缺失分隔符或非法 flags", () => {
    const escaped = compileRegexScripts([
      card({ findRegex: "/a\\/b/g", replaceString: "x" }),
    ]);
    expect(escaped.errors).toEqual([]);
    expect(escaped.compiled[0]!.regex.source).toBe("a\\/b");

    for (const bad of ["/foo", "/foo/y", "/foo/d", "/foo/v", "/foo/G", "//g", "/foo/gg"]) {
      const r = compileRegexScripts([card({ findRegex: bad, replaceString: "x" })]);
      expect(r.compiled, bad).toHaveLength(0);
      expect(r.errors, bad).toHaveLength(1);
    }
  });

  it("拒绝过长 pattern、过长 replaceString、空 pattern 与语法错误（不抛错）", () => {
    const tooLong = "a".repeat(MAX_REGEX_PATTERN_LENGTH + 1);
    let r = compileRegexScripts([card({ findRegex: tooLong, replaceString: "x" })]);
    expect(r.compiled).toHaveLength(0);
    expect(r.errors[0]!.reason).toContain("pattern");

    const exact = compileRegexScripts([
      card({
        findRegex: "/" + "a".repeat(MAX_REGEX_PATTERN_LENGTH) + "/",
        replaceString: "x",
      }),
    ]);
    expect(exact.errors).toEqual([]);

    r = compileRegexScripts([
      card({
        findRegex: "a",
        replaceString: "x".repeat(MAX_REGEX_REPLACE_LENGTH + 1),
      }),
    ]);
    expect(r.compiled).toHaveLength(0);
    expect(r.errors[0]!.reason).toContain("replaceString");

    r = compileRegexScripts([card({ findRegex: "/(/", replaceString: "x" })]);
    expect(r.compiled).toHaveLength(0);
    expect(r.errors).toHaveLength(1);
  });

  it("拒绝反向引用、lookaround、嵌套量词，放行安全常见写法", () => {
    const rejected = [
      "/(a)\\1/",
      "(a)\\1",
      "/(?<n>a)\\k<n>/",
      "/a(?=b)/",
      "/a(?!b)/",
      "/(?<=a)b/",
      "/(?<!a)b/",
      "/(a+)+/",
      "/(.*)*/",
      "/(?:a{2,})+/",
      "/([a-z]+)*/",
      "/(?:a+)+/",
      "/((a?)*)+/",
    ];
    for (const findRegex of rejected) {
      const r = compileRegexScripts([card({ findRegex, replaceString: "x" })]);
      expect(r.compiled, findRegex).toHaveLength(0);
      expect(r.errors, findRegex).toHaveLength(1);
    }

    const accepted = [
      "/<\/think>/g",
      "/[\\s\\S]*?<\\/think>/g",
      "/(a+)/",
      "/(?:foo|bar)+/",
      "/[+*]+/",
      "/\\\\1/",
      "/(?:ab){2,}/",
      "/(a+)?/",
    ];
    for (const findRegex of accepted) {
      const r = compileRegexScripts([card({ findRegex, replaceString: "x" })]);
      expect(r.errors, findRegex).toEqual([]);
      expect(r.compiled, findRegex).toHaveLength(1);
    }
  });

  it("substituteRegex 非 0/undefined/false 记错误并跳过", () => {
    for (const substituteRegex of [1, 2, "0", true, {}]) {
      const r = compileRegexScripts([
        card({ findRegex: "/a/g", replaceString: "b", substituteRegex }),
      ]);
      expect(r.compiled, String(substituteRegex)).toHaveLength(0);
      expect(r.errors, String(substituteRegex)).toHaveLength(1);
      expect(r.errors[0]!.reason).toContain("substituteRegex");
    }
    for (const substituteRegex of [0, undefined, false]) {
      const r = compileRegexScripts([
        card({ findRegex: "/a/g", replaceString: "b", substituteRegex }),
      ]);
      expect(r.compiled, String(substituteRegex)).toHaveLength(1);
      expect(r.errors, String(substituteRegex)).toEqual([]);
    }
  });

  it("trimStrings 数量与长度上限", () => {
    const many = Array.from(
      { length: MAX_REGEX_TRIM_STRINGS + 1 },
      (_, i) => "t" + i,
    );
    let r = compileRegexScripts([
      card({ findRegex: "a", replaceString: "b", trimStrings: many }),
    ]);
    expect(r.compiled).toHaveLength(0);
    expect(r.errors[0]!.reason).toContain("trimStrings");

    const okMany = many.slice(0, MAX_REGEX_TRIM_STRINGS);
    r = compileRegexScripts([
      card({ findRegex: "a", replaceString: "b", trimStrings: okMany }),
    ]);
    expect(r.errors).toEqual([]);

    r = compileRegexScripts([
      card({
        findRegex: "a",
        replaceString: "b",
        trimStrings: ["x".repeat(MAX_REGEX_TRIM_STRING_LENGTH + 1)],
      }),
    ]);
    expect(r.compiled).toHaveLength(0);
    expect(r.errors[0]!.reason).toContain("trimStrings");

    r = compileRegexScripts([
      card({
        findRegex: "a",
        replaceString: "b",
        trimStrings: ["x".repeat(MAX_REGEX_TRIM_STRING_LENGTH)],
      }),
    ]);
    expect(r.errors).toEqual([]);
  });

  it("单条坏脚本不阻塞其它脚本，错误包含 id/name/reason", () => {
    const r = compileRegexScripts([
      card({ id: "bad", name: "坏脚本", findRegex: "/(a+)+/", replaceString: "x" }),
      card({ id: "good", name: "好脚本", findRegex: "/ok/g", replaceString: "yes" }),
    ]);
    expect(r.compiled.map((s) => s.id)).toEqual(["good"]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ id: "bad", name: "坏脚本" });
    expect(r.errors[0]!.reason.length).toBeGreaterThan(0);
  });

  it("safeRegex helper：合法返回 RegExp，非法/不安全返回 null", () => {
    expect(safeRegex("a+b", "gi")?.flags).toBe("gi");
    expect(safeRegex("(a+)+", "")).toBeNull();
    expect(safeRegex("a", "y")).toBeNull();
    expect(safeRegex("(", "")).toBeNull();
  });
});

describe("applyRegexScripts：placement / scope / depth / disabled", () => {
  const mapScript = (placement: number[], extra: Partial<CardRegexScript> = {}) =>
    card({ findRegex: "/X/g", replaceString: "Y", placement, ...extra });

  it("placement 映射：1=user，2/6=assistant，5=world，缺省 [1,2]", () => {
    const s1 = mapScript([1]);
    expect(apply("X", [s1], { scope: "prompt", target: "user" })).toBe("Y");
    expect(apply("X", [s1], { scope: "prompt", target: "assistant" })).toBe("X");
    expect(apply("X", [s1], { scope: "prompt", target: "world" })).toBe("X");

    const s2 = mapScript([2]);
    expect(apply("X", [s2], { scope: "prompt", target: "assistant" })).toBe("Y");
    expect(apply("X", [s2], { scope: "prompt", target: "user" })).toBe("X");
    expect(apply("X", [s2], { scope: "prompt", target: "world" })).toBe("X");

    const s6 = mapScript([6]);
    expect(apply("X", [s6], { scope: "prompt", target: "assistant" })).toBe("Y");
    expect(apply("X", [s6], { scope: "prompt", target: "user" })).toBe("X");

    const s5 = mapScript([5]);
    expect(apply("X", [s5], { scope: "prompt", target: "world" })).toBe("Y");
    expect(apply("X", [s5], { scope: "prompt", target: "assistant" })).toBe("X");

    const def = mapScript([]);
    expect(apply("X", [def], { scope: "prompt", target: "user" })).toBe("Y");
    expect(apply("X", [def], { scope: "prompt", target: "assistant" })).toBe("Y");
    expect(apply("X", [def], { scope: "prompt", target: "world" })).toBe("X");
  });

  it("promptOnly 仅 prompt；markdownOnly 仅 display；同时 true 时优先 display", () => {
    const promptOnly = mapScript([1], { promptOnly: true });
    expect(apply("X", [promptOnly], { scope: "prompt", target: "user" })).toBe("Y");
    expect(apply("X", [promptOnly], { scope: "display", target: "user" })).toBe("X");

    const markdownOnly = mapScript([1], { markdownOnly: true });
    expect(apply("X", [markdownOnly], { scope: "display", target: "user" })).toBe("Y");
    expect(apply("X", [markdownOnly], { scope: "prompt", target: "user" })).toBe("X");

    const both = mapScript([1], { promptOnly: true, markdownOnly: true });
    expect(apply("X", [both], { scope: "display", target: "user" })).toBe("Y");
    expect(apply("X", [both], { scope: "prompt", target: "user" })).toBe("X");

    const plain = mapScript([1]);
    expect(apply("X", [plain], { scope: "display", target: "user" })).toBe("Y");
    expect(apply("X", [plain], { scope: "prompt", target: "user" })).toBe("Y");
  });

  it("disabled 脚本跳过", () => {
    const disabled = mapScript([1], { disabled: true });
    expect(apply("X", [disabled], { scope: "prompt", target: "user" })).toBe("X");
  });

  it("minDepth/maxDepth 闭区间；无 depth 跳过受限脚本，无限制脚本照常", () => {
    const bounded = mapScript([1], { minDepth: 1, maxDepth: 2 });
    expect(apply("X", [bounded], { scope: "prompt", target: "user", depth: 0 })).toBe("X");
    expect(apply("X", [bounded], { scope: "prompt", target: "user", depth: 1 })).toBe("Y");
    expect(apply("X", [bounded], { scope: "prompt", target: "user", depth: 2 })).toBe("Y");
    expect(apply("X", [bounded], { scope: "prompt", target: "user", depth: 3 })).toBe("X");
    expect(apply("X", [bounded], { scope: "prompt", target: "user" })).toBe("X");
    expect(apply("X", [bounded], { scope: "prompt", target: "user", depth: null })).toBe("X");

    const onlyMin = mapScript([1], { minDepth: 2 });
    expect(apply("X", [onlyMin], { scope: "prompt", target: "user", depth: 1 })).toBe("X");
    expect(apply("X", [onlyMin], { scope: "prompt", target: "user", depth: 2 })).toBe("Y");
    expect(apply("X", [onlyMin], { scope: "prompt", target: "user", depth: 99 })).toBe("Y");

    const onlyMax = mapScript([1], { maxDepth: 0 });
    expect(apply("X", [onlyMax], { scope: "prompt", target: "user", depth: 0 })).toBe("Y");
    expect(apply("X", [onlyMax], { scope: "prompt", target: "user", depth: 1 })).toBe("X");

    const unrestricted = mapScript([1]);
    expect(apply("X", [unrestricted], { scope: "prompt", target: "user", depth: 5 })).toBe("Y");
    expect(apply("X", [unrestricted], { scope: "prompt", target: "user", depth: null })).toBe("Y");
  });
});

describe("applyRegexScripts：替换、模板、trimStrings 与顺序", () => {
  it("裸 pattern 默认非全局只替换首次；显式 g 全部替换", () => {
    const bare = card({ findRegex: "a", replaceString: "b" });
    expect(apply("a a a", [bare], { scope: "prompt", target: "user" })).toBe("b a a");
    const global = card({ findRegex: "/a/g", replaceString: "b" });
    expect(apply("a a a", [global], { scope: "prompt", target: "user" })).toBe("b b b");
  });

  it("模板 $1/$2/$&/$$ 与未知捕获引用为空", () => {
    const swap = card({ findRegex: "/(\\w+) (\\w+)/g", replaceString: "$2 $1" });
    expect(apply("hello world", [swap], { scope: "prompt", target: "user" })).toBe(
      "world hello",
    );

    const tpl = card({
      findRegex: "/(a)(b)/g",
      replaceString: "[$1|$2|$&|$$|$9|$99|$0|$<n>|$]",
    });
    expect(apply("ab", [tpl], { scope: "prompt", target: "user" })).toBe(
      "[a|b|ab|$|||||$]",
    );

    const twelve = card({
      findRegex: "/(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)(l)/",
      replaceString: "$12-$1-$13",
    });
    expect(apply("abcdefghijkl", [twelve], { scope: "prompt", target: "user" })).toBe(
      "l-a-a3",
    );
  });

  it("trimStrings 对捕获组与整个匹配做字面删除（不用正则），再生成替换文本", () => {
    const s = card({
      findRegex: "/«([^»]+)»/g",
      replaceString: "[$1|$&]",
      trimStrings: ["*"],
    });
    expect(apply("«a*b*»", [s], { scope: "prompt", target: "user" })).toBe(
      "[ab|«ab»]",
    );

    const literal = card({
      findRegex: "/<([^>]+)>/g",
      replaceString: "($1)",
      trimStrings: ["\\d"],
    });
    // trimStrings 是字面量：运行时 "\\d" 只删反斜杠+d 两字符，不按正则删数字
    expect(apply("<a\\db>", [literal], { scope: "prompt", target: "user" })).toBe("(ab)");
    expect(apply("<a1d>", [literal], { scope: "prompt", target: "user" })).toBe("(a1d)");
  });

  it("替换值原样保留宏/HTML，不做额外宏展开或 sanitize（由调用方/渲染层负责）", () => {
    const s = card({
      findRegex: "/NAME/g",
      replaceString: "{{char}}<script>alert(1)</script>",
    });
    expect(apply("NAME", [s], { scope: "display", target: "assistant" })).toBe(
      "{{char}}<script>alert(1)</script>",
    );
  });

  it("按数组顺序依次执行（前一个输出作为后一个输入）", () => {
    const scripts = [
      card({ id: "a", findRegex: "/a/g", replaceString: "b" }),
      card({ id: "b", findRegex: "/b/g", replaceString: "c" }),
      card({ id: "c", findRegex: "/c/g", replaceString: "d" }),
    ];
    expect(apply("a", scripts, { scope: "prompt", target: "user" })).toBe("d");
  });

  it("单条无效/抛错不影响其它脚本；无匹配/无脚本/空输入返回原文", () => {
    const good = card({ id: "good", findRegex: "/a/g", replaceString: "b" });
    const bad = card({ id: "bad", findRegex: "/(a+)+/", replaceString: "x" });
    expect(apply("aaa", [bad, good], { scope: "prompt", target: "user" })).toBe("bbb");
    expect(apply("zzz", [good], { scope: "prompt", target: "user" })).toBe("zzz");
    expect(apply("zzz", [], { scope: "prompt", target: "user" })).toBe("zzz");
    expect(apply("", [good], { scope: "prompt", target: "user" })).toBe("");
    const nonString = applyRegexScripts(123 as unknown as string, [good], {
      scope: "prompt",
      target: "user",
    });
    expect(nonString).toBe(123);
  });

  it("不修改输入字符串/脚本对象，同一 compiled 可复用", () => {
    const s = card({ findRegex: "/a/g", replaceString: "b" });
    const before = JSON.stringify(s);
    const input = "a a";
    apply(input, [s], { scope: "prompt", target: "user" });
    expect(input).toBe("a a");
    expect(JSON.stringify(s)).toBe(before);
    const c = compiled(s);
    expect(applyRegexScripts("a", [c], { scope: "prompt", target: "user" })).toBe("b");
    expect(applyRegexScripts("a", [c], { scope: "prompt", target: "user" })).toBe("b");
  });
});

describe("applyRegexScripts：有界执行", () => {
  it("单脚本最多替换 1000 处，超出保留剩余原文，后续脚本仍可运行", () => {
    const count = MAX_REGEX_REPLACEMENTS + 5;
    const s = card({ findRegex: "/a/g", replaceString: "b" });
    const out = apply("a".repeat(count), [s], { scope: "prompt", target: "user" });
    expect(out).toBe("b".repeat(MAX_REGEX_REPLACEMENTS) + "a".repeat(5));

    const next = card({ findRegex: "/a/g", replaceString: "c" });
    const out2 = apply("a".repeat(count), [s, next], {
      scope: "prompt",
      target: "user",
    });
    expect(out2).toBe("b".repeat(MAX_REGEX_REPLACEMENTS) + "c".repeat(5));
  });

  it("输出长度上限 500k：超限截断并停止后续脚本", () => {
    const grow = card({ findRegex: "/a/g", replaceString: "x".repeat(1000) });
    const after = card({ findRegex: "/x/g", replaceString: "y" });
    const out = apply("a".repeat(1000), [grow, after], {
      scope: "prompt",
      target: "user",
    });
    expect(out.length).toBe(MAX_REGEX_OUTPUT_LENGTH);
    expect(out.startsWith("x".repeat(1000))).toBe(true);
    // 若后续脚本执行，x 会被替换为 y；截断后应停止后续脚本
    expect(out.includes("x")).toBe(true);
    expect(out.includes("y")).toBe(false);
  });

  it("输入超过 200k 字符跳过正则，原样返回", () => {
    const s = card({ findRegex: "/a/g", replaceString: "b" });
    const tooLong = "a".repeat(MAX_REGEX_INPUT_LENGTH + 1);
    expect(apply(tooLong, [s], { scope: "prompt", target: "user" })).toBe(tooLong);
    const exact = "a".repeat(MAX_REGEX_INPUT_LENGTH);
    const out = apply(exact, [s], { scope: "prompt", target: "user" });
    expect(out.length).toBe(MAX_REGEX_INPUT_LENGTH);
    expect(out[0]).toBe("b");
  });

  it("零长匹配全局替换不死循环且有界", () => {
    const s = card({ findRegex: "/x*/g", replaceString: "-" });
    expect(apply("ab", [s], { scope: "prompt", target: "user" })).toBe("-a-b-");
  });
});

describe("常见酒馆 regex 脚本（表驱动）", () => {
  const table: Array<{
    name: string;
    script: CardRegexScript;
    scope: "prompt" | "display";
    target: "user" | "assistant" | "world";
    input: string;
    expected: string;
  }> = [
    {
      name: "去 think 块（全局，assistant）",
      script: card({
        findRegex: "/ thinking[\\s\\S]*?<\\/think>\\s*/g",
        replaceString: "",
        placement: [2],
      }),
      scope: "prompt",
      target: "assistant",
      input: "你好 thinking再想一下</think>世界",
      expected: "你好世界",
    },
    {
      name: "display 侧去掉 think 块，不影响 prompt",
      script: card({
        findRegex: "/ thinking[\\s\\S]*?<\\/think>/g",
        replaceString: "",
        placement: [2],
        markdownOnly: true,
      }),
      scope: "display",
      target: "assistant",
      input: "你好 thinking隐藏</think>正文",
      expected: "你好正文",
    },
    {
      name: "名字替换为捕获组",
      script: card({
        findRegex: "/(Alice|Bob)/g",
        replaceString: "[$1]",
        placement: [2, 6],
      }),
      scope: "prompt",
      target: "assistant",
      input: "Alice 看见 Bob",
      expected: "[Alice] 看见 [Bob]",
    },
    {
      name: "display 侧句子间补换行",
      script: card({
        findRegex: "/。\\s*/g",
        replaceString: "。\\n",
        placement: [2],
        markdownOnly: true,
      }),
      scope: "display",
      target: "assistant",
      input: "第一句。第二句。",
      expected: "第一句。\\n第二句。\\n",
    },
    {
      name: "user 输入去括号（placement 1）",
      script: card({
        findRegex: "/（([^）]+)）/g",
        replaceString: "$1",
        placement: [1],
        promptOnly: true,
      }),
      scope: "prompt",
      target: "user",
      input: "（小声）你好",
      expected: "小声你好",
    },
    {
      name: "world/system 侧替换占位串（placement 5）",
      script: card({
        findRegex: "/WORLD_RULE/g",
        replaceString: "世界规则",
        placement: [5],
      }),
      scope: "prompt",
      target: "world",
      input: "前置 WORLD_RULE 后置",
      expected: "前置 世界规则 后置",
    },
  ];
  for (const t of table) {
    it(t.name, () => {
      expect(
        apply(t.input, [t.script], { scope: t.scope, target: t.target }),
      ).toBe(t.expected);
    });
  }

  it("markdownOnly 脚本在 prompt scope 不生效", () => {
    const s = table.find((t) => t.name.startsWith("display 侧去掉"))!.script;
    expect(
      apply("你好 thinking隐藏</think>正文", [s], {
        scope: "prompt",
        target: "assistant",
      }),
    ).toBe("你好 thinking隐藏</think>正文");
  });
});
