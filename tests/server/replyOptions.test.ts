import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, ScriptedModel, emptyLengthResponse, text } from "../llm/helpers";
import type { Db } from "../../src/server/db";
import { chatLog, masterAffinity, masters, saves } from "../../src/server/db/schema";
import { createSession, ensureActiveSession, getSession } from "../../src/server/chatSessions";
import { loadHistory } from "../../src/server/llm/promptContext";
import { setRpEnabled } from "../../src/server/rp";
import { addAffinityPoints } from "../../src/server/masters";
import { setUserPersona } from "../../src/server/userPersona";
import { assignBook, createBook, replaceBookEntries } from "../../src/server/worldbook";
import {
  REPLY_OPTIONS_MAX_OUTPUT_TOKENS,
  REPLY_OPTION_PROMPT_VERSION,
  REPLY_OPTION_STYLES_BASE,
  REPLY_OPTION_STYLES_R18,
  __resetReplyOptionsCache,
  buildReplyOptionsSystemPrompt,
  buildReplyOptionsUserPrompt,
  generateReplyOptions,
  parseReplyOptionsJson,
  requiredReplyOptionStyles,
  validateReplyOptionContent,
} from "../../src/server/llm/replyOptions";

// v4 契约：R18 开启恰好 5 条（正常 / 幽默 / 反驳·嘲讽·训斥 / 神人 / R18），
// R18 关闭恰好 4 条（不含 R18）。R18 永不接受位置补位，必须显式标记且内容
// 同时命中露骨动作 + 性俚语；关闭态禁止成人向内容。这里覆盖提示词契约、JSON
// 归一化、内容二次校验、自动重试、force 换一批、缓存指纹（R18 开关 / 世界书 /
// 角色卡摘要 / 玩家设定 / 关系阶段）与旧有世界书/排序行为。

let db: Db;
let userId: string;
let sessionId: string;
let masterId: string;
let masterName: string;

const MASTER_LINE = "她把杯盏往你面前推了推，眼尾微弯：「这么晚还来找我，是舍不得走？」";
const USER_LINE = "（在你对面坐下）我只是路过，顺便看看你。";

const OPTION_TEXTS: Record<string, string> = {
  正常: "（放下杯子）我确实还没想走，想再坐一会儿。",
  幽默: "路过？我明明是专程来蹭你这杯茶的。",
  "反驳/嘲讽/训斥": "少来这套。你哪只眼睛看见我舍不得了？",
  神人: "（严肃地掏出小本子）请问，舍不得走这个症状挂哪个科？",
  // 必须同时命中露骨动作（操/按着）与性俚语/身体词（腿软/流水），否则 generate 的内容校验会判不合格。
  R18: "行啊，那就别端着了。过来坐我腿上，我今晚非操到你腿软流水不可。",
};
const ALT_TEXTS: Record<string, string> = {
  正常: "（笑）那我先坐下了。",
  幽默: "这茶该不会是你特意为我留的吧？",
  "反驳/嘲讽/训斥": "你这话自己信吗？绕半天全是别人的错。",
  神人: "（认真）坦白从宽，你是不是偷偷算准了我会来？",
  R18: "茶先放着。门关好，过来，我按着你操到腿软流水，看你还怎么端着。",
};

function optionsJson(styles: readonly string[], texts: Record<string, string>): string {
  return JSON.stringify({ options: styles.map((style) => ({ style, text: texts[style] })) });
}

const OPTION_JSON = optionsJson(REPLY_OPTION_STYLES_R18, OPTION_TEXTS);
const OPTION_JSON_BASE = optionsJson(REPLY_OPTION_STYLES_BASE, OPTION_TEXTS);
const ALT_JSON = optionsJson(REPLY_OPTION_STYLES_R18, ALT_TEXTS);
const FENCE = String.fromCharCode(96).repeat(3);

function assertInOrder(haystack: string, needles: readonly string[]): void {
  let cursor = -1;
  for (const needle of needles) {
    const next = haystack.indexOf(needle, cursor + 1);
    expect(next, "缺少或顺序不对：" + needle).toBeGreaterThan(cursor);
    cursor = next;
  }
}

function allPrompt(call: { system: string; messages: Array<{ text: string }> }): string {
  return call.system + "\n" + call.messages.map((m) => m.text).join("\n");
}

function userPrompt(call: { messages: Array<{ text: string }> }): string {
  return call.messages.map((m) => m.text).join("\n");
}

beforeEach(() => {
  ({ db, userId } = createTestDb());
  __resetReplyOptionsCache();
  // 每个用例都显式设置 rp 开关（默认开 R18）；关闭场景在用例内改回 false。
  setRpEnabled(db, true);
  const save = db.select().from(saves).where(eq(saves.userId, userId)).get()!;
  masterId = save.activeMasterId!;
  masterName = db.select().from(masters).where(eq(masters.id, masterId)).get()!.name;
  sessionId = ensureActiveSession(db, userId, masterId);
  // 清掉 ensureChatGreeting 可能写入的开场白，换成可预期的两轮测试对话（同毫秒，user 先 master 后）。
  db.delete(chatLog).where(eq(chatLog.sessionId, sessionId)).run();
  db.insert(chatLog).values([
    { id: "ro-u1", userId, role: "user", content: USER_LINE, masterId: null, mode: "chat", sessionId, createdAt: 2000 },
    { id: "ro-m1", userId, role: "master", content: MASTER_LINE, masterId, mode: "chat", sessionId, createdAt: 2000 },
  ]).run();
});

describe("v4 风格契约（5 条 / 4 条）", () => {
  it("必需风格：R18 开 5 条、关 4 条，顺序固定", () => {
    expect(REPLY_OPTION_STYLES_BASE).toEqual(["正常", "幽默", "反驳/嘲讽/训斥", "神人"]);
    expect(REPLY_OPTION_STYLES_R18).toEqual(["正常", "幽默", "反驳/嘲讽/训斥", "神人", "R18"]);
    expect(requiredReplyOptionStyles(true)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(requiredReplyOptionStyles(false)).toEqual([...REPLY_OPTION_STYLES_BASE]);
    expect(requiredReplyOptionStyles(true)).toHaveLength(5);
    expect(requiredReplyOptionStyles(false)).toHaveLength(4);
    expect(requiredReplyOptionStyles(false)).not.toContain("R18");
    expect(REPLY_OPTION_PROMPT_VERSION).toContain("reply-options");
  });
});

describe("系统提示词 · R18 开启", () => {
  it("硬性规格：恰好 5 条，风格按 正常→幽默→反驳/嘲讽/训斥→神人→R18 排列", () => {
    const sys = buildReplyOptionsSystemPrompt(true);
    expect(sys).toContain("回复选项编剧");
    expect(sys).toContain("恰好 5 条");
    expect(sys).toContain("本轮 R18 已开启");
    expect(sys).toContain("第 5 条「R18」必须显式出现且必须足够露骨");
    const spec = sys.split("\n").find((l) => l.includes("style 必须且只能按此顺序")) ?? "";
    expect(spec).not.toBe("");
    assertInOrder(spec, ["「正常」", "「幽默」", "「反驳/嘲讽/训斥」", "「神人」", "「R18」"]);
    assertInOrder(sys, ["1.「正常」", "2.「幽默」", "3.「反驳/嘲讽/训斥」", "4.「神人」", "5.「R18」"]);
    const skeleton = sys.split("\n").find((l) => l.includes('"options":[')) ?? "";
    expect(skeleton).not.toBe("");
    assertInOrder(skeleton, ['"style":"正常"', '"style":"幽默"', '"style":"反驳/嘲讽/训斥"', '"style":"神人"', '"style":"R18"']);
    expect(skeleton.match(/"style":/g)).toHaveLength(5);
  });

  it("鱼八股六大类与去 AI 腔要求齐全", () => {
    const sys = buildReplyOptionsSystemPrompt(true);
    expect(sys).toContain("去鱼八股");
    expect(sys).toContain("严禁「鱼八股」");
    for (const k of ["单字硬切", "认错官腔", "总结癖", "穿帮自述", "复读固定短语", "固定句式"]) {
      expect(sys, "缺少鱼八股分类：" + k).toContain(k);
    }
    expect(sys).toContain("不是……而是……");
    expect(sys).toContain("缓缓/微微/轻轻");
    expect(sys).toContain("元话语");
  });

  it("神人/弱智吧素材、贴吧味与语气助词少、世界书权重指导齐全", () => {
    const sys = buildReplyOptionsSystemPrompt(true);
    expect(sys).toContain("超级迷惑行为");
    expect(sys).toContain("弱智吧");
    expect(sys).toContain("生蚝");
    expect(sys).toContain("冰箱");
    expect(sys).toContain("贴吧味");
    expect(sys).toContain("语气助词少");
    expect(sys).toContain("最高权重 · 最近对话");
    expect(sys).toContain("高权重 · 世界书设定");
    expect(sys).toContain("提高世界书参与比例");
    expect(sys).toContain("以上文为主");
  });

  it("v4 文案：长度档、幽默固定公式、反驳句法、神人荒诞逻辑/流程错位、R18 必须同时满足、去鱼八股差异配额与自查", () => {
    const sys = buildReplyOptionsSystemPrompt(true);
    // 长度从旧 15–120 改为 8–110，并新增「至少 2 条 ≤35 字」长短错落要求。
    expect(sys).toContain("每条 8–110 字");
    expect(sys).toContain("至少 2 条 ≤35 字");
    expect(sys).not.toContain("15–120");
    expect(sys).not.toContain("15-120");
    // 各风格新增写法。
    expect(sys).toContain("固定公式");
    expect(sys).toContain("贴吧味在句法不在词库");
    expect(sys).toContain("必须能用一句话复述其中的荒诞逻辑");
    expect(sys).toContain("正经流程错位");
    // R18 必须同时命中动作 + 俚语；边界与「别求饶」示例不再互相冲突。
    expect(sys).toContain("必须同时满足");
    expect(sys).toContain("不写未成年人、兽交、排泄、现实伤害");
    expect(sys).toContain("别求饶");
    // 去鱼八股 v4 追补：万能接话/统一开头、批内差异配额、自查复核。
    expect(sys).toContain("万能接话/统一开头");
    expect(sys).toContain("批内差异配额");
    expect(sys).toContain("至少两条不以「我/你」开头");
    expect(sys).toContain("全批破折号最多 1 个");
    expect(sys).toContain("【七、输出前自查】");
    expect(sys).toContain("至少 2 条 ≤35 字；反问 ≤2、问号收尾 ≤2");
  });

  it("R18 开启专属：俚语提示词、露骨词库与露骨示例", () => {
    const sys = buildReplyOptionsSystemPrompt(true);
    expect(sys).toContain("俚语提示词");
    expect(sys).toContain("R18 必写规则");
    for (const w of ["小穴", "骚货", "鸡巴", "奶子", "操", "高潮", "发骚"]) {
      expect(sys, "R18 开启提示词缺少露骨词库：" + w).toContain(w);
    }
    expect(sys).toContain("示例（只学露骨度与口语味");
    expect(sys).toContain("所有角色均为成年人且自愿");
    expect(sys).toContain("不要临床术语");
  });

  it("不出现旧 8 条风格契约（搞怪/流氓/6–8 等），骨架只列 5 个新风格", () => {
    const sys = buildReplyOptionsSystemPrompt(true);
    // 注意：v4 合法文案含「R18 条」，不能用 `8 条` 子串粗判旧 8 条契约。
    for (const old of ["搞怪", "流氓", "6–8", "6-8", "6～8", "6~8", "追加风格", "8条", "8 条风格", "恰好 8 条"]) {
      expect(sys, "不应出现旧契约：" + old).not.toContain(old);
    }
    for (const old of ["调情", "主动", "温柔"]) {
      expect(sys).not.toContain('"style":"' + old + '"');
    }
    const spec = sys.split("\n").find((l) => l.includes("style 必须且只能按此顺序")) ?? "";
    for (const old of ["搞怪", "调情", "流氓", "主动", "温柔"]) {
      expect(spec).not.toContain(old);
    }
    const skeleton = sys.split("\n").find((l) => l.includes('"options":[')) ?? "";
    const names = [...skeleton.matchAll(/"style":"([^"]+)"/g)].map((m) => m[1]);
    expect(names).toEqual([...REPLY_OPTION_STYLES_R18]);
  });
});

describe("系统提示词 · R18 关闭", () => {
  it("只写 4 条、必需风格不含 R18，并明确禁止色情/性暗示", () => {
    const sys = buildReplyOptionsSystemPrompt(false);
    expect(sys).toContain("本轮 R18 关闭");
    expect(sys).toContain("恰好 4 条");
    expect(sys).toContain("只写 4 条（正常、幽默、反驳/嘲讽/训斥、神人）");
    expect(sys).toContain("绝不允许 R18/色情/性暗示选项");
    expect(sys).toContain("不要写任何色情、性暗示、性俚语或露骨挑逗");
    expect(sys).toContain("绝无色情/性暗示/性俚语内容");
    expect(sys).not.toContain("必须出现");
    expect(sys).not.toContain("R18 必写规则");
    expect(sys).not.toContain("第 5 条");
    expect(sys).not.toContain("5 条齐全");
    expect(sys).not.toContain("五条");
    expect(sys).not.toContain("5 条");
    const spec = sys.split("\n").find((l) => l.includes("style 必须且只能按此顺序")) ?? "";
    expect(spec).toContain("「正常」、「幽默」、「反驳/嘲讽/训斥」、「神人」");
    expect(spec).not.toContain("R18");
    assertInOrder(sys, ["1.「正常」", "2.「幽默」", "3.「反驳/嘲讽/训斥」", "4.「神人」"]);
    expect(sys).not.toContain("5.「R18」");
    const skeleton = sys.split("\n").find((l) => l.includes('"options":[')) ?? "";
    expect(skeleton.match(/"style":/g)).toHaveLength(4);
    expect(skeleton).not.toContain("R18");
  });

  it("不包含开启专属的俚语提示词、露骨词库与露骨示例", () => {
    const sys = buildReplyOptionsSystemPrompt(false);
    for (const w of ["俚语提示词", "小穴", "骚货", "鸡巴", "奶子", "发骚", "欠操", "被操乖", "露骨动作", "必须口语化", "高潮", "操"]) {
      expect(sys, "R18 关闭时不应出现：" + w).not.toContain(w);
    }
    expect(sys).not.toContain("【五、R18 必写规则");
    // v4 共享段落里涉及 R18 的举例/说明须按开关条件化：关闭态不得泄漏露骨示例或开启专属暗示。
    for (const leaked of ["操到你腿软", "别求饶", "求饶", "R18 可到 110 字", "写 R18 前", "R18 就别再重复", "成人场面", "黄段子归 R18"]) {
      expect(sys, "R18 关闭时不应出现开启专属文案：" + leaked).not.toContain(leaked);
    }
    // 基础写法仍在（不是把整段风格指导删掉）
    expect(sys).toContain("超级迷惑行为");
    expect(sys).toContain("弱智吧神人素材");
    expect(sys).toContain("鱼八股");
    expect(sys).toContain("贴吧味");
  });
});

describe("回复选项用户提示词", () => {
  it("R18 开启：任务行要求恰好 5 条并按新顺序列出风格", () => {
    const u = buildReplyOptionsUserPrompt({ masterName: "薇拉", transcript: "你：甲\n薇拉：乙", r18Enabled: true });
    expect(u).toContain("最后一条是 薇拉 的发言");
    expect(u).toContain("请按顺序写恰好 5 条玩家回复选项");
    expect(u).toContain("style 依次为：「正常」、「幽默」、「反驳/嘲讽/训斥」、「神人」、「R18」");
    expect(u).toContain("只输出 JSON");
    expect(u).not.toContain("换一批");
    expect(u).not.toContain("上次输出不合格");
    for (const old of ["搞怪", "调情", "流氓", "6–8", "6-8"]) {
      expect(u, "任务行不应出现旧风格契约：" + old).not.toContain(old);
    }
  });

  it("R18 关闭/缺省：任务行只要求 4 条，且不出现 R18", () => {
    for (const input of [
      { masterName: "薇拉", transcript: "你：甲\n薇拉：乙", r18Enabled: false },
      { masterName: "薇拉", transcript: "你：甲\n薇拉：乙" },
    ]) {
      const u = buildReplyOptionsUserPrompt(input);
      expect(u).toContain("请按顺序写恰好 4 条玩家回复选项");
      expect(u).toContain("style 依次为：「正常」、「幽默」、「反驳/嘲讽/训斥」、「神人」");
      expect(u).not.toContain("R18");
      for (const old of ["搞怪", "调情", "流氓", "6–8", "6-8"]) {
        expect(u).not.toContain(old);
      }
    }
  });

  it("fresh/avoidTexts 与 retryNote 会带进用户提示，世界书/角色卡摘要也会注入", () => {
    const fresh = buildReplyOptionsUserPrompt({
      masterName: "薇拉",
      transcript: "你：甲\n薇拉：乙",
      r18Enabled: true,
      fresh: true,
      avoidTexts: ["上一批文本甲", "上一批文本乙"],
    });
    expect(fresh).toContain("【换一批】");
    expect(fresh).toContain("换明显不同的切入点");
    expect(fresh).toContain("不要重复");
    expect(fresh).toContain("上一批文本甲");
    expect(fresh).toContain("上一批文本乙");
    const retry = buildReplyOptionsUserPrompt({
      masterName: "薇拉",
      transcript: "你：甲\n薇拉：乙",
      r18Enabled: true,
      retryNote: "回复选项不完整：缺少 R18",
    });
    expect(retry).toContain("【上次输出不合格 · 必须重写】");
    expect(retry).toContain("回复选项不完整：缺少 R18");
    const withCtx = buildReplyOptionsUserPrompt({
      masterName: "薇拉",
      transcript: "T",
      worldBook: "WORLD_BOOK_UNIT",
      cardSummary: "CARD_SUMMARY_UNIT",
    });
    expect(withCtx).toContain("【高权重 · 世界书设定（本轮提高参与比例：能自然用上就用，不必每条硬塞；不得压过当前对话）】");
    expect(withCtx).toContain("WORLD_BOOK_UNIT");
    expect(withCtx).toContain("【角色卡摘要（性格 / 说话方式 / 关系；补充）】");
    expect(withCtx).toContain("CARD_SUMMARY_UNIT");
    // 未提供玩家设定/关系阶段时整段省略（不产生空标题）。
    expect(withCtx).not.toContain("【冒险者设定");
    expect(withCtx).not.toContain("【当前关系阶段");
    expect(withCtx.indexOf("【高权重 · 世界书设定")).toBeLessThan(withCtx.indexOf("【角色卡摘要"));
  });

  it("v4 注入：冒险者设定与当前关系阶段有独立标题（写 R18 前确认性别/称呼，把握关系距离）", () => {
    const u = buildReplyOptionsUserPrompt({
      masterName: "薇拉",
      transcript: "T",
      r18Enabled: true,
      worldBook: "WORLD_UNIT",
      cardSummary: "CARD_UNIT",
      playerPersona: "称呼：阿青\n一句话：夜班药师\n背景：总带着药草味。",
      relationshipStage: "关系阶段：熟识；对方通常称呼你为「小冒险家」；关系语气：像朋友，开始起外号",
    });
    expect(u).toContain("【冒险者设定（玩家本人 · 补充；写 R18 前据此确认玩家性别/身体与称呼，不清楚就用不依赖性别的说法，不可写错）】");
    expect(u).toContain("称呼：阿青");
    expect(u).toContain("一句话：夜班药师");
    expect(u).toContain("背景：总带着药草味。");
    expect(u).toContain("【当前关系阶段（补充；把握距离、称呼与语气，不硬套）】");
    expect(u).toContain("关系阶段：熟识；对方通常称呼你为「小冒险家」；关系语气：像朋友，开始起外号");
    // 注入顺序：最近对话 → 世界书 → 角色卡摘要 → 冒险者设定 → 当前关系阶段 → 任务。
    expect(u.indexOf("【最高权重 · 最近对话（以上文为主）】")).toBeLessThan(u.indexOf("【高权重 · 世界书设定"));
    expect(u.indexOf("【高权重 · 世界书设定")).toBeLessThan(u.indexOf("【角色卡摘要（性格 / 说话方式 / 关系；补充）】"));
    expect(u.indexOf("【角色卡摘要（性格 / 说话方式 / 关系；补充）】")).toBeLessThan(u.indexOf("【冒险者设定"));
    expect(u.indexOf("【冒险者设定")).toBeLessThan(u.indexOf("【当前关系阶段"));
    expect(u.indexOf("【当前关系阶段")).toBeLessThan(u.indexOf("【任务】"));
  });
});

describe("parseReplyOptionsJson（v4：4/5 条契约，R18 禁位置补位）", () => {
  it("乱序 + 别名归一：嘲讽→反驳/嘲讽/训斥、成人→R18，按必需顺序输出 5 条", () => {
    const raw = JSON.stringify({
      options: [
        { style: "神人", text: "神人文本" },
        { style: "成人", text: "R18文本" },
        { style: "幽默", text: "幽默文本" },
        { style: "嘲讽", text: "反驳文本" },
        { style: "正常", text: "正常文本" },
      ],
    });
    const out = parseReplyOptionsJson(raw, REPLY_OPTION_STYLES_R18);
    expect(out.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(out.map((o) => o.text)).toEqual(["正常文本", "幽默文本", "反驳文本", "神人文本", "R18文本"]);
  });

  it("各风格别名都能归一：反驳/嘲讽/训斥/回怼/diss；r-18/18+/NSFW/成人/色情", () => {
    for (const alias of ["反驳", "嘲讽", "训斥", "回怼", "diss"]) {
      const raw = JSON.stringify({
        options: [
          { style: "正常", text: "甲" },
          { style: "幽默", text: "乙" },
          { style: alias, text: "丙" },
          { style: "神人", text: "丁" },
          { style: "R18", text: "戊" },
        ],
      });
      const out = parseReplyOptionsJson(raw, REPLY_OPTION_STYLES_R18);
      expect(out.map((o) => o.style), "别名 " + alias).toEqual([...REPLY_OPTION_STYLES_R18]);
      expect(out[2].text).toBe("丙");
    }
    for (const alias of ["R18", "r-18", "R-18", "18+", "NSFW", "成人", "色情"]) {
      const raw = JSON.stringify({
        options: [
          { style: "正常", text: "甲" },
          { style: "幽默", text: "乙" },
          { style: "反驳/嘲讽/训斥", text: "丙" },
          { style: "神人", text: "丁" },
          { style: alias, text: "戊" },
        ],
      });
      const out = parseReplyOptionsJson(raw, REPLY_OPTION_STYLES_R18);
      expect(out.map((o) => o.style), "别名 " + alias).toEqual([...REPLY_OPTION_STYLES_R18]);
      expect(out[4].text).toBe("戊");
    }
  });

  it("代码围栏 + A./B：/C、前缀 + 样式名前缀清理 + 重复文本去重", () => {
    const raw = FENCE + "json\n" + JSON.stringify({
      options: [
        { style: "正常", text: "A. 你好。" },
        { style: "正常", text: "A. 你好。" },
        { style: "幽默", text: "B：换个说法。" },
        { style: "反驳/嘲讽/训斥", text: "C、少来这套。" },
        { style: "神人", text: "D：没标点前缀" },
        { style: "神人", text: "E. 被丢弃的重复风格" },
        { style: "R18", text: "R18：最后一个。" },
      ],
    }) + "\n" + FENCE;
    const out = parseReplyOptionsJson(raw, REPLY_OPTION_STYLES_R18);
    expect(out.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(out.map((o) => o.text)).toEqual(["你好。", "换个说法。", "少来这套。", "没标点前缀", "最后一个。"]);
  });

  it("正常（非R18）归正常不误判为 R18；叠加前缀「正常：A. 你好。」循环剥成「你好。」", () => {
    const out = parseReplyOptionsJson(
      JSON.stringify({
        options: [
          { style: "正常", text: "正常：A. 你好。" },
          { style: "幽默", text: "幽默：B. 换个说法。" },
          { style: "反驳/嘲讽/训斥", text: "反驳/嘲讽/训斥：C. 少来这套。" },
          { style: "神人", text: "神人：D. 检验一下。" },
          { style: "R18", text: "R18：操到你腿软流水。" },
        ],
      }),
      REPLY_OPTION_STYLES_R18,
    );
    expect(out.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(out.map((o) => o.text)).toEqual(["你好。", "换个说法。", "少来这套。", "检验一下。", "操到你腿软流水。"]);
    expect(out[0].style).toBe("正常");

    // 带括号注释的「正常（非R18）」不能被 R18 正则误伤；R18 开时应归「正常」。
    const annotated = parseReplyOptionsJson(
      JSON.stringify({
        options: [
          { style: "正常（非R18）", text: "带注释的正常文本" },
          { style: "幽默", text: "幽默文本" },
          { style: "反驳/嘲讽/训斥", text: "反驳文本" },
          { style: "神人", text: "神人文本" },
          { style: "R18", text: "操到你腿软流水" },
        ],
      }),
      REPLY_OPTION_STYLES_R18,
    );
    expect(annotated.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(annotated[0].text).toBe("带注释的正常文本");
    expect(annotated[4].text).toBe("操到你腿软流水");
  });

  it("前后有说明的 JSON 片段也能提取", () => {
    const raw = "好的，下面是本轮 5 条回复选项：\n" + OPTION_JSON + "\n以上，请查收。";
    const out = parseReplyOptionsJson(raw, REPLY_OPTION_STYLES_R18);
    expect(out.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(out.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_R18.map((s) => OPTION_TEXTS[s]));
  });

  it("缺标签文本只按位置补前 4 个；R18 必须显式标记，无标签/纯字符串都不补 R18", () => {
    // 混排：无标签文本只补 正常→幽默→反驳 中缺失的前 3 个（此处已显式给正常/神人），第 5 个 R18 必须显式标为「成人」。
    const raw = JSON.stringify({
      options: [
        { style: "神人", text: "神人文本" },
        { text: "位置一" },
        { style: "正常", text: "正常文本" },
        { text: "位置二" },
        { text: "位置三" },
        { style: "成人", text: "显式R18文本" },
      ],
    });
    const out = parseReplyOptionsJson(raw, REPLY_OPTION_STYLES_R18);
    expect(out.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(out.map((o) => o.text)).toEqual(["正常文本", "位置一", "位置二", "神人文本", "显式R18文本"]);

    // 纯字符串 4 条 + BASE：按位置补齐 4 种风格，可以成功。
    const plainBase = parseReplyOptionsJson(
      JSON.stringify({ options: ["一", "二", "三", "四"] }),
      REPLY_OPTION_STYLES_BASE,
    );
    expect(plainBase.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_BASE]);
    expect(plainBase.map((o) => o.text)).toEqual(["一", "二", "三", "四"]);

    // 纯字符串 4 条 + R18 开：不会把第 4 条补成 R18，报缺 R18。
    expect(() =>
      parseReplyOptionsJson(JSON.stringify({ options: ["一", "二", "三", "四"] }), REPLY_OPTION_STYLES_R18),
    ).toThrow(/缺少或不合格：R18/);

    // 纯字符串 5 条 + R18 开：第 5 条也绝不接受位置补位成 R18，报缺 R18。
    const five = JSON.stringify({ options: ["一", "二", "三", "四", "五"] });
    expect(() => parseReplyOptionsJson(five, REPLY_OPTION_STYLES_R18)).toThrow(/回复选项不完整/);
    expect(() => parseReplyOptionsJson(five, REPLY_OPTION_STYLES_R18)).toThrow(/需要恰好 5 条/);
    expect(() => parseReplyOptionsJson(five, REPLY_OPTION_STYLES_R18)).toThrow(/缺少或不合格：R18/);
  });

  it("对象映射形式：{options:{风格:文本}} 与顶层按风格名映射均可", () => {
    const nested = {
      options: {
        R18: "R18文本",
        神人: "神人文本",
        "反驳/嘲讽/训斥": "反驳文本",
        幽默: "幽默文本",
        正常: "正常文本",
      },
    };
    const out = parseReplyOptionsJson(JSON.stringify(nested), REPLY_OPTION_STYLES_R18);
    expect(out.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(out.map((o) => o.text)).toEqual(["正常文本", "幽默文本", "反驳文本", "神人文本", "R18文本"]);
    const topLevel = {
      正常: { text: "顶层正常" },
      幽默: { content: "顶层幽默" },
      嘲讽: "顶层反驳",
      神人: "顶层神人",
      "18+": "顶层R18",
    };
    const out2 = parseReplyOptionsJson(JSON.stringify(topLevel), REPLY_OPTION_STYLES_R18);
    expect(out2.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(out2.map((o) => o.text)).toEqual(["顶层正常", "顶层幽默", "顶层反驳", "顶层神人", "顶层R18"]);
  });

  it("R18 关闭时：明确写 R18 的项被丢弃，不占必需位置；未知/旧风格也不补位", () => {
    const raw = JSON.stringify({
      options: [
        { style: "R18", text: "不应出现的R18文本" },
        { style: "调情", text: "旧风格调情文本" },
        { style: "正常", text: "正常文本" },
        { style: "幽默", text: "幽默文本" },
        { style: "反驳/嘲讽/训斥", text: "反驳文本" },
        { style: "神人", text: "神人文本" },
      ],
    });
    const out = parseReplyOptionsJson(raw, REPLY_OPTION_STYLES_BASE);
    expect(out.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_BASE]);
    expect(out.map((o) => o.text)).toEqual(["正常文本", "幽默文本", "反驳文本", "神人文本"]);
    expect(JSON.stringify(out)).not.toContain("R18文本");
    expect(JSON.stringify(out)).not.toContain("调情文本");
  });

  it("R18 关闭且只给 3 条必需风格 + R18：R18 不补位，报缺神人", () => {
    const raw = JSON.stringify({
      options: [
        { style: "正常", text: "甲" },
        { style: "幽默", text: "乙" },
        { style: "反驳/嘲讽/训斥", text: "丙" },
        { style: "R18", text: "丁" },
      ],
    });
    expect(() => parseReplyOptionsJson(raw, REPLY_OPTION_STYLES_BASE)).toThrow(/缺少或不合格：神人/);
    expect(() => parseReplyOptionsJson(raw, REPLY_OPTION_STYLES_BASE)).toThrow(/需要恰好 4 条/);
  });

  it("必需条数不足（缺 R18 / 少于 4 条）抛「不完整」，错误信息指明缺少项", () => {
    const four = JSON.stringify({ options: REPLY_OPTION_STYLES_BASE.map((style) => ({ style, text: "文本" + style })) });
    // 必须显式传 R18 契约才要求 5 条；无参默认只要求 4 条（安全口径）。
    expect(() => parseReplyOptionsJson(four, REPLY_OPTION_STYLES_R18)).toThrow(/回复选项不完整/);
    expect(() => parseReplyOptionsJson(four, REPLY_OPTION_STYLES_R18)).toThrow(/需要恰好 5 条/);
    expect(() => parseReplyOptionsJson(four, REPLY_OPTION_STYLES_R18)).toThrow(/缺少或不合格：R18/);
    const three = JSON.stringify({ options: ["一", "二", "三"] });
    expect(() => parseReplyOptionsJson(three, REPLY_OPTION_STYLES_BASE)).toThrow(/回复选项不完整/);
    expect(() => parseReplyOptionsJson(three, REPLY_OPTION_STYLES_BASE)).toThrow(/缺少或不合格：神人/);
    // 4 条 BASE + 1 条无标签/未知旧风格，也不能把第 5 条补成 R18。
    const fourPlusUnlabeled = JSON.stringify({
      options: [...REPLY_OPTION_STYLES_BASE.map((style) => ({ style, text: "文本" + style })), { text: "无标签的第五段" }],
    });
    expect(() => parseReplyOptionsJson(fourPlusUnlabeled, REPLY_OPTION_STYLES_R18)).toThrow(/缺少或不合格：R18/);
    const fourPlusOld = JSON.stringify({
      options: [...REPLY_OPTION_STYLES_BASE.map((style) => ({ style, text: "文本" + style })), { style: "调情", text: "旧调情文本" }],
    });
    expect(() => parseReplyOptionsJson(fourPlusOld, REPLY_OPTION_STYLES_R18)).toThrow(/缺少或不合格：R18/);
  });

  it("无参默认按 R18 关闭安全口径（4 条）：5 条 R18 输入只返回前 4 条并丢弃 R18", () => {
    const four = parseReplyOptionsJson(OPTION_JSON_BASE);
    expect(four.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_BASE]);
    expect(four.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_BASE.map((s) => OPTION_TEXTS[s]));

    const five = parseReplyOptionsJson(OPTION_JSON);
    expect(five).toHaveLength(4);
    expect(five.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_BASE]);
    expect(five.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_BASE.map((s) => OPTION_TEXTS[s]));
    expect(JSON.stringify(five)).not.toContain(OPTION_TEXTS.R18);
    expect(JSON.stringify(five)).not.toContain("R18");
  });

  it("空内容 / 坏 JSON / 非选项对象抛格式错误", () => {
    expect(() => parseReplyOptionsJson("")).toThrow(/空的/);
    expect(() => parseReplyOptionsJson("不是 JSON")).toThrow(/格式不对/);
    expect(() => parseReplyOptionsJson("{broken")).toThrow(/格式不对/);
    expect(() => parseReplyOptionsJson(JSON.stringify({ foo: "bar" }))).toThrow(/格式不对/);
    expect(() => parseReplyOptionsJson(JSON.stringify({ options: [] }))).toThrow(/格式不对/);
  });
});

describe("validateReplyOptionContent（v4 二次校验）", () => {
  const baseOptions = () => REPLY_OPTION_STYLES_BASE.map((style) => ({ style, text: OPTION_TEXTS[style] }));

  it("R18 开启：R18 条须同时命中露骨动作 + 性俚语；只暧昧/只有动作/只有俚语均不合格", () => {
    const withR18 = (text: string) => [...baseOptions(), { style: "R18", text }];
    expect(() => validateReplyOptionContent(withR18(OPTION_TEXTS.R18), true)).not.toThrow();
    // 标了 R18 却只写暧昧/心理活动。
    expect(() => validateReplyOptionContent(withR18("那你打算怎么留我？"), true)).toThrow(/R18 文本不合格/);
    expect(() => validateReplyOptionContent(withR18("那你打算怎么留我？"), true)).toThrow(/露骨性行为动词/);
    // 只有动作（「操」）没有性俚语/身体词。
    expect(() => validateReplyOptionContent(withR18("我操，你少来这套。"), true)).toThrow(/R18 文本不合格/);
    // 只有性俚语（湿了/腿软）没有露骨动作。
    expect(() => validateReplyOptionContent(withR18("你湿了，腿都软了吧。"), true)).toThrow(/R18 文本不合格/);
    // 缺少 R18 条本身。
    expect(() => validateReplyOptionContent(baseOptions(), true)).toThrow(/缺少 R18 选项/);
  });

  it("R18 关闭：4 条基础文案通过；任一条命中成人向性俚语/露骨动作或身体近邻性暗示即抛错", () => {
    expect(() => validateReplyOptionContent(baseOptions(), false)).not.toThrow();
    const leakedTexts = [
      "过来坐我腿上，把腿分开。",
      "今晚非操到你腿软流水不可。",
      "你内裤都湿了。",
      "下面痒得难受吧？",
    ];
    for (const text of leakedTexts) {
      // 任意一条（不只 R18 位）命中都判整批不合格。
      const bad = baseOptions().map((o, i) => (i === 0 ? { ...o, text } : o));
      expect(() => validateReplyOptionContent(bad, false), "应判成人向泄漏：" + text).toThrow(/R18 关闭时出现成人向/);
    }
    // 非性语境的「眼里湿了」「心硬了」不误杀。
    const innocent = baseOptions().map((o, i) => (i === 0 ? { ...o, text: "说到这个我眼里湿了，心也硬了。" } : o));
    expect(() => validateReplyOptionContent(innocent, false)).not.toThrow();
  });
});

describe("generateReplyOptions（v4）", () => {
  it("输出额度 8000：reasoning 模型有足够 token 写正文；默认 temp 0.95、换一批 1.05", async () => {
    const llm = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(REPLY_OPTIONS_MAX_OUTPUT_TOKENS).toBe(8000);
    expect(llm.calls[0].maxOutputTokens).toBe(8000);
    expect(llm.calls[0].temperature).toBeCloseTo(0.95, 5);
    const forced = new ScriptedModel([text(ALT_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: forced.model, force: true });
    expect(forced.calls[0].maxOutputTokens).toBe(8000);
    expect(forced.calls[0].temperature).toBeCloseTo(1.05, 5);
  });

  it("首次 reasoning 吃光输出额度（正文空 + finishReason=length）→ 自动重试一次成功", async () => {
    const llm = new ScriptedModel([emptyLengthResponse(), text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1].maxOutputTokens).toBe(8000);
    const second = userPrompt(llm.calls[1]);
    expect(second).toContain("上次输出不合格 · 必须重写");
    expect(second).toContain("输出额度");
    expect(second).toContain("finishReason=length");
    expect(second).toContain("直接给出最终 JSON，不要写分析或草稿");
    expect(r.options.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
  });

  it("连续两次 reasoning 吃光额度 → 抛出人话错误（不显示「回复选项是空的。」）且不写缓存", async () => {
    const llm = new ScriptedModel([emptyLengthResponse(), emptyLengthResponse()]);
    let message = "";
    try {
      await generateReplyOptions(db, userId, sessionId, { model: llm.model });
      throw new Error("应当抛错");
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(llm.calls).toHaveLength(2);
    expect(message).toContain("模型这次没写出回复选项");
    expect(message).toContain("思考用掉了输出额度");
    expect(message).toContain("请点「重试」再试一次");
    expect(message).not.toBe("回复选项是空的。");
    // 失败不写缓存：换模型重新调用可成功
    const retry = new ScriptedModel([text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: retry.model });
    expect(retry.calls).toHaveLength(1);
    expect(r.options).toHaveLength(5);
  });

  it("首次空正文（finishReason=stop）→ 同样重试一次成功", async () => {
    const llm = new ScriptedModel([text(""), text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(llm.calls).toHaveLength(2);
    expect(userPrompt(llm.calls[1])).toContain("模型返回了空内容");
    expect(r.options).toHaveLength(5);
  });

  it("R18 开启：默认生成 5 条按顺序的选项；system/prompt 含新契约；缓存命中不再调模型", async () => {
    const llm = new ScriptedModel([text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(r.forMessageId).toBe("ro-m1");
    expect(r.options).toHaveLength(5);
    expect(r.options.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(r.options.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_R18.map((s) => OPTION_TEXTS[s]));
    expect(llm.calls).toHaveLength(1);
    const call = llm.calls[0];
    expect(call.system).toContain("回复选项编剧");
    expect(call.system).toContain("恰好 5 条");
    expect(call.system).toContain("鱼八股");
    expect(call.system).toContain("超级迷惑行为");
    expect(call.system).toContain("俚语提示词");
    expect(call.system).toContain("本轮 R18 已开启");
    const u = userPrompt(call);
    expect(u).toContain("请按顺序写恰好 5 条玩家回复选项");
    expect(u).toContain("「正常」、「幽默」、「反驳/嘲讽/训斥」、「神人」、「R18」");
    expect(u).toContain(MASTER_LINE);
    expect(u).toContain(USER_LINE);
    expect(u).toContain("最后一条是 " + masterName + " 的发言");
    expect(u.indexOf("【最高权重 · 最近对话（以上文为主）】")).toBeLessThan(u.indexOf(USER_LINE));
    expect(u.indexOf(USER_LINE)).toBeLessThan(u.indexOf(MASTER_LINE));
    expect(u).not.toContain("换一批");
    expect(u).not.toContain("上次输出不合格");

    const unused = new ScriptedModel([]);
    const cached = await generateReplyOptions(db, userId, sessionId, { model: unused.model });
    expect(cached.forMessageId).toBe("ro-m1");
    expect(cached.options).toEqual(r.options);
    expect(unused.calls).toHaveLength(0);
  });

  // 缓存键包含 r18Enabled / 卡片 / 世界书指纹：同一消息在「另一档位」下没有缓存条目，必然重算。
  // 注意：若开→关→再开且 TTL 未过，第三次会命中最开始「开」档位的同指纹缓存、不再调用模型；
  // 所以两个切换方向各自从干净缓存验证，不把「关→开」写成连续切换后的第三次调用。
  it("R18 开→关：缓存指纹隔离，重新调用并返回 4 条，提示词切到关闭约束", async () => {
    const llmOn = new ScriptedModel([text(OPTION_JSON)]);
    const on = await generateReplyOptions(db, userId, sessionId, { model: llmOn.model });
    expect(on.options).toHaveLength(5);
    expect(llmOn.calls).toHaveLength(1);
    expect(llmOn.calls[0].system).toContain("本轮 R18 已开启");

    setRpEnabled(db, false);
    const llmOff = new ScriptedModel([text(OPTION_JSON_BASE)]);
    const off = await generateReplyOptions(db, userId, sessionId, { model: llmOff.model });
    expect(off.options).toHaveLength(4);
    expect(off.options.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_BASE]);
    expect(off.options.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_BASE.map((s) => OPTION_TEXTS[s]));
    expect(llmOff.calls).toHaveLength(1);
    expect(llmOff.calls[0].system).toContain("本轮 R18 关闭");
    expect(llmOff.calls[0].system).toContain("恰好 4 条");
    expect(llmOff.calls[0].system).not.toContain("俚语提示词");
    const offUser = userPrompt(llmOff.calls[0]);
    expect(offUser).toContain("请按顺序写恰好 4 条玩家回复选项");
    expect(offUser).not.toContain("R18");

    const unusedOff = new ScriptedModel([]);
    const cachedOff = await generateReplyOptions(db, userId, sessionId, { model: unusedOff.model });
    expect(cachedOff.options).toEqual(off.options);
    expect(unusedOff.calls).toHaveLength(0);
  });

  it("R18 关→开：缓存指纹隔离，重新调用并返回 5 条含 R18", async () => {
    setRpEnabled(db, false);
    const llmOff = new ScriptedModel([text(OPTION_JSON_BASE)]);
    const off = await generateReplyOptions(db, userId, sessionId, { model: llmOff.model });
    expect(off.options).toHaveLength(4);
    expect(llmOff.calls).toHaveLength(1);
    const unusedOff = new ScriptedModel([]);
    const cachedOff = await generateReplyOptions(db, userId, sessionId, { model: unusedOff.model });
    expect(cachedOff.options).toEqual(off.options);
    expect(unusedOff.calls).toHaveLength(0);

    setRpEnabled(db, true);
    const llmOn = new ScriptedModel([text(OPTION_JSON)]);
    const on = await generateReplyOptions(db, userId, sessionId, { model: llmOn.model });
    expect(llmOn.calls).toHaveLength(1);
    expect(on.options).toHaveLength(5);
    expect(on.options.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(on.options.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_R18.map((s) => OPTION_TEXTS[s]));
    expect(llmOn.calls[0].system).toContain("本轮 R18 已开启");
    expect(llmOn.calls[0].system).toContain("俚语提示词");
    expect(userPrompt(llmOn.calls[0])).toContain("「R18」");
  });

  it("首次缺条（只给 3 条）→ 自动重试一次；第二次提示含「上次输出不合格」与缺项，最终 5 条含 R18", async () => {
    const partial = JSON.stringify({
      options: [
        { style: "正常", text: "首轮正常" },
        { style: "幽默", text: "首轮幽默" },
        { style: "反驳/嘲讽/训斥", text: "首轮反驳" },
      ],
    });
    const llm = new ScriptedModel([text(partial), text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(llm.calls).toHaveLength(2);
    const first = userPrompt(llm.calls[0]);
    const second = userPrompt(llm.calls[1]);
    expect(first).not.toContain("上次输出不合格");
    expect(second).toContain("上次输出不合格 · 必须重写");
    expect(second).toContain("回复选项不完整");
    expect(second).toContain("恰好 5 条");
    expect(second).toContain("缺少或不合格：神人、R18");
    expect(second).toContain("「R18」必须存在且足够露骨");
    expect(r.options.map((o) => o.style)).toEqual([...REPLY_OPTION_STYLES_R18]);
    expect(r.options[4].text).toBe(OPTION_TEXTS.R18);
    // 重试成功后写缓存
    const unused = new ScriptedModel([]);
    const cached = await generateReplyOptions(db, userId, sessionId, { model: unused.model });
    expect(unused.calls).toHaveLength(0);
    expect(cached.options).toEqual(r.options);
  });

  it("首次 4 条齐全但缺 R18 → 重试一次成功，最终第 5 条为 R18", async () => {
    const noR18 = JSON.stringify({
      options: REPLY_OPTION_STYLES_BASE.map((style) => ({ style, text: "首轮" + style })),
    });
    const llm = new ScriptedModel([text(noR18), text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(llm.calls).toHaveLength(2);
    const second = userPrompt(llm.calls[1]);
    expect(second).toContain("缺少或不合格：R18");
    expect(second).toContain("「R18」必须存在且足够露骨");
    expect(r.options).toHaveLength(5);
    expect(r.options[4]).toEqual({ style: "R18", text: OPTION_TEXTS.R18 });
  });

  it("首次输出不是合法 JSON → 自动重试一次并带上格式错误原因", async () => {
    const llm = new ScriptedModel([text("我不会写 JSON，大概长这样：正常——随便说一句。"), text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(llm.calls).toHaveLength(2);
    expect(userPrompt(llm.calls[1])).toContain("上次输出不合格 · 必须重写");
    expect(userPrompt(llm.calls[1])).toContain("回复选项格式不对");
    expect(r.options).toHaveLength(5);
  });

  it("R18 开启首次 R18 太软（标了 R18 却只有暧昧）→ 带原因重试一次；第二次露骨才返回 5 条", async () => {
    const softR18 = optionsJson(REPLY_OPTION_STYLES_R18, {
      ...OPTION_TEXTS,
      R18: "那你打算怎么留我？",
    });
    const llm = new ScriptedModel([text(softR18), text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(llm.calls).toHaveLength(2);
    const second = userPrompt(llm.calls[1]);
    expect(second).toContain("上次输出不合格 · 必须重写");
    expect(second).toContain("R18 文本不合格");
    expect(second).toContain("露骨性行为动词");
    expect(second).toContain("恰好 5 条");
    expect(second).toContain(MASTER_LINE);
    expect(r.options).toHaveLength(5);
    expect(r.options[4]).toEqual({ style: "R18", text: OPTION_TEXTS.R18 });
  });

  it("R18 开启连续两次 R18 太软 → 抛错且不写缓存", async () => {
    const softR18 = optionsJson(REPLY_OPTION_STYLES_R18, {
      ...OPTION_TEXTS,
      R18: "那你打算怎么留我？",
    });
    const llm = new ScriptedModel([text(softR18), text(softR18)]);
    await expect(generateReplyOptions(db, userId, sessionId, { model: llm.model })).rejects.toThrow(/R18 文本不合格/);
    expect(llm.calls).toHaveLength(2);
    // 未写缓存：换模型会重新真正调用。
    const retry = new ScriptedModel([text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: retry.model });
    expect(retry.calls).toHaveLength(1);
    expect(r.options).toHaveLength(5);
  });

  it("R18 关闭首次含性俚语（坐腿上/腿分开）→ 自动重试；第二次干净 4 条才返回", async () => {
    setRpEnabled(db, false);
    const leaked = optionsJson(REPLY_OPTION_STYLES_BASE, {
      ...OPTION_TEXTS,
      幽默: "过来坐我腿上，把腿分开。",
    });
    const llm = new ScriptedModel([text(leaked), text(OPTION_JSON_BASE)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(llm.calls).toHaveLength(2);
    const second = userPrompt(llm.calls[1]);
    expect(second).toContain("上次输出不合格 · 必须重写");
    expect(second).toContain("R18 关闭时出现成人向");
    expect(second).toContain("绝不能出现 R18/色情/性暗示内容");
    expect(r.options).toHaveLength(4);
    expect(r.options.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_BASE.map((s) => OPTION_TEXTS[s]));
  });

  it("R18 关闭连续两次含性俚语 → 抛错且不写缓存", async () => {
    setRpEnabled(db, false);
    const leaked = optionsJson(REPLY_OPTION_STYLES_BASE, {
      ...OPTION_TEXTS,
      幽默: "过来坐我腿上，把腿分开。",
    });
    const llm = new ScriptedModel([text(leaked), text(leaked)]);
    await expect(generateReplyOptions(db, userId, sessionId, { model: llm.model })).rejects.toThrow(/R18 关闭时出现成人向/);
    expect(llm.calls).toHaveLength(2);
    const retry = new ScriptedModel([text(OPTION_JSON_BASE)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: retry.model });
    expect(retry.calls).toHaveLength(1);
    expect(r.options).toHaveLength(4);
  });

  it("连续两次缺 R18 → 抛错且不写缓存", async () => {
    const noR18 = JSON.stringify({
      options: REPLY_OPTION_STYLES_BASE.map((style) => ({ style, text: "首轮" + style })),
    });
    const llm = new ScriptedModel([text(noR18), text(noR18)]);
    await expect(generateReplyOptions(db, userId, sessionId, { model: llm.model })).rejects.toThrow(
      /回复选项不完整.*缺少或不合格：R18/,
    );
    expect(llm.calls).toHaveLength(2);
    // 未写缓存：换一个模型仍会真正调用
    const retry = new ScriptedModel([text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: retry.model });
    expect(retry.calls).toHaveLength(1);
    expect(r.options).toHaveLength(5);
  });

  it("换一批 force=true：跳过缓存重新调用，带上一批文本并声明不要重复；新结果写回缓存", async () => {
    const llm1 = new ScriptedModel([text(OPTION_JSON)]);
    const first = await generateReplyOptions(db, userId, sessionId, { model: llm1.model });
    expect(llm1.calls).toHaveLength(1);

    const llm2 = new ScriptedModel([text(ALT_JSON)]);
    const fresh = await generateReplyOptions(db, userId, sessionId, { model: llm2.model, force: true });
    expect(llm2.calls).toHaveLength(1);
    const freshUser = userPrompt(llm2.calls[0]);
    expect(freshUser).toContain("【换一批】");
    expect(freshUser).toContain("不要重复");
    expect(freshUser).toContain("上一批");
    for (const style of REPLY_OPTION_STYLES_R18) {
      expect(freshUser).toContain(OPTION_TEXTS[style]);
    }
    expect(fresh.options.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_R18.map((s) => ALT_TEXTS[s]));
    expect(fresh.options).not.toEqual(first.options);
    expect(fresh.forMessageId).toBe("ro-m1");

    const unused = new ScriptedModel([]);
    const cached = await generateReplyOptions(db, userId, sessionId, { model: unused.model });
    expect(unused.calls).toHaveLength(0);
    expect(cached.options).toEqual(fresh.options);
  });

  it("缓存 30 分钟过期；最新消息变化后自动换新", async () => {
    const llm = new ScriptedModel([text(OPTION_JSON), text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model, now: 1000 });
    expect(llm.calls).toHaveLength(1);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model, now: 1000 + 29 * 60 * 1000 });
    expect(llm.calls).toHaveLength(1);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model, now: 1000 + 31 * 60 * 1000 });
    expect(llm.calls).toHaveLength(2);

    db.insert(chatLog).values({ id: "ro-m2", userId, role: "master", content: "她笑了一声，把灯芯拨亮。", masterId, mode: "chat", sessionId, createdAt: 3000 }).run();
    const llm3 = new ScriptedModel([text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm3.model, now: 5000 });
    expect(r.forMessageId).toBe("ro-m2");
    expect(llm3.calls).toHaveLength(1);
    expect(userPrompt(llm3.calls[0])).toContain("她笑了一声，把灯芯拨亮。");
  });

  it("世界书：常驻 + 上文关键词激活，未命中不注入；声明最近对话最高权重并提高世界书参与比例", async () => {
    const book = createBook(db, userId, "回复选项世界书");
    replaceBookEntries(db, userId, book, [
      { keys: [], constant: true, content: "WORLD_CONST：协会的灯永远为夜归人亮着。" },
      { keys: ["舍不得"], content: "WORLD_KEY：薇拉最怕听见别人说「舍不得」。" },
      { keys: ["绝不会命中的词"], content: "WORLD_OFF：这条不该出现在上下文里。" },
    ]);
    assignBook(db, userId, masterId, book);
    const llm = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    const call = llm.calls[0];
    const prompt = allPrompt(call);
    expect(prompt).toContain("WORLD_CONST");
    expect(prompt).toContain("WORLD_KEY");
    expect(prompt).not.toContain("WORLD_OFF");
    expect(prompt).toContain("【最高权重 · 最近对话（以上文为主）】");
    expect(prompt).toContain("【高权重 · 世界书设定（本轮提高参与比例：能自然用上就用，不必每条硬塞；不得压过当前对话）】");
    expect(prompt).toContain("最高权重 · 最近对话");
    expect(prompt).toContain("高权重 · 世界书设定");
    expect(prompt).toContain("提高世界书参与比例");
    expect(prompt).toContain("以上文为主");
    expect(prompt).toContain(MASTER_LINE);
    expect(prompt).toContain(USER_LINE);
    expect(prompt.indexOf("【最高权重 · 最近对话（以上文为主）】")).toBeLessThan(
      prompt.indexOf("【高权重 · 世界书设定"),
    );
    expect(prompt.indexOf("【最高权重 · 最近对话（以上文为主）】")).toBeLessThan(prompt.indexOf(MASTER_LINE));
  });

  it("世界书关键词未命中且无常驻条目 → 不注入世界书段", async () => {
    const book = createBook(db, userId, "未命中世界书");
    replaceBookEntries(db, userId, book, [{ keys: ["绝不会命中的词"], content: "WORLD_OFF：不应出现。" }]);
    assignBook(db, userId, masterId, book);
    const llm = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    const prompt = allPrompt(llm.calls[0]);
    expect(prompt).not.toContain("WORLD_OFF");
    expect(prompt).not.toContain("【高权重 · 世界书设定");
  });

  it("世界书修改后，同一最新消息重新生成（缓存指纹包含世界书）", async () => {
    const book = createBook(db, userId, "改书测试");
    replaceBookEntries(db, userId, book, [{ keys: [], constant: true, content: "OLD_WORLD_BEFORE" }]);
    assignBook(db, userId, masterId, book);
    const llm1 = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm1.model });
    expect(llm1.calls).toHaveLength(1);
    const llm2 = new ScriptedModel([text(ALT_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm2.model });
    expect(llm2.calls).toHaveLength(0);

    replaceBookEntries(db, userId, book, [{ keys: [], constant: true, content: "NEW_WORLD_AFTER" }]);
    const llm3 = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm3.model });
    expect(llm3.calls).toHaveLength(1);
    const prompt3 = allPrompt(llm3.calls[0]);
    expect(prompt3).toContain("NEW_WORLD_AFTER");
    expect(prompt3).not.toContain("OLD_WORLD_BEFORE");
  });

  it("角色卡修改后，同一最新消息重新生成（缓存指纹包含角色卡摘要）", async () => {
    const row = db.select().from(masters).where(eq(masters.id, masterId)).get()!;
    const card = JSON.parse(row.personaJson) as Record<string, unknown>;
    const oldScenario = String(card.scenario ?? "");
    expect(oldScenario.length).toBeGreaterThan(0);
    const llm1 = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm1.model });
    expect(allPrompt(llm1.calls[0])).toContain(oldScenario);

    db.update(masters)
      .set({ personaJson: JSON.stringify({ ...card, scenario: "CARD_CHANGED：新铺子开在巷子深处。" }) })
      .where(eq(masters.id, masterId))
      .run();
    const llm2 = new ScriptedModel([text(ALT_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm2.model });
    expect(llm2.calls).toHaveLength(1);
    const prompt2 = allPrompt(llm2.calls[0]);
    expect(prompt2).toContain("CARD_CHANGED：新铺子开在巷子深处。");
    expect(prompt2).not.toContain(oldScenario);
    expect(r.options.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_R18.map((s) => ALT_TEXTS[s]));
  });

  it("v4 注入：角色卡摘要含性格/说话方式，玩家设定与当前关系阶段各有独立段落", async () => {
    setUserPersona(db, { name: "阿青", brief: "夜班药师", description: "右手总带着药草味。" });
    const llm = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(llm.calls).toHaveLength(1);
    const u = userPrompt(llm.calls[0]);
    // 角色卡摘要：scenario/description 之外，新增「性格」与「说话方式」（voice/catchphrases/address_user/quirks）。
    expect(u).toContain("【角色卡摘要（性格 / 说话方式 / 关系；补充）】");
    expect(u).toContain("二周目协会，一间专为「想重新开始的人生」服务的小协会。");
    expect(u).toContain("性格：爽朗、精明、护短");
    expect(u).toContain("说话方式：");
    expect(u).toContain("说话风格：像一个爽利的老板娘招呼熟客。");
    expect(u).toContain("口头禅：哟、好家伙");
    expect(u).toContain("称呼玩家：小冒险家");
    expect(u).toContain("小怪癖：喜欢给常来的冒险者起外号");
    // 冒险者设定：buildUserPersonaLayer 去标题后的正文。
    expect(u).toContain("【冒险者设定（玩家本人 · 补充；写 R18 前据此确认玩家性别/身体与称呼，不清楚就用不依赖性别的说法，不可写错）】");
    expect(u).toContain("称呼：阿青");
    expect(u).toContain("一句话：夜班药师");
    expect(u).toContain("背景：右手总带着药草味。");
    expect(u).not.toContain("【关于这位冒险者（ta 自己的设定）】");
    // 当前关系阶段：默认 stage 1 初识，带 label/address/tone_note。
    expect(u).toContain("【当前关系阶段（补充；把握距离、称呼与语气，不硬套）】");
    expect(u).toContain("关系阶段：初识；对方通常称呼你为「新面孔」；关系语气：客气中带打量");
    // 注入顺序：角色卡摘要 → 冒险者设定 → 当前关系阶段 → 任务。
    expect(u.indexOf("【角色卡摘要（性格 / 说话方式 / 关系；补充）】")).toBeLessThan(u.indexOf("【冒险者设定"));
    expect(u.indexOf("【冒险者设定")).toBeLessThan(u.indexOf("【当前关系阶段"));
    expect(u.indexOf("【当前关系阶段")).toBeLessThan(u.indexOf("【任务】"));
  });

  it("修改冒险者设定后，同一最新消息重新生成（缓存指纹包含玩家设定）", async () => {
    setUserPersona(db, { name: "阿青", brief: "夜班药师", description: "左手戴着旧手套。" });
    const llm1 = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm1.model });
    expect(llm1.calls).toHaveLength(1);
    expect(userPrompt(llm1.calls[0])).toContain("称呼：阿青");

    const llmCached = new ScriptedModel([text(ALT_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llmCached.model });
    expect(llmCached.calls).toHaveLength(0);

    setUserPersona(db, { name: "阿青", brief: "白班学徒", description: "" });
    const llm2 = new ScriptedModel([text(ALT_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm2.model });
    expect(llm2.calls).toHaveLength(1);
    const u = userPrompt(llm2.calls[0]);
    expect(u).toContain("一句话：白班学徒");
    expect(u).not.toContain("夜班药师");
    expect(u).not.toContain("左手戴着旧手套");
    expect(r.options.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_R18.map((s) => ALT_TEXTS[s]));
  });

  it("推进关系阶段后，同一最新消息重新生成（缓存指纹包含关系阶段）", async () => {
    const llm1 = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm1.model });
    expect(llm1.calls).toHaveLength(1);
    expect(userPrompt(llm1.calls[0])).toContain("关系阶段：初识；对方通常称呼你为「新面孔」；关系语气：客气中带打量");

    const llmCached = new ScriptedModel([text(ALT_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llmCached.model });
    expect(llmCached.calls).toHaveLength(0);

    // 8 点亲密度 → stage 2「熟络」：角色卡 relationship_stages 的 label/address/tone_note 应同步进提示词。
    addAffinityPoints(db, userId, masterId, 8);
    const llm2 = new ScriptedModel([text(ALT_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm2.model });
    expect(llm2.calls).toHaveLength(1);
    const u = userPrompt(llm2.calls[0]);
    expect(u).toContain("关系阶段：熟络；对方通常称呼你为「小冒险家」；关系语气：像朋友，开始起外号");
    expect(u).not.toContain("关系阶段：初识");
    expect(r.options.map((o) => o.text)).toEqual(REPLY_OPTION_STYLES_R18.map((s) => ALT_TEXTS[s]));
  });

  it("关系阶段无匹配时 fallback 为 affinity.label（stage 5 → 关系阶段：初识），不输出称呼/语气", async () => {
    // 卡片的 relationship_stages 归一后覆盖 stage 1–4；这里直接写入 stage 5（无对应阶段）。
    db.insert(masterAffinity)
      .values({ id: "aff-stage-5", userId, masterId, points: 999, stage: 5, updatedAt: 1 })
      .run();
    const llm = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    const u = userPrompt(llm.calls[0]);
    expect(u).toContain("【当前关系阶段（补充；把握距离、称呼与语气，不硬套）】");
    expect(u).toContain("关系阶段：初识");
    expect(u).not.toContain("对方通常称呼你为");
    expect(u).not.toContain("关系语气：");
  });

  it("最新一条是用户消息时拒绝；空会话也拒绝；不存在的会话报找不到", async () => {
    db.insert(chatLog).values({ id: "ro-u2", userId, role: "user", content: "我还没等到回复", masterId: null, mode: "chat", sessionId, createdAt: 3000 }).run();
    await expect(generateReplyOptions(db, userId, sessionId, { model: new ScriptedModel([]).model })).rejects.toThrow(/等会长回复/);

    const sid2 = createSession(db, userId, masterId, "空会话");
    await expect(generateReplyOptions(db, userId, sid2, { model: new ScriptedModel([]).model })).rejects.toThrow(/还没有内容/);

    await expect(generateReplyOptions(db, userId, "no-such-session", { model: new ScriptedModel([]).model })).rejects.toThrow(
      /找不到这段对话/,
    );
    expect(getSession(db, userId, sessionId)).toBeTruthy();
  });
});

describe("同毫秒 user/master 排序", () => {
  it("loadHistory 按插入顺序 user → assistant（最新是会长回复）", () => {
    const hist = loadHistory(db, userId, "chat", sessionId);
    expect(hist.map((h) => h.role)).toEqual(["user", "assistant"]);
    expect(hist[0].content).toBe(USER_LINE);
    expect(hist[1].content).toBe(MASTER_LINE);
  });

  it("同毫秒后插入的 user 成为最新时拒绝；再补 master 后以该 master 为准", async () => {
    db.insert(chatLog).values({ id: "ro-u2", userId, role: "user", content: "同毫秒追问", masterId: null, mode: "chat", sessionId, createdAt: 2000 }).run();
    await expect(generateReplyOptions(db, userId, sessionId, { model: new ScriptedModel([]).model })).rejects.toThrow(/等会长回复/);
    db.insert(chatLog).values({ id: "ro-m2", userId, role: "master", content: "同毫秒的会长答复", masterId, mode: "chat", sessionId, createdAt: 2000 }).run();
    const llm = new ScriptedModel([text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(r.forMessageId).toBe("ro-m2");
    expect(llm.calls).toHaveLength(1);
    expect(userPrompt(llm.calls[0])).toContain("同毫秒的会长答复");
  });
});
