import { describe, expect, it } from "vitest";
import {
  analyzeCardSupport,
  type CardSupportFinding,
  type CardSupportReport,
} from "../../src/lib/tavern/cardFeatures";

const LONG_MACRO = "a_really_long_unknown_macro_name_that_is_longer_than_forty_characters";

/** 干净 V2：只有已支持的特性，没有任何 findings。 */
const CLEAN_V2 = {
  spec: "chara_card_v2",
  data: {
    name: "干净卡",
    description: "你是 {{char}}，我是 {{user}}。日常问候即可。",
    personality: "温和、认真",
    scenario: "协会的会客厅",
    first_mes: "欢迎回来，{{user}}。",
    mes_example: "<START>\n{{user}}: 你好\n{{char}}: 你好。",
    system_prompt: "请保持角色。\n{{original}}",
    post_history_instructions: "保持简洁。",
    creator_notes: "作者注：普通卡。",
    alternate_greetings: ["备选开场白一", "备选开场白二"],
    extensions: {
      depth_prompt: { prompt: "在合适的时候提醒进度。", depth: 4, role: "system" },
    },
    character_book: {
      name: "干净书",
      extensions: { scan_depth: 5, token_budget: 1500, recursive_scanning: true },
      entries: [
        {
          keys: ["协会"],
          content: "协会是世界书设定。",
          enabled: true,
          constant: true,
          extensions: { group: "", sticky: 0, cooldown: 0, delay: 0, depth: 4, role: "system" },
        },
      ],
    },
  },
};

/** 一张几乎把所有不支持 / 部分支持特性都塞进来的问题卡。 */
const PROBLEM_CARD = {
  spec: "chara_card_v2",
  data: {
    name: "问题卡",
    description:
      "{{" + LONG_MACRO + "}} {{random::a,b}} {{roll:1d6}} {{foo}} {{reputation}} {{bar}} " +
      '<iframe src="https://evil.example/x"></iframe>',
    first_mes:
      "<script>alert(1)</script><style>.x{color:red}</style>" +
      '<div class="x" style="position: fixed; z-index: 5; transform: scale(1); animation: shake 1s; transition: all 1s; filter: blur(2px); background-image: url(https://example.com/x.png); width: var(--x); color: red;">hi</div>',
    mes_example: "<START>\n{{user}}: 你好\n{{char}}: 你好。",
    system_prompt: "普通系统提示。",
    extensions: {
      regex_scripts: [{ id: "r1" }, { id: "r2" }],
      TavernHelper: { entry: true },
      MVU: { enabled: true },
      depth_prompt: { prompt: "深度", depth: 4, role: "system" },
    },
    character_book: {
      scan_depth: 4,
      entries: [
        {
          name: "动态条目",
          probability: 50,
          selectiveLogic: 1,
          priority: 5,
          extensions: { group: "g", sticky: 1, cooldown: 2, delay: 1 },
          content: "MVU 变量条目 <%= 变量 %>",
        },
        { name: "正常条目", constant: true, content: "普通内容，{{user}} 可以读。" },
      ],
    },
    alternate_greetings: ["<details><summary>状态</summary>备选开场白</details>"],
    nickname: "小名",
    assets: [{ type: "icon", uri: "cover.png" }],
    group_only_greetings: ["群聊开场白"],
  },
};

/** 真实斗罗卡形态的缩样：合法内联样式 + class 属性 + 六个状态占位符 + details 状态栏。 */
const DOULUO_LIKE = {
  spec: "chara_card_v2",
  data: {
    name: "斗罗形态卡",
    description: "你是 {{char}}，我是 {{user}}。",
    first_mes: [
      '<div id="stci_user_container" class="stci-card" style="background-color: #4a5463; border-radius: 10px; color: #ffffff; margin: 10px; padding: 15px;">',
      "<details open>",
      '<summary style="font-size: 1.2em; font-weight: bold; cursor: pointer; color: #a9e0a2;">状态</summary>',
      '<ul style="list-style-type: none; padding-left: 0;">',
      "<li><strong>地点:</strong> <span>{{char_loc}}</span></li>",
      "<li><strong>当前状态:</strong> <span>{{char_status}}</span></li>",
      "<li><strong>系统状态:</strong> <span>{{system_status}}</span></li>",
      "<li><strong>持有词条:</strong> <ul>{{user_traits}}</ul></li>",
      "<li><strong>装备/物品:</strong> <ul>{{user_inventory}}</ul></li>",
      "</ul>",
      "</details>",
      '<div id="stci_others_content">{{other_characters_status}}</div>',
      "</div>",
    ].join("\n"),
    alternate_greetings: ["备选开场白一", "备选开场白二"],
    mes_example: "<START>\n{{user}}: 你好\n{{char}}: 你好，{{user}}。{{char_status}}",
    system_prompt: "保持角色。\n{{original}}",
    extensions: {
      depth_prompt: { prompt: "在合适的时机提醒进度。", depth: 4, role: "system" },
    },
    character_book: {
      scan_depth: 50,
      token_budget: 500,
      recursive_scanning: false,
      extensions: {},
      entries: [
        {
          name: "默认值条目",
          keys: ["关键词"],
          content: "这里是世界书正文。",
          enabled: true,
          constant: true,
          probability: 100,
          selectiveLogic: 0,
          priority: 0,
          extensions: { group: "", sticky: 0, cooldown: 0, delay: 0, depth: 4, role: "system" },
        },
        {
          name: "动态条目",
          keys: ["动态"],
          content: "这里是动态世界书正文。",
          enabled: true,
          constant: true,
          probability: 70,
          selectiveLogic: 1,
          extensions: { group: "主线", sticky: 1, cooldown: 0, delay: 0, depth: 4, role: "system" },
        },
      ],
    },
  },
};

function byId(report: CardSupportReport): Record<string, CardSupportFinding> {
  return Object.fromEntries(report.findings.map((finding) => [finding.id, finding]));
}

describe("analyzeCardSupport", () => {
  it("returns an empty report for null / invalid / garbage input without throwing", () => {
    const cases: unknown[] = [null, undefined, 0, "not a card", true, [], [1, 2], {}, { data: null }, { data: "x" }];
    for (const input of cases) {
      expect(() => analyzeCardSupport(input)).not.toThrow();
      expect(analyzeCardSupport(input)).toEqual({ findings: [], supported: [] });
    }

    const cyclic: Record<string, unknown> = { data: { name: "环", description: "普通文本" } };
    (cyclic.data as Record<string, unknown>).description = cyclic;
    expect(() => analyzeCardSupport(cyclic)).not.toThrow();
    expect(analyzeCardSupport(cyclic).findings).toEqual([]);
  });

  it("reports no findings for a clean CC V2 card and lists the supported features in order", () => {
    const report = analyzeCardSupport(CLEAN_V2);
    expect(report.findings).toEqual([]);
    expect(report.supported).toEqual([
      "mes_example 样例注入",
      "depth_prompt 深度指令",
      "世界书书级配置",
      "备选开场白",
      "system_prompt {{original}}",
    ]);
  });

  it("aggregates every problem category in fixed order with the right counts", () => {
    const report = analyzeCardSupport(PROBLEM_CARD);
    expect(report.findings.map((finding) => finding.id)).toEqual([
      "js-extensions",
      "active-html",
      "inline-css",
      "unknown-macros",
      "book-config-declared",
      "ejs-template",
      "unmapped-card-fields",
    ]);

    const found = byId(report);
    // regex_scripts 与动态世界书已落地：不再报 finding，只进 supported。
    expect(found["regex-scripts"]).toBeUndefined();
    expect(found["worldbook-dynamic"]).toBeUndefined();
    expect(found["js-extensions"]).toMatchObject({ severity: "unsupported", count: 3 });
    expect(found["js-extensions"].label).toBe("酒馆助手 / MVU 等脚本扩展");
    expect(found["js-extensions"].detail).toContain("显式");
    expect(found["js-extensions"].detail).toContain("API");
    expect(found["active-html"]).toMatchObject({ severity: "unsupported", count: 2 });
    expect(found["active-html"].label).toContain("on*");
    expect(found["inline-css"]).toMatchObject({ severity: "partial", count: 8 });
    expect(found["inline-css"].detail).toContain("过滤");
    expect(found["unknown-macros"]).toMatchObject({ severity: "partial", count: 1 });
    expect(found["book-config-declared"]).toMatchObject({ severity: "partial", count: 1 });
    expect(found["ejs-template"]).toMatchObject({ severity: "unsupported", count: 1 });
    expect(found["unmapped-card-fields"]).toMatchObject({
      severity: "partial",
      count: 2,
      label: "未参与提示词/渲染的 CC 字段",
      detail:
        "这些字段已随原始卡/书级元数据原样存档，但不会进入提示词或界面渲染（如昵称、素材与未识别的自定义顶层字段）",
    });
    expect(found["unmapped-card-fields"].examples).toEqual(["nickname", "assets"]);

    expect(report.supported).toEqual([
      "HTML 状态栏（安全渲染）",
      "自定义会话变量（自动注册）",
      "作用域自定义 CSS（class / style 安全子集）",
      "mes_example 样例注入",
      "depth_prompt 深度指令",
      "动态世界书（probability / 分组 / sticky / cooldown / delay）",
      "正则脚本（声明式子集）",
      "酒馆常用宏（random / pick / roll / time 等）",
      "备选开场白",
      "群聊专用开场白",
    ]);

    // examples：最多 3 条、每条 ≤40 字、无换行。
    for (const finding of report.findings) {
      expect(finding.examples?.length ?? 0).toBeLessThanOrEqual(3);
      for (const example of finding.examples ?? []) {
        expect(example.length).toBeLessThanOrEqual(40);
        expect(example).not.toContain("\n");
      }
    }
    expect(found["unknown-macros"].examples).toHaveLength(1);
    expect(found["unknown-macros"].examples?.[0].endsWith("…")).toBe(true);
    const unknownExamples = found["unknown-macros"].examples?.join(" ") ?? "";
    expect(unknownExamples).toContain("a_really_long");
    expect(unknownExamples).not.toContain("foo");
    expect(unknownExamples).not.toContain("reputation");
    expect(unknownExamples).not.toContain("random");
    expect(unknownExamples).not.toContain("roll");
    expect(found["inline-css"].examples?.join(" ")).toContain("position: fixed");
  });

  it("keeps Douluo top-level book config as declaration but now supports class CSS", () => {
    const report = analyzeCardSupport(DOULUO_LIKE);
    expect(report.findings.map((finding) => finding.id)).toEqual(["book-config-declared"]);

    const found = byId(report);
    expect(found["inline-css"]).toBeUndefined();
    expect(found["book-config-declared"]).toMatchObject({
      severity: "partial",
      count: 3,
      label: "书级世界书配置（仅顶层声明）",
    });
    expect(found["book-config-declared"].examples).toEqual([
      "scan_depth",
      "token_budget",
      "recursive_scanning",
    ]);
    expect(found["book-config-declared"].detail).toContain("SillyTavern");
    expect(report.supported).toEqual([
      "HTML 状态栏（安全渲染）",
      "状态占位符（6 个）",
      "作用域自定义 CSS（class / style 安全子集）",
      "mes_example 样例注入",
      "depth_prompt 深度指令",
      "动态世界书（probability / 分组 / sticky / cooldown / delay）",
      "备选开场白",
      "system_prompt {{original}}",
    ]);
    expect(report.supported).not.toContain("世界书书级配置");
    expect(report.supported).not.toContain("正则脚本（声明式子集）");
  });

  it("counts book-level config as supported only when it lives under character_book.extensions", () => {
    const report = analyzeCardSupport({
      spec: "chara_card_v2",
      data: {
        name: "扩展书配置卡",
        character_book: {
          extensions: { scan_depth: 5, token_budget: 3000, recursive_scanning: true },
          entries: [],
        },
      },
    });
    expect(report.findings.map((finding) => finding.id)).not.toContain("book-config-declared");
    expect(report.supported).toContain("世界书书级配置");
  });

  it("ignores null top-level book config values", () => {
    const report = analyzeCardSupport({
      spec: "chara_card_v2",
      data: {
        name: "空声明",
        character_book: {
          scan_depth: null,
          token_budget: null,
          recursive_scanning: null,
          extensions: {},
        },
      },
    });
    expect(report.findings.map((finding) => finding.id)).not.toContain("book-config-declared");
    expect(report.supported).not.toContain("世界书书级配置");
  });

  it("treats dynamic worldbook fields, including priority, as supported rather than a finding", () => {
    const report = analyzeCardSupport({
      spec: "chara_card_v2",
      data: {
        name: "嵌套动态字段",
        character_book: {
          entries: [
            { name: "嵌套条目", extensions: { probability: 30, selectiveLogic: 2 } },
            { name: "优先级条目", priority: 5 },
            { name: "扩展优先级条目", extensions: { priority: 7 } },
          ],
        },
      },
    });
    expect(report.findings).toEqual([]);
    expect(report.supported).toContain(
      "动态世界书（probability / 分组 / sticky / cooldown / delay）",
    );
    expect(report.findings.map((finding) => finding.id)).not.toContain("worldbook-dynamic");
  });

  it("supports V1 flat cards and the raw.extensions compatibility path", () => {
    const v1 = {
      name: "V1 卡",
      description: "你好，{{user}}。",
      first_mes: "你好。",
      extensions: { regex_scripts: [{ id: "r1" }] },
    };
    const v1Report = analyzeCardSupport(v1);
    expect(v1Report.findings).toEqual([]);
    expect(v1Report.supported).toContain("正则脚本（声明式子集）");

    const v2RawExtensions = {
      spec: "chara_card_v2",
      data: { name: "V2 顶层扩展", description: "普通文本" },
      extensions: { regex_scripts: [{ id: "a" }, { id: "b" }] },
    };
    const v2Report = analyzeCardSupport(v2RawExtensions);
    expect(v2Report.findings).toEqual([]);
    expect(v2Report.supported).toContain("正则脚本（声明式子集）");
  });
  it("recognizes supported ST macro heads (single/:: args and case) without unknown-macros", () => {
    const report = analyzeCardSupport({
      spec: "chara_card_v2",
      data: {
        name: "常用宏卡",
        description:
          "{{random::a,b}} {{pick:a,b}} {{roll:1d6}} {{time}} {{date}} {{weekday}} {{newline}} {{RANDOM::x,y}}",
      },
    });
    expect(report.findings).toEqual([]);
    expect(report.supported).toEqual(["酒馆常用宏（random / pick / roll / time 等）"]);
  });

  it("does not flag valid whitelisted inline styles", () => {
    const report = analyzeCardSupport({
      spec: "chara_card_v2",
      data: {
        name: "样式卡",
        first_mes:
          '<span style="color: #fff; background-color: #222; border-radius: 6px; padding: 2px 6px;">你好</span>',
      },
    });
    expect(report.findings).toEqual([]);
    expect(report.supported).toEqual(["作用域自定义 CSS（class / style 安全子集）"]);
  });

  it("treats valid custom placeholders as auto-registered session variables", () => {
    const report = analyzeCardSupport({
      spec: "chara_card_v2",
      data: {
        name: "自定义变量卡",
        description:
          "{{my_field}} {{affection}} {{ my_field }} {{affection}} {{CHAR_LEVEL}} {{char}} {{user}}",
        first_mes: "你好，{{user}}。",
      },
    });
    expect(report.findings).toEqual([]);
    expect(report.supported).toEqual(["自定义会话变量（自动注册）"]);
  });

  it("does not count builtin placeholders, ST macros, or reserved words as custom variables", () => {
    const report = analyzeCardSupport({
      data: {
        name: "保留字卡",
        description:
          "{{char}} {{user}} {{original}} {{char_loc}} {{char_status}} {{system_status}} " +
          "{{user_traits}} {{user_inventory}} {{other_characters_status}} " +
          "{{random}} {{pick}} {{roll}} {{time}} {{date}} {{weekday}} {{newline}}",
      },
    });
    expect(report.findings).toEqual([]);
    expect(report.supported).toEqual([
      "状态占位符（6 个）",
      "酒馆常用宏（random / pick / roll / time 等）",
    ]);
    expect(report.supported).not.toContain("自定义会话变量（自动注册）");
  });

  it("keeps invalid or argumented unknown macros in unknown-macros", () => {
    const tooLong = "a".repeat(33);
    const report = analyzeCardSupport({
      data: {
        name: "非法变量卡",
        description: "{{1bad}} {{foo-bar}} {{foo:bar}} {{a b}} {{" + tooLong + "}}",
      },
    });
    expect(report.findings.map((finding) => finding.id)).toEqual(["unknown-macros"]);
    expect(report.findings[0]).toMatchObject({ severity: "partial", count: 5 });
    expect(report.findings[0].examples).toHaveLength(3);
    expect(report.findings[0].examples).toContain("{{1bad}}");
    expect(report.findings[0].examples).toContain("{{foo-bar}}");
    expect(report.supported).toEqual([]);

    const mixed = analyzeCardSupport({
      data: { name: "混合", description: "{{my_field}} {{bad-key}}" },
    });
    expect(mixed.findings.map((finding) => finding.id)).toEqual(["unknown-macros"]);
    expect(mixed.findings[0].count).toBe(1);
    expect(mixed.supported).toEqual(["自定义会话变量（自动注册）"]);
  });

  const scriptContainers: Array<[string, unknown]> = [
    ["TavernHelper_characterScripts", ["console.log('MVU')"]],
    ["TavernHelper_globalScripts", ["globalScript()"]],
    ["tavern_helper_scripts", ["helper()"]],
    ["character_scripts", ["characterScript()"]],
    ["scripts", ["script()"]],
    ["tavern_helper", { scripts: ["helperScript()"] }],
  ];
  it.each(scriptContainers)(
    "supports declared script container %s via the isolated runner",
    (key, value) => {
      const report = analyzeCardSupport({
        data: { name: "脚本卡", extensions: { [key]: value } },
      });
      expect(report.findings).toEqual([]);
      expect(report.supported).toEqual(["隔离脚本沙箱（需显式启用，受限协议）"]);
    },
  );

  it("accepts string and content/script/code script items", () => {
    const report = analyzeCardSupport({
      data: {
        name: "脚本对象卡",
        extensions: {
          TavernHelper_characterScripts: [{ content: "MVU.set()" }],
          TavernHelper_globalScripts: [{ script: "global()" }],
          tavern_helper_scripts: [{ code: "helper()" }],
        },
      },
    });
    expect(report.findings).toEqual([]);
    expect(report.supported).toEqual(["隔离脚本沙箱（需显式启用，受限协议）"]);
  });

  it("still reports unsupported JS extensions and counts only those parts", () => {
    const report = analyzeCardSupport({
      data: {
        name: "混合脚本卡",
        extensions: {
          TavernHelper_characterScripts: ["MVU.updateVariable()"],
          TavernHelper: { entry: true },
          MVU: { enabled: true },
        },
      },
    });
    expect(report.findings.map((finding) => finding.id)).toEqual(["js-extensions"]);
    expect(report.findings[0]).toMatchObject({ severity: "unsupported", count: 2 });
    expect(report.findings[0].examples?.sort()).toEqual(["MVU", "TavernHelper"]);
    expect(report.findings[0].detail).toContain("显式");
    expect(report.findings[0].detail).toContain("隔离");
    expect(report.findings[0].detail).toContain("API");
    expect(report.supported).toEqual(["隔离脚本沙箱（需显式启用，受限协议）"]);
  });

  it("keeps raw script, iframe, and inline event attributes as active-html", () => {
    const report = analyzeCardSupport({
      data: {
        name: "原始 HTML",
        first_mes:
          '<iframe src="https://evil.example/x"></iframe>' +
          '<button onclick="go()">go</button><img onerror="bad()">' +
          "<script>alert(1)</script>",
      },
    });
    expect(report.findings.map((finding) => finding.id)).toEqual(["active-html"]);
    expect(report.findings[0]).toMatchObject({ severity: "unsupported", count: 4 });
    expect(report.findings[0].examples?.join(" ")).toContain("onclick");
    expect(report.supported).not.toContain("沙箱 iframe 前端卡（tavern-frame 代码块）");
    expect(report.supported).not.toContain("隔离脚本沙箱（需显式启用，受限协议）");
  });

  it("supports tavern-frame / tavern-iframe fenced blocks without treating source as raw HTML", () => {
    const frame =
      '\u0060\u0060\u0060tavern-frame title="骰子"\n' +
      '<button onclick="roll()">roll</button><script>alert(1)</script>\n' +
      "\u0060\u0060\u0060";
    const report = analyzeCardSupport({ data: { name: "前端卡", first_mes: frame } });
    expect(report.findings).toEqual([]);
    expect(report.supported).toEqual(["沙箱 iframe 前端卡（tavern-frame 代码块）"]);

    const tilde = "~~~tavern-iframe\n<div onclick=\"x\">hi</div>\n~~~";
    const tildeReport = analyzeCardSupport({ data: { name: "前端卡2", first_mes: tilde } });
    expect(tildeReport.findings).toEqual([]);
    expect(tildeReport.supported).toEqual(["沙箱 iframe 前端卡（tavern-frame 代码块）"]);
  });

  it("supports ordinary class, safe inline style, and safe style blocks without findings", () => {
    const report = analyzeCardSupport({
      data: {
        name: "安全 CSS 卡",
        first_mes:
          "<style>.card { color: red; font-weight: bold; }</style>" +
          '<div class="card" style="color: #fff; padding: 4px 8px;">hi</div>',
      },
    });
    expect(report.findings).toEqual([]);
    expect(report.supported).toEqual(["作用域自定义 CSS（class / style 安全子集）"]);
  });

  it("does not flag many ordinary class attributes as inline-css", () => {
    const html = Array.from(
      { length: 12 },
      (_, index) => '<div class="c' + index + '" style="color: red">x</div>',
    ).join("");
    const report = analyzeCardSupport({ data: { name: "class 卡", first_mes: html } });
    expect(report.findings).toEqual([]);
    expect(report.supported).toContain("作用域自定义 CSS（class / style 安全子集）");
  });

  const dangerousStyleBlocks: Array<[string, string]> = [
    ["@import", "<style>@import url(https://evil.example/a.css);</style>"],
    ["@font-face", "<style>@font-face { font-family: x; src: local(x); }</style>"],
    ["url(", "<style>.x { background: url(https://evil.example/x.png); }</style>"],
    ["expression", "<style>.x { width: expression(alert(1)); }</style>"],
    ["position: fixed", "<style>.x { position: fixed; }</style>"],
    ["!important", "<style>.x { color: red !important; }</style>"],
  ];
  it.each(dangerousStyleBlocks)("reports dangerous style block %s as partial inline-css", (name, css) => {
    const report = analyzeCardSupport({ data: { name: "危险 CSS", first_mes: css } });
    expect(report.findings.map((finding) => finding.id)).toEqual(["inline-css"]);
    expect(report.findings[0]).toMatchObject({ severity: "partial", count: 1 });
    expect(report.findings[0].detail).toContain("过滤");
    expect(report.findings[0].examples?.join(" ").toLowerCase()).toContain(name.toLowerCase());
    expect(report.supported).toContain("作用域自定义 CSS（class / style 安全子集）");
  });

  const dangerousInlineStyles: Array<[string, string]> = [
    ["position: fixed", '<div style="position: fixed">x</div>'],
    ["url(", '<div style="background: url(https://evil.example/x)">x</div>'],
    ["expression", '<div style="width: expression(alert(1))">x</div>'],
    ["!important", '<div style="color: red !important">x</div>'],
  ];
  it.each(dangerousInlineStyles)("reports dangerous inline style %s as partial inline-css", (name, html) => {
    const report = analyzeCardSupport({ data: { name: "危险内联 CSS", first_mes: html } });
    expect(report.findings.map((finding) => finding.id)).toEqual(["inline-css"]);
    expect(report.findings[0]).toMatchObject({ severity: "partial", count: 1 });
    expect(report.findings[0].detail).toContain("过滤");
    expect(report.findings[0].examples?.join(" ").toLowerCase()).toContain(name.toLowerCase());
  });

  it("treats group_only_greetings as supported and not unmapped", () => {
    const report = analyzeCardSupport({
      data: { name: "群聊卡", group_only_greetings: ["群聊开场白"] },
    });
    expect(report.findings).toEqual([]);
    expect(report.supported).toEqual(["群聊专用开场白"]);
  });

  it("keeps unmapped findings for nickname/assets and unknown custom top-level fields only", () => {
    const report = analyzeCardSupport({
      data: {
        name: "未映射卡",
        nickname: "昵称",
        assets: [{ type: "icon", uri: "x.png" }],
        customTop: "值",
        group_only_greetings: ["群聊开场白"],
      },
    });
    expect(report.findings.map((finding) => finding.id)).toEqual(["unmapped-card-fields"]);
    expect(report.findings[0]).toMatchObject({ severity: "partial", count: 3 });
    expect(report.findings[0].examples).toEqual(["nickname", "assets", "customTop"]);
    expect(report.findings[0].detail).toContain("昵称");
    expect(report.findings[0].detail).not.toContain("群聊");
    expect(report.supported).toEqual(["群聊专用开场白"]);
  });
});
