import { _electron as electron } from "playwright-core";
const env = { ...process.env, NGPLUS_APP_SUPPORT: "/tmp/ngplus-inputqa-support", NGPLUS_DATA_DIR: "/tmp/ngplus-inputqa-data", NGPLUS_ENV_FILE: "/tmp/ngplus-inputqa-env.local", NGPLUS_INITIAL_PAGE: "home", NGPLUS_INITIAL_MODE: "quest" };
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 160)));
const log = (...a) => console.log(...a);
try {
  await page.waitForURL(/\/desktop/, { timeout: 45000 });
  await page.waitForTimeout(2400);
   console.log("COEXISTS with production app (launched anyway)");
  await page.evaluate(async () => {
    await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save", provider: "local", baseUrl: "http://127.0.0.1:39321/v1", apiKey: "sk-mock", model: "mock-model", judgeModel: "" }) });
  });
  await page.waitForTimeout(250);

  // ---- 1. Chat: composer must clear at hand-off, not after the reply ----
  await page.locator(".ngd-modeswitch-item").filter({ hasText: "酒馆" }).click();
  await page.waitForFunction(() => !document.querySelector(".ngd-chat-loading"), { timeout: 10000 });
  await page.waitForTimeout(500);
  const input = page.locator(".ngd-composer-input");
  await input.fill("【输入清空】发出去后框里不该还留着它");
  await page.locator(".ngd-sendbtn").click();
  await page.waitForTimeout(60);
  const early = await input.inputValue();
  const earlyStream = await page.locator(".ngd-streamrow").count();
  console.log("CHAT 60ms after click: input=", JSON.stringify(early), "| streamrow", earlyStream);
  await page.waitForTimeout(180);
  console.log("CHAT 240ms after click: input=", JSON.stringify(await input.inputValue()));
  // start a new draft while the first reply is still streaming
  await input.fill("【新草稿】回复期间写下的下一句");
  await page.waitForFunction(() => document.body.innerText.includes("路上的灯") && !document.querySelector(".ngd-streamrow") && !document.querySelector(".ngd-typing-status"), { timeout: 12000 });
  const afterReply = await input.inputValue();
  console.log("CHAT reply done: draft kept?", afterReply === "【新草稿】回复期间写下的下一句", "| input=", JSON.stringify(afterReply));
  await input.fill("");

  // failure restores the text (and user has not typed a new draft)
  await page.route("**/api/chat", async (route) => {
    if (route.request().method() === "POST") { await route.abort(); } else { await route.continue(); }
  });
  await input.fill("【发送失败恢复】这一句应该回到输入框");
  await page.locator(".ngd-composer-input").press("Enter");
  await page.waitForTimeout(900);
  console.log("CHAT failed send: restored?", (await input.inputValue()) === "【发送失败恢复】这一句应该回到输入框", "| value=", JSON.stringify(await input.inputValue()));
  await page.unroute("**/api/chat");
  await input.fill("");

  // ---- 2. Worldbook edit modal: typing must keep focus in the field ----
  await page.evaluate(() => { location.hash = "#/worldbook"; });
  await page.waitForSelector(".ngd-wb-entry", { timeout: 12000 });
  await page.waitForTimeout(600);
  const entryCount = await page.locator(".ngd-wb-entry").count();
  await page.locator(".ngd-wb-entry").first().getByRole("button", { name: "编辑" }).click();
  await page.waitForSelector(".ngd-modal", { timeout: 5000 });
  await page.waitForTimeout(400);
  const ta = page.locator(".ngd-modal textarea").first();
  const before = await ta.inputValue();
  await ta.click();
  const active0 = await page.evaluate(() => ({ tag: document.activeElement?.tagName, cls: (document.activeElement?.className || "").slice(0, 60) }));
  await page.keyboard.type("a");
  await page.waitForTimeout(200);
  const v1 = await ta.inputValue();
  const active1 = await page.evaluate(() => ({ tag: document.activeElement?.tagName, cls: (document.activeElement?.className || "").slice(0, 60), inModal: Boolean(document.querySelector(".ngd-modal")?.contains(document.activeElement)) }));
  await page.keyboard.type("bc");
  await page.waitForTimeout(200);
  const v2 = await ta.inputValue();
  const active2 = await page.evaluate(() => ({ tag: document.activeElement?.tagName, cls: (document.activeElement?.className || "").slice(0, 60), inModal: Boolean(document.querySelector(".ngd-modal")?.contains(document.activeElement)) }));
  console.log("WB entries", entryCount, "| before len", before.length);
  console.log("WB after click active", JSON.stringify(active0));
  console.log("WB after 1st char: len", v1.length, "endsWith a?", v1.endsWith("a"), "| active", JSON.stringify(active1));
  console.log("WB after 3 chars: len", v2.length, "endsWith abc?", v2.endsWith("abc"), "| active", JSON.stringify(active2));
  // keyword text input too
  const ki = page.locator(".ngd-modal input").first();
  await ki.click();
  await page.keyboard.type("kx");
  console.log("WB input after typing: endsWith kx?", (await ki.inputValue()).endsWith("kx"), "| active tag", await page.evaluate(() => document.activeElement?.tagName));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  console.log("WB Esc closed modal", await page.locator(".ngd-modal").count());
  console.log("ERRORS", errors.length ? errors.slice(0, 8) : "none");
} catch (e) {
  log("FATAL", e instanceof Error ? e.stack : String(e));
  log("ERRORS", errors.slice(0, 8));
  try { await page.screenshot({ path: "/tmp/ngd-inputfix-fail.png" }); } catch {}
} finally { await app.close(); }
