import { describe, expect, it, vi } from "vitest";
import {
  buildCardSystemLayer,
  buildChatPrompt,
  buildExampleDialogueLayer,
  expandReplyMacros,
  expandPromptMacros,
  type MacroRuntime,
  type PersonaJson,
} from "../../src/server/llm/prompts";
import { expandTavernMacros } from "../../src/lib/tavern/macros";
import { resolveGreetingText } from "../../src/server/tavern/statusService";

const FIXED_NOW = new Date("2024-03-03T20:30:15.000Z");

function fixedRuntime(overrides: Partial<MacroRuntime> = {}): MacroRuntime {
  return {
    random: () => 0,
    now: () => FIXED_NOW,
    timeZone: "UTC",
    seed: "seed",
    ...overrides,
  };
}

describe("buildChatPrompt × SillyTavern 常用宏", () => {
  it("各层 description/scenario/system_prompt/mes_example/世界书/PHI/userPersona/记忆/样例都展开", () => {
    const runtime = fixedRuntime();
    const pickExpected = expandTavernMacros("{{pick::甲,乙,丙}}", runtime);
    const prompt = buildChatPrompt({
      masterName: "薇拉",
      userName: "阿辰",
      persona: {
        description:
          "DESC {{char}} / {{user}} 骰 {{roll:1d6}} 选 {{random::红,蓝}} 未知 {{foo}}",
        scenario: "场景 {{time}} / {{date}}",
        system_prompt: "{{original}} SP_MARK 掷骰 {{roll:1d6}} 固定 {{pick::甲,乙,丙}}",
        mes_example: "MES {{char}} 对 {{user}} {{roll:2d4+3}} {{weekday}}",
        post_history_instructions: "PHI_MARK {{date}}{{newline}}PHI_NEXT",
      },
      worldInfoBefore: "WB_BEFORE {{roll:1d6}} {{user}}",
      worldInfoAfter: "WB_AFTER {{time}}",
      userPersona: "PERSONA {{char}} {{random::x,y}}",
      memories: [{ category: "story", content: "MEM_MARK {{roll:1d6}}" }],
      macroRuntime: runtime,
    });

    expect(prompt).toContain("DESC 薇拉 / 阿辰 骰 1 选 红 未知 {{foo}}");
    expect(prompt).toContain("场景 20:30 / 2024-03-03");
    expect(prompt).toContain("SP_MARK 掷骰 1 固定");
    expect(prompt).toContain(pickExpected);
    expect(prompt).toContain("MES 薇拉 对 阿辰 5 Sunday");
    expect(prompt).toContain("PHI_MARK 2024-03-03\nPHI_NEXT");
    expect(prompt).toContain("WB_BEFORE 1 阿辰");
    expect(prompt).toContain("WB_AFTER 20:30");
    expect(prompt).toContain("PERSONA 薇拉 x");
    expect(prompt).toContain("MEM_MARK 1");
    // {{original}} 仍先被角色锚点替换
    expect(prompt).not.toContain("{{original}}");
    expect(prompt).toContain("留在角色里，不要出戏。");
    // 未知宏在提示词侧保留，已展开的宏不残留
    expect(prompt).toContain("{{foo}}");
    for (const leftover of [
      "{{roll",
      "{{random",
      "{{pick",
      "{{time}}",
      "{{date}}",
      "{{weekday}}",
      "{{newline}}",
      "{{char}}",
      "{{user}}",
    ]) {
      expect(prompt).not.toContain(leftover);
    }
  });

  it("sample_dialogues 的语气样例层也展开 ST 宏", () => {
    const prompt = buildChatPrompt({
      masterName: "薇拉",
      userName: "阿辰",
      persona: {
        sample_dialogues: [
          { scene: "SAMPLE_SCENE {{roll:1d6}}", text: "SAMPLE_TEXT {{random::甲,乙}}" },
        ],
      },
      memories: [],
      macroRuntime: { random: () => 0.999999 },
    });
    expect(prompt).toContain("SAMPLE_SCENE 6");
    expect(prompt).toContain("SAMPLE_TEXT 乙");
  });

  it("同一次 buildChatPrompt 内相同 random 宏只求值一次，各处值相同", () => {
    const random = vi.fn().mockReturnValueOnce(0).mockReturnValue(0.999999);
    const prompt = buildChatPrompt({
      masterName: "薇拉",
      persona: {
        system_prompt: "{{original}} S {{random::左,右}}",
        description: "D {{random::左,右}}",
      },
      worldInfoBefore: "W {{random::左,右}}",
      memories: [],
      macroRuntime: { random },
    });
    expect(prompt.match(/左/g)?.length).toBe(3);
    expect(prompt).not.toContain("右");
    expect(random).toHaveBeenCalledTimes(1);
  });

  it("同一 runtime 两次调用结果确定；不传 runtime 默认也能展开 newline/time", () => {
    const ctx = {
      masterName: "薇拉",
      userName: "阿辰",
      persona: { description: "ROLL {{roll:1d6}} TIME {{date}} 新行{{newline}}末" },
      memories: [],
      macroRuntime: fixedRuntime(),
    };
    expect(buildChatPrompt(ctx)).toBe(buildChatPrompt(ctx));
    const noRuntime = buildChatPrompt({
      masterName: "薇拉",
      persona: { description: "新行{{newline}}末" },
      memories: [],
    });
    expect(noRuntime).toContain("新行\n末");
  });
});

describe("buildCardSystemLayer / buildExampleDialogueLayer × 宏", () => {
  it("buildCardSystemLayer 可选第 5 个 runtime：{{original}} 替换后再展开 roll/char", () => {
    const out = buildCardSystemLayer(
      { system_prompt: "{{original}} ROLL_MARK {{roll:1d6}} {{char}} {{user}}" },
      "薇拉",
      false,
      "阿辰",
      { random: () => 0.999999 },
    );
    expect(out).toContain("角色扮演");
    expect(out).toContain("ROLL_MARK 6 薇拉 阿辰");
    expect(out).not.toContain("{{original}}");
    expect(out).not.toContain("{{roll");
  });

  it("buildCardSystemLayer 无 system_prompt 时仍展开角色层（旧签名兼容）", () => {
    expect(buildCardSystemLayer({}, "薇拉")).toContain("【角色扮演】");
    expect(buildCardSystemLayer({}, "薇拉", true, "阿辰")).toContain("defined as 阿辰");
  });

  it("buildExampleDialogueLayer 第 4 个参数可用 runtime，旧 3 参调用仍工作", () => {
    const layer = buildExampleDialogueLayer(
      { mes_example: "MES {{roll:1d6}} {{char}}" },
      "薇拉",
      "阿辰",
      { random: () => 0.999999 },
    );
    expect(layer).toContain("MES 6 薇拉");
    expect(buildExampleDialogueLayer({ mes_example: "{{char}} 在" }, "薇拉")).toContain("薇拉 在");
  });
});

describe("expandReplyMacros × SillyTavern 常用宏", () => {
  it("random/roll 展开，未知宏清理，状态占位符仍由 snapshot 填充", () => {
    const out = expandReplyMacros(
      "{{char}} 掷骰 {{roll:1d6}} 选 {{random::A,B}} 地点 {{char_loc}} 物品 {{user_inventory}} 未知 {{foo}}",
      "薇拉",
      "阿辰",
      { char_loc: "圣魂村" },
      { random: () => 0.999999, now: () => FIXED_NOW, timeZone: "UTC" },
    );
    expect(out).toContain("薇拉 掷骰 6 选 B");
    expect(out).toContain("地点 圣魂村");
    expect(out).toContain("物品 <li>暂无物品</li>");
    expect(out).not.toContain("{{");
  });

  it("不传 runtime 也展开 ST 常用宏，未知宏仍被清理", () => {
    const out = expandReplyMacros("{{roll:1d6}}|{{time}}|{{random::A,B}}|{{foo}}", "薇拉");
    expect(out).toMatch(/^[1-6]\|\d{2}:\d{2}\|[AB]\|$/);
    expect(out).not.toContain("{{");
  });

  it("{{original}} 在输出侧不是特殊宏（按未知宏清理）", () => {
    expect(expandReplyMacros("X {{original}} Y", "薇拉")).toBe("X  Y");
    expect(expandReplyMacros("{{roll:1d0}}", "薇拉")).toBe("");
  });

  it("展开顺序：先 char/user 再 ST 宏再状态填充（嵌套 {{user}} 也可展开）", () => {
    const out = expandReplyMacros(
      "{{random::{{user}},b}}",
      "薇拉",
      "阿辰",
      undefined,
      { random: () => 0.999999 },
    );
    expect(out).toBe("b");
  });
});

describe("resolveGreetingText × SillyTavern 常用宏", () => {
  it("开场白中的 roll/random/time 可展开，可注入 runtime，状态占位符仍填 snapshot", () => {
    const card: PersonaJson = {
      first_mes: "G {{char}} {{roll:1d6}} {{random::x,y}} {{char_loc}} {{date}} {{weekday}}",
    };
    const out = resolveGreetingText(card, "薇拉", 0, {
      userName: "阿辰",
      snapshot: { char_loc: "王城" },
      macroRuntime: { random: () => 0.999999, now: () => FIXED_NOW, timeZone: "UTC" },
    });
    expect(out).toBe("G 薇拉 6 y 王城 2024-03-03 Sunday");
  });

  it("不传 runtime 也展开 roll/time/random，不残留已知宏", () => {
    const out = resolveGreetingText(
      { first_mes: "{{roll:1d6}} {{time}} {{random::a,b}}" },
      "薇拉",
      0,
    );
    expect(out).toMatch(/^[1-6] \d{2}:\d{2} [ab]$/);
    expect(out).not.toContain("{{");
  });

  it("旧 opts（userName/snapshot）与旧测试行为保持兼容", () => {
    const out = resolveGreetingText(
      { first_mes: "{{char}} 在 {{char_loc}}", alternate_greetings: ["ALT"] },
      "薇拉",
      1,
      { userName: "阿辰", snapshot: { char_loc: "营地" } },
    );
    expect(out).toBe("ALT");
  });
});

describe("expandPromptMacros（chatTurn 的 depth_prompt / at_depth 复用入口）", () => {
  it("一次调用同时展开 char/user 与 ST 常用宏，未知宏仍保留", () => {
    const out = expandPromptMacros(
      "{{char}}/{{user}} 掷骰 {{roll:1d6}} 选 {{random::A,B}} {{time}} {{foo}}",
      "薇拉",
      "阿辰",
      { random: () => 0.999999, now: () => FIXED_NOW, timeZone: "UTC" },
    );
    expect(out).toBe("薇拉/阿辰 掷骰 6 选 B 20:30 {{foo}}");
    expect(expandPromptMacros("A{{newline}}B", "薇拉")).toBe("A\nB");
  });
});
