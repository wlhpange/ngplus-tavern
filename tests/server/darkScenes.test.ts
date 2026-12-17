import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../llm/helpers";
import type { Db } from "../../src/server/db";
import { chatLog, masterDarkImages, masters, saves } from "../../src/server/db/schema";
import { createSession } from "../../src/server/chatSessions";
import {
  buildDarkSceneExtractionPrompt,
  buildDarkScenePrompt,
  extractDarkScene,
  MAX_DARK_SCENE_CHARS,
  DARK_IDENTITY_SUFFIX,
  prepareDarkSceneSource,
  startDarkSceneJob,
  getLatestDarkSceneJob,
  isDarkSceneGenerating,
  listDarkSceneImages,
  listDarkSceneImagesWithUrls,
  __resetDarkSceneJobs,
  type DarkSceneWork,
} from "../../src/server/image/darkScenes";
import { __resetSceneJobs } from "../../src/server/image/jobs";

let db: Db;
let userId: string;
let masterId: string;
let sessionId: string;

const tick = () => new Promise((r) => setTimeout(r, 0));

function addMsg(id: string, role: "user" | "master", content: string, at: number) {
  db.insert(chatLog)
    .values({ id, userId, role, content, masterId: role === "master" ? masterId : null, mode: "chat", sessionId, createdAt: at })
    .run();
}

beforeEach(() => {
  ({ db, userId } = createTestDb());
  __resetDarkSceneJobs();
  __resetSceneJobs();
  const save = db.select().from(saves).where(eq(saves.userId, userId)).get()!;
  masterId = save.activeMasterId!;
  sessionId = createSession(db, userId, masterId, "暗面测试会话");
  addMsg("d-m1", "user", "她把书合上，抬眼看你。", 1000);
  addMsg("d-m2", "master", "薇拉把你按在窗边，指尖停在你领口。", 2000);
});

describe("暗面场景提炼提示词", () => {
  it("严格依据当前场景；成人场景不审查；不重写固定外貌（以参考图为准）", () => {
    const p = buildDarkSceneExtractionPrompt("当前这一幕正文", {
      context: "人物「薇拉」：银发", recent: "你：你好\n会长：她回头", masterName: "薇拉", adult: true,
    });
    expect(p).toContain("严格");
    expect(p).toContain("当前这一幕正文");
    expect(p).toContain("不要审查");
    expect(p).toContain("另写发色、发型、瞳色、体型");
    expect(p).toContain("参考图");
    expect(p).toContain("薇拉");
    expect(p).toContain("当前这一幕（最新一轮会长回复）");
    expect(p).toContain("最近对话");
  });

  it("R18 未开启时不加成人尺度指令", () => {
    expect(buildDarkSceneExtractionPrompt("text", { adult: false })).not.toContain("不要审查");
  });

  it("最终生图 prompt 追加同一角色/同发型/同发色的身份约束", () => {
    const fp = buildDarkScenePrompt("cinematic", "她坐在床边回头");
    expect(fp).toContain("cinematic, 她坐在床边回头");
    expect(fp.endsWith(DARK_IDENTITY_SUFFIX)).toBe(true);
    expect(fp).toContain("same hair color");
  });

  it("extractDarkScene 走注入 call，超长截到 140 字；失败回退原文", async () => {
    const out = await extractDarkScene(db, "正文", {
      call: async () => "“" + "甲".repeat(200) + "”",
    });
    expect(out.length).toBe(MAX_DARK_SCENE_CHARS);
    expect(out).toBe("甲".repeat(MAX_DARK_SCENE_CHARS));

    const fallback = await extractDarkScene(db, "乙".repeat(200), {
      call: async () => { throw new Error("llm down"); },
    });
    expect(fallback.length).toBe(MAX_DARK_SCENE_CHARS);
  });
});

describe("暗面场景来源（严格当前一幕）", () => {
  it("取最新会长回复；recent 含最近对话", () => {
    const src = prepareDarkSceneSource(db, userId, masterId, sessionId);
    expect(src.sourceMessageId).toBe("d-m2");
    expect(src.sourceContent).toContain("按在窗边");
    expect(src.recent).toContain("你：她把书合上");
    expect(src.recent).toContain("会长：薇拉把你按在窗边");
    expect(src.master.id).toBe(masterId);
  });

  it("最新一条是用户消息时拒绝（等会长回复这一轮）", () => {
    addMsg("d-m3", "user", "我还没等到回复", 3000);
    expect(() => prepareDarkSceneSource(db, userId, masterId, sessionId)).toThrow(/等会长回复/);
  });

  it("空会话 / 没有消息时拒绝", () => {
    const empty = createSession(db, userId, masterId, "空会话");
    expect(() => prepareDarkSceneSource(db, userId, masterId, empty)).toThrow(/还没有聊起来/);
  });

  it("会话不属于该会长时拒绝", () => {
    const other = db.select().from(masters).where(eq(masters.id, masterId)).get()!;
    expect(other).toBeTruthy();
    const s2 = createSession(db, userId, "master_not_exist", "x");
    expect(() => prepareDarkSceneSource(db, userId, masterId, s2)).toThrow(/不属于/);
  });
});

describe("暗面场景任务状态", () => {
  const work = (): DarkSceneWork => async () => {};

  it("queued→running→done；同会长在途幂等", async () => {
    let release: () => void = () => {};
    let seen: string | null = null;
    const blocking: DarkSceneWork = async (src) => {
      seen = src.sourceMessageId;
      await new Promise<void>((r) => { release = r; });
    };
    const a = startDarkSceneJob(db, userId, masterId, sessionId, blocking);
    expect(a.status).toBe("queued");
    const b = startDarkSceneJob(db, userId, masterId, sessionId, work());
    expect(b.id).toBe(a.id);
    expect(isDarkSceneGenerating(masterId)).toBe(true);
    await tick();
    expect(getLatestDarkSceneJob(masterId)?.status).toBe("running");
    expect(seen).toBe("d-m2");
    release();
    await tick();
    await tick();
    expect(getLatestDarkSceneJob(masterId)?.status).toBe("done");
    expect(isDarkSceneGenerating(masterId)).toBe(false);
  });

  it("失败记录 error 与可读信息", async () => {
    startDarkSceneJob(db, userId, masterId, sessionId, async () => { throw new Error("boom"); });
    await tick();
    await tick();
    const j = getLatestDarkSceneJob(masterId);
    expect(j?.status).toBe("error");
    expect(j?.error).toContain("boom");
    expect(isDarkSceneGenerating(masterId)).toBe(false);
  });

  it("工作拿到 source 的 sessionId 与 sourceMessageId", async () => {
    let got = "";
    await new Promise<void>((resolve) => {
      startDarkSceneJob(db, userId, masterId, sessionId, async (src) => {
        got = src.sessionId + "|" + src.sourceMessageId;
        resolve();
      });
    });
    expect(got).toBe(sessionId + "|d-m2");
  });
});

describe("暗面图库落库与 URL", () => {
  it("按会长聚合、按时间倒序、URL 指向 dark 资产", () => {
    db.insert(masterDarkImages).values([
      { id: "di1", userId, masterId, sessionId, sourceMessageId: "d-m2", filename: "one.webp", prompt: "第一张", createdAt: 100 },
      { id: "di2", userId, masterId, sessionId, sourceMessageId: "d-m2", filename: "two.webp", prompt: "第二张", createdAt: 200 },
      { id: "di4", userId, masterId, sessionId: "another-session", sourceMessageId: "d-m2", filename: "four.webp", prompt: "别段", createdAt: 150 },
      { id: "di3", userId, masterId: "other", filename: "other.webp", prompt: "别家", createdAt: 300 },
    ]).run();
    const rows = listDarkSceneImages(db, userId, masterId);
    // 同会长跨会话聚合（另一段对话的「别段」也在同一本相册里）
    expect(rows.map((r) => r.id)).toEqual(["di2", "di4", "di1"]);
    const dto = listDarkSceneImagesWithUrls(db, userId, masterId);
    expect(dto[0].url).toBe("/api/assets/dark/two.webp");
    expect(dto[0].prompt).toBe("第二张");
  });
});
