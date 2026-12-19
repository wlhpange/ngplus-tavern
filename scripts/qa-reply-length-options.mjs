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

try {
  await page.waitForURL(/\/desktop/, { timeout: 60000 });
  await page.waitForSelector(".ngd-home", { timeout: 60000 });
  await page.waitForSelector(".ngd-msgrow", { timeout: 30000 });
  await page.waitForSelector(".ngd-lengthctl", { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8, null, { timeout: 60000 });
  await page.waitForTimeout(500);
  const initialMsgCount = await page.locator(".ngd-msgrow").count();
  console.log("initial messages:", initialMsgCount);

  // ---- 初始 UI ----
  const slider = page.locator(".ngd-lengthctl-range");
  check("输入框下方有回复字数滑动条", (await slider.count()) === 1);
  check("滑动条默认档位为二档", (await slider.inputValue()) === "2", "value=" + (await slider.inputValue()));
  check("当前档位文案为 二档 · 1000–2000 字", (await page.locator(".ngd-lengthctl-current").innerText()).trim() === "二档 · 1000–2000 字");
  const marks = (await page.locator(".ngd-lengthctl-mark").allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim());
  check("三档刻度齐全（100–1000 / 1000–2000 / 2000–5000）", marks.length === 3 && marks[0].includes("100–1000") && marks[1].includes("1000–2000") && marks[2].includes("2000–5000"), marks.join(" | "));

  const initialOptCount = await page.locator(".ngd-replyopt").count();
  check("进入酒馆自动生成 8 条回复选项", initialOptCount === 8, "count=" + initialOptCount);
  const letters = await page.locator(".ngd-replyopt-letter").allInnerTexts();
  check("选项字母 A–H 顺序正确", letters.join("") === "ABCDEFGH", letters.join(""));
  const styles = (await page.locator(".ngd-replyopt-style").allInnerTexts()).map((s) => s.trim());
  check("前 6 条风格为 正常/搞怪/幽默/神人/调情/流氓", styles.slice(0, 6).join("/") === "正常/搞怪/幽默/神人/调情/流氓", styles.join("/"));
  check("追加两条自由风格选项（主动/温柔）", styles.length === 8 && styles[6] === "主动" && styles[7] === "温柔");
  const optTexts0 = await page.locator(".ngd-replyopt-text").allInnerTexts();
  check("选项文本非空且各不相同", optTexts0.length === 8 && new Set(optTexts0).size === 8 && optTexts0.every((t) => t.length > 5));
  await page.screenshot({ path: "/tmp/ngplus-replyqa-01-initial.png" });

  // ---- 换一批 ----
  const optReqBefore = optionBodies.length;
  await page.locator(".ngd-replyopts-refresh").click();
  await waitFor(() => optionBodies.length > optReqBefore, 15000, "refresh options request");
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8, null, { timeout: 30000 });
  check("『换一批』发出 force:true 的生成请求", optionBodies[optReqBefore]?.force === true, JSON.stringify(optionBodies[optReqBefore]));
  check("换一批后仍有 8 条选项", (await page.locator(".ngd-replyopt").count()) === 8);

  // ---- 三档 + 点选项 ----
  await page.locator(".ngd-lengthctl-mark").nth(2).click();
  await page.waitForFunction(() => document.querySelector(".ngd-lengthctl-range")?.value === "3");
  await waitFor(() => sessionBodies.some((b) => b.action === "setLengthTier" && b.replyLengthTier === 3), 8000, "setLengthTier 3 request");
  check("滑到三档后 UI 显示 三档 · 2000–5000 字", (await page.locator(".ngd-lengthctl-current").innerText()).trim() === "三档 · 2000–5000 字");
  const optText3 = await page.locator(".ngd-replyopt-text").first().innerText();
  const chatBefore3 = chatBodies.length;
  await page.locator(".ngd-replyopt").first().click();
  await waitFor(() => chatBodies.length > chatBefore3, 8000, "chat request after option 3");
  const body3 = chatBodies[chatBefore3];
  check("点选项发送 /api/chat：mode=chat 且带 replyLengthTier=3", body3?.mode === "chat" && body3?.replyLengthTier === 3, JSON.stringify({ tier: body3?.replyLengthTier, mode: body3?.mode }));
  check("点选项发送的内容 = 该选项文本", body3?.message === optText3);
  await page.waitForFunction((n) => document.querySelectorAll(".ngd-msgrow").length === n, initialMsgCount + 2, { timeout: 45000 });
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8 && !document.querySelector(".ngd-replyopts-state"), null, { timeout: 45000 });
  const count3 = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("三档回复字数在 2000–5000 之间", count3 >= 2000 && count3 <= 5000, "count=" + count3);
  check("三档发送只请求了一次 /api/chat（未触发超界重试）", chatBodies.length === chatBefore3 + 1, "n=" + (chatBodies.length - chatBefore3));
  await page.screenshot({ path: "/tmp/ngplus-replyqa-02-tier3-reply.png" });

  // ---- 一档 + 点选项 ----
  await page.locator(".ngd-lengthctl-mark").nth(0).click();
  await page.waitForFunction(() => document.querySelector(".ngd-lengthctl-range")?.value === "1");
  await waitFor(() => sessionBodies.some((b) => b.action === "setLengthTier" && b.replyLengthTier === 1), 8000, "setLengthTier 1 request");
  const optText1 = await page.locator(".ngd-replyopt-text").nth(1).innerText();
  const chatBefore1 = chatBodies.length;
  await page.locator(".ngd-replyopt").nth(1).click();
  await waitFor(() => chatBodies.length > chatBefore1, 8000, "chat request after option 1");
  const body1 = chatBodies[chatBefore1];
  check("一档下点选项：/api/chat 带 replyLengthTier=1", body1?.replyLengthTier === 1, "tier=" + body1?.replyLengthTier);
  check("一档点选项文本匹配", body1?.message === optText1);
  await page.waitForFunction((n) => document.querySelectorAll(".ngd-msgrow").length === n, initialMsgCount + 4, { timeout: 45000 });
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8 && !document.querySelector(".ngd-replyopts-state"), null, { timeout: 45000 });
  const count1 = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("一档回复字数在 100–1000 之间", count1 >= 100 && count1 <= 1000, "count=" + count1);
  check("一档发送只请求一次 /api/chat", chatBodies.length === chatBefore1 + 1, "n=" + (chatBodies.length - chatBefore1));

  // ---- 二档 + 手动输入发送 ----
  await page.locator(".ngd-lengthctl-mark").nth(1).click();
  await page.waitForFunction(() => document.querySelector(".ngd-lengthctl-range")?.value === "2");
  await waitFor(() => sessionBodies.filter((b) => b.action === "setLengthTier" && b.replyLengthTier === 2).length >= 1, 8000, "setLengthTier 2 request");
  const manual = "（把茶喝完）今晚就聊到这里吧。";
  const chatBefore2 = chatBodies.length;
  await page.locator(".ngd-composer-input").fill(manual);
  await page.locator(".ngd-composer-input").press("Enter");
  await waitFor(() => chatBodies.length > chatBefore2, 8000, "manual chat request");
  const body2 = chatBodies[chatBefore2];
  check("手动输入发送：请求带 replyLengthTier=2", body2?.replyLengthTier === 2 && body2?.message === manual, JSON.stringify({ tier: body2?.replyLengthTier, msg: body2?.message }));
  await page.waitForFunction((n) => document.querySelectorAll(".ngd-msgrow").length === n, initialMsgCount + 6, { timeout: 45000 });
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8 && !document.querySelector(".ngd-replyopts-state"), null, { timeout: 45000 });
  const count2 = nonWs(await page.locator(".ngd-msgrow.is-master .ngd-bubble").last().innerText());
  check("二档回复字数在 1000–2000 之间", count2 >= 1000 && count2 <= 2000, "count=" + count2);
  await page.screenshot({ path: "/tmp/ngplus-replyqa-03-tier2-reply.png" });

  // ---- 改一档并刷新：会话档位持久化 ----
  const sessionReqBeforeReload = sessionBodies.length;
  await page.locator(".ngd-lengthctl-mark").nth(0).click();
  await page.waitForFunction(() => document.querySelector(".ngd-lengthctl-range")?.value === "1");
  await waitFor(() => sessionBodies.length > sessionReqBeforeReload, 8000, "setLengthTier 1 before reload");
  await sleep(300);
  await page.reload();
  await page.waitForSelector(".ngd-home", { timeout: 60000 });
  await page.waitForSelector(".ngd-msgrow", { timeout: 30000 });
  await page.waitForSelector(".ngd-lengthctl", { timeout: 15000 });
  await page.waitForTimeout(800);
  check("刷新后滑动条仍为一档", (await page.locator(".ngd-lengthctl-range").inputValue()) === "1", "value=" + (await page.locator(".ngd-lengthctl-range").inputValue()));
  check("刷新后档位文案仍为 一档 · 100–1000 字", (await page.locator(".ngd-lengthctl-current").innerText()).trim() === "一档 · 100–1000 字");
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8, null, { timeout: 60000 });
  check("刷新后仍为当前轮自动显示选项", (await page.locator(".ngd-replyopt").count()) === 8);
  check("刷新后消息数符合（13 条）", (await page.locator(".ngd-msgrow").count()) === initialMsgCount + 6, "n=" + (await page.locator(".ngd-msgrow").count()));

  // ---- 切换会话：每段对话各自记住档位 ----
  await page.locator(".ngd-sessionrow", { hasText: "雨夜的茶会" }).locator(".ngd-session-main").click();
  await page.waitForFunction(() => document.querySelector(".ngd-lengthctl-range")?.value === "2", null, { timeout: 20000 });
  await page.waitForTimeout(300);
  check("切到另一段会话显示它自己的二档（不是原会话的一档）", (await page.locator(".ngd-lengthctl-range").inputValue()) === "2" && (await page.locator(".ngd-lengthctl-current").innerText()).trim() === "二档 · 1000–2000 字");
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8, null, { timeout: 60000 });
  check("切换会话后自动为这段对话生成 8 条选项", (await page.locator(".ngd-replyopt").count()) === 8);
  await page.locator(".ngd-sessionrow", { hasText: "关于那封没寄出的信" }).locator(".ngd-session-main").click();
  await page.waitForFunction(() => document.querySelector(".ngd-lengthctl-range")?.value === "1", null, { timeout: 20000 });
  check("切回原会话仍是一档（按会话持久化）", (await page.locator(".ngd-lengthctl-current").innerText()).trim() === "一档 · 100–1000 字");
  await page.waitForFunction(() => document.querySelectorAll(".ngd-replyopt").length === 8, null, { timeout: 60000 });
  check("切回原会话后为当前轮显示选项", (await page.locator(".ngd-replyopt").count()) === 8);

  // ---- 任务模式隐藏 ----
  await page.locator(".ngd-modeswitch-item").filter({ hasText: "任务" }).click();
  await page.waitForTimeout(600);
  check("切到任务模式后隐藏字数滑动条", (await page.locator(".ngd-lengthctl").count()) === 0);
  check("切到任务模式后隐藏回复选项", (await page.locator(".ngd-replyopts").count()) === 0);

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
