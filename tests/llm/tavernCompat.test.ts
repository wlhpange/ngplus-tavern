import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db";
import { chatLog, saves } from "../../src/server/db/schema";
import {
  ensureChatGreeting,
  chatGreetingOptions,
  cycleChatGreeting,
  runChatConversation,
} from "../../src/server/llm/conversation";
import { ensureActiveSession } from "../../src/server/chatSessions";
import { createCustomMaster } from "../../src/server/masters";
import { insertChat } from "../../src/server/llm/promptContext";
import {
  buildChatPrompt,
  buildExampleDialogueLayer,
  expandCardMacros,
  type PersonaJson,
} from "../../src/server/llm/prompts";
import { extractDepthPrompt } from "../../src/server/tavern/cardCompat";
import { setUserPersona } from "../../src/server/userPersona";
import {
  initialStatusSnapshot,
  loadLatestStatusSnapshot,
  resolveGreetingText,
} from "../../src/server/tavern/statusService";
import { createTestDb, ScriptedModel, text } from "./helpers";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
});

const LOC = "圣魂村，觉醒仪式现场";
const CHAR_STATUS = "六岁，即将觉醒武魂。精神饱满，对未来充满期待。";
const SYSTEM_STATUS = "已激活，新手礼包已领取。";
const TRAIT_ITEM =
  '<li><span style="color: #e6a23c; font-weight: bold;">[被动] 保底升级:</span> 每三个月无条件提升一级。</li>';
const INVENTORY_ITEMS = [
  '<li><span style="color: #909399;">[武魂] 词条收录袋 (未激活)</span></li>',
  '<li><span style="color: #67c23a;">[道具] 神赐魂环 x1 (可随时使用)</span></li>',
].join("\n");
const OTHERS = [
  '<div class="character-entry">',
  '    <p><strong>老杰克:</strong> <span>圣魂村村长。</span></p>',
  '</div>',
  '<div class="character-entry">',
  '    <p><strong>唐三:</strong> <span>似乎对你有些好奇。</span></p>',
  '</div>',
].join("\n");

interface StatusFields {
  loc: string;
  charStatus: string;
  system: string;
  traits: string;
  inventory: string;
  others: string;
}

/** 真实卡片状态栏 HTML 的等价缩样（结构/样式/嵌套一致）。 */
function statusHtml(v: StatusFields): string {
  return [
    '<div id="stci_user_container" style="background-color: #4a5463; border-radius: 10px; color: #ffffff;">',
    "<details open>",
    '    <summary>👑 {{user}}\'s Status 👑</summary>',
    '    <div id="stci_user_stats_content" style="border-top: 2px solid #636e7e;">',
    "        <ul>",
    `            <li style="margin-bottom: 8px;"><strong style="color: #f7c579;">地点:</strong> <span>${v.loc}</span></li>`,
    `            <li style="margin-bottom: 8px;"><strong style="color: #f7c579;">当前状态:</strong> <span>${v.charStatus}</span></li>`,
    `            <li style="margin-bottom: 8px;"><strong style="color: #f7c579;">系统状态:</strong> <span>${v.system}</span></li>`,
    '            <li style="margin-bottom: 8px;"><strong style="color: #f7c579;">持有词条:</strong>',
    '                <ul style="margin-top: 5px;">',
    `                    ${v.traits}`,
    "                </ul>",
    "            </li>",
    '            <li style="margin-bottom: 8px;"><strong style="color: #f7c5_79;">装备/物品:</strong>',
    '                <ul style="margin-top: 5px;">',
    `                    ${v.inventory}`,
    "                </ul>",
    "            </li>",
    "        </ul>",
    "    </div>",
    "</details>",
    "</div>",
    "",
    '<div id="stci_others_container">',
    '    <div id="stci_others_content" style="border-top: 2px solid #636e7e;">',
    `        ${v.others}`,
    "    </div>",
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

/** 旧版 expandReplyMacros 的行为：只展开 {{char}}/{{user}} 并删掉未知宏。 */
function legacyExpand(raw: string, masterName: string): string {
  return expandCardMacros(raw, masterName).replace(/\{\{[^{}]*\}\}/g, "");
}

describe("开场白：状态栏占位符填充与 swipe index", () => {
  it("ensureChatGreeting：first_mes 用 mes_example 初始状态填满，不留 {{...}}", () => {
    activate({ first_mes: GREETING_TEMPLATE, mes_example: MES_EXAMPLE });
    ensureChatGreeting(db, userId, sid());

    const rows = chatRows();
    expect(rows).toHaveLength(1);
    const content = rows[0].content;
    expect(content).toContain(LOC);
    expect(content).toContain(CHAR_STATUS);
    expect(content).toContain(SYSTEM_STATUS);
    expect(content).toContain("保底升级");
    expect(content).toContain("神赐魂环");
    expect(content).toContain("老杰克");
    expect(content).toContain("👑 你\'s Status 👑");
    expect(content).not.toContain("{{");
  });

  it("cycleChatGreeting：alternate 用 fallback，index 定位正确并回卷到 index 0 的初始状态", () => {
    activate({
      first_mes: GREETING_TEMPLATE,
      mes_example: MES_EXAMPLE,
      alternate_greetings: [GREETING_TEMPLATE, "{{char}} 的第二条：{{char_loc}}"],
    });
    const s = sid();
    ensureChatGreeting(db, userId, s);
    expect(chatGreetingOptions(db, userId, s).currentIndex).toBe(0);

    const r1 = cycleChatGreeting(db, userId, s);
    expect(r1.ok).toBe(true);
    expect(r1.index).toBe(1);
    expect(r1.greeting).toContain("未知"); // index>0 无初始快照 → fallback
    expect(r1.greeting).not.toContain("{{");
    expect(chatGreetingOptions(db, userId, s).currentIndex).toBe(1);

    const r2 = cycleChatGreeting(db, userId, s);
    expect(r2.index).toBe(2);
    expect(r2.greeting).toContain("斗罗 的第二条：未知");
    expect(chatGreetingOptions(db, userId, s).currentIndex).toBe(2);

    const r3 = cycleChatGreeting(db, userId, s);
    expect(r3.index).toBe(0);
    expect(r3.greeting).toContain(LOC);
    expect(chatGreetingOptions(db, userId, s).currentIndex).toBe(0);
    expect(chatRows()).toHaveLength(1);
  });
});

describe("旧数据修复：旧版展开的开场白原地升级", () => {
  it("首条 master 等于旧版展开 → 更新为新版 resolved，不重复插入，再次调用幂等", () => {
    const created = activate({ first_mes: GREETING_TEMPLATE, mes_example: MES_EXAMPLE });
    const s = sid();
    const legacy = legacyExpand(GREETING_TEMPLATE, created.name);
    expect(legacy).not.toContain("{{");
    expect(legacy).not.toContain(LOC);
    insertChat(db, userId, "master", legacy, created.id, "chat", s);

    ensureChatGreeting(db, userId, s);
    let rows = chatRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain(LOC);
    expect(rows[0].content).not.toContain("{{");
    expect(rows[0].content).toBe(
      resolveGreetingText({ first_mes: GREETING_TEMPLATE, mes_example: MES_EXAMPLE }, created.name, 0),
    );

    const fixed = rows[0].content;
    ensureChatGreeting(db, userId, s);
    rows = chatRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toBe(fixed);
  });

  it("旧版 alternate greeting 保持同样 index，chatGreetingOptions 可识别并可继续切换", () => {
    const alt = "{{char}} 的第二条：{{char_loc}}";
    const created = activate({
      first_mes: GREETING_TEMPLATE,
      mes_example: MES_EXAMPLE,
      alternate_greetings: [GREETING_TEMPLATE, alt],
    });
    const s = sid();
    insertChat(db, userId, "master", legacyExpand(alt, created.name), created.id, "chat", s);

    ensureChatGreeting(db, userId, s);
    const rows = chatRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain("未知");
    expect(chatGreetingOptions(db, userId, s).currentIndex).toBe(2);

    // 若旧版 index 定位失败会从 0 起算、跳到 1；这里应回卷到 index 0。
    const r = cycleChatGreeting(db, userId, s);
    expect(r.index).toBe(0);
    expect(r.greeting).toContain(LOC);
  });
});

describe("runChatConversation：回复里的状态占位符", () => {
  it("用上一份快照填 {{char_loc}}/{{user_inventory}}，新状态 HTML 落库后可被读回", async () => {
    activate({ first_mes: GREETING_TEMPLATE, mes_example: MES_EXAMPLE });
    const s = sid();
    ensureChatGreeting(db, userId, s);

    const newStatus = [
      '<div id="stci_user_container">',
      "<ul>",
      '<li><strong>地点:</strong> <span>星斗大森林</span></li>',
      '<li><strong>当前状态:</strong> <span>正在猎杀魂兽</span></li>',
      "</ul>",
      "</div>",
    ].join("\n");
    const llm = new ScriptedModel([text("{{char_loc}} · {{user_inventory}}\n" + newStatus)]);
    const r = await runChatConversation(db, userId, "出发", s, { model: llm.model });

    expect(r.replyText).toContain(LOC);
    expect(r.replyText).toContain("神赐魂环");
    expect(r.replyText).toContain("星斗大森林");
    expect(r.replyText).not.toContain("{{");

    const latest = loadLatestStatusSnapshot(db, userId, s);
    expect(latest.char_loc).toBe("星斗大森林");
    expect(latest.char_status).toBe("正在猎杀魂兽");
    // 新状态没写到的字段从更早的开场白快照继承
    expect(latest.system_status).toBe(SYSTEM_STATUS);
    expect(latest.user_traits).toContain("保底升级");
    expect(latest.user_inventory).toContain("神赐魂环");

    const master = chatRows().filter((x) => x.role === "master").pop()!;
    expect(master.content).toBe(r.replyText);
  });

  it("没有快照时已知占位符走 fallback，而不是被清空", async () => {
    const llm = new ScriptedModel([text("地点：{{char_loc}}，物品：{{user_inventory}}")]);
    const r = await runChatConversation(db, userId, "在吗", sid(), { model: llm.model });
    expect(r.replyText).toBe("地点：未知，物品：<li>暂无物品</li>");
  });
});

describe("mes_example 样例层注入", () => {
  it("buildExampleDialogueLayer 展开宏；buildChatPrompt 注入，sample_dialogues 存在时不重复", () => {
    const layer = buildExampleDialogueLayer(
      { mes_example: "{{char}} 看向 {{user}}：MES_MARKER" },
      "薇拉",
      "阿辰",
    );
    expect(layer).toContain("【角色样例（对话与叙事范例）】");
    expect(layer).toContain("薇拉 看向 阿辰：MES_MARKER");
    expect(layer).not.toContain("{{");

    const withExample = buildChatPrompt({
      masterName: "薇拉",
      userName: "阿辰",
      persona: { mes_example: "{{char}} 看向 {{user}}：MES_MARKER" },
      memories: [],
    });
    expect(withExample).toContain("薇拉 看向 阿辰：MES_MARKER");
    expect(withExample).toContain("【角色样例（对话与叙事范例）】");

    const withSamples = buildChatPrompt({
      masterName: "薇拉",
      userName: "阿辰",
      persona: {
        mes_example: "MES_SHOULD_NOT_APPEAR",
        sample_dialogues: [{ scene: "s", text: "t" }],
      },
      memories: [],
    });
    expect(withSamples).not.toContain("MES_SHOULD_NOT_APPEAR");
    expect(withSamples).toContain("【语气样例");
    expect(
      buildExampleDialogueLayer(
        { mes_example: "MES_SHOULD_NOT_APPEAR", sample_dialogues: [{ scene: "s", text: "t" }] },
        "薇拉",
      ),
    ).toBe("");
    expect(buildExampleDialogueLayer({ mes_example: "   " }, "薇拉")).toBe("");
  });

  it("buildChatPrompt 的样例层在 PHI 之前，且 mes_example 状态 HTML 原样保留", () => {
    const s = buildChatPrompt({
      masterName: "斗罗",
      userName: "阿辰",
      persona: {
        mes_example: "MES_MARKER {{char}} 与 {{user}}\n" + GREETING_TEMPLATE,
        post_history_instructions: "PHI_TAIL_指令",
      },
      memories: [],
    });
    expect(s).toContain("MES_MARKER 斗罗 与 阿辰");
    expect(s).toContain("{{char_loc}}"); // 状态占位符留给运行时快照填充
    expect(s.indexOf("【角色样例（对话与叙事范例）】")).toBeGreaterThanOrEqual(0);
    expect(s.indexOf("【角色样例（对话与叙事范例）】")).toBeLessThan(
      s.indexOf("PHI_TAIL_指令"),
    );
  });
});

describe("extensions.depth_prompt", () => {
  it("extractDepthPrompt：默认值、非法 role、depth 取整与 clamp", () => {
    expect(
      extractDepthPrompt({ extensions: { depth_prompt: { prompt: " 深度 ", role: "user", depth: 3.9 } } }),
    ).toEqual({ prompt: "深度", role: "user", depth: 3 });
    expect(
      extractDepthPrompt({ extensions: { depth_prompt: { prompt: "x", role: "developer", depth: 99999 } } }),
    ).toEqual({ prompt: "x", role: "system", depth: 1000 });
    expect(
      extractDepthPrompt({ extensions: { depth_prompt: { prompt: "x", depth: -5 } } }),
    ).toEqual({ prompt: "x", role: "system", depth: 0 });
    expect(extractDepthPrompt({ extensions: { depth_prompt: { prompt: "x" } } })).toEqual({
      prompt: "x",
      role: "system",
      depth: 4,
    });
    expect(
      extractDepthPrompt({ extensions: { depth_prompt: { prompt: "x", depth: Number.NaN } } }),
    ).toEqual({ prompt: "x", role: "system", depth: 4 });
    expect(extractDepthPrompt({ extensions: { depth_prompt: { prompt: "   " } } })).toBeNull();
    expect(extractDepthPrompt({})).toBeNull();
  });

  it("system depth_prompt 并入 system 提示词，只进本轮不落库", async () => {
    activate({
      first_mes: "你好",
      extensions: {
        depth_prompt: { role: "system", depth: 4, prompt: "DEPTH_SYS {{char}}/{{user}}" },
      },
    });
    const s = sid();
    ensureChatGreeting(db, userId, s);
    const llm = new ScriptedModel([text("好")]);
    await runChatConversation(db, userId, "在吗", s, { model: llm.model });

    expect(llm.calls[0].system).toContain("DEPTH_SYS 斗罗/你");
    expect(llm.calls[0].messages.some((m) => m.text.includes("DEPTH_SYS"))).toBe(false);
    expect(chatRows().map((x) => x.content).join("\n")).not.toContain("DEPTH_SYS");
  });

  it("user depth_prompt depth=1：插在历史之前（本轮用户消息仍最后）", async () => {
    activate({
      first_mes: "你好",
      extensions: { depth_prompt: { role: "user", depth: 1, prompt: "DEPTH_USER {{char}}" } },
    });
    const s = sid();
    ensureChatGreeting(db, userId, s);
    const llm = new ScriptedModel([text("好")]);
    await runChatConversation(db, userId, "在吗", s, { model: llm.model });

    const msgs = llm.calls[0].messages;
    expect(msgs[0].role).toBe("user");
    expect(msgs[0].text).toBe("DEPTH_USER 斗罗");
    expect(msgs[1].role).toBe("assistant");
    expect(msgs[1].text).toBe("你好");
    expect(msgs[msgs.length - 1].role).toBe("user");
    expect(msgs[msgs.length - 1].text).toBe("在吗");
  });

  it("assistant depth_prompt depth=0：插在历史末尾、本轮用户消息之前", async () => {
    activate({
      first_mes: "你好",
      extensions: { depth_prompt: { role: "assistant", depth: 0, prompt: "DEPTH_ASSIST {{char}}" } },
    });
    const s = sid();
    ensureChatGreeting(db, userId, s);
    const llm = new ScriptedModel([text("好")]);
    await runChatConversation(db, userId, "在吗", s, { model: llm.model });

    const msgs = llm.calls[0].messages;
    const n = msgs.length;
    expect(msgs[n - 1].role).toBe("user");
    expect(msgs[n - 1].text).toBe("在吗");
    expect(msgs[n - 2].role).toBe("assistant");
    expect(msgs[n - 2].text).toBe("DEPTH_ASSIST 斗罗");
    expect(chatRows().map((x) => x.content).join("\n")).not.toContain("DEPTH_ASSIST");
  });
});

describe("resolveGreetingText / initialStatusSnapshot", () => {
  it("opts.snapshot 覆盖初始状态；越界 index 与 deriveGreeting 一致 clamp；未知宏清理", () => {
    const card: PersonaJson = {
      first_mes: GREETING_TEMPLATE,
      mes_example: MES_EXAMPLE,
      alternate_greetings: ["ALT {{char_loc}} {{unknown_macro}}"],
    };
    const overridden = resolveGreetingText(card, "斗罗", 0, {
      snapshot: { char_loc: "覆盖地点" },
    });
    expect(overridden).toContain("覆盖地点");
    expect(overridden).not.toContain(LOC);
    expect(overridden).toContain(CHAR_STATUS); // 其他字段仍来自 initial snapshot

    expect(initialStatusSnapshot(card, 0).char_loc).toBe(LOC);
    expect(initialStatusSnapshot(card, 1)).toEqual({});
    expect(resolveGreetingText(card, "斗罗", 99)).toBe(resolveGreetingText(card, "斗罗", 1));
    expect(resolveGreetingText(card, "斗罗", 1)).toContain("未知");
    expect(resolveGreetingText(card, "斗罗", 1)).not.toContain("{{");
  });
});

describe("冒险者名字（userName）参与开场白与状态栏", () => {
  it("ensureChatGreeting / cycleChatGreeting / chatGreetingOptions 用冒险者名字替换 {{user}}", () => {
    setUserPersona(db, { name: "leon" });
    activate({
      first_mes: GREETING_TEMPLATE,
      mes_example: MES_EXAMPLE,
      alternate_greetings: [GREETING_TEMPLATE],
    });
    const s = sid();
    ensureChatGreeting(db, userId, s);
    let rows = chatRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain("👑 leon's Status 👑");
    expect(rows[0].content).not.toContain("👑 你's Status 👑");
    expect(rows[0].content).not.toContain("{{");
    expect(chatGreetingOptions(db, userId, s).currentIndex).toBe(0);

    const r = cycleChatGreeting(db, userId, s);
    expect(r.ok).toBe(true);
    expect(r.index).toBe(1);
    expect(r.greeting).toContain("👑 leon's Status 👑");
    expect(r.greeting).not.toContain("{{");
    expect(chatGreetingOptions(db, userId, s).currentIndex).toBe(1);
    rows = chatRows();
    expect(rows).toHaveLength(1);
  });

  it("旧数据修复：上一版无 userName 的 resolved → 更新为带 leon 的 resolved，且幂等", () => {
    setUserPersona(db, { name: "leon" });
    const created = activate({ first_mes: GREETING_TEMPLATE, mes_example: MES_EXAMPLE });
    const s = sid();
    const card: PersonaJson = { first_mes: GREETING_TEMPLATE, mes_example: MES_EXAMPLE };
    const prev = resolveGreetingText(card, created.name, 0);
    expect(prev).toContain("👑 你's Status 👑");
    expect(prev).not.toContain("leon");
    insertChat(db, userId, "master", prev, created.id, "chat", s);

    ensureChatGreeting(db, userId, s);
    let rows = chatRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain("👑 leon's Status 👑");
    expect(rows[0].content).toBe(
      resolveGreetingText(card, created.name, 0, { userName: "leon" }),
    );

    const fixed = rows[0].content;
    ensureChatGreeting(db, userId, s);
    rows = chatRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toBe(fixed);
  });

  it("旧数据修复：旧版旧展开（{{user}}→你）在 userName 存在时也升级为 leon 版", () => {
    setUserPersona(db, { name: "leon" });
    const created = activate({ first_mes: GREETING_TEMPLATE, mes_example: MES_EXAMPLE });
    const s = sid();
    insertChat(db, userId, "master", legacyExpand(GREETING_TEMPLATE, created.name), created.id, "chat", s);

    ensureChatGreeting(db, userId, s);
    const rows = chatRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain("👑 leon's Status 👑");
    expect(rows[0].content).not.toContain("{{");
    expect(chatGreetingOptions(db, userId, s).currentIndex).toBe(0);
  });

  it("greetingIndexOf 识别上一版无 userName 的 resolved，保持同一 index 并可切换", () => {
    setUserPersona(db, { name: "leon" });
    const alt = "{{char}} 的第二条：{{user}} / {{char_loc}}";
    const card: PersonaJson = {
      first_mes: GREETING_TEMPLATE,
      mes_example: MES_EXAMPLE,
      alternate_greetings: [alt],
    };
    const created = activate(card);
    const s = sid();
    const prevAlt = resolveGreetingText(card, created.name, 1);
    expect(prevAlt).toContain("你");
    expect(prevAlt).not.toContain("leon");
    insertChat(db, userId, "master", prevAlt, created.id, "chat", s);

    expect(chatGreetingOptions(db, userId, s).currentIndex).toBe(1);
    const r = cycleChatGreeting(db, userId, s);
    expect(r.index).toBe(0);
    expect(r.greeting).toContain("👑 leon's Status 👑");
  });
});
