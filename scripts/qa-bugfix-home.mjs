import { _electron as electron } from "playwright-core";
const env = { ...process.env, NGPLUS_APP_SUPPORT: "/tmp/ngplus-bugfix-support", NGPLUS_DATA_DIR: "/tmp/ngplus-bugfix-data", NGPLUS_ENV_FILE: "/tmp/ngplus-bugfix-env.local", NGPLUS_INITIAL_PAGE: "home", NGPLUS_INITIAL_MODE: "quest" };
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const log = (...a) => console.log(...a);
try {
  await page.waitForURL(/\/desktop/, { timeout: 45000 });
  await page.waitForTimeout(2300);
  await page.evaluate(async () => { await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save", provider: "local", baseUrl: "http://127.0.0.1:39321/v1", apiKey: "sk-mock", model: "mock-model", judgeModel: "" }) }); });
  await page.waitForTimeout(250);
  const sBefore = await page.evaluate(async () => (await (await fetch("/api/chat/sessions")).json()).sessions.map((s) => ({ id: s.id, title: s.title, n: s.messageCount })));
  log("SESSIONS", sBefore);

  // --- send then switch session mid-stream; old stream text must not leak into the other session
  await page.locator(".ngd-modeswitch-item").filter({ hasText: "酒馆" }).click();
  await page.waitForFunction(() => !document.querySelector(".ngd-chat-loading"), { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(600);
  log("CHAT LOADED", (await page.locator(".ngd-chatsub-title").innerText()).replace(/\n/g, " "));
  await page.locator(".ngd-composer-input").fill("【流式切换】说到一半我换一间");
  await page.locator(".ngd-composer-input").press("Enter");
  await page.waitForSelector(".ngd-streamrow", { timeout: 5000 });
  log("STREAM ROW appeared mid-send");
  await page.locator(".ngd-sessionrow").filter({ hasText: "雨夜的茶会" }).locator(".ngd-session-main").click();
  await page.waitForTimeout(500);
  const other1 = await page.locator(".ngd-messagearea").innerText();
  log("SWITCHED other: leaked reply?", other1.includes("路上的灯"), "| leaked user?", other1.includes("流式切换"), "| streamrow", await page.locator(".ngd-streamrow").count(), "| subbar", (await page.locator(".ngd-chatsub-title").innerText()).replace(/\n/g, " "));
  await page.waitForTimeout(2600);
  const other2 = await page.locator(".ngd-messagearea").innerText();
  log("AFTER old send done: leaked reply?", other2.includes("路上的灯"), "| streamrow", await page.locator(".ngd-streamrow").count(), "| errorsUI", await page.locator(".ngd-inline-error").count());
  await page.locator(".ngd-sessionrow").filter({ hasText: "关于那封没寄出的信" }).locator(".ngd-session-main").click();
  await page.waitForTimeout(1500);
  const origArea = await page.locator(".ngd-messagearea").innerText();
  log("BACK to original: user", origArea.includes("流式切换"), "| reply", origArea.includes("路上的灯"));

  // --- loading-window send guard: delay chat history fetch, then click chat & try to send immediately
  await page.locator(".ngd-modeswitch-item").filter({ hasText: "任务" }).click();
  await page.waitForTimeout(1400);
  const nBefore = await page.evaluate(async () => { const s = (await (await fetch("/api/chat/sessions")).json()).sessions.find((s) => s.title === "关于那封没寄出的信"); return s.messageCount; });
  await page.route(/\/api\/chat\?mode=chat$/, async (route) => { await new Promise((r) => setTimeout(r, 1300)); await route.continue(); });
  await page.locator(".ngd-modeswitch-item").filter({ hasText: "酒馆" }).click();
  await page.locator(".ngd-composer-input").fill("【加载中发送】不该发出去");
  await page.locator(".ngd-composer-input").press("Enter");
  await page.waitForTimeout(2000);
  await page.unroute(/\/api\/chat\?mode=chat$/);
  const nAfter = await page.evaluate(async () => { const s = (await (await fetch("/api/chat/sessions")).json()).sessions.find((s) => s.title === "关于那封没寄出的信"); return s.messageCount; });
  const guardArea = await page.locator(".ngd-messagearea").innerText();
  log("LOADING SEND guard: count", nBefore, "->", nAfter, "| UI has it?", guardArea.includes("加载中发送"), "| textarea kept?", (await page.locator(".ngd-composer-input").inputValue()).includes("加载中发送"));
  await page.locator(".ngd-composer-input").fill("");

  // --- modal shortcut guard + focus inside dialog + Esc closes
  await page.getByRole("button", { name: "开场白" }).click();
  await page.waitForTimeout(500);
  const activeInModal = await page.evaluate(() => Boolean(document.querySelector(".ngd-modal")?.contains(document.activeElement)));
  await page.keyboard.press("Meta+2");
  await page.waitForTimeout(400);
  log("MODAL: focus inside?", activeInModal, "| after Cmd+2 url", page.url(), "| modal", await page.locator(".ngd-modal").count());
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  log("ESC closes modal", await page.locator(".ngd-modal").count());
  await page.evaluate(async () => { await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save", provider: "deepseek", model: "deepseek-flash", judgeModel: "", baseUrl: "", apiKey: "" }) }); });
  log("ERRORS", errors.length ? errors.slice(0, 6) : "none");
} catch (e) { log("FATAL", e instanceof Error ? e.stack : String(e)); log("ERRORS", errors.slice(0, 6)); try { await page.screenshot({ path: "/tmp/ngd-bugfix-home-fail.png" }); } catch {} }
finally { await app.close(); }
