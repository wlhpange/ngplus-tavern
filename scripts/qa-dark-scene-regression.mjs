import { _electron as electron } from "playwright-core";
const env = { ...process.env, NGPLUS_APP_SUPPORT: "/tmp/ngplus-darkqa-support", NGPLUS_DATA_DIR: "/tmp/ngplus-darkqa-data", NGPLUS_ENV_FILE: "/tmp/ngplus-darkqa-env.local", NGPLUS_INITIAL_PAGE: "home", NGPLUS_INITIAL_MODE: "chat" };
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 160)));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  await page.waitForURL(/\/desktop/, { timeout: 60000 });
  await page.waitForFunction(() => !!document.querySelector(".ngd-modeswitch-item.is-on"), { timeout: 30000 });
  await page.waitForTimeout(2000);
  await page.waitForFunction(() => !document.querySelector(".ngd-chat-loading"), { timeout: 15000 });
  log("REOPEN: hero", (await page.locator(".ngd-portrait-img").getAttribute("src"))?.split("/").pop(), "| dark pressed", await page.locator(".ngd-portraitswitch-btn.is-dark").getAttribute("aria-pressed"));
  if ((await page.locator(".ngd-portraitswitch-btn.is-dark").getAttribute("aria-pressed")) !== "true") {
    await page.locator(".ngd-portraitswitch-btn.is-dark").click();
  }
  await page.waitForFunction(() => document.querySelectorAll(".ngd-darkthumb").length >= 2, { timeout: 10000 });
  log("REOPEN after click dark: thumbs", await page.locator(".ngd-darkthumb").count(), "| count", (await page.locator(".ngd-darkcount").innerText()).replace(/\n/g, " "));
  await page.screenshot({ path: "/tmp/ngplus-darkqa-08-reopen.png" });

  // R18 off -> dark toggle disabled, hero back to normal, dark card gone
  await page.evaluate(async () => { await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "saveRp", rpEnabled: false }) }); });
  await page.reload();
  await page.waitForFunction(() => !!document.querySelector(".ngd-modeswitch-item.is-on"), { timeout: 30000 });
  await page.waitForTimeout(1800);
  log("R18 OFF: dark disabled?", await page.locator(".ngd-portraitswitch-btn.is-dark").isDisabled(), "| note:", (await page.locator(".ngd-portraitswitch-note").innerText().catch(() => "")), "| hero:", (await page.locator(".ngd-portrait-img").getAttribute("src"))?.split("/").pop(), "| dark card:", await page.locator(".ngd-darkscenes").count());
  await page.screenshot({ path: "/tmp/ngplus-darkqa-09-r18-off.png" });
  await page.evaluate(async () => { await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "saveRp", rpEnabled: true }) }); });
  await page.reload();
  await page.waitForFunction(() => !!document.querySelector(".ngd-modeswitch-item.is-on"), { timeout: 30000 });
  await page.waitForTimeout(1800);
  await page.waitForFunction(() => document.querySelectorAll(".ngd-darkthumb").length >= 2, { timeout: 10000 });
  log("R18 ON again: dark enabled", await page.locator(".ngd-portraitswitch-btn.is-dark").isEnabled(), "| thumbs", await page.locator(".ngd-darkthumb").count());

  // settings save with new simplified pane
  await page.evaluate(() => { location.hash = "#/settings/image"; });
  await page.waitForSelector(".ngd-set-pane", { timeout: 10000 });
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: /保存生图设置/ }).click();
  await page.waitForTimeout(1300);
  const cfg = await page.evaluate(async () => (await (await fetch("/api/settings")).json()).image);
  log("SETTINGS SAVE: model", cfg.model, "| enabled", cfg.enabled, "| lora ends", cfg.loraPath.split("/").pop(), "| scale", cfg.loraScale, "| steps", cfg.steps);

  // existing message scene image still works with new single model; must not touch dark gallery
  const hist = await page.evaluate(async () => await (await fetch("/api/chat?mode=chat&sessionId=demo_session_letter")).json());
  const lastMaster = [...(hist.messages || [])].reverse().find((m) => m.role === "master");
  log("SCENE regression messageId:", lastMaster?.id?.slice(0, 20));
  const started = await page.evaluate(async (id) => await (await fetch("/api/chat/image", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messageId: id }) })).json(), lastMaster.id);
  log("SCENE job started:", JSON.stringify(started));
  let sceneStatus = "";
  const ts = Date.now();
  for (let i = 0; i < 60; i++) {
    await sleep(3000);
    const d = await page.evaluate(async (id) => await (await fetch("/api/chat/image?messageId=" + encodeURIComponent(id))).json(), lastMaster.id);
    sceneStatus = d.status;
    if (i % 5 === 0) log("scene poll", Math.round((Date.now() - ts) / 1000) + "s", JSON.stringify({ status: d.status, error: d.error?.slice(0, 80) }));
    if (d.status === "done" || d.status === "error" || d.status === "idle") break;
  }
  const d2 = await page.evaluate(async () => await (await fetch("/api/chat/dark-scenes?masterId=master_vila")).json());
  log("SCENE result:", sceneStatus, "| dark gallery still", d2.images?.length, "| scene url:", await page.evaluate(async (id) => { const d = await (await fetch("/api/chat/image?messageId=" + encodeURIComponent(id))).json(); return d.url || d.error || ""; }, lastMaster.id));
  log("ERRORS", errors.length ? errors.slice(0, 6) : "none");
} catch (e) { log("FATAL", e instanceof Error ? e.stack : String(e)); log("ERRORS", errors.slice(0, 6)); }
finally { await app.close(); }