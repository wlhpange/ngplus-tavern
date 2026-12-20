import { _electron as electron } from "playwright-core";
import fs from "node:fs";

const appExe = process.env.NGPLUS_QA_APP || "/Users/wlhpange/Documents/taverntest/dist/二周目协会.app/Contents/MacOS/Electron";
const support = "/tmp/ngplus-replyqa-support";
const data = "/tmp/ngplus-replyqa-data";
const envFile = "/tmp/ngplus-replyqa-env.local";
fs.mkdirSync(support, { recursive: true });
const baseEnv = { ...process.env, NGPLUS_APP_SUPPORT: support, NGPLUS_DATA_DIR: data, NGPLUS_ENV_FILE: envFile, NGPLUS_INITIAL_PAGE: "home", NGPLUS_INITIAL_MODE: "chat" };
for (const k of ["http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NODE_USE_ENV_PROXY", "no_proxy", "NO_PROXY"]) delete baseEnv[k];

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok: Boolean(ok) });
  console.log((ok ? "PASS " : "FAIL ") + name + (extra ? " | " + extra : ""));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, timeout = 15000, label = "condition") {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await pred()) return true;
    await sleep(120);
  }
  throw new Error("waitFor timeout: " + label);
}
const nonWs = (s) => Array.from(String(s).replace(/\s+/gu, "")).length;
const norm = (s) => String(s).replace(/\s+/g, " ").trim();

function lastReplyOptionLog() {
  try {
    const lines = fs.readFileSync("/tmp/ngd-mock-llm.log", "utf8").trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const e = JSON.parse(lines[i]);
        if (e.event === "reply" && e.kind === "reply-options") return e;
      } catch {}
    }
  } catch {}
  return null;
}

const app = await electron.launch({ executablePath: appExe, args: [], env: baseEnv, timeout: 60000 });
const page = await app.firstWindow({ timeout: 60000 });
const errs = [];
page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errs.push("pageerror: " + e.message.slice(0, 200)));
const chatBodies = [];
const optionBodies = [];
const sessionBodies = [];
page.on("request", (r) => {
  try {
    if (r.method() !== "POST") return;
    const u = r.url();
    const b = JSON.parse(r.postData() || "{}");
    if (u.endsWith("/api/chat")) chatBodies.push(b);
    else if (u.includes("/api/chat/reply-options")) optionBodies.push(b);
    else if (u.endsWith("/api/chat/sessions")) sessionBodies.push(b);
  } catch {}
});

async function pillText() {
  return norm(await page.locator(".ngd-lengthpill-current").innerText());
}
async function openLengthPop() {
  if ((await page.locator(".ngd-lengthpop").count()) === 0) {
    await page.locator(".ngd-lengthpill").click();
    await page.waitForSelector(".ngd-lengthpop", { timeout: 5000 });
  }
}
async function closeLengthPopByEsc() {
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".ngd-lengthpop"), null, { timeout: 5000 });
}
async function chooseTier(index) {
  await openLengthPop();
  await page.locator(".ngd-lengthpop-mark").nth(index).click();
  await page.waitForFunction(() => !document.querySelector(".ngd-lengthpop"), null, { timeout: 5000 });
}
async function clickGenerateAndWait() {
  const before = optionBodies.length;
  await page.locator(".ngd-replyopts-startbtn").click();
  await waitFor(() => optionBodies.length > before, 15000, "generate options request");
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8, null, { timeout: 30000 });
  return before;
}
async function assertManualButtonOnly(label) {
  await page.waitForSelector(".ngd-replyopts-startbtn", { timeout: 15000 });
  const before = optionBodies.length;
  await sleep(1200);
  check(label, optionBodies.length === before && (await page.locator(".ngd-replyopt").count()) === 0 && (await page.locator(".ngd-replyopts-startbtn").count()) === 1, "newOptionReqs=" + (optionBodies.length - before));
}

try {
  await page.waitForURL(/\/desktop/, { timeout: 60000 });
  await page.waitForSelector(".ngd-home", { timeout: 60000 });
  await page.waitForSelector(".ngd-msgrow", { timeout: 30000 });
  await page.waitForSelector(".ngd-lengthpill", { timeout: 15000 });
  await page.waitForSelector(".ngd-replyopts-startbtn", { timeout: 15000 });
  await page.waitForTimeout(1300);
  const initialMsgCount = await page.locator(".ngd-msgrow").count();
  console.log("initial messages:", initialMsgCount);

  // ---- 不再自动生成：初始 & 按钮 ----
  check("进入有历史消息的会话：不自动请求回复选项", optionBodies.length === 0 && (await page.locator(".ngd-replyopt").count()) === 0, "optionReqs=" + optionBodies.length);
  check("最后一条是会长回复时显示「生成回复选项」小按钮", (await page.locator(".ngd-replyopts-startbtn").count()) === 1 && norm(await page.locator(".ngd-replyopts-startbtn").innerText()).includes("生成回复选项"));
  check("按钮提示写有「按上文 + 世界书」", norm(await page.locator(".ngd-replyopts-starthint").innerText()).includes("上文 + 世界书"));

  // ---- 紧凑字数胶囊 / 浮层 ----
  const pillBox = await page.locator(".ngd-lengthpill").boundingBox();
  check("字数控件是紧凑小胶囊（高度 ≤ 28px）", Boolean(pillBox) && pillBox.height <= 28, "height=" + (pillBox?.height ?? "?"));
  check("平时不展开滑动条（默认收起）", (await page.locator(".ngd-lengthpop").count()) === 0);
  check("胶囊默认显示 二档 · 1000–2000 字", (await pillText()) === "二档 · 1000–2000 字", await pillText());
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.mouse.move(500, 300);
  await page.waitForTimeout(180);
  await page.screenshot({ path: "/tmp/ngplus-replyqa-01-initial.png" });
  await openLengthPop();
  check("点小胶囊展开滑动条浮层", (await page.locator(".ngd-lengthpop").count()) === 1);
  check("浮层滑动条默认值为 2", (await page.locator(".ngd-lengthpop-range").inputValue()) === "2");
  const marks = (await page.locator(".ngd-lengthpop-mark").allInnerTexts()).map(norm);
  check("三档刻度齐全（100–1000 / 1000–2000 / 2000–5000）", marks.length === 3 && marks[0].includes("100–1000") && marks[1].includes("1000–2000") && marks[2].includes("2000–5000"), marks.join(" | "));
  await page.screenshot({ path: "/tmp/ngplus-replyqa-00-lengthpop.png" });
  await closeLengthPopByEsc();
  check("Esc 可关闭字数浮层并保持档位", (await page.locator(".ngd-lengthpop").count()) === 0 && (await pillText()) === "二档 · 1000–2000 字");

  // ---- 点按钮才生成 + 世界书/权重验证 ----
  const optReqFirst = await clickGenerateAndWait();
  check("点「生成回复选项」按钮后才生成 8 条选项", (await page.locator(".ngd-replyopt").count()) === 8 && (await page.locator(".ngd-replyopts-startbtn").count()) === 0);
  check("按钮生成请求 force=false", optionBodies[optReqFirst]?.force === false, JSON.stringify(optionBodies[optReqFirst]));
  const wbLog = lastReplyOptionLog();
  check("生成 prompt 注入了 demo 世界书内容（worldHit）", wbLog?.worldHit === true, JSON.stringify({ worldHit: wbLog?.worldHit, replyLen: wbLog?.replyLen }));
  check("prompt 含「世界书提高参与比例」规则 + 最近对话最高权重", wbLog?.worldRule === true && wbLog?.contextFirst === true, JSON.stringify({ worldRule: wbLog?.worldRule, contextFirst: wbLog?.contextFirst }));
  const letters = await page.locator(".ngd-replyopt-letter").allInnerTexts();
  check("选项字母 A–H 顺序正确", letters.join("") === "ABCDEFGH", letters.join(""));
  const styles = (await page.locator(".ngd-replyopt-style").allInnerTexts()).map((s) => s.trim());
  check("前 6 条风格为 正常/搞怪/幽默/神人/调情/流氓", styles.slice(0, 6).join("/") === "正常/搞怪/幽默/神人/调情/流氓", styles.join("/"));
  check("追加两条自由风格选项（主动/温柔）", styles.length === 8 && styles[6] === "主动" && styles[7] === "温柔");
  const optTexts0 = await page.locator(".ngd-replyopt-text").allInnerTexts();
  check("选项文本非空且各不相同", optTexts0.length === 8 && new Set(optTexts0).size === 8 && optTexts0.every((t) => t.length > 5));
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.mouse.move(500, 300);
  await page.waitForTimeout(150);
  await page.screenshot({ path: "/tmp/ngplus-replyqa-01b-options.png" });

  // ---- 展开态应完整显示 8 条（长选项不被裁切），且输入框仍在窗口内 ----
  const geom = await page.evaluate(() => {
    const grid = document.querySelector(".ngd-replyopts-grid");
    const cards = Array.from(document.querySelectorAll(".ngd-replyopt"));
    const last = cards[cards.length - 1];
    const composer = document.querySelector(".ngd-composer");
    if (!grid || !last || !composer) return null;
    const gr = grid.getBoundingClientRect();
    const lr = last.getBoundingClientRect();
    const cr = composer.getBoundingClientRect();
    return { count: cards.length, scrollH: grid.scrollHeight, clientH: grid.clientHeight, gridBottom: gr.bottom, lastBottom: lr.bottom, lastH: lr.height, composerBottom: cr.bottom, innerH: window.innerHeight };
  });
  check("展开态 8 条全部在滚动区内完整显示（无内部裁切）", Boolean(geom) && geom.count === 8 && geom.scrollH <= geom.clientH + 1 && geom.lastBottom <= geom.gridBottom + 1, geom ? "lastH=" + Math.round(geom.lastH) + " scrollH=" + geom.scrollH + " clientH=" + geom.clientH : "no-geom");
  check("选项展开时输入框仍在窗口内", Boolean(geom) && geom.composerBottom <= geom.innerH + 1, geom ? "composerBottom=" + Math.round(geom.composerBottom) + " innerH=" + geom.innerH : "no-geom");

  // ---- 可收起 / 再展开 ----
  const expandedHeight = (await page.locator(".ngd-replyopts").boundingBox()).height;
  await page.locator(".ngd-replyopts-collapse").click();
  await page.waitForSelector(".ngd-replyopts-collapsedbar", { timeout: 5000 });
  await page.waitForTimeout(120);
  const collapsedHeight = (await page.locator(".ngd-replyopts").boundingBox()).height;
  const collapsedBarText = norm(await page.locator(".ngd-replyopts-collapsedbar").innerText());
  check("点「收起」后隐藏选项卡片，只留窄条", (await page.locator(".ngd-replyopt").count()) === 0 && collapsedHeight < expandedHeight - 50, "expanded=" + Math.round(expandedHeight) + " collapsed=" + Math.round(collapsedHeight));
  check("收起条显示 8 条备选 + 展开", collapsedBarText.includes("8 条备选") && collapsedBarText.includes("展开") && collapsedBarText.includes("已收起"), collapsedBarText);
  await page.screenshot({ path: "/tmp/ngplus-replyqa-01c-collapsed.png" });
  await page.locator(".ngd-replyopts-collapsedbar").click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8, null, { timeout: 5000 });
  check("再按「展开」恢复 8 条选项", (await page.locator(".ngd-replyopt").count()) === 8 && (await page.locator(".ngd-replyopts-collapse").count()) === 1);

  // ---- 换一批（仍手动） ----
  const optReqBefore = optionBodies.length;
  await page.locator(".ngd-replyopts-refresh").click();
  await waitFor(() => optionBodies.length > optReqBefore, 15000, "refresh options request");
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8, null, { timeout: 30000 });
  check("『换一批』发出 force:true 的生成请求", optionBodies[optReqBefore]?.force === true, JSON.stringify(optionBodies[optReqBefore]));
  check("换一批后仍有 8 条选项", (await page.locator(".ngd-replyopt").count()) === 8);

  // ---- 三档 + 点选项 ----
  await chooseTier(2);
  await waitFor(() => sessionBodies.some((b) => b.action === "setLengthTier" && b.replyLengthTier === 3), 8000, "setLengthTier 3 request");
  check("选三档后胶囊显示 三档 · 2000–5000 字", (await pillText()) === "三档 · 2000–5000 字", await pillText());
  const optText3 = await page.locator(".ngd-replyopt-text").first().innerText();
  const chatBefore3 = chatBodies.length;
  await page.locator(".ngd-replyopt").first().click();
  await waitFor(() => chatBodies.length > chatBefore3, 8000, "chat request after option 3");
  const body3 = chatBodies[chatBefore3];
  check("点选项发送 /api/chat：mode=chat 且带 replyLengthTier=3", body3?.mode === "chat" && body3?.replyLengthTier === 3, JSON.stringify({ tier: body3?.replyLengthTier, mode: body3?.mode }));
  check("点选项发送的内容 = 该选项文本", body3?.message === optText3);
  await page.waitForFunction((n) => document.querySelectorAll(".ngd-msgrow").length === n, initialMsgCount + 2, { timeout: 45000 });
  await assertManualButtonOnly("会长回复后不自动生成：仍显示按钮、无选项、无新请求");
  const count3 = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("三档回复字数在 2000–5000 之间", count3 >= 2000 && count3 <= 5000, "count=" + count3);
  check("三档发送只请求了一次 /api/chat（未触发超界重试）", chatBodies.length === chatBefore3 + 1, "n=" + (chatBodies.length - chatBefore3));
  await clickGenerateAndWait();
  check("新一轮需再点按钮才生成 8 条选项", (await page.locator(".ngd-replyopt").count()) === 8);

  // ---- 一档 + 点选项 ----
  await chooseTier(0);
  await waitFor(() => sessionBodies.some((b) => b.action === "setLengthTier" && b.replyLengthTier === 1), 8000, "setLengthTier 1 request");
  check("选一档后胶囊显示 一档 · 100–1000 字", (await pillText()) === "一档 · 100–1000 字", await pillText());
  const optText1 = await page.locator(".ngd-replyopt-text").nth(1).innerText();
  const chatBefore1 = chatBodies.length;
  await page.locator(".ngd-replyopt").nth(1).click();
  await waitFor(() => chatBodies.length > chatBefore1, 8000, "chat request after option 1");
  const body1 = chatBodies[chatBefore1];
  check("一档下点选项：/api/chat 带 replyLengthTier=1", body1?.replyLengthTier === 1, "tier=" + body1?.replyLengthTier);
  check("一档点选项文本匹配", body1?.message === optText1);
  await page.waitForFunction((n) => document.querySelectorAll(".ngd-msgrow").length === n, initialMsgCount + 4, { timeout: 45000 });
  await assertManualButtonOnly("一档回复后同样不自动生成，回到按钮态");
  const count1 = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("一档回复字数在 100–1000 之间", count1 >= 100 && count1 <= 1000, "count=" + count1);
  check("一档发送只请求一次 /api/chat", chatBodies.length === chatBefore1 + 1, "n=" + (chatBodies.length - chatBefore1));
  await clickGenerateAndWait();

  // ---- 二档 + 手动输入发送 ----
  await chooseTier(1);
  await waitFor(() => sessionBodies.some((b) => b.action === "setLengthTier" && b.replyLengthTier === 2), 8000, "setLengthTier 2 request");
  const manual = "（把茶喝完）今晚就聊到这里吧。";
  const chatBefore2 = chatBodies.length;
  await page.locator(".ngd-composer-input").fill(manual);
  await page.locator(".ngd-composer-input").press("Enter");
  await waitFor(() => chatBodies.length > chatBefore2, 8000, "manual chat request");
  const body2 = chatBodies[chatBefore2];
  check("手动输入发送：请求带 replyLengthTier=2", body2?.replyLengthTier === 2 && body2?.message === manual, JSON.stringify({ tier: body2?.replyLengthTier, msg: body2?.message }));
  await page.waitForFunction((n) => document.querySelectorAll(".ngd-msgrow").length === n, initialMsgCount + 6, { timeout: 45000 });
  await assertManualButtonOnly("手动发送后会长回复也不自动生成，回到按钮态");
  const count2 = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("二档回复字数在 1000–2000 之间", count2 >= 1000 && count2 <= 2000, "count=" + count2);

  // ---- 改一档并刷新：会话档位持久化；刷新后也不自动 ----
  const tier1SaveBefore = sessionBodies.filter((b) => b.action === "setLengthTier" && b.replyLengthTier === 1).length;
  await chooseTier(0);
  await waitFor(() => sessionBodies.filter((b) => b.action === "setLengthTier" && b.replyLengthTier === 1).length > tier1SaveBefore, 8000, "setLengthTier 1 before reload");
  await sleep(300);
  await page.reload();
  await page.waitForSelector(".ngd-home", { timeout: 60000 });
  await page.waitForSelector(".ngd-msgrow", { timeout: 30000 });
  await page.waitForSelector(".ngd-lengthpill", { timeout: 15000 });
  await page.waitForSelector(".ngd-replyopts-startbtn", { timeout: 15000 });
  await page.waitForTimeout(800);
  check("刷新后小胶囊显示一档", (await pillText()) === "一档 · 100–1000 字", await pillText());
  await openLengthPop();
  check("刷新后浮层滑动条值仍为 1", (await page.locator(".ngd-lengthpop-range").inputValue()) === "1");
  await closeLengthPopByEsc();
  await assertManualButtonOnly("刷新后仍不自动生成，显示按钮");
  check("刷新后消息数符合（13 条）", (await page.locator(".ngd-msgrow").count()) === initialMsgCount + 6, "n=" + (await page.locator(".ngd-msgrow").count()));
  await clickGenerateAndWait();

  // ---- 切换会话：每段对话各自记住档位，且同样手动生成 ----
  await page.locator(".ngd-sessionrow", { hasText: "雨夜的茶会" }).locator(".ngd-session-main").click();
  await page.waitForFunction(() => document.querySelector(".ngd-lengthpill-current")?.innerText.includes("二档 · 1000–2000 字"), null, { timeout: 20000 });
  check("切到另一段会话显示它自己的二档（不是原会话的一档）", (await pillText()) === "二档 · 1000–2000 字", await pillText());
  await page.waitForFunction(() => document.querySelectorAll(".ngd-msgrow").length === 3, null, { timeout: 20000 });
  await assertManualButtonOnly("切到另一段有用户发言的会话也不自动生成");
  await clickGenerateAndWait();
  check("切会话后也要点按钮才生成 8 条选项", (await page.locator(".ngd-replyopt").count()) === 8);
  await page.locator(".ngd-sessionrow", { hasText: "关于那封没寄出的信" }).locator(".ngd-session-main").click();
  await page.waitForFunction(() => document.querySelector(".ngd-lengthpill-current")?.innerText.includes("一档 · 100–1000 字"), null, { timeout: 20000 });
  check("切回原会话仍是一档（按会话持久化）", (await pillText()) === "一档 · 100–1000 字", await pillText());
  await assertManualButtonOnly("切回原会话也不自动生成，显示按钮");
  await clickGenerateAndWait();

  // ---- 新对话：开场白不自动生成，点按钮才生成；之后每轮也都需点按钮 ----
  const optBeforeNewSession = optionBodies.length;
  await page.locator(".ngd-textbtn.gold", { hasText: "新对话" }).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-msgrow").length === 1, null, { timeout: 30000 });
  await page.waitForSelector(".ngd-replyopts-startbtn", { timeout: 15000 });
  await page.waitForTimeout(1300);
  check("新会话只有开场白：不自动生成，显示「生成回复选项」按钮", optionBodies.length === optBeforeNewSession && (await page.locator(".ngd-replyopt").count()) === 0 && (await page.locator(".ngd-replyopts-startbtn").count()) === 1, "newOptionReqs=" + (optionBodies.length - optBeforeNewSession));
  check("新会话默认二档", (await pillText()) === "二档 · 1000–2000 字", await pillText());
  await page.screenshot({ path: "/tmp/ngplus-replyqa-04-greeting-start.png" });
  await clickGenerateAndWait();
  check("点按钮后为开场白生成 8 条选项", (await page.locator(".ngd-replyopt").count()) === 8 && (await page.locator(".ngd-replyopts-startbtn").count()) === 0);
  await page.locator(".ngd-replyopts-collapse").click();
  await page.waitForSelector(".ngd-replyopts-collapsedbar", { timeout: 5000 });
  check("开场白选项也可收起", (await page.locator(".ngd-replyopt").count()) === 0 && (await page.locator(".ngd-replyopts-collapsedbar").count()) === 1);
  await page.locator(".ngd-replyopts-collapsedbar").click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8, null, { timeout: 5000 });
  check("开场白选项再点可展开", (await page.locator(".ngd-replyopt").count()) === 8);

  // 点开场白选项开始第一轮 → 会长回复后也不自动，仍需按钮
  const optTextStart = await page.locator(".ngd-replyopt-text").first().innerText();
  const chatBeforeStart = chatBodies.length;
  await page.locator(".ngd-replyopt").first().click();
  await waitFor(() => chatBodies.length > chatBeforeStart, 8000, "chat request after greeting option");
  const bodyStart = chatBodies[chatBeforeStart];
  check("开场白点选项发送：带 replyLengthTier=2 且文本匹配", bodyStart?.replyLengthTier === 2 && bodyStart?.message === optTextStart, JSON.stringify({ tier: bodyStart?.replyLengthTier }));
  await page.waitForFunction(() => document.querySelectorAll(".ngd-msgrow").length === 3, null, { timeout: 45000 });
  await assertManualButtonOnly("开场白后聊了一轮：会长回复后同样不自动，回到按钮态");
  const countStart = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("新会话首轮二档回复字数在 1000–2000 之间", countStart >= 1000 && countStart <= 2000, "count=" + countStart);
  await clickGenerateAndWait();
  check("新会话后续轮次也需再点按钮生成选项", (await page.locator(".ngd-replyopt").count()) === 8);

  // ---- 任务模式隐藏 ----
  await page.locator(".ngd-modeswitch-item").filter({ hasText: "任务" }).click();
  await page.waitForTimeout(600);
  check("切到任务模式后隐藏字数胶囊", (await page.locator(".ngd-lengthpill").count()) === 0);
  check("切到任务模式后隐藏回复选项/按钮", (await page.locator(".ngd-replyopts").count()) === 0 && (await page.locator(".ngd-replyopts-startbtn").count()) === 0);

  check("console errors = 0", errs.length === 0, errs.slice(0, 4).join(" || "));
} catch (e) {
  console.log("E2E FATAL", e instanceof Error ? e.stack : String(e));
  results.push({ name: "fatal", ok: false });
  try { await page.screenshot({ path: "/tmp/ngplus-replyqa-fail.png" }); } catch {}
} finally {
  await app.close();
}
const failed = results.filter((r) => !r.ok);
console.log("\n===== SUMMARY =====");
console.log("checks:", results.length, "passed:", results.length - failed.length, "failed:", failed.length);
if (failed.length) console.log("FAILED:", failed.map((f) => f.name).join(" | "));
console.log("REPLYQA_RESULT", failed.length === 0 ? "ALL_PASS" : "CHECK_FAILED");
process.exit(failed.length ? 1 : 0);
