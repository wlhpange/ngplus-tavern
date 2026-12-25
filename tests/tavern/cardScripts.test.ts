import { describe, expect, it } from "vitest";
import {
  FALLBACK_SCRIPT_NAME,
  MAX_CARD_SCRIPTS,
  MAX_CARD_SCRIPT_CHARS,
  cardScriptBaseId,
  extractCardScripts,
  fnv1a32,
  hashCardScriptContent,
} from "../../src/lib/tavern/cardScripts";

const ID_RE = /^scr_[0-9a-f]{8}(_[0-9]+)?$/;
const HEX8_RE = /^[0-9a-f]{8}$/;

function v2Card(extensions: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: "测试卡",
      description: "普通描述",
      first_mes: "你好",
      extensions,
      ...extra,
    },
  };
}

describe("P2-2 cardScripts 提取：声明式来源", () => {
  it("V2 data.extensions.TavernHelper_characterScripts：string 与对象项", () => {
    const raw = v2Card({
      TavernHelper_characterScripts: [
        "var x = 1; // 第一段",
        { name: "  状态脚本  ", content: "console.log('hi')" },
      ],
    });
    const scripts = extractCardScripts(raw);
    expect(scripts).toHaveLength(2);
    expect(scripts[0]).toMatchObject({
      name: "data.extensions.TavernHelper_characterScripts[0]",
      sourcePath: "data.extensions.TavernHelper_characterScripts[0]",
      content: "var x = 1; // 第一段",
      chars: "var x = 1; // 第一段".length,
    });
    expect(scripts[1]).toMatchObject({
      name: "状态脚本",
      sourcePath: "data.extensions.TavernHelper_characterScripts[1]",
      content: "console.log('hi')",
    });
    for (const script of scripts) {
      expect(script.id).toMatch(ID_RE);
      expect(script.hash).toMatch(HEX8_RE);
      expect(script.hash).toBe(hashCardScriptContent(script.content));
    }
  });

  it("V1/裸卡顶层 extensions 与 V3 data.extensions 都支持，来源路径正确", () => {
    const top = extractCardScripts({
      name: "旧卡",
      extensions: { scripts: ["top-code"] },
    });
    expect(top).toHaveLength(1);
    expect(top[0].sourcePath).toBe("extensions.scripts[0]");
    expect(top[0].name).toBe("extensions.scripts[0]");

    const v3 = extractCardScripts({
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: {
        name: "V3",
        extensions: { scripts: ["v3-code"] },
      },
    });
    expect(v3).toHaveLength(1);
    expect(v3[0].sourcePath).toBe("data.extensions.scripts[0]");
    expect(v3[0].content).toBe("v3-code");
  });

  it("全部已知键按固定顺序提取（character → global → helpers → character_scripts → scripts → tavern_helper.scripts）", () => {
    const raw = {
      data: {
        name: "多来源",
        extensions: {
          scripts: ["k-scripts"],
          character_scripts: ["k-character_scripts"],
          tavern_helper_scripts: ["k-tavern_helper_scripts"],
          TavernHelper_globalScripts: ["k-global"],
          TavernHelper_characterScripts: ["k-character"],
          tavern_helper: { scripts: ["k-helper"] },
        },
      },
    };
    const scripts = extractCardScripts(raw);
    expect(scripts.map((s) => s.content)).toEqual([
      "k-character",
      "k-global",
      "k-tavern_helper_scripts",
      "k-character_scripts",
      "k-scripts",
      "k-helper",
    ]);
    expect(scripts.map((s) => s.sourcePath)).toEqual([
      "data.extensions.TavernHelper_characterScripts[0]",
      "data.extensions.TavernHelper_globalScripts[0]",
      "data.extensions.tavern_helper_scripts[0]",
      "data.extensions.character_scripts[0]",
      "data.extensions.scripts[0]",
      "data.extensions.tavern_helper.scripts[0]",
    ]);
  });

  it("extensions.tavern_helper.scripts 支持数组与对象映射（字符串或脚本对象）", () => {
    const asArray = extractCardScripts({
      data: { name: "T", extensions: { tavern_helper: { scripts: [{ name: "A", script: "run()" }, "run2()"] } } },
    });
    expect(asArray.map((s) => [s.name, s.content, s.sourcePath])).toEqual([
      ["A", "run()", "data.extensions.tavern_helper.scripts[0]"],
      ["data.extensions.tavern_helper.scripts[1]", "run2()", "data.extensions.tavern_helper.scripts[1]"],
    ]);

    const asMap = extractCardScripts({
      name: "T",
      extensions: {
        tavern_helper: {
          scripts: {
            helperA: "codeA",
            helperB: { name: "B 脚本", code: "codeB" },
            helperC: { content: "content C" },
          },
        },
      },
    });
    expect(asMap.map((s) => [s.name, s.content, s.sourcePath])).toEqual([
      ["extensions.tavern_helper.scripts.helperA", "codeA", "extensions.tavern_helper.scripts.helperA"],
      ["B 脚本", "codeB", "extensions.tavern_helper.scripts.helperB"],
      ["extensions.tavern_helper.scripts.helperC", "content C", "extensions.tavern_helper.scripts.helperC"],
    ]);
  });

  it("scripts 对象映射与单个脚本对象容器都能读取", () => {
    const map = extractCardScripts(
      v2Card({
        scripts: {
          one: "console.log(1)",
          two: { name: "二号", content: "console.log(2)" },
        },
      }),
    );
    expect(map.map((s) => s.content)).toEqual(["console.log(1)", "console.log(2)"]);

    const single = extractCardScripts(v2Card({ scripts: { name: "单脚本", content: "single()" } }));
    expect(single).toHaveLength(1);
    expect(single[0]).toMatchObject({
      name: "单脚本",
      content: "single()",
      sourcePath: "data.extensions.scripts",
    });
  });

  it("脚本对象字段：content 优先于 script 优先于 code；只接受字符串；enabled/disabled 被容忍但不影响提取", () => {
    const raw = v2Card({
      scripts: [
        { name: "n1", content: "C", script: "S", code: "D" },
        { script: "S2", code: "D2" },
        { code: "D3" },
        { content: 123, script: "S4" },
        { content: "", script: "", code: "D5" },
        { name: "禁用", content: "still-here", enabled: false, disabled: true },
        { name: 42, content: "name-not-string" },
      ],
    });
    const scripts = extractCardScripts(raw);
    expect(scripts.map((s) => s.content)).toEqual([
      "C",
      "S2",
      "D3",
      "S4",
      "D5",
      "still-here",
      "name-not-string",
    ]);
    expect(scripts[5].name).toBe("禁用");
    // name 非字符串时回退 sourcePath
    expect(scripts[6].name).toBe("data.extensions.scripts[6]");
  });

  it("空字符串 / 纯空白 / 非 string 非法项 / 数组项 / null 被跳过，不抛", () => {
    const raw = v2Card({
      scripts: ["", "   \n\t", null, 42, true, ["nested"], { content: 1, script: null, code: 2 }, { name: "空" }, "ok"],
    });
    const scripts = extractCardScripts(raw);
    expect(scripts).toHaveLength(1);
    expect(scripts[0].content).toBe("ok");
    expect(scripts[0].sourcePath).toBe("data.extensions.scripts[8]");
  });
});

describe("P2-2 cardScripts 提取：边界与安全", () => {
  it("MAX_CARD_SCRIPT_CHARS：恰好 100000 接受，超过 100000 跳过", () => {
    const exact = "a".repeat(MAX_CARD_SCRIPT_CHARS);
    const over = "b".repeat(MAX_CARD_SCRIPT_CHARS + 1);
    const scripts = extractCardScripts({
      extensions: { scripts: [over, exact, { name: "短", content: "short" }] },
    });
    expect(scripts).toHaveLength(2);
    expect(scripts[0].content).toBe(exact);
    expect(scripts[0].chars).toBe(MAX_CARD_SCRIPT_CHARS);
    expect(scripts[0].sourcePath).toBe("extensions.scripts[1]");
    expect(scripts[1].content).toBe("short");
  });

  it("MAX_CARD_SCRIPTS=16：超过部分被丢弃，失败项不占名额", () => {
    const many: unknown[] = [];
    for (let i = 0; i < 25; i += 1) {
      many.push(i % 3 === 0 ? "" : "script-" + i);
    }
    const scripts = extractCardScripts({ extensions: { scripts: many } });
    expect(scripts).toHaveLength(MAX_CARD_SCRIPTS);
    expect(scripts.map((s) => s.content)).toEqual([
      "script-1",
      "script-2",
      "script-4",
      "script-5",
      "script-7",
      "script-8",
      "script-10",
      "script-11",
      "script-13",
      "script-14",
      "script-16",
      "script-17",
      "script-19",
      "script-20",
      "script-22",
      "script-23",
    ]);
    expect(new Set(scripts.map((s) => s.id)).size).toBe(16);

    // 跨容器也总共最多 16 个
    const across = extractCardScripts({
      data: {
        extensions: {
          TavernHelper_characterScripts: Array.from({ length: 10 }, (_, i) => "a-" + i),
          TavernHelper_globalScripts: Array.from({ length: 10 }, (_, i) => "b-" + i),
        },
      },
    });
    expect(across).toHaveLength(16);
    expect(across[15].content).toBe("b-5");
  });

  it("坏结构 / null / 数字 / 字符串 / 空对象 / 循环引用都返回 [] 不抛", () => {
    expect(extractCardScripts(null)).toEqual([]);
    expect(extractCardScripts(undefined)).toEqual([]);
    expect(extractCardScripts(0)).toEqual([]);
    expect(extractCardScripts("not json")).toEqual([]);
    expect(extractCardScripts([])).toEqual([]);
    expect(extractCardScripts({})).toEqual([]);
    expect(extractCardScripts({ data: null, extensions: null })).toEqual([]);
    expect(extractCardScripts({ data: { extensions: { scripts: "just a string, not a container" } } })).toEqual([]);
    expect(extractCardScripts({ data: { extensions: { scripts: 123 } } })).toEqual([]);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    cyclic.extensions = cyclic;
    expect(() => extractCardScripts(cyclic)).not.toThrow();
    expect(extractCardScripts(cyclic)).toEqual([]);
  });

  it("getter 抛错不拖垮其余来源", () => {
    const good = { extensions: { scripts: ["ok"] } };
    const badExt = {};
    Object.defineProperty(badExt, "scripts", {
      enumerable: true,
      get() {
        throw new Error("boom");
      },
    });
    const raw = {
      get extensions() {
        throw new Error("extensions boom");
      },
      data: { extensions: { TavernHelper_characterScripts: ["from-data"] } },
    };
    expect(extractCardScripts(raw).map((s) => s.content)).toEqual(["from-data"]);

    const rawBadItem = {
      data: {
        extensions: {
          scripts: [
            {
              get content() {
                throw new Error("item boom");
              },
            },
            "survivor",
          ],
        },
      },
    };
    expect(() => extractCardScripts(rawBadItem)).not.toThrow();
    // 单个坏项被跳过，同容器里后续合法脚本仍然提取
    expect(extractCardScripts(rawBadItem).map((s) => s.content)).toEqual(["survivor"]);
    expect(extractCardScripts(good).map((s) => s.content)).toEqual(["ok"]);
  });

  it("不读取普通文本 / 世界书 / 正则脚本 / 顶层任意 script 字段里的 JS 或 script 标签", () => {
    const raw = {
      spec: "chara_card_v2",
      data: {
        name: "普通卡",
        description: "<script>alert('desc')</script> const a = 1;",
        first_mes: "<script>window.parent.postMessage('x','*')</script>",
        mes_example: "<START> {{char}}: <script>evil()</script>",
        alternate_greetings: ["<script>alt()</script>"],
        system_prompt: "console.log('system')",
        creator_notes: "eval('x')",
        character_book: {
          entries: [
            { keys: ["a"], content: "<script>lore()</script>", extensions: { regex_scripts: [{ findRegex: "a", replaceString: "<script>regex()</script>" }] } },
          ],
        },
        extensions: {
          regex_scripts: [{ findRegex: "a", replaceString: "<script>regex()</script>", script: "evil()" }],
          depth_prompt: { prompt: "<script>depth()</script>" },
          custom: { script: "not-a-declared-key()" },
        },
      },
      extensions: {
        regex_scripts: [{ replaceString: "console.log('x')" }],
        other: ["<script>top()</script>"],
      },
      script: "console.log('top script field')",
      code: "console.log('top code field')",
    };
    expect(extractCardScripts(raw)).toEqual([]);
  });

  it("data.extensions 与顶层 extensions 同时存在：都读取且 data 优先；完全相同的镜像只读一次", () => {
    const different = extractCardScripts({
      data: { extensions: { scripts: ["from-data"] } },
      extensions: { scripts: ["from-top"] },
    });
    expect(different.map((s) => [s.content, s.sourcePath])).toEqual([
      ["from-data", "data.extensions.scripts[0]"],
      ["from-top", "extensions.scripts[0]"],
    ]);

    const shared = { scripts: ["only-once"] };
    const mirrored = extractCardScripts({ data: { extensions: shared }, extensions: { ...shared } });
    expect(mirrored).toHaveLength(1);
    expect(mirrored[0].sourcePath).toBe("data.extensions.scripts[0]");

    const sameRef = extractCardScripts({ data: { extensions: shared }, extensions: shared });
    expect(sameRef).toHaveLength(1);

    // 同一容器对象被两个声明键引用时，不重复提取
    const sharedArray = ["one"];
    const twice = extractCardScripts({
      extensions: { scripts: sharedArray, tavern_helper: { scripts: sharedArray } },
    });
    expect(twice).toHaveLength(1);
  });
});

describe("P2-2 cardScripts：稳定 id / hash / name", () => {
  it("fnv1a32 是标准 FNV-1a 32-bit 并按 UTF-16 code unit 计算", () => {
    expect(fnv1a32("")).toBe("811c9dc5");
    expect(fnv1a32("a")).toBe("e40c292c");
    expect(fnv1a32("foobar")).toBe("bf9cf968");
    expect(fnv1a32("中文")).toMatch(HEX8_RE);
    expect(fnv1a32("中文")).toBe(fnv1a32("中文"));
    expect(fnv1a32("中文")).not.toBe(fnv1a32("中⽂"));
    expect(cardScriptBaseId("p", "n", "c")).toBe("scr_" + fnv1a32("p\0n\0c"));
  });

  it("id 稳定、不同内容/名称/来源产生不同 id；hash 只由内容决定", () => {
    const raw = v2Card({
      TavernHelper_characterScripts: [
        { name: "同名", content: "same-content" },
        { name: "同名", content: "same-content" },
      ],
      scripts: ["same-content"],
    });
    const first = extractCardScripts(raw);
    const second = extractCardScripts(raw);
    expect(first.map((s) => s.id)).toEqual(second.map((s) => s.id));
    expect(first.map((s) => s.hash)).toEqual(second.map((s) => s.hash));
    expect(new Set(first.map((s) => s.id)).size).toBe(3);
    expect(new Set(first.map((s) => s.hash)).size).toBe(1);

    const changed = extractCardScripts(v2Card({ TavernHelper_characterScripts: [{ name: "同名", content: "same-content!" }] }));
    expect(changed[0].id).not.toBe(first[0].id);
    expect(changed[0].hash).not.toBe(first[0].hash);

    const renamed = extractCardScripts(v2Card({ TavernHelper_characterScripts: [{ name: "新名", content: "same-content" }] }));
    expect(renamed[0].id).not.toBe(first[0].id);
    expect(renamed[0].hash).toBe(first[0].hash);

    // 位置变化（前面插入一项）→ sourcePath 变化 → id 变化
    const moved = extractCardScripts(v2Card({ TavernHelper_characterScripts: ["inserted", { name: "同名", content: "same-content" }] }));
    expect(moved[1].id).not.toBe(first[0].id);
  });

  it("name 缺省回退 path，超长截断，内容保持原样（含前后空白 / </script> / 模板字符）", () => {
    const rawContent = "  const tpl = \`</script><script>alert(1)</script> \\\${x} \\\`\`;\\n\t  ";
    const scripts = extractCardScripts({
      data: {
        extensions: {
          scripts: [
            rawContent,
            { name: "   ", content: "no-name" },
            { name: "N".repeat(200), content: "long-name" },
          ],
        },
      },
    });
    expect(scripts).toHaveLength(3);
    expect(scripts[0].content).toBe(rawContent);
    expect(scripts[0].chars).toBe(rawContent.length);
    expect(scripts[0].name).toBe("data.extensions.scripts[0]");
    expect(scripts[1].name).toBe("data.extensions.scripts[1]");
    expect(scripts[2].name.length).toBe(120);
    expect(FALLBACK_SCRIPT_NAME).toBe("未命名脚本");

    // 直接调用 baseId 时 path/name 都空才回退名字（extractor 始终有 path）
    expect(extractCardScripts({ extensions: { scripts: ["x"] } })[0].sourcePath).toBe("extensions.scripts[0]");
  });
});
