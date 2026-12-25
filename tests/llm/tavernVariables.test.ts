import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db";
import { chatLog, chatSessionVariables, saves } from "../../src/server/db/schema";
import {
  cycleChatGreeting,
  ensureChatGreeting,
  runChatConversation,
} from "../../src/server/llm/conversation";
import { ensureActiveSession, deleteSession } from "../../src/server/chatSessions";
import { createCustomMaster } from "../../src/server/masters";
import { assignBook, createBook, replaceBookEntries } from "../../src/server/worldbook";
import { setUserPersona } from "../../src/server/userPersona";
import { STATUS_FALLBACKS } from "../../src/lib/tavern/status";
import {
  BUILTIN_VARIABLE_FIELDS,
  type VariableContext,
} from "../../src/lib/tavern/variables";
import {
  applyUserVariablePatch,
  getOrMigrateSessionVariables,
} from "../../src/server/tavern/variableService";
import {
  buildCardSystemLayer,
  buildChatPrompt,
  expandReplyMacros,
  type PersonaJson,
} from "../../src/server/llm/prompts";
import { createTestDb, ScriptedModel, text } from "./helpers";

let db: Db;
let userId: string;

beforeEach(() => {
  ({ db, userId } = createTestDb());
});

const LOC = "圣魂村，觉醒仪式现场";
const CHAR_STATUS = "六岁，即将觉醒武魂。精神饱满。";
const SYSTEM_STATUS = "已激活，新手礼包已经领取。";
const TRAIT_ITEM = "<li>[被动] 保底升级</li>";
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

const SEED_FIELDS: StatusFields = {
  loc: LOC,
  charStatus: CHAR_STATUS,
  system: SYSTEM_STATUS,
  traits: TRAIT_ITEM,
  inventory: INVENTORY_ITEMS,
  others: OTHERS,
};
const SEED_HTML = statusHtml(SEED_FIELDS);

const STATUS_TEMPLATE = statusHtml({
  loc: "{{char_loc}}",
  charStatus: "{{char_status}}",
  system: "{{system_status}}",
  traits: "{{user_traits}}",
  inventory: "{{user_inventory}}",
  others: "{{other_characters_status}}",
});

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

function rowsFor(sessionId: string) {
  return db
    .select()
    .from(chatSessionVariables)
    .where(eq(chatSessionVariables.sessionId, sessionId))
    .all();
}

describe("P2-1 提示词侧：自定义字段替换，builtin 保持模板", () => {
  it("description/system_prompt/mes_example/scenario/PHI/世界书展开 my_field；{{char_loc}} 仍为模板", async () => {
    setUserPersona(db, { name: "阿辰" });
    const master = activate({
      description: "描述 {{my_field}} 与 {{char_loc}}",
      scenario: "场景 {{my_field}}",
      system_prompt: "系统 {{my_field}} {{char}} {{char_loc}}",
      mes_example: "样例 {{my_field}}\n" + SEED_HTML,
      post_history_instructions: "PHI {{my_field}}",
      first_mes: STATUS_TEMPLATE,
      alternate_greetings: ["备选 {{my_field}}"],
    });
    const sessionId = sid();
    ensureChatGreeting(db, userId, sessionId);

    const before = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(before.values.char_loc).toBe(LOC);
    const set = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: before.revision,
      patches: [{ key: "my_field", value: "我的自定义值" }],
    });
    expect(set.ok).toBe(true);

    const book = createBook(db, userId, "变量世界书");
    replaceBookEntries(db, userId, book, [
      { keys: [], content: "WB_BEFORE {{my_field}}/{{char_loc}}", constant: true, position: "before" },
      {
        keys: [],
        content: "WB_DEPTH {{my_field}}/{{char_loc}}",
        constant: true,
        position: "at_depth",
        depth: 2,
        role: "system",
      },
    ]);
    assignBook(db, userId, master.id, book);

    const llm = new ScriptedModel([text("回复 {{my_field}} / {{char_loc}} / {{char_status}}")]);
    const result = await runChatConversation(db, userId, "你好", sessionId, {
      model: llm.model,
    });
    const call = llm.calls[0];

    expect(call.system).toContain("描述 我的自定义值 与 {{char_loc}}");
    expect(call.system).toContain("系统 我的自定义值 斗罗 {{char_loc}}");
    expect(call.system).toContain("场景 我的自定义值");
    expect(call.system).toContain("样例 我的自定义值");
    expect(call.system).toContain("PHI 我的自定义值");
    expect(call.system).toContain("WB_BEFORE 我的自定义值/{{char_loc}}");
    expect(call.system).toContain("WB_DEPTH 我的自定义值/{{char_loc}}");
    expect(call.system).not.toContain("{{my_field}}");
    // builtin 占位符在提示词侧仍是模板，交给输出侧填值
    expect(call.system).toContain("{{char_loc}}");

    // 输出侧：自定义字段用会话值，builtin 用会话初始化种子，不是 fallback
    expect(result.replyText).toBe(`回复 我的自定义值 / ${LOC} / ${CHAR_STATUS}`);
    expect(result.replyText).not.toContain("{{");

    const after = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(after.values.my_field).toBe("我的自定义值");
    expect(after.sources.my_field).toBe("user");
  });

  it("expandReplyMacros：无 variables 逐字节旧行为；有 variables 填全部且不递归展开值", () => {
    const fields = [
      ...BUILTIN_VARIABLE_FIELDS,
      { key: "my_field", label: "my_field", kind: "text" as const, fallback: "", source: "card" as const },
    ];
    const values: Record<string, string> = {
      char_loc: "地点X",
      char_status: "状态X",
      system_status: "系统X",
      user_traits: "<li>词条X</li>",
      user_inventory: "<li>物品X</li>",
      other_characters_status: "人物X",
      my_field: "{{my_field}}",
    };
    const variables: VariableContext = { fields, values };
    const input = "{{char_loc}}|{{my_field}}|{{user}}|{{unknown}}";

    // 旧行为：builtin 填 fallback、未知宏删除、无自定义
    expect(expandReplyMacros(input, "斗罗", "阿辰", null)).toBe(`未知||阿辰|`);
    // 有 variables：my_field 的自引用值不再递归展开，最终被未知宏清理掉
    expect(expandReplyMacros(input, "斗罗", "阿辰", null, undefined, variables)).toBe(
      "地点X||阿辰|",
    );
    expect(
      expandReplyMacros("{{char_status}}", "斗罗", "阿辰", null, undefined, variables),
    ).toBe("状态X");
    // 变量填完后仍按契约走 fillStatusPlaceholders(status) 兜底（不是变量递归）
    const nested: VariableContext = { ...variables, values: { ...values, my_field: "{{char_loc}}" } };
    expect(expandReplyMacros("{{my_field}}", "斗罗", "阿辰", null, undefined, nested)).toBe(
      "未知",
    );
  });

  it("buildChatPrompt / buildCardSystemLayer 传 variables：只替换自定义字段，builtin 模板保留", () => {
    const fields = [
      ...BUILTIN_VARIABLE_FIELDS,
      { key: "my_field", label: "my_field", kind: "text" as const, fallback: "", source: "card" as const },
    ];
    const variables: VariableContext = { fields, values: { my_field: "提示词值" } };
    const persona: PersonaJson = {
      description: "描述 {{my_field}} {{char_loc}}",
      system_prompt: "系统 {{my_field}} {{char_loc}}",
    };
    const prompt = buildChatPrompt({
      masterName: "斗罗",
      persona,
      memories: [],
      userName: "阿辰",
      variables,
    });
    expect(prompt).toContain("描述 提示词值 {{char_loc}}");
    expect(prompt).toContain("系统 提示词值 {{char_loc}}");
    expect(prompt).not.toContain("{{my_field}}");

    const cardLayer = buildCardSystemLayer(persona, "斗罗", false, "阿辰", undefined, variables);
    expect(cardLayer).toContain("系统 提示词值 {{char_loc}}");
    expect(cardLayer).not.toContain("{{my_field}}");

    // 不传 variables：与旧行为一致（自定义占位符保留在提示词中）
    expect(buildCardSystemLayer(persona, "斗罗", false, "阿辰")).toContain("{{my_field}}");
  });
});

describe("P2-1 输出侧 / 状态栏同步", () => {
  it("模型回复状态栏更新 builtin → 下一轮用新值；用户改过的 builtin 不被 snapshot 覆盖", async () => {
    setUserPersona(db, { name: "阿辰" });
    activate({ description: "{{my_field}}", first_mes: STATUS_TEMPLATE, mes_example: SEED_HTML });
    const sessionId = sid();
    ensureChatGreeting(db, userId, sessionId);

    let state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.values.char_loc).toBe(LOC);
    const patched = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: state.revision,
      patches: [{ key: "char_status", value: "用户手动状态" }],
    });
    expect(patched.ok).toBe(true);

    const nextFields: StatusFields = {
      loc: "新地点",
      charStatus: "模型状态不应覆盖用户",
      system: "模型系统状态",
      traits: "<li>模型词条</li>",
      inventory: "<li>模型物品</li>",
      others: '<div class="character-entry"><p><strong>新人物:</strong> <span>新状态</span></p></div>',
    };
    const llm1 = new ScriptedModel([text(statusHtml(nextFields) + "\n剧情继续。")]);
    await runChatConversation(db, userId, "走一步", sessionId, { model: llm1.model });

    state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.values.char_loc).toBe("新地点");
    expect(state.sources.char_loc).toBe("model");
    expect(state.values.system_status).toBe("模型系统状态");
    expect(state.sources.system_status).toBe("model");
    expect(state.values.user_traits).toBe("<li>模型词条</li>");
    expect(state.values.user_inventory).toBe("<li>模型物品</li>");
    expect(state.values.other_characters_status).toContain("新人物");
    // source=user 优先：虽然状态栏 HTML 里给了新值，仍保持用户值
    expect(state.values.char_status).toBe("用户手动状态");
    expect(state.sources.char_status).toBe("user");
    expect(state.revision).toBe(2);

    // 下一轮：回复占位符使用新 builtin 与用户手动值
    const llm2 = new ScriptedModel([text("第二轮 {{char_loc}} / {{char_status}} / {{my_field}}")]);
    const second = await runChatConversation(db, userId, "继续", sessionId, {
      model: llm2.model,
    });
    expect(second.replyText).toContain("第二轮 新地点 / 用户手动状态 / ");
    expect(second.replyText).not.toContain("{{");
    expect(getOrMigrateSessionVariables(db, userId, sessionId).revision).toBe(2);
  });

  it("回复里的 {{my_field}}/{{char_loc}} 用会话值或 fallback（无状态栏时 char_loc 走 fallback）", async () => {
    setUserPersona(db, { name: "阿辰" });
    activate({ description: "{{my_field}}", first_mes: "开场白" });
    const sessionId = sid();
    ensureChatGreeting(db, userId, sessionId);
    const state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.values.char_loc).toBe(STATUS_FALLBACKS.char_loc);
    const set = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: state.revision,
      patches: [{ key: "my_field", value: "会话值" }],
    });
    expect(set.ok).toBe(true);
    const llm = new ScriptedModel([text("{{my_field}} 在 {{char_loc}}")]);
    const result = await runChatConversation(db, userId, "在吗", sessionId, { model: llm.model });
    expect(result.replyText).toBe(`会话值 在 ${STATUS_FALLBACKS.char_loc}`);
  });
});

describe("P2-1 清理：换开场白 / 空会话重落 / 删会话", () => {
  it("换开场白：清空变量，alternate 不套 index0 种子（走 fallback）；删会话清变量", () => {
    setUserPersona(db, { name: "阿辰" });
    activate({
      description: "{{my_field}}",
      first_mes: STATUS_TEMPLATE,
      mes_example: SEED_HTML,
      alternate_greetings: [STATUS_TEMPLATE],
    });
    const sessionId = sid();
    ensureChatGreeting(db, userId, sessionId);
    let state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.values.char_loc).toBe(LOC);
    const set = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: state.revision,
      patches: [{ key: "my_field", value: "开场白前" }],
    });
    expect(set.ok).toBe(true);

    const cycled = cycleChatGreeting(db, userId, sessionId);
    expect(cycled.ok).toBe(true);
    expect(cycled.index).toBe(1);
    expect(rowsFor(sessionId)).toHaveLength(0);
    const sessionRow = db.select().from(chatSessionVariables).where(eq(chatSessionVariables.sessionId, sessionId)).all();
    expect(sessionRow).toHaveLength(0);

    state = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(state.revision).toBe(0);
    expect(state.values.my_field).toBe("");
    // alternate 的 status template 被填成 fallback → extract 过滤 → 不套 mes_example 的 index0 种子
    expect(state.values.char_loc).toBe(STATUS_FALLBACKS.char_loc);
    expect(state.values.char_loc).not.toBe(LOC);

    const again = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: [{ key: "my_field", value: "删前" }],
    });
    expect(again.ok).toBe(true);
    expect(deleteSession(db, userId, sessionId)).toBe(true);
    expect(rowsFor(sessionId)).toHaveLength(0);
  });

  it("空会话重落开场白分支：清变量、从新问候再次迁移 builtin，custom 清空", () => {
    setUserPersona(db, { name: "阿辰" });
    activate({ description: "{{my_field}}", first_mes: STATUS_TEMPLATE, mes_example: SEED_HTML });
    const sessionId = sid();
    ensureChatGreeting(db, userId, sessionId);
    const state = getOrMigrateSessionVariables(db, userId, sessionId);
    const set = applyUserVariablePatch(db, userId, sessionId, {
      expectedRevision: state.revision,
      patches: [{ key: "my_field", value: "重落前" }],
    });
    expect(set.ok).toBe(true);

    db.delete(chatLog).where(eq(chatLog.sessionId, sessionId)).run();
    ensureChatGreeting(db, userId, sessionId);
    expect(rowsFor(sessionId)).toHaveLength(0);

    const reloaded = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(reloaded.revision).toBe(0);
    expect(reloaded.values.my_field).toBe("");
    expect(reloaded.values.char_loc).toBe(LOC);
  });
});
