import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db";
import { chatLog, saves } from "../../src/server/db/schema";
import {
  cycleChatGreeting,
  ensureChatGreeting,
  runChatConversation,
} from "../../src/server/llm/conversation";
import { ensureActiveSession } from "../../src/server/chatSessions";
import { createCustomMaster } from "../../src/server/masters";
import { assignBook, createBook, replaceBookEntries } from "../../src/server/worldbook";
import { setUserPersona } from "../../src/server/userPersona";
import { extractStatusSnapshot } from "../../src/lib/tavern/status";
import { loadLatestStatusSnapshot } from "../../src/server/tavern/statusService";
import type { PersonaJson } from "../../src/server/llm/prompts";
import { createTestDb, ScriptedModel, text } from "./helpers";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
});

const LOC = "圣魂村，觉醒仪式现场";
const CHAR_STATUS = "六岁，即将觉醒武魂。精神饱满。";
const SYSTEM_STATUS = "已激活，新手礼包已经领取。";
const TRAIT_ITEM = "<li>[被动] 保底升级：每三个月无条件提升一级。</li>";
const INVENTORY_ITEMS = "<li>[道具] 神赐魂环 x1</li>";
const OTHERS =
  '<div class="character-entry"><p><strong>老杰克:</strong> <span>圣魂村村长。</span></p></div>';

interface StatusFields {
  loc: string;
  charStatus: string;
  system: string;
  traits: string;
  inventory: string;
  others: string;
}

/** 真实状态栏 HTML 的等价缩样（结构足够触发 extractStatusSnapshot 的解析）。 */
function statusHtml(v: StatusFields): string {
  return [
    '<div id="stci_user_container">',
    "<ul>",
    `  <li><strong>地点:</strong> <span>${v.loc}</span></li>`,
    `  <li><strong>当前状态:</strong> <span>${v.charStatus}</span></li>`,
    `  <li><strong>系统状态:</strong> <span>${v.system}</span></li>`,
    `  <li><strong>持有词条:</strong><ul>${v.traits}</ul></li>`,
    `  <li><strong>装备/物品:</strong><ul>${v.inventory}</ul></li>`,
    "</ul>",
    "</div>",
    '<div id="stci_others_container">',
    `  <div id="stci_others_content">${v.others}</div>`,
    "</div>",
  ].join("\n");
}

const GREETING_TEMPLATE = statusHtml({
  loc: "{{char_loc}}",
  charStatus: "{{char_status}}",
  system: "{{system_status}}",
  traits: "{{user_traits}}",
  inventory: "{{user_inventory}}",
  others: "{{other_characters_status}}",
});

const MES_EXAMPLE = [
  "【示例一】",
  statusHtml({
    loc: LOC,
    charStatus: CHAR_STATUS,
    system: SYSTEM_STATUS,
    traits: TRAIT_ITEM,
    inventory: INVENTORY_ITEMS,
    others: OTHERS,
  }),
].join("\n");

function chatRows() {
  return db.select().from(chatLog).where(eq(chatLog.mode, "chat")).all();
}

function sid(): string {
  const save = db.select().from(saves).where(eq(saves.userId, userId)).get()!;
  return ensureActiveSession(db, userId, save.activeMasterId!);
}

function activate(persona: PersonaJson, name = "斗罗"): { id: string; name: string } {
  const created = createCustomMaster(db, userId, {
    name,
    brief: "一段足够长的描述文本超过五字",
    persona,
  });
  db.update(saves).set({ activeMasterId: created.id }).where(eq(saves.userId, userId)).run();
  return created;
}

describe("一致性：at_depth 世界书内容展开 {{char}}/{{user}}", () => {
  it("before/after/at_depth 同内容得到一致展开，不残留卡宏、不落库", async () => {
    setUserPersona(db, { name: "阿辰" });
    activate({ first_mes: "你好" });
    const s = sid();
    ensureChatGreeting(db, userId, s);

    const book = createBook(db, userId, "宏展开一致性");
    const content = "WB_MACRO_CONSISTENCY {{char}}/{{user}}";
    replaceBookEntries(db, userId, book, [
      { keys: [], content, constant: true, position: "before" },
      { keys: [], content, constant: true, position: "after" },
      { keys: [], content, constant: true, position: "at_depth", depth: 3, role: "system" },
      { keys: [], content, constant: true, position: "at_depth", depth: 1, role: "user" },
      { keys: [], content, constant: true, position: "at_depth", depth: 0, role: "assistant" },
    ]);
    const save = db.select().from(saves).where(eq(saves.userId, userId)).get()!;
    assignBook(db, userId, save.activeMasterId!, book);

    const llm = new ScriptedModel([text("好")]);
    await runChatConversation(db, userId, "在吗", s, { model: llm.model });

    const call = llm.calls[0];
    const expected = "WB_MACRO_CONSISTENCY 斗罗/阿辰";
    const allText = [call.system, ...call.messages.map((m) => m.text)].join("\n");

    // before + after + at_depth system 都在 system；at_depth user/assistant 进 messages
    expect(call.system.split(expected).length - 1).toBe(3);
    expect(call.messages.some((m) => m.role === "user" && m.text === expected)).toBe(true);
    expect(call.messages.some((m) => m.role === "assistant" && m.text === expected)).toBe(true);
    expect(allText.split(expected).length - 1).toBe(5);
    expect(allText).not.toContain("{{char}}");
    expect(allText).not.toContain("{{user}}");

    // 仅本轮提示词：宏展开后的世界书不写回 chat_log
    expect(chatRows().map((r) => r.content).join("\n")).not.toContain("WB_MACRO_CONSISTENCY");
  });
});

describe("一致性：alternate 的 fallback 填充不再被当成真实快照回灌", () => {
  it("alternate 落库后提取不到 fallback；首轮回复占位符仍走 fallback，不带 index0 种子", async () => {
    activate({
      first_mes: GREETING_TEMPLATE,
      mes_example: MES_EXAMPLE,
      alternate_greetings: [GREETING_TEMPLATE],
    });
    const s = sid();
    ensureChatGreeting(db, userId, s);
    // index0 首条开场白仍用 mes_example 真实种子填满
    expect(loadLatestStatusSnapshot(db, userId, s).char_loc).toBe(LOC);

    const cycled = cycleChatGreeting(db, userId, s);
    expect(cycled.ok).toBe(true);
    expect(cycled.index).toBe(1);
    expect(cycled.greeting).toContain("未知");

    const altGreeting = chatRows().filter((r) => r.role === "master").at(-1)!.content;
    expect(altGreeting).toContain("未知");
    expect(altGreeting).toContain("暂无记录");
    expect(altGreeting).toContain("<li>暂无词条</li>");
    expect(altGreeting).not.toContain(LOC);
    // fallback 填充的已落库文本不再被当成真实快照
    expect(extractStatusSnapshot(altGreeting)).toEqual({});
    expect(loadLatestStatusSnapshot(db, userId, s)).toEqual({});

    const llm = new ScriptedModel([text("{{char_loc}}|{{user_traits}}|{{user_inventory}}")]);
    const r = await runChatConversation(db, userId, "看看现状", s, { model: llm.model });

    expect(r.replyText).toBe("未知|<li>暂无词条</li>|<li>暂无物品</li>");
    expect(r.replyText).not.toContain(LOC);
    expect(r.replyText).not.toContain("保底升级");
    expect(r.replyText).not.toContain("神赐魂环");
    const master = chatRows().filter((x) => x.role === "master").at(-1)!;
    expect(master.content).toBe(r.replyText);
    expect(loadLatestStatusSnapshot(db, userId, s)).toEqual({});
  });

  it("index0 开场白的真实种子仍作为后续回复的占位符快照", async () => {
    activate({ first_mes: GREETING_TEMPLATE, mes_example: MES_EXAMPLE });
    const s = sid();
    ensureChatGreeting(db, userId, s);
    expect(loadLatestStatusSnapshot(db, userId, s).char_loc).toBe(LOC);

    const llm = new ScriptedModel([text("{{char_loc}}|{{user_traits}}")]);
    const r = await runChatConversation(db, userId, "在吗", s, { model: llm.model });
    expect(r.replyText).toContain(LOC);
    expect(r.replyText).toContain("保底升级");
    expect(r.replyText).not.toContain("{{");
  });

  it("已有回复里的真实状态 HTML 能覆盖旧字段，其余旧字段继续沿用", async () => {
    activate({ first_mes: GREETING_TEMPLATE, mes_example: MES_EXAMPLE });
    const s = sid();
    ensureChatGreeting(db, userId, s);

    const partialStatus = [
      '<div id="stci_user_container">',
      "<ul>",
      '  <li><strong>地点:</strong> <span>星斗大森林</span></li>',
      '  <li><strong>当前状态:</strong> <span>正在猎杀魂兽</span></li>',
      "</ul>",
      "</div>",
    ].join("\n");
    const first = new ScriptedModel([text("出发。\n" + partialStatus)]);
    await runChatConversation(db, userId, "出发", s, { model: first.model });

    const snap = loadLatestStatusSnapshot(db, userId, s);
    expect(snap.char_loc).toBe("星斗大森林");
    expect(snap.char_status).toBe("正在猎杀魂兽");
    expect(snap.system_status).toBe(SYSTEM_STATUS);
    expect(snap.user_traits).toContain("保底升级");

    const second = new ScriptedModel([text("{{char_loc}}|{{char_status}}")]);
    const r = await runChatConversation(db, userId, "然后呢", s, { model: second.model });
    expect(r.replyText).toBe("星斗大森林|正在猎杀魂兽");
  });
});
