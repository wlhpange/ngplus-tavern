import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { wrapLanguageModel, simulateStreamingMiddleware, type LanguageModel } from "ai";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import type { Db } from "../../src/server/db";
import { chatLog, saves } from "../../src/server/db/schema";
import {
  runChatConversation,
  type ConversationStreamEvent,
} from "../../src/server/llm/conversation";
import { ensureActiveSession } from "../../src/server/chatSessions";
import { createCustomMaster } from "../../src/server/masters";
import { assignBook, createBook, replaceBookEntries } from "../../src/server/worldbook";
import { insertChat } from "../../src/server/llm/promptContext";
import type { PersonaJson } from "../../src/server/llm/prompts";
import {
  applyUserVariablePatch,
  getOrMigrateSessionVariables,
} from "../../src/server/tavern/variableService";
import { countReplyChars } from "../../src/lib/chatReplyLength";
import {
  extractHtmlElementIds,
  isHtmlTemplateBlock,
  pickMissingStatusTemplates,
} from "../../src/lib/tavern/statusTemplates";
import { createTestDb, ScriptedModel, text } from "./helpers";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
});

const USER_TEMPLATE =
  '<div id="stci_user_container"><div id="stci_user_stats_content"><ul>' +
  '<li><strong>地点:</strong> <span>{{char_loc}}</span></li>' +
  '<li><strong>当前状态:</strong> <span>魂力觉醒，精神饱满。</span></li>' +
  "</ul></div></div>";
const OTHERS_TEMPLATE =
  '<div id="stci_others_container"><div id="stci_others_content">{{other_characters_status}}</div></div>';

const PREV_HTML =
  '<div id="stci_user_container"><div id="stci_user_stats_content"><ul>' +
  '<li><strong>地点:</strong> <span>旧地点</span></li>' +
  '<li><strong>当前状态:</strong> <span>旧状态</span></li>' +
  "</ul></div></div>\n<div id=\"stci_others_container\"></div>";

function activate(persona: PersonaJson, name = "斗罗"): { id: string; name: string } {
  const created = createCustomMaster(db, userId, {
    name,
    brief: "一段足够长的描述文本超过五字",
    persona,
  });
  db.update(saves).set({ activeMasterId: created.id }).where(eq(saves.userId, userId)).run();
  return created;
}

function sid(): string {
  const save = db.select().from(saves).where(eq(saves.userId, userId)).get()!;
  return ensureActiveSession(db, userId, save.activeMasterId!);
}

function attachDepthTemplates(masterId: string): void {
  const book = createBook(db, userId, "状态栏模板世界书");
  replaceBookEntries(db, userId, book, [
    {
      keys: [],
      content: USER_TEMPLATE,
      constant: true,
      position: "at_depth",
      depth: 1,
      role: "system",
    },
    {
      keys: [],
      content: OTHERS_TEMPLATE,
      constant: true,
      position: "at_depth",
      depth: 2,
      role: "system",
    },
  ]);
  assignBook(db, userId, masterId, book);
}

function insertAssistant(sessionId: string, masterId: string, content: string): void {
  insertChat(db, userId, "master", content, masterId, "chat", sessionId);
}

describe("pickMissingStatusTemplates（纯逻辑）", () => {
  it("提取 id 支持单/双引号与大小写，忽略 data-id", () => {
    const html =
      "<DIV ID='stci_user_container' class=\"x\">" +
      '<div id="stci_user_stats_content" data-id="not_an_id"></div>' +
      "<details open Id=plain_id></details></DIV>";
    expect(extractHtmlElementIds(html)).toEqual([
      "stci_user_container",
      "stci_user_stats_content",
      "plain_id",
    ]);
    expect(extractHtmlElementIds("")).toEqual([]);
  });

  it("保守判定 HTML 模板块：必须以 < 开头、含 id 与闭合标签", () => {
    expect(isHtmlTemplateBlock('  <div id="x"></div>  ')).toBe(true);
    expect(isHtmlTemplateBlock("<details id='x' open></details>")).toBe(true);
    expect(isHtmlTemplateBlock("请输出<div id=\"x\"></div>")).toBe(false);
    expect(isHtmlTemplateBlock('<div id="x">')).toBe(false);
    expect(isHtmlTemplateBlock("<div>无 id</div>")).toBe(false);
    expect(isHtmlTemplateBlock("普通文字指令：请输出状态栏")).toBe(false);
    expect(isHtmlTemplateBlock("")).toBe(false);
  });

  it("历史含模板 id、本轮整块缺失 → 返回该模板", () => {
    const doubleQuote = '<div id="status_panel"><span>{{char_loc}}</span></div>';
    const singleQuote = "<div ID='Status_Panel'><span>x</span></div>";
    expect(
      pickMissingStatusTemplates([doubleQuote], '<div id="status_panel">旧</div>', "新的正文。"),
    ).toEqual([doubleQuote]);
    expect(
      pickMissingStatusTemplates([singleQuote], "<DIV ID='status_panel'>旧</DIV>", "新的正文。"),
    ).toEqual([singleQuote]);
  });

  it("本轮已含该 part 任一 id → 不补（防重复）", () => {
    expect(
      pickMissingStatusTemplates(
        [USER_TEMPLATE],
        PREV_HTML,
        '正文\n<div id="stci_user_container"></div>',
      ),
    ).toEqual([]);
  });

  it("历史为空 / 无 id / 文字指令模板 → 不补；空本轮回复不补", () => {
    const textOnly = "必须在正文后输出状态栏，包含 id=stci_user_container 的模板。";
    const noId = "<div><span>没有 id 的 HTML</span></div>";
    const noClosing = '<div id="stci_user_container">';
    expect(pickMissingStatusTemplates([USER_TEMPLATE], undefined, "正文")).toEqual([]);
    expect(pickMissingStatusTemplates([USER_TEMPLATE], "", "正文")).toEqual([]);
    expect(pickMissingStatusTemplates([USER_TEMPLATE], "上一轮纯文字。", "正文")).toEqual([]);
    expect(pickMissingStatusTemplates([textOnly], PREV_HTML, "正文")).toEqual([]);
    expect(pickMissingStatusTemplates([noId], "<div>x</div>", "正文")).toEqual([]);
    expect(pickMissingStatusTemplates([noClosing], '<div id="stci_user_container">', "正文")).toEqual([]);
    expect(pickMissingStatusTemplates([USER_TEMPLATE], PREV_HTML, "   \n")).toEqual([]);
  });

  it("多 part 各自判断：只补历史曾出现且本轮缺失的那个", () => {
    const prevUserOnly = '<div id="stci_user_container">旧</div>';
    expect(
      pickMissingStatusTemplates([USER_TEMPLATE, OTHERS_TEMPLATE], PREV_HTML, "正文"),
    ).toEqual([USER_TEMPLATE, OTHERS_TEMPLATE]);
    expect(
      pickMissingStatusTemplates(
        [USER_TEMPLATE, OTHERS_TEMPLATE],
        prevUserOnly,
        "正文",
      ),
    ).toEqual([USER_TEMPLATE]);
    expect(
      pickMissingStatusTemplates(
        [USER_TEMPLATE, OTHERS_TEMPLATE],
        PREV_HTML,
        '正文\n<div id="stci_user_container"></div>',
      ),
    ).toEqual([OTHERS_TEMPLATE]);
  });

  it("含多个 id 的 part：历史命中任一 id 且本轮任一 id 都没有才整 part 补回", () => {
    const multi =
      '<div id="outer_panel"><div id="inner_list"><span>x</span></div></div>';
    expect(
      pickMissingStatusTemplates([multi], '前文 <div id="inner_list">旧</div>', "正文"),
    ).toEqual([multi]);
    // 本轮只带其中一个 id：按 part 粒度不补（不拆 part 局部补）
    expect(
      pickMissingStatusTemplates(
        [multi],
        '前文 <div id="inner_list">旧</div>',
        '正文<div id="outer_panel"></div>',
      ),
    ).toEqual([]);
    // 历史只命中 outer_panel 也算曾出现
    expect(
      pickMissingStatusTemplates([multi], '<div id="outer_panel">旧</div>', "正文"),
    ).toEqual([multi]);
  });

  it("去重：重复 part 只返回一次", () => {
    expect(
      pickMissingStatusTemplates(
        [USER_TEMPLATE, USER_TEMPLATE, OTHERS_TEMPLATE, OTHERS_TEMPLATE],
        PREV_HTML,
        "正文",
      ),
    ).toEqual([USER_TEMPLATE, OTHERS_TEMPLATE]);
  });

  it("传入全部 assistant 历史数组：最新一条缺模板但更早一条含 id 仍补", () => {
    const history = [
      PREV_HTML,
      "倒数第二轮漏了状态栏。",
      "上一轮也漏了状态栏。",
    ];
    expect(pickMissingStatusTemplates([USER_TEMPLATE, OTHERS_TEMPLATE], history, "正文")).toEqual([
      USER_TEMPLATE,
      OTHERS_TEMPLATE,
    ]);
    expect(
      pickMissingStatusTemplates([USER_TEMPLATE], ["纯文字一", "纯文字二"], "正文"),
    ).toEqual([]);
    expect(
      pickMissingStatusTemplates([USER_TEMPLATE], [null, undefined, "纯文字"], "正文"),
    ).toEqual([]);
  });

  it("空值 / 坏值不抛异常", () => {
    expect(
      pickMissingStatusTemplates(null as unknown as readonly string[], PREV_HTML, "正文"),
    ).toEqual([]);
    expect(
      pickMissingStatusTemplates([USER_TEMPLATE], null as unknown as string, "正文"),
    ).toEqual([]);
    expect(
      pickMissingStatusTemplates([USER_TEMPLATE], PREV_HTML, null as unknown as string),
    ).toEqual([]);
    expect(
      pickMissingStatusTemplates(
        [USER_TEMPLATE, 42 as unknown as string, null as unknown as string],
        PREV_HTML,
        "正文",
      ),
    ).toEqual([USER_TEMPLATE]);
  });
});

describe("tier4 补回与提示词提醒（DB + ScriptedModel）", () => {
  it("漏状态模板：正文开头 + 按当前变量补回两段模板；提醒在 system 末尾；变量同步照常", async () => {
    const master = activate({ description: "斗罗会长卡" });
    const sessionId = sid();
    attachDepthTemplates(master.id);
    insertAssistant(sessionId, master.id, PREV_HTML);

    const seeded = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(seeded.values.char_loc).toBe("旧地点");
    expect(seeded.values.char_status).toBe("旧状态");
    const patched = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: seeded.revision,
      patches: [{ key: "char_loc", value: "星斗大森林" }],
    });
    expect(patched.ok).toBe(true);

    const llm = new ScriptedModel([text("新的剧情。")]);
    const result = await runChatConversation(db, userId, "继续", sessionId, {
      model: llm.model,
      replyLengthTier: 4,
    });

    // tier4：不传 maxOutputTokens，system 无字数硬规则但有格式约束提醒（且位于末尾）
    const call = llm.calls[0];
    expect(call.maxOutputTokens).toBeUndefined();
    expect(call.system).toContain("【输出格式约束 · 必须遵守】");
    expect(call.system).toContain("不要省略、不要只在思考里更新、不要改成纯文字说明。");
    expect(call.system).not.toContain("【本轮回复字数");
    expect(call.system.trimEnd().endsWith("不要改成纯文字说明。")).toBe(true);

    // 正文在前，随后补回两段模板（当前地点变量 + others fallback）
    expect(result.replyText.startsWith("新的剧情。\n\n")).toBe(true);
    expect(result.replyText).toContain("星斗大森林");
    expect(result.replyText).toContain("魂力觉醒，精神饱满。");
    expect(result.replyText).toContain('id="stci_user_container"');
    expect(result.replyText).toContain('id="stci_others_container"');
    expect(result.replyText).toContain("暂无其他人物");
    expect(result.replyText).not.toContain("{{");
    // 落库的是补回后的最终文本
    const row = db.select().from(chatLog).where(eq(chatLog.id, result.masterMessageId)).get()!;
    expect(row.content).toBe(result.replyText);
    // 补回的 HTML 内已不含旧状态占位文本
    expect(result.replyText).not.toContain("旧地点");
    expect(result.replyText).not.toContain("旧状态");

    // sync 用最终 replyText：char_loc 为用户 patch 值，char_status 从模板新值同步，
    // others fallback 不落库
    const after = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(after.values.char_loc).toBe("星斗大森林");
    expect(after.sources.char_loc).toBe("user");
    expect(after.values.char_status).toBe("魂力觉醒，精神饱满。");
    expect(after.sources.char_status).toBe("model");
    expect(after.values.other_characters_status).toBe("暂无其他人物");
  });

  it("历史更早消息含模板 id、最近一条/两条已漏模板 → 本轮仍补回", async () => {
    const master = activate({ description: "斗罗会长卡" });
    const sessionId = sid();
    attachDepthTemplates(master.id);
    insertAssistant(sessionId, master.id, PREV_HTML);
    insertAssistant(sessionId, master.id, "倒数第二轮漏了状态栏。");
    insertAssistant(sessionId, master.id, "上一轮也漏了状态栏。");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const llm = new ScriptedModel([text("新的剧情。")]);
      const result = await runChatConversation(db, userId, "继续", sessionId, {
        model: llm.model,
        replyLengthTier: 4,
      });
      expect(result.replyText.startsWith("新的剧情。\n\n")).toBe(true);
      expect(result.replyText).toContain('id="stci_user_container"');
      expect(result.replyText).toContain('id="stci_others_container"');
      expect(result.replyText).toContain("旧地点");
      expect(result.replyText).not.toContain("{{");
      expect(
        warn.mock.calls.some(
          (args) =>
            String(args[0]) ===
            "[chat] 本轮回复漏了 HTML 状态模板，已按当前变量补回 2 块（不重置流）。",
        ),
      ).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("模型本轮已输出模板 id → 不重复补，原文不变、不告警", async () => {
    const master = activate({ description: "斗罗会长卡" });
    const sessionId = sid();
    attachDepthTemplates(master.id);
    insertAssistant(sessionId, master.id, PREV_HTML);

    const raw =
      '新的剧情。\n\n<div id="stci_user_container">已带状态 A</div>\n' +
      '<div id="stci_others_container">已带人物 B</div>';
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const llm = new ScriptedModel([text(raw)]);
      const result = await runChatConversation(db, userId, "继续", sessionId, {
        model: llm.model,
        replyLengthTier: 4,
      });
      expect(result.replyText).toBe(raw);
      expect(result.replyText.split('id="stci_user_container"').length - 1).toBe(1);
      expect(result.replyText.split('id="stci_others_container"').length - 1).toBe(1);
      expect(
        warn.mock.calls.some((args) => String(args[0]).includes("漏了 HTML 状态模板")),
      ).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("上一轮没有模板 id（或没有历史）→ 即使配置 depth 模板也不补", async () => {
    const master = activate({ description: "斗罗会长卡" });
    const sessionId = sid();
    attachDepthTemplates(master.id);
    insertAssistant(sessionId, master.id, "上一轮没有状态栏。");

    const llm = new ScriptedModel([text("新的剧情。")]);
    const result = await runChatConversation(db, userId, "继续", sessionId, {
      model: llm.model,
      replyLengthTier: 4,
    });
    expect(result.replyText).toBe("新的剧情。");
    expect(result.replyText).not.toContain("stci_");
    expect(llm.calls[0].system).toContain("【输出格式约束 · 必须遵守】");
  });

  it("模型回复为空走兜底句：不补模板，也不影响 !replyText 兜底", async () => {
    const master = activate({ description: "斗罗会长卡" });
    const sessionId = sid();
    attachDepthTemplates(master.id);
    insertAssistant(sessionId, master.id, PREV_HTML);

    const llm = new ScriptedModel([text("")]);
    const result = await runChatConversation(db, userId, "继续", sessionId, {
      model: llm.model,
      replyLengthTier: 4,
    });
    expect(result.replyText).toContain("顿了一下，没接上话");
    expect(result.replyText).not.toContain("stci_");
  });

  it("无 at-depth system 的旧场景：system 不追加格式约束提醒，回复逐字节不变", async () => {
    const llm = new ScriptedModel([text("普通回复。")]);
    const result = await runChatConversation(db, userId, "你好", sid(), {
      model: llm.model,
      replyLengthTier: 4,
    });
    expect(llm.calls[0].system).not.toContain("输出格式约束");
    expect(result.replyText).toBe("普通回复。");
  });

  it("只有 at_depth user（非 system）内容：不触发提醒也不触发补回", async () => {
    const master = activate({ description: "斗罗会长卡" });
    const sessionId = sid();
    const book = createBook(db, userId, "user 深度书");
    replaceBookEntries(db, userId, book, [
      {
        keys: [],
        content: USER_TEMPLATE,
        constant: true,
        position: "at_depth",
        depth: 1,
        role: "user",
      },
    ]);
    assignBook(db, userId, master.id, book);
    insertAssistant(sessionId, master.id, PREV_HTML);

    const llm = new ScriptedModel([text("新的剧情。")]);
    const result = await runChatConversation(db, userId, "继续", sessionId, {
      model: llm.model,
      replyLengthTier: 4,
    });
    expect(llm.calls[0].system).not.toContain("输出格式约束");
    expect(result.replyText).toBe("新的剧情。");
  });

  it("tier4 流式：漏模板静默补回，不 emit reset、不补发 delta，落库为补回后文本", async () => {
    const master = activate({ description: "斗罗会长卡" });
    const sessionId = sid();
    attachDepthTemplates(master.id);
    insertAssistant(sessionId, master.id, PREV_HTML);

    const scripted = new ScriptedModel([text("新的剧情。")]);
    const model = wrapLanguageModel({
      model: scripted.model as unknown as LanguageModelV4,
      middleware: simulateStreamingMiddleware(),
    });
    const events: ConversationStreamEvent[] = [];
    const result = await runChatConversation(db, userId, "继续", sessionId, {
      model: model as unknown as LanguageModel,
      replyLengthTier: 4,
      onEvent: (e) => events.push(e),
    });

    expect(events.some((e) => e.type === "reset")).toBe(false);
    const deltas = events
      .filter((e): e is Extract<ConversationStreamEvent, { type: "delta" }> => e.type === "delta")
      .map((e) => e.text)
      .join("");
    expect(deltas).toBe("新的剧情。");
    expect(result.replyText.startsWith("新的剧情。\n\n")).toBe(true);
    expect(result.replyText).toContain('id="stci_user_container"');
    expect(result.replyText).toContain('id="stci_others_container"');
    const row = db.select().from(chatLog).where(eq(chatLog.id, result.masterMessageId)).get()!;
    expect(row.content).toBe(result.replyText);
  });

  it("tier2：保留字数重试与 clamp，补回发生在 clamp 之后且补回的 HTML 不被截断", async () => {
    const master = activate({ description: "斗罗会长卡" });
    const sessionId = sid();
    attachDepthTemplates(master.id);
    insertAssistant(sessionId, master.id, PREV_HTML);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const llm = new ScriptedModel([text("长".repeat(2100)), text("长".repeat(2100))]);
      const result = await runChatConversation(db, userId, "继续", sessionId, {
        model: llm.model,
        replyLengthTier: 2,
      });
      expect(llm.calls).toHaveLength(2);
      const system = llm.calls[0].system;
      expect(system).toContain("【本轮回复字数 · 最高优先级】");
      expect(system).toContain("【输出格式约束 · 必须遵守】");
      expect(system.indexOf("【本轮回复字数 · 最高优先级】")).toBeLessThan(
        system.indexOf("【输出格式约束 · 必须遵守】"),
      );
      const userPos = result.replyText.indexOf('<div id="stci_user_container"');
      const othersPos = result.replyText.indexOf('<div id="stci_others_container"');
      expect(userPos).toBeGreaterThan(0);
      expect(othersPos).toBeGreaterThan(0);
      // 补回顺序随 activation 排序，按最早出现的模板切出正文校验 clamp 字数
      const body = result.replyText.slice(0, Math.min(userPos, othersPos)).trimEnd();
      expect(countReplyChars(body)).toBeLessThanOrEqual(2000);
      expect(result.replyText).toContain('id="stci_others_container"');
      expect(result.replyText.trimEnd().endsWith("</div>")).toBe(true);
      expect(result.replyText).not.toContain("{{");
    } finally {
      warn.mockRestore();
    }
  });
});
