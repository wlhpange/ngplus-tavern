import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, ScriptedModel, text } from "../llm/helpers";
import type { Db } from "../../src/server/db";
import { chatLog, saves } from "../../src/server/db/schema";
import { ensureActiveSession, getSession } from "../../src/server/chatSessions";
import { loadHistory } from "../../src/server/llm/promptContext";
import { assignBook, createBook, replaceBookEntries } from "../../src/server/worldbook";
import {
  __resetReplyOptionsCache,
  buildReplyOptionsSystemPrompt,
  generateReplyOptions,
  parseReplyOptionsJson,
} from "../../src/server/llm/replyOptions";

let db: Db;
let userId: string;
let sessionId: string;
let masterId: string;

const MASTER_LINE = "她把杯盏往你面前推了推，眼尾微弯：「这么晚还来找我，是舍不得走？」";
const USER_LINE = "（在你对面坐下）我只是路过，顺便看看你。";

const OPTION_JSON = JSON.stringify({
  options: [
    { style: "正常", text: "（放下杯子）我确实还没想走，想再坐一会儿。" },
    { style: "搞怪", text: "（夸张地捂住胸口）被你一句话命中，我当场倒地。" },
    { style: "幽默", text: "路过？我明明是专程来蹭你这杯茶的。" },
    { style: "神人", text: "（严肃地掏出小本子）请问，舍不得走这个症状挂哪个科？" },
    { style: "调情", text: "（凑近一点）那我要是真舍不得，你打算怎么留我？" },
    { style: "流氓", text: "（把杯子推回去，笑得不太正经）茶先放着，先说说你要怎么陪我。" },
    { style: "主动", text: "（伸手按住你的杯沿）别躲，看着我说完再走。" },
    { style: "温柔", text: "（轻声）你累了的话，我陪你坐到你想走为止。" },
  ],
});
const ALT_JSON = JSON.stringify({
  options: [
    { style: "正常", text: "（笑）那我先坐下了。" },
    { style: "搞怪", text: "（学你眼尾微弯）收到，正在努力舍不得。" },
    { style: "幽默", text: "这茶该不会是你特意为我留的吧？" },
    { style: "神人", text: "（认真）坦白从宽，你是不是偷偷算准了我会来？" },
    { style: "调情", text: "（凑近）那你倒是说说，准备怎么让我舍不得走。" },
    { style: "流氓", text: "（把杯子往旁边一推）茶不喝了，先看你。" },
  ],
});

beforeEach(() => {
  ({ db, userId } = createTestDb());
  __resetReplyOptionsCache();
  const save = db.select().from(saves).where(eq(saves.userId, userId)).get()!;
  masterId = save.activeMasterId!;
  sessionId = ensureActiveSession(db, userId, masterId);
  // 清掉 ensureChatGreeting 可能写入的开场白，换成可预期的两轮测试对话
  db.delete(chatLog).where(eq(chatLog.sessionId, sessionId)).run();
  db.insert(chatLog).values([
    { id: "ro-u1", userId, role: "user", content: USER_LINE, masterId: null, mode: "chat", sessionId, createdAt: 2000 },
    { id: "ro-m1", userId, role: "master", content: MASTER_LINE, masterId, mode: "chat", sessionId, createdAt: 2000 },
  ]).run();
});

describe("回复选项 JSON 解析", () => {
  it("允许代码围栏；去掉 A. 前缀与重复文本；保留 style", () => {
    const raw = "\x60\x60\x60json\n" + JSON.stringify({
      options: [
        { style: "正常", text: "A. 你好。" },
        { style: "搞怪", text: "B：你好。" },
        { style: "幽默", text: "C、换个说法。" },
        { style: "神人", text: "D：没标点前缀" },
        { style: "调情", text: "E. 最后一个。" },
      ],
    }) + "\n\x60\x60\x60";
    const out = parseReplyOptionsJson(raw);
    expect(out.map((o) => o.style)).toEqual(["正常", "幽默", "神人", "调情"]);
    expect(out.map((o) => o.text)).toEqual(["你好。", "换个说法。", "没标点前缀", "最后一个。"]);
  });

  it("纯数组 / 前后有说明也能提取；非 JSON 或条数过少则报错", () => {
    const arr = ["一", "二", "三", "四"].map((t, i) => ({ style: "风格" + i, text: t }));
    expect(parseReplyOptionsJson("blah " + JSON.stringify(arr) + " blah").length).toBe(4);
    expect(() => parseReplyOptionsJson("不是 JSON")).toThrow(/格式不对/);
    expect(() => parseReplyOptionsJson(JSON.stringify({ options: [{ style: "正常", text: "只有一条" }] }))).toThrow(/不完整/);
  });

  it("缺少 style 时前六条按基准风格补齐，超出 6 条归为自由", () => {
    const arr = ["一", "二", "三", "四", "五", "六", "七"].map((t) => ({ text: t }));
    const out = parseReplyOptionsJson(JSON.stringify({ options: arr }));
    expect(out.map((o) => o.style)).toEqual(["正常", "搞怪", "幽默", "神人", "调情", "流氓", "自由"]);
  });
});

describe("同毫秒 user/master 的排序", () => {
  it("loadHistory 仍按插入顺序 user → assistant（最新是会长回复）", () => {
    const hist = loadHistory(db, userId, "chat", sessionId);
    expect(hist.map((h) => h.role)).toEqual(["user", "assistant"]);
    expect(hist[0].content).toBe(USER_LINE);
    expect(hist[1].content).toBe(MASTER_LINE);
  });
});

describe("generateReplyOptions", () => {
  it("按最新会长发言生成 6–8 条选项；保留前 6 个固定风格与追加风格", async () => {
    const llm = new ScriptedModel([text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(r.forMessageId).toBe("ro-m1");
    expect(r.options).toHaveLength(8);
    expect(r.options.map((o) => o.style)).toEqual(["正常", "搞怪", "幽默", "神人", "调情", "流氓", "主动", "温柔"]);
    expect(r.options[0].text).toContain("再坐一会儿");
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0].system).toContain("回复选项编剧");
    expect(llm.calls[0].system).toContain("正常");
    expect(llm.calls[0].system).toContain("流氓");
    const userPrompt = llm.calls[0].messages.map((m) => m.text).join("\n");
    expect(userPrompt).toContain(MASTER_LINE);
    expect(userPrompt).toContain(USER_LINE);
    expect(userPrompt).toContain("最后一条是");
    expect(buildReplyOptionsSystemPrompt()).toContain("JSON");
  });

  it("同一最新消息命中缓存不再调模型；force=换一批会重新生成并带『换一批』提示", async () => {
    const llm = new ScriptedModel([text(OPTION_JSON)]);
    const first = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    const cached = await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    expect(cached.options).toEqual(first.options);
    expect(llm.calls).toHaveLength(1);

    const llm2 = new ScriptedModel([text(ALT_JSON)]);
    const fresh = await generateReplyOptions(db, userId, sessionId, { model: llm2.model, force: true });
    expect(llm2.calls).toHaveLength(1);
    expect(llm2.calls[0].messages.map((m) => m.text).join("\n")).toContain("换一批");
    expect(fresh.options[0].text).toContain("先坐下了");
    expect(fresh.options).toHaveLength(6);
  });

  it("缓存 30 分钟后失效；最新消息变化后自动换新", async () => {
    const llm = new ScriptedModel([text(OPTION_JSON), text(ALT_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model, now: 1000 });
    expect(llm.calls).toHaveLength(1);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model, now: 1000 + 31 * 60 * 1000 });
    expect(llm.calls).toHaveLength(2);

    db.insert(chatLog).values({ id: "ro-m2", userId, role: "master", content: "她笑了一声，把灯芯拨亮。", masterId, mode: "chat", sessionId, createdAt: 3000 }).run();
    const llm3 = new ScriptedModel([text(OPTION_JSON)]);
    const r = await generateReplyOptions(db, userId, sessionId, { model: llm3.model });
    expect(r.forMessageId).toBe("ro-m2");
    expect(llm3.calls).toHaveLength(1);
  });

  it("注入世界书（常驻 + 上文关键词），并声明最近对话最高权重、提高世界书参与比例", async () => {
    const book = createBook(db, userId, "回复选项世界书");
    replaceBookEntries(db, userId, book, [
      { keys: [], constant: true, content: "WORLD_CONST：协会的灯永远为夜归人亮着。" },
      { keys: ["舍不得"], content: "WORLD_KEY：薇拉最怕听见别人说「舍不得」。" },
      { keys: ["绝不会命中的词"], content: "WORLD_OFF：这条不该出现在上下文里。" },
    ]);
    assignBook(db, userId, masterId, book);
    const llm = new ScriptedModel([text(OPTION_JSON)]);
    await generateReplyOptions(db, userId, sessionId, { model: llm.model });
    const prompt = llm.calls[0].system + "\n" + llm.calls[0].messages.map((m) => m.text).join("\n");
    expect(prompt).toContain("WORLD_CONST");
    expect(prompt).toContain("WORLD_KEY");
    expect(prompt).not.toContain("WORLD_OFF");
    expect(prompt).toContain("以上文对话（尤其最新一条会长发言）为最主要依据");
    expect(prompt).toContain("本轮特意提高世界书设定的参与比例");
    expect(prompt.indexOf("【最高权重 · 最近对话（以上文为主）】")).toBeLessThan(prompt.indexOf("【高权重 · 世界书设定"));
  });

  it("世界书修改后，同一最新消息会重新生成（缓存指纹包含世界书）", async () => {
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
    const prompt3 = llm3.calls[0].system + "\n" + llm3.calls[0].messages.map((m) => m.text).join("\n");
    expect(prompt3).toContain("NEW_WORLD_AFTER");
    expect(prompt3).not.toContain("OLD_WORLD_BEFORE");
  });

  it("最新一条是用户消息时拒绝；没有消息时也拒绝", async () => {
    db.insert(chatLog).values({ id: "ro-u2", userId, role: "user", content: "我还没等到回复", masterId: null, mode: "chat", sessionId, createdAt: 3000 }).run();
    await expect(generateReplyOptions(db, userId, sessionId, { model: new ScriptedModel([]).model })).rejects.toThrow(/等会长回复/);

    const emptySession = "empty-reply-options-session";
    db.insert(chatLog).values({ id: "other", userId, role: "user", content: "x", masterId: null, mode: "quest", sessionId: null, createdAt: 1 }).run();
    // 新建一段空会话
    const { createSession } = await import("../../src/server/chatSessions");
    const sid2 = createSession(db, userId, masterId, "空会话");
    await expect(generateReplyOptions(db, userId, sid2, { model: new ScriptedModel([]).model })).rejects.toThrow(/还没有内容/);
    expect(emptySession).toBeTruthy();
    expect(getSession(db, userId, sessionId)).toBeTruthy();
  });
});
