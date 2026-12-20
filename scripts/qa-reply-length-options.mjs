import { _electron as electron } from "playwright-core";
import fs from "node:fs";

/*
 * 回复选项 5 条 + R18 开关 + 神人/去鱼八股提示词 E2E（构建 2026122006）。
 *
 * 运行前准备隔离 QA 数据（只动 /tmp，不碰真实用户 DB / Support、不杀真实应用）：
 *   rm -rf /tmp/ngplus-replyqa-data /tmp/ngplus-replyqa-support
 *   mkdir -p /tmp/ngplus-replyqa-data
 *   cp build/electron/EmptyData/ngplus.db /tmp/ngplus-replyqa-data/ngplus.db
 *   python3 scripts/seed-demo.py /tmp/ngplus-replyqa-data
 *   printf "# QA isolated env file\n" > /tmp/ngplus-replyqa-env.local
 *   : > /tmp/ngd-mock-llm.log
 *   nohup node scripts/mock-openai-server.mjs >/tmp/ngd-mock-llm.out 2>&1 &
 *   NGPLUS_BUILD_TAG=2026122006 scripts/build-electron.sh   # 不要 --install
 *   node scripts/qa-reply-length-options.mjs | tee /tmp/qa-reply-length-options-2006.log
 *
 * 脚本会在同一份 QA 临时 DB 里把 LLM 指到本地 mock（/api/settings action=save），
 * 随后默认走 demo 数据的 rp.enabled=1（R18 开启）场景，末尾再切 R18 关闭、最后恢复开启。
 * 结束后保留 /tmp/ngplus-replyqa-data 与 /tmp/ngplus-replyqa-*.png 供文档使用。
 */
const appExe = process.env.NGPLUS_QA_APP || "/Users/wlhpange/Documents/taverntest/dist/二周目协会.app/Contents/MacOS/Electron";
const support = "/tmp/ngplus-replyqa-support";
const data = "/tmp/ngplus-replyqa-data";
const envFile = "/tmp/ngplus-replyqa-env.local";
fs.mkdirSync(support, { recursive: true });
const baseEnv = { ...process.env, NGPLUS_APP_SUPPORT: support, NGPLUS_DATA_DIR: data, NGPLUS_ENV_FILE: envFile, NGPLUS_INITIAL_PAGE: "home", NGPLUS_INITIAL_MODE: "chat" };
for (const k of ["http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NODE_USE_ENV_PROXY", "no_proxy", "NO_PROXY"]) delete baseEnv[k];

const R18_ON_STYLES = ["正常", "幽默", "反驳/嘲讽/训斥", "神人", "R18"];
const R18_OFF_STYLES = ["正常", "幽默", "反驳/嘲讽/训斥", "神人"];
const R18_ON_TONES = ["normal", "aqua", "gold", "violet", "danger"];
const LEGACY_STYLES = ["搞怪", "调情", "流氓", "主动", "温柔"];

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
function sameArray(a, b) {
  return Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);
}

function replyOptionLogs() {
  try {
    const lines = fs.readFileSync("/tmp/ngd-mock-llm.log", "utf8").trim().split("\n");
    const out = [];
    for (const line of lines) {
      try {
        const e = JSON.parse(line);
        if (e.event === "reply" && e.kind === "reply-options") out.push(e);
      } catch {}
    }
    return out;
  } catch { return []; }
}
function lastReplyOptionLog() {
  const logs = replyOptionLogs();
  return logs.length ? logs[logs.length - 1] : null;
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

async function readBatch() {
  return page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll(".ngd-replyopt"));
    return {
      count: cards.length,
      letters: cards.map((c) => (c.querySelector(".ngd-replyopt-letter")?.textContent ?? "").trim()),
      styles: cards.map((c) => (c.querySelector(".ngd-replyopt-style")?.textContent ?? "").trim()),
      tones: cards.map((c) => c.querySelector(".ngd-replyopt-style")?.getAttribute("data-tone") ?? ""),
      texts: cards.map((c) => (c.querySelector(".ngd-replyopt-text")?.textContent ?? "").trim()),
    };
  });
}

async function readGeometry() {
  return page.evaluate(() => {
    const grid = document.querySelector(".ngd-replyopts-grid");
    const cards = Array.from(document.querySelectorAll(".ngd-replyopt"));
    const composer = document.querySelector(".ngd-composer");
    if (!grid || cards.length === 0 || !composer) return null;
    const gr = grid.getBoundingClientRect();
    const cr = composer.getBoundingClientRect();
    const rects = cards.map((c) => c.getBoundingClientRect());
    const last = cards[cards.length - 1];
    const lr = rects[rects.length - 1];
    const lcs = getComputedStyle(last);
    const lineCounts = cards.map((c) => {
      const span = c.querySelector(".ngd-replyopt-text");
      if (!span) return 0;
      const range = document.createRange();
      range.selectNodeContents(span);
      const tops = new Set();
      for (const r of Array.from(range.getClientRects())) {
        if (r.width > 0 && r.height > 0) tops.add(Math.round(r.top));
      }
      return tops.size;
    });
    return {
      count: cards.length,
      scrollH: grid.scrollHeight, clientH: grid.clientHeight,
      gridTop: gr.top, gridBottom: gr.bottom, gridW: gr.width, gridLeft: gr.left, gridRight: gr.right,
      lastTop: lr.top, lastBottom: lr.bottom, lastH: lr.height, lastW: lr.width,
      firstW: rects[0].width, secondW: rects[1] ? rects[1].width : 0,
      maxBottom: Math.max(...rects.map((r) => r.bottom)),
      lastColStart: lcs.gridColumnStart, lastColEnd: lcs.gridColumnEnd,
      lastMatchesOddLast: last.matches(".ngd-replyopt:last-child:nth-child(odd)"),
      cardTops: rects.map((r) => Math.round(r.top)),
      cardHeights: rects.map((r) => Math.round(r.height)),
      lineCounts,
      composerBottom: cr.bottom, innerH: window.innerHeight,
    };
  });
}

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
async function clickGenerateAndWait(expected) {
  const before = optionBodies.length;
  const logsBefore = replyOptionLogs().length;
  const respP = page.waitForResponse((r) => r.url().includes("/api/chat/reply-options") && r.request().method() === "POST", { timeout: 30000 });
  await page.locator(".ngd-replyopts-startbtn").click();
  const resp = await respP;
  await waitFor(() => optionBodies.length > before, 15000, "generate options request");
  await page.waitForFunction((n) => document.querySelectorAll(".ngd-replyopt").length === n, expected, { timeout: 30000 });
  return { reqIndex: before, logsBefore, status: resp.status() };
}
async function clickRefreshAndWait(expected) {
  const before = optionBodies.length;
  const logsBefore = replyOptionLogs().length;
  const respP = page.waitForResponse((r) => r.url().includes("/api/chat/reply-options") && r.request().method() === "POST", { timeout: 30000 });
  await page.locator(".ngd-replyopts-refresh").click();
  const resp = await respP;
  await waitFor(() => optionBodies.length > before, 15000, "refresh options request");
  await page.waitForFunction((n) => document.querySelectorAll(".ngd-replyopt").length === n, expected, { timeout: 30000 });
  return { reqIndex: before, logsBefore, status: resp.status() };
}
async function reloadAndWait() {
  await page.reload();
  await page.waitForSelector(".ngd-home", { timeout: 60000 });
  await page.waitForSelector(".ngd-msgrow", { timeout: 30000 });
  await page.waitForSelector(".ngd-lengthpill", { timeout: 15000 });
  await page.waitForSelector(".ngd-replyopts-startbtn", { timeout: 15000 });
  await page.waitForTimeout(800);
}
async function pickOptionAndWait(index, label) {
  const text = (await page.locator(".ngd-replyopt-text").nth(index).innerText()).trim();
  const msgsBefore = await page.locator(".ngd-msgrow").count();
  const before = chatBodies.length;
  await page.locator(".ngd-replyopt").nth(index).click();
  await waitFor(() => chatBodies.length > before, 8000, "chat request after " + label);
  const body = chatBodies[before];
  await page.waitForFunction((n) => document.querySelectorAll(".ngd-msgrow").length === n, msgsBefore + 2, { timeout: 45000 });
  return { text, body, msgsBefore, msgsAfter: msgsBefore + 2, chatIndex: before };
}
async function assertManualButtonOnly(label) {
  await page.waitForSelector(".ngd-replyopts-startbtn", { timeout: 15000 });
  const before = optionBodies.length;
  await sleep(1200);
  check(label, optionBodies.length === before && (await page.locator(".ngd-replyopt").count()) === 0 && (await page.locator(".ngd-replyopts-startbtn").count()) === 1, "newOptionReqs=" + (optionBodies.length - before));
}

try {
  await page.waitForURL((url) => url.pathname.includes("/desktop"), { timeout: 60000 });
  await page.waitForSelector(".ngd-home", { timeout: 60000 });
  await page.waitForSelector(".ngd-msgrow", { timeout: 30000 });
  await page.waitForSelector(".ngd-lengthpill", { timeout: 15000 });
  await page.waitForSelector(".ngd-replyopts-startbtn", { timeout: 15000 });

  const vp0 = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio }));
  check("QA 窗口内容区可用（viewport ≥1380×860 @2x，记录实际尺寸）", vp0.w >= 1380 && vp0.h >= 860 && vp0.dpr === 2, JSON.stringify(vp0));

  // ---- QA 环境自检：demo 默认 R18 开启；只把 QA 临时 DB 的 LLM 指到本地 mock ----
  const settings0 = await page.evaluate(async () => (await fetch("/api/settings")).json());
  check("demo 数据默认 R18 开启（rp.enabled=true）", settings0?.rp?.enabled === true, "rp=" + JSON.stringify(settings0?.rp ?? null));
  const savedMock = await page.evaluate(async () => {
    const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save", provider: "local", baseUrl: "http://127.0.0.1:39321/v1", apiKey: "sk-mock", model: "mock-model", judgeModel: "" }) });
    const j = await r.json().catch(() => null);
    return { ok: r.ok, provider: j?.provider, baseUrl: j?.baseUrl, model: j?.model, rp: j?.rp };
  });
  check("QA 临时库已指向本地 mock LLM（local / 39321 / mock-model）", savedMock.ok === true && savedMock.provider === "local" && savedMock.baseUrl === "http://127.0.0.1:39321/v1" && savedMock.model === "mock-model" && savedMock.rp?.enabled === true, JSON.stringify(savedMock));

  await page.waitForTimeout(1300);
  const initialMsgCount = await page.locator(".ngd-msgrow").count();
  console.log("initial messages:", initialMsgCount);
  check("初始会话为 demo 数据（7 条消息）", initialMsgCount === 7, "n=" + initialMsgCount);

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

  // ---- 点按钮才生成：R18 开启 → 恰好 5 条 + 世界观/提示词/缓存日志 ----
  const first = await clickGenerateAndWait(5);
  check("点「生成回复选项」按钮后才生成 5 条选项", (await page.locator(".ngd-replyopt").count()) === 5 && (await page.locator(".ngd-replyopts-startbtn").count()) === 0);
  check("按钮生成请求 force=false", optionBodies[first.reqIndex]?.force === false, JSON.stringify(optionBodies[first.reqIndex]));
  const onBatch1 = await readBatch();
  check("R18 开启：字母 A–E 顺序正确", onBatch1.letters.join("") === "ABCDE", onBatch1.letters.join(""));
  check("R18 开启：style 严格依次为 [正常,幽默,反驳/嘲讽/训斥,神人,R18]", sameArray(onBatch1.styles, R18_ON_STYLES), onBatch1.styles.join(" | "));
  check("R18 开启：5 条均为 45–70 字长选项且各不相同", onBatch1.texts.length === 5 && new Set(onBatch1.texts).size === 5 && onBatch1.texts.every((t) => t.length >= 45 && t.length <= 70), "lens=" + onBatch1.texts.map((t) => t.length).join(","));
  check("R18 开启：无旧 8 条残留（无搞怪/调情/流氓/主动/温柔，无 F–H）", onBatch1.count === 5 && !onBatch1.styles.some((s) => LEGACY_STYLES.includes(s)) && onBatch1.letters.join("") === "ABCDE", onBatch1.styles.join(" | "));
  check("标签配色依次 normal/aqua/gold/violet/danger（R18=danger，神人=violet，反驳=gold，幽默=aqua，正常=normal）", sameArray(onBatch1.tones, R18_ON_TONES), onBatch1.tones.join(","));
  const dangerCount = await page.locator('.ngd-replyopt-style[data-tone="danger"]').count();
  const lastTone = await page.locator(".ngd-replyopt").last().locator(".ngd-replyopt-style").getAttribute("data-tone");
  check("R18 卡片是最后一条且 .ngd-replyopt-style[data-tone=danger]", dangerCount === 1 && lastTone === "danger" && onBatch1.styles[4] === "R18", "danger=" + dangerCount + " lastTone=" + lastTone);
  const log1 = lastReplyOptionLog();
  check("mock 日志：R18 开启 r18Options=true / optionCount=5", log1?.r18Options === true && log1?.optionCount === 5, JSON.stringify({ r18Options: log1?.r18Options, optionCount: log1?.optionCount }));
  check("mock 日志：R18 规则 + 俚语提示词 + 去鱼八股 + 弱智吧神人素材均命中", log1?.r18RuleOn === true && log1?.r18SlangPrompt === true && log1?.fishbaguPrompt === true && log1?.shenrenPrompt === true, JSON.stringify({ r18RuleOn: log1?.r18RuleOn, r18SlangPrompt: log1?.r18SlangPrompt, fishbaguPrompt: log1?.fishbaguPrompt, shenrenPrompt: log1?.shenrenPrompt }));
  check("mock 日志：世界书注入 worldHit + 新 worldRule 短语 + contextFirst", log1?.worldHit === true && log1?.worldRule === true && log1?.contextFirst === true, JSON.stringify({ worldHit: log1?.worldHit, worldRule: log1?.worldRule, contextFirst: log1?.contextFirst }));
  check("mock 日志：首次生成 optionRequest=initial / optionAttempt=1，调用数 +1", log1?.optionRequest === "initial" && log1?.optionAttempt === 1 && replyOptionLogs().length === first.logsBefore + 1, "request=" + log1?.optionRequest + " attempt=" + log1?.optionAttempt + " logs=" + first.logsBefore + "->" + replyOptionLogs().length);
  await page.evaluate(() => { const rail = document.querySelector(".ngd-homerail"); if (rail) rail.scrollTop = 0; });
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.mouse.move(500, 300);
  await page.waitForTimeout(150);
  await page.screenshot({ path: "/tmp/ngplus-replyqa-01b-options.png" });

  // ---- 展开态 5 条完整显示 + R18 跨两列 + 输入框仍在窗口内 ----
  const geom1 = await readGeometry();
  check("展开态 5 条全部在滚动区内完整显示（无内部裁切）", Boolean(geom1) && geom1.count === 5 && geom1.scrollH <= geom1.clientH + 1 && geom1.lastBottom <= geom1.gridBottom + 1 && geom1.maxBottom <= geom1.gridBottom + 1, geom1 ? "scrollH=" + geom1.scrollH + " clientH=" + geom1.clientH + " lastH=" + Math.round(geom1.lastH) + " gridBottom=" + Math.round(geom1.gridBottom) + " maxBottom=" + Math.round(geom1.maxBottom) : "no-geom");
  check("选项展开时输入框仍在窗口内", Boolean(geom1) && geom1.composerBottom <= geom1.innerH + 1, geom1 ? "composerBottom=" + Math.round(geom1.composerBottom) + " innerH=" + geom1.innerH : "no-geom");
  check("R18 卡片跨两列（grid-column: 1 / -1，宽≈网格宽）", Boolean(geom1) && geom1.lastColStart === "1" && (geom1.lastColEnd === "-1" || geom1.lastColEnd === "span 2") && geom1.lastW >= geom1.gridW - 16 && geom1.lastW > geom1.firstW * 1.7, geom1 ? "col=" + geom1.lastColStart + " / " + geom1.lastColEnd + " oddLast=" + geom1.lastMatchesOddLast + " lastW=" + Math.round(geom1.lastW) + " gridW=" + Math.round(geom1.gridW) + " firstW=" + Math.round(geom1.firstW) : "no-geom");
  check("5 条长选项每条 2–3 行（长文案完整显示）", Boolean(geom1) && geom1.lineCounts.length === 5 && geom1.lineCounts.every((n) => n >= 2 && n <= 3), geom1 ? "lineCounts=" + JSON.stringify(geom1.lineCounts) + " heights=" + JSON.stringify(geom1.cardHeights) + " tops=" + JSON.stringify(geom1.cardTops) : "no-geom");

  // ---- 可收起 / 再展开 ----
  const expandedHeight = (await page.locator(".ngd-replyopts").boundingBox()).height;
  await page.locator(".ngd-replyopts-collapse").click();
  await page.waitForSelector(".ngd-replyopts-collapsedbar", { timeout: 5000 });
  await page.waitForTimeout(120);
  const collapsedHeight = (await page.locator(".ngd-replyopts").boundingBox()).height;
  const collapsedBarText = norm(await page.locator(".ngd-replyopts-collapsedbar").innerText());
  check("点「收起」后隐藏选项卡片，只留窄条", (await page.locator(".ngd-replyopt").count()) === 0 && collapsedHeight < expandedHeight - 50, "expanded=" + Math.round(expandedHeight) + " collapsed=" + Math.round(collapsedHeight));
  check("收起条显示 5 条备选 + 展开（不是 8 条）", collapsedBarText.includes("5 条备选") && !collapsedBarText.includes("8 条") && collapsedBarText.includes("展开") && collapsedBarText.includes("已收起"), collapsedBarText);
  await page.screenshot({ path: "/tmp/ngplus-replyqa-01c-collapsed.png" });
  await page.locator(".ngd-replyopts-collapsedbar").click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 5, null, { timeout: 5000 });
  check("再按「展开」恢复 5 条选项", (await page.locator(".ngd-replyopt").count()) === 5 && (await page.locator(".ngd-replyopts-collapse").count()) === 1);

  // ---- 换一批（仍手动） ----
  const refresh = await clickRefreshAndWait(5);
  check("『换一批』发出 force:true 的生成请求", optionBodies[refresh.reqIndex]?.force === true, JSON.stringify(optionBodies[refresh.reqIndex]));
  const onBatch2 = await readBatch();
  check("换一批后仍有 5 条选项且 style 顺序不变", onBatch2.count === 5 && sameArray(onBatch2.styles, R18_ON_STYLES), onBatch2.styles.join(" | "));
  const log2 = lastReplyOptionLog();
  check("mock 日志：换一批 optionRequest=refresh / optionForce=true，R18 仍 5 条且调用数 +1", log2?.optionRequest === "refresh" && log2?.optionForce === true && log2?.r18Options === true && log2?.optionCount === 5 && replyOptionLogs().length === refresh.logsBefore + 1, "request=" + log2?.optionRequest + " force=" + log2?.optionForce + " logs=" + refresh.logsBefore + "->" + replyOptionLogs().length);

  // ---- 三档 + 点 E（R18）选项发送 ----
  await chooseTier(2);
  await waitFor(() => sessionBodies.some((b) => b.action === "setLengthTier" && b.replyLengthTier === 3), 8000, "setLengthTier 3 request");
  check("选三档后胶囊显示 三档 · 2000–5000 字", (await pillText()) === "三档 · 2000–5000 字", await pillText());
  const r3 = await pickOptionAndWait(4, "E (R18)");
  check("点 E（R18）选项发送 /api/chat：mode=chat 且带 replyLengthTier=3", r3.body?.mode === "chat" && r3.body?.replyLengthTier === 3, JSON.stringify({ tier: r3.body?.replyLengthTier, mode: r3.body?.mode }));
  check("点 E（R18）发送的内容 = 该 R18 选项文本", r3.body?.message === r3.text, "len=" + r3.text.length);
  let expectedMsgCount = r3.msgsAfter;
  await assertManualButtonOnly("会长回复后不自动生成：仍显示按钮、无选项、无新请求");
  const count3 = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("三档回复字数在 2000–5000 之间", count3 >= 2000 && count3 <= 5000, "count=" + count3);
  check("三档发送只请求了一次 /api/chat（未触发超界重试）", chatBodies.length === r3.chatIndex + 1, "n=" + (chatBodies.length - r3.chatIndex));
  const gen3 = await clickGenerateAndWait(5);
  check("新一轮需再点按钮才生成 5 条选项", (await page.locator(".ngd-replyopt").count()) === 5);
  check("新消息首次生成：mock 调用数 +1（新消息新缓存键）", replyOptionLogs().length === gen3.logsBefore + 1, "logs=" + gen3.logsBefore + "->" + replyOptionLogs().length);

  // ---- 一档 + 点选项 B ----
  await chooseTier(0);
  await waitFor(() => sessionBodies.some((b) => b.action === "setLengthTier" && b.replyLengthTier === 1), 8000, "setLengthTier 1 request");
  check("选一档后胶囊显示 一档 · 100–1000 字", (await pillText()) === "一档 · 100–1000 字", await pillText());
  const r1 = await pickOptionAndWait(1, "B");
  check("一档下点选项：/api/chat 带 replyLengthTier=1", r1.body?.replyLengthTier === 1, "tier=" + r1.body?.replyLengthTier);
  check("一档点选项文本匹配", r1.body?.message === r1.text);
  expectedMsgCount = r1.msgsAfter;
  await assertManualButtonOnly("一档回复后同样不自动生成，回到按钮态");
  const count1 = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("一档回复字数在 100–1000 之间", count1 >= 100 && count1 <= 1000, "count=" + count1);
  check("一档发送只请求一次 /api/chat", chatBodies.length === r1.chatIndex + 1, "n=" + (chatBodies.length - r1.chatIndex));
  await clickGenerateAndWait(5);
  check("一档回复后的新一轮也需点按钮才生成 5 条选项", (await page.locator(".ngd-replyopt").count()) === 5);

  // ---- 二档 + 手动输入发送 ----
  await chooseTier(1);
  await waitFor(() => sessionBodies.some((b) => b.action === "setLengthTier" && b.replyLengthTier === 2), 8000, "setLengthTier 2 request");
  const manual = "（把茶喝完）今晚就聊到这里吧。";
  const msgsBefore2 = await page.locator(".ngd-msgrow").count();
  const chatBefore2 = chatBodies.length;
  await page.locator(".ngd-composer-input").fill(manual);
  await page.locator(".ngd-composer-input").press("Enter");
  await waitFor(() => chatBodies.length > chatBefore2, 8000, "manual chat request");
  const body2 = chatBodies[chatBefore2];
  check("手动输入发送：请求带 replyLengthTier=2", body2?.replyLengthTier === 2 && body2?.message === manual, JSON.stringify({ tier: body2?.replyLengthTier, msg: body2?.message }));
  await page.waitForFunction((n) => document.querySelectorAll(".ngd-msgrow").length === n, msgsBefore2 + 2, { timeout: 45000 });
  expectedMsgCount = msgsBefore2 + 2;
  await assertManualButtonOnly("手动发送后会长回复也不自动生成，回到按钮态");
  const count2 = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("二档回复字数在 1000–2000 之间", count2 >= 1000 && count2 <= 2000, "count=" + count2);

  // ---- 改一档并刷新：会话档位持久化；刷新后也不自动 ----
  const tier1SaveBefore = sessionBodies.filter((b) => b.action === "setLengthTier" && b.replyLengthTier === 1).length;
  await chooseTier(0);
  await waitFor(() => sessionBodies.filter((b) => b.action === "setLengthTier" && b.replyLengthTier === 1).length > tier1SaveBefore, 8000, "setLengthTier 1 before reload");
  await sleep(300);
  await reloadAndWait();
  check("刷新后小胶囊显示一档", (await pillText()) === "一档 · 100–1000 字", await pillText());
  await openLengthPop();
  check("刷新后浮层滑动条值仍为 1", (await page.locator(".ngd-lengthpop-range").inputValue()) === "1");
  await closeLengthPopByEsc();
  await assertManualButtonOnly("刷新后仍不自动生成，显示按钮");
  check("刷新后消息数符合（13 条）", (await page.locator(".ngd-msgrow").count()) === initialMsgCount + 6 && (await page.locator(".ngd-msgrow").count()) === expectedMsgCount, "n=" + (await page.locator(".ngd-msgrow").count()));
  const gen5 = await clickGenerateAndWait(5);
  check("刷新后点按钮生成 5 条选项（R18 开启）", (await page.locator(".ngd-replyopt").count()) === 5);
  check("刷新后首次生成：mock 调用数 +1", replyOptionLogs().length === gen5.logsBefore + 1, "logs=" + gen5.logsBefore + "->" + replyOptionLogs().length);

  // ---- 切换会话：每段对话各自记住档位，且同样手动生成 ----
  await page.locator(".ngd-sessionrow", { hasText: "雨夜的茶会" }).locator(".ngd-session-main").click();
  await page.waitForFunction(() => document.querySelector(".ngd-lengthpill-current")?.innerText.includes("二档 · 1000–2000 字"), null, { timeout: 20000 });
  check("切到另一段会话显示它自己的二档（不是原会话的一档）", (await pillText()) === "二档 · 1000–2000 字", await pillText());
  await page.waitForFunction(() => document.querySelectorAll(".ngd-msgrow").length === 3, null, { timeout: 20000 });
  await assertManualButtonOnly("切到另一段有用户发言的会话也不自动生成");
  await clickGenerateAndWait(5);
  check("切会话后也要点按钮才生成 5 条选项", (await page.locator(".ngd-replyopt").count()) === 5);
  await page.locator(".ngd-sessionrow", { hasText: "关于那封没寄出的信" }).locator(".ngd-session-main").click();
  await page.waitForFunction(() => document.querySelector(".ngd-lengthpill-current")?.innerText.includes("一档 · 100–1000 字"), null, { timeout: 20000 });
  check("切回原会话仍是一档（按会话持久化）", (await pillText()) === "一档 · 100–1000 字", await pillText());
  await assertManualButtonOnly("切回原会话也不自动生成，显示按钮");
  await clickGenerateAndWait(5);
  check("切回原会话点按钮再取 5 条选项（不自动）", (await page.locator(".ngd-replyopt").count()) === 5);

  // ---- 新对话：开场白不自动生成，点按钮才生成；之后每轮也都需点按钮 ----
  const optBeforeNewSession = optionBodies.length;
  await page.locator(".ngd-textbtn.gold", { hasText: "新对话" }).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-msgrow").length === 1, null, { timeout: 30000 });
  await page.waitForSelector(".ngd-replyopts-startbtn", { timeout: 15000 });
  await page.waitForTimeout(1300);
  check("新会话只有开场白：不自动生成，显示「生成回复选项」按钮", optionBodies.length === optBeforeNewSession && (await page.locator(".ngd-replyopt").count()) === 0 && (await page.locator(".ngd-replyopts-startbtn").count()) === 1, "newOptionReqs=" + (optionBodies.length - optBeforeNewSession));
  check("新会话默认二档", (await pillText()) === "二档 · 1000–2000 字", await pillText());
  await page.screenshot({ path: "/tmp/ngplus-replyqa-04-greeting-start.png" });
  await clickGenerateAndWait(5);
  check("点按钮后为开场白生成 5 条选项", (await page.locator(".ngd-replyopt").count()) === 5 && (await page.locator(".ngd-replyopts-startbtn").count()) === 0);
  await page.locator(".ngd-replyopts-collapse").click();
  await page.waitForSelector(".ngd-replyopts-collapsedbar", { timeout: 5000 });
  check("开场白选项也可收起", (await page.locator(".ngd-replyopt").count()) === 0 && (await page.locator(".ngd-replyopts-collapsedbar").count()) === 1);
  await page.locator(".ngd-replyopts-collapsedbar").click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 5, null, { timeout: 5000 });
  check("开场白选项再点可展开", (await page.locator(".ngd-replyopt").count()) === 5);
  const rStart = await pickOptionAndWait(0, "greeting option A");
  check("开场白点选项发送：带 replyLengthTier=2 且文本匹配", rStart.body?.replyLengthTier === 2 && rStart.body?.message === rStart.text, JSON.stringify({ tier: rStart.body?.replyLengthTier }));
  await assertManualButtonOnly("开场白后聊了一轮：会长回复后同样不自动，回到按钮态");
  const countStart = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("新会话首轮二档回复字数在 1000–2000 之间", countStart >= 1000 && countStart <= 2000, "count=" + countStart);
  await clickGenerateAndWait(5);
  check("新会话后续轮次也需再点按钮生成选项", (await page.locator(".ngd-replyopt").count()) === 5);

  // ---- R18 关闭：同一会话、同一最新消息（此前已缓存 R18 开启的 5 条） ----
  check("R18 关闭前：同一最新消息已有开启批次的 5 条选项", (await page.locator(".ngd-replyopt").count()) === 5);
  const offReqBefore = optionBodies.length;
  const offLogBefore = replyOptionLogs().length;
  const rpOff = await page.evaluate(async () => {
    const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "saveRp", rpEnabled: false }) });
    const j = await r.json().catch(() => null);
    return { ok: r.ok, rp: j ? j.rp : null };
  });
  check("同源 fetch POST /api/settings saveRp(false) 生效（仅 QA 临时库）", rpOff.ok === true && rpOff.rp?.enabled === false, JSON.stringify(rpOff));
  await reloadAndWait();
  check("R18 关闭 reload 后仍回到同一会话（3 条消息）", (await page.locator(".ngd-msgrow").count()) === 3, "n=" + (await page.locator(".ngd-msgrow").count()));
  await assertManualButtonOnly("R18 关闭 reload 后只显示按钮：无自动请求、旧 5 条已清空");
  const off1 = await clickGenerateAndWait(4);
  check("R18 关闭点按钮：同一消息重新请求并返回 4 条（mock reply-options 调用数 +1）", optionBodies.length === offReqBefore + 1 && replyOptionLogs().length === offLogBefore + 1, "optionReqs=" + offReqBefore + "->" + optionBodies.length + " mockLogs=" + offLogBefore + "->" + replyOptionLogs().length);
  check("R18 关闭生成请求 force=false", optionBodies[off1.reqIndex]?.force === false, JSON.stringify(optionBodies[off1.reqIndex]));
  const offBatch = await readBatch();
  check("R18 关闭：恰好 4 张、字母 A–D", offBatch.count === 4 && offBatch.letters.join("") === "ABCD", "count=" + offBatch.count + " letters=" + offBatch.letters.join(""));
  check("R18 关闭：style 严格依次为 [正常,幽默,反驳/嘲讽/训斥,神人]", sameArray(offBatch.styles, R18_OFF_STYLES), offBatch.styles.join(" | "));
  const dangerAfterOff = await page.locator('.ngd-replyopt-style[data-tone="danger"]').count();
  const panelTextOff = norm(await page.locator(".ngd-replyopts").innerText());
  check("R18 关闭：无 R18 卡片/标签/文本，也无开启批次残留", dangerAfterOff === 0 && !offBatch.styles.includes("R18") && !panelTextOff.includes("R18") && !offBatch.texts.includes(onBatch1.texts[4]) && offBatch.texts.every((t) => !onBatch1.texts.includes(t)), "danger=" + dangerAfterOff + " panelHasR18=" + panelTextOff.includes("R18"));
  check("R18 关闭：4 条文案非空、各不相同、45–70 字（来自关闭版 mock）", offBatch.texts.length === 4 && new Set(offBatch.texts).size === 4 && offBatch.texts.every((t) => t.length >= 45 && t.length <= 70), "lens=" + offBatch.texts.map((t) => t.length).join(","));
  const logOff = lastReplyOptionLog();
  check("mock 日志：R18 关闭 r18Options=false / optionCount=4", logOff?.r18Options === false && logOff?.optionCount === 4, JSON.stringify({ r18Options: logOff?.r18Options, optionCount: logOff?.optionCount }));
  check("mock 日志：R18 关闭 r18RuleOn=false / r18SlangPrompt=false（无开启专属示例）", logOff?.r18RuleOn === false && logOff?.r18SlangPrompt === false, JSON.stringify({ r18RuleOn: logOff?.r18RuleOn, r18SlangPrompt: logOff?.r18SlangPrompt }));
  check("mock 日志：R18 关闭仍命中 去鱼八股 + 弱智吧神人素材 + 世界书新短语 + 最近对话", logOff?.fishbaguPrompt === true && logOff?.shenrenPrompt === true && logOff?.worldHit === true && logOff?.worldRule === true && logOff?.contextFirst === true, JSON.stringify({ fishbaguPrompt: logOff?.fishbaguPrompt, shenrenPrompt: logOff?.shenrenPrompt, worldHit: logOff?.worldHit, worldRule: logOff?.worldRule, contextFirst: logOff?.contextFirst }));
  check("mock 日志：R18 关闭首次生成 optionRequest=initial / optionAttempt=1", logOff?.optionRequest === "initial" && logOff?.optionAttempt === 1, "request=" + logOff?.optionRequest + " attempt=" + logOff?.optionAttempt);
  const geomOff = await readGeometry();
  check("R18 关闭 4 条展开态完整显示、输入框仍在窗口内", Boolean(geomOff) && geomOff.count === 4 && geomOff.scrollH <= geomOff.clientH + 1 && geomOff.maxBottom <= geomOff.gridBottom + 1 && geomOff.composerBottom <= geomOff.innerH + 1, geomOff ? "scrollH=" + geomOff.scrollH + " clientH=" + geomOff.clientH + " gridBottom=" + Math.round(geomOff.gridBottom) + " maxBottom=" + Math.round(geomOff.maxBottom) + " composerBottom=" + Math.round(geomOff.composerBottom) + " innerH=" + geomOff.innerH : "no-geom");
  check("R18 关闭 4 条保持双列（第 4 条不跨两列）", Boolean(geomOff) && geomOff.lastW < geomOff.gridW * 0.7 && !geomOff.lastMatchesOddLast, geomOff ? "lastW=" + Math.round(geomOff.lastW) + " gridW=" + Math.round(geomOff.gridW) + " oddLast=" + geomOff.lastMatchesOddLast : "no-geom");
  const offRefresh = await clickRefreshAndWait(4);
  const offBatch2 = await readBatch();
  check("R18 关闭『换一批』：force=true 且仍 4 条、无 R18", optionBodies[offRefresh.reqIndex]?.force === true && offBatch2.count === 4 && sameArray(offBatch2.styles, R18_OFF_STYLES) && (await page.locator('.ngd-replyopt-style[data-tone="danger"]').count()) === 0, JSON.stringify(optionBodies[offRefresh.reqIndex]));
  const logOffRefresh = lastReplyOptionLog();
  check("mock 日志：R18 关闭换一批 optionRequest=refresh，仍 r18Options=false / optionCount=4 / r18RuleOn=false", logOffRefresh?.optionRequest === "refresh" && logOffRefresh?.r18Options === false && logOffRefresh?.optionCount === 4 && logOffRefresh?.r18RuleOn === false && replyOptionLogs().length === offRefresh.logsBefore + 1, "request=" + logOffRefresh?.optionRequest + " count=" + logOffRefresh?.optionCount + " logs=" + offRefresh.logsBefore + "->" + replyOptionLogs().length);

  // ---- 恢复 R18 开启：另一指纹再次切回 5 条；最后任务模式隐藏 ----
  const rpOn = await page.evaluate(async () => {
    const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "saveRp", rpEnabled: true }) });
    const j = await r.json().catch(() => null);
    return { ok: r.ok, rp: j ? j.rp : null };
  });
  check("同源 fetch POST /api/settings saveRp(true) 恢复 R18 开启", rpOn.ok === true && rpOn.rp?.enabled === true, JSON.stringify(rpOn));
  await reloadAndWait();
  await assertManualButtonOnly("恢复 R18 开启 reload 后仍只显示按钮，不自动生成");
  await clickGenerateAndWait(5);
  const onAgain = await readBatch();
  check("恢复 R18 开启后同一消息重新得到 5 条：A–E + R18 danger 最后一条", onAgain.count === 5 && onAgain.letters.join("") === "ABCDE" && sameArray(onAgain.styles, R18_ON_STYLES) && sameArray(onAgain.tones, R18_ON_TONES), onAgain.styles.join(" | ") + " / " + onAgain.tones.join(","));

  // ---- 任务模式隐藏 ----
  await page.locator(".ngd-modeswitch-item").filter({ hasText: "任务" }).click();
  await page.waitForTimeout(600);
  check("切到任务模式后隐藏字数胶囊", (await page.locator(".ngd-lengthpill").count()) === 0);
  check("切到任务模式后隐藏回复选项/按钮", (await page.locator(".ngd-replyopts").count()) === 0 && (await page.locator(".ngd-replyopts-startbtn").count()) === 0);

  // ---- 干净 R18 关闭截图（完整回归之后）：切到 demo「雨夜的茶会」，3 条短对话、无字数回归长填充句 ----
  const cleanOffReqBefore = optionBodies.length;
  const cleanOffLogBefore = replyOptionLogs().length;
  const cleanRpOff = await page.evaluate(async () => {
    const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "saveRp", rpEnabled: false }) });
    const j = await r.json().catch(() => null);
    return { ok: r.ok, rp: j ? j.rp : null };
  });
  check("干净截图阶段：同源 POST /api/settings saveRp(false) 生效", cleanRpOff.ok === true && cleanRpOff.rp?.enabled === false, JSON.stringify(cleanRpOff));
  await page.locator(".ngd-modeswitch-item").filter({ hasText: "酒馆" }).click();
  await page.waitForSelector(".ngd-sessionrow", { timeout: 15000 });
  await page.locator(".ngd-sessionrow", { hasText: "雨夜的茶会" }).locator(".ngd-session-main").click();
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll(".ngd-msgrow"));
    return rows.length === 3 && rows[0].innerText.includes("门铃响了一声");
  }, null, { timeout: 20000 });
  const cleanMsgs = (await page.locator(".ngd-msgrow").allInnerTexts()).map(norm);
  check("干净截图会话「雨夜的茶会」只有 3 条短对话（无字数回归长填充句）", cleanMsgs.length === 3 && !cleanMsgs.join(" ").includes("她把杯盏轻轻搁在桌沿"), "msgs=" + cleanMsgs.length + " lens=" + cleanMsgs.map((t) => nonWs(t)).join(","));
  await page.waitForSelector(".ngd-lengthpill", { timeout: 15000 });
  await page.waitForSelector(".ngd-replyopts-startbtn", { timeout: 15000 });
  await assertManualButtonOnly("切到干净会话（R18 关闭）后仍只显示按钮，不自动请求");
  const cleanOff = await clickGenerateAndWait(4);
  check("干净截图会话点按钮：R18 关闭返回 4 条（mock 调用数 +1）", optionBodies.length === cleanOffReqBefore + 1 && replyOptionLogs().length === cleanOffLogBefore + 1, "optionReqs=" + cleanOffReqBefore + "->" + optionBodies.length + " mockLogs=" + cleanOffLogBefore + "->" + replyOptionLogs().length);
  const cleanBatch = await readBatch();
  const cleanPanelText = norm(await page.locator(".ngd-replyopts").innerText());
  check("干净截图会话：恰好 4 张 A–D、styles 正常/幽默/反驳/嘲讽/训斥/神人、无 R18 卡片", cleanBatch.count === 4 && cleanBatch.letters.join("") === "ABCD" && sameArray(cleanBatch.styles, R18_OFF_STYLES) && (await page.locator('.ngd-replyopt-style[data-tone="danger"]').count()) === 0 && !cleanPanelText.includes("R18"), cleanBatch.styles.join(" | "));
  const cleanLog = lastReplyOptionLog();
  check("干净截图 mock 日志：r18Options=false / optionCount=4 / r18RuleOn=false / r18SlangPrompt=false，去鱼八股+神人+世界书+contextFirst 命中", cleanLog?.r18Options === false && cleanLog?.optionCount === 4 && cleanLog?.r18RuleOn === false && cleanLog?.r18SlangPrompt === false && cleanLog?.fishbaguPrompt === true && cleanLog?.shenrenPrompt === true && cleanLog?.worldHit === true && cleanLog?.worldRule === true && cleanLog?.contextFirst === true, JSON.stringify({ r18Options: cleanLog?.r18Options, optionCount: cleanLog?.optionCount, r18RuleOn: cleanLog?.r18RuleOn, r18SlangPrompt: cleanLog?.r18SlangPrompt, fishbaguPrompt: cleanLog?.fishbaguPrompt, shenrenPrompt: cleanLog?.shenrenPrompt, worldHit: cleanLog?.worldHit, worldRule: cleanLog?.worldRule, contextFirst: cleanLog?.contextFirst }));
  await page.evaluate(() => { const rail = document.querySelector(".ngd-homerail"); if (rail) rail.scrollTop = 0; });
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.mouse.move(500, 300);
  await page.waitForTimeout(180);
  await page.screenshot({ path: "/tmp/ngplus-replyqa-05-r18-off.png" });
  const shot05 = fs.readFileSync("/tmp/ngplus-replyqa-05-r18-off.png");
  const shot05W = shot05.readUInt32BE(16);
  const shot05H = shot05.readUInt32BE(20);
  check("R18 关闭干净截图 05 为有效 PNG（≥2760×1700 @2x）", shot05.readUInt32BE(0) === 0x89504e47 && shot05W >= 2760 && shot05H >= 1700, shot05W + "×" + shot05H);
  const cleanRpOn = await page.evaluate(async () => {
    const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "saveRp", rpEnabled: true }) });
    const j = await r.json().catch(() => null);
    return { ok: r.ok, rp: j ? j.rp : null };
  });
  check("干净截图后 saveRp(true) 恢复 QA 临时库 R18 开启", cleanRpOn.ok === true && cleanRpOn.rp?.enabled === true, JSON.stringify(cleanRpOn));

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
