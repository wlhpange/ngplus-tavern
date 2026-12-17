import { _electron as electron } from "playwright-core";
import fs from "node:fs";
const env = { ...process.env, NGPLUS_APP_SUPPORT: "/tmp/ngplus-darkqa-support", NGPLUS_DATA_DIR: "/tmp/ngplus-darkqa-data", NGPLUS_ENV_FILE: "/tmp/ngplus-darkqa-env.local", NGPLUS_INITIAL_PAGE: "home", NGPLUS_INITIAL_MODE: "chat" };
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path) { return page.evaluate(async (p) => (await (await fetch(p)).json()), path); }
try {
  await page.waitForURL(/\/desktop/, { timeout: 60000 });
  await page.waitForTimeout(2200);
  // settings: text model -> local mock; R18 on; image module on
  await page.evaluate(async () => {
    const post = (body) => fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    await post({ action: "save", provider: "local", baseUrl: "http://127.0.0.1:39321/v1", apiKey: "sk-mock", model: "mock-model", judgeModel: "" });
    await post({ action: "saveRp", rpEnabled: true });
    await post({ action: "saveImage", image: { enabled: true } });
  });
  await page.reload();
  await page.waitForURL(/\/desktop/, { timeout: 60000 });
  await page.waitForFunction(() => !!document.querySelector(".ngd-modeswitch-item.is-on"), { timeout: 30000 });
  await page.waitForTimeout(2000);
  await page.waitForFunction(() => !document.querySelector(".ngd-chat-loading"), { timeout: 15000 });
  await page.waitForTimeout(500);
  log("CHAT loaded:", (await page.locator(".ngd-chatsub-title").innerText()).replace(/\n/g, " "));
  log("switch exists:", await page.locator(".ngd-portraitswitch-btn").count(), "| dark enabled:", await page.locator(".ngd-portraitswitch-btn.is-dark").isEnabled());
  const img0 = await page.locator(".ngd-portrait-img").getAttribute("src");
  log("hero before:", img0);

  await page.locator(".ngd-portraitswitch-btn.is-dark").click();
  await page.waitForTimeout(500);
  log("after dark: hero alt?", (await page.locator(".ngd-portrait-img").getAttribute("src"))?.includes("demo_vila_alt.webp"), "| dark card:", await page.locator(".ngd-darkscenes").count(), "| count text:", (await page.locator(".ngd-darkcount").innerText()).replace(/\n/g, " "));
  await page.screenshot({ path: "/tmp/ngplus-darkqa-01-dark-rail.png" });

  // ---- first generation through UI ----
  const t0 = Date.now();
  await page.getByRole("button", { name: /生成当前暗面场景/ }).click();
  await page.waitForFunction(() => document.body.innerText.includes("正在描摹当前这一幕"), { timeout: 10000 });
  log("generation started (UI loading)");
  let last = 0;
  for (let i = 0; i < 100; i++) {
    await sleep(3000);
    const thumbs = await page.locator(".ngd-darkthumb").count();
    const err = await page.locator(".ngd-darkscenes-error").allInnerTexts();
    const countTxt = await page.locator(".ngd-darkcount").innerText().catch(() => "?");
    if (Date.now() - last > 14000 || thumbs > 0) { log("poll", Math.round((Date.now() - t0) / 1000) + "s", "thumbs=", thumbs, "count=", countTxt, err[0] ? "ERR=" + err[0].slice(0, 120) : ""); last = Date.now(); }
    if (thumbs >= 1) break;
    if (err.length) break;
  }
  log("GEN1 elapsed", Math.round((Date.now() - t0) / 1000) + "s", "| thumbs", await page.locator(".ngd-darkthumb").count(), "| count", (await page.locator(".ngd-darkcount").innerText()).replace(/\n/g, " "));
  const d1 = await api("/api/chat/dark-scenes?masterId=master_vila");
  log("API after gen1: n=", d1.images?.length, "| job", d1.job?.status, "| prompt", JSON.stringify((d1.images?.[0]?.prompt || "").slice(0, 60)), "| url", d1.images?.[0]?.url);
  await page.screenshot({ path: "/tmp/ngplus-darkqa-02-after-gen1.png" });

  // ---- gallery modal ----
  await page.locator(".ngd-darkopen").click();
  await page.waitForSelector(".ngd-modal", { timeout: 5000 });
  await page.waitForTimeout(400);
  log("GALLERY modal title:", (await page.locator(".ngd-modal-title").innerText()).replace(/\n/g, " "), "| cards", await page.locator(".ngd-darkgallery-card").count());
  await page.screenshot({ path: "/tmp/ngplus-darkqa-03-gallery.png" });
  await page.locator(".ngd-darkgallery-card").first().click();
  await page.waitForSelector(".ngd-darkgallery-big", { timeout: 3000 });
  log("GALLERY big visible:", await page.locator(".ngd-darkgallery-big").isVisible(), "| prompt shown?", (await page.locator(".ngd-darkgallery-prompt").innerText()).length > 4);
  await page.screenshot({ path: "/tmp/ngplus-darkqa-04-gallery-big.png" });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".ngd-modal"), { timeout: 5000 });

  // ---- second generation ----
  await page.getByRole("button", { name: /生成当前暗面场景/ }).click();
  await page.waitForFunction(() => document.body.innerText.includes("正在描摹当前这一幕"), { timeout: 10000 });
  log("second generation started");
  const t1 = Date.now();
  for (let i = 0; i < 100; i++) {
    await sleep(3000);
    const thumbs = await page.locator(".ngd-darkthumb").count();
    const err = await page.locator(".ngd-darkscenes-error").allInnerTexts();
    if (i % 5 === 0) log("poll2", Math.round((Date.now() - t1) / 1000) + "s", "thumbs=", thumbs, err[0] ? "ERR=" + err[0].slice(0, 100) : "");
    if (thumbs >= 2) break;
    if (err.length) break;
  }
  log("GEN2 elapsed", Math.round((Date.now() - t1) / 1000) + "s", "| thumbs", await page.locator(".ngd-darkthumb").count(), "| count", (await page.locator(".ngd-darkcount").innerText()).replace(/\n/g, " "));
  const d2 = await api("/api/chat/dark-scenes?masterId=master_vila");
  log("API after gen2: n=", d2.images?.length, "| ids unique", new Set(d2.images.map((x) => x.id)).size, "| files", d2.images.map((x) => x.filename));
  await page.screenshot({ path: "/tmp/ngplus-darkqa-05-after-gen2.png" });

  // ---- toggle light / dark ----
  await page.locator(".ngd-portraitswitch-btn").filter({ hasText: "明面" }).click();
  await page.waitForTimeout(500);
  log("after light: hero", (await page.locator(".ngd-portrait-img").getAttribute("src"))?.split("/").pop(), "| dark card", await page.locator(".ngd-darkscenes").count());
  await page.locator(".ngd-portraitswitch-btn.is-dark").click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-darkthumb").length >= 2, { timeout: 8000 });
  log("back to dark: thumbs", await page.locator(".ngd-darkthumb").count(), "| count", (await page.locator(".ngd-darkcount").innerText()).replace(/\n/g, " "));

  // ---- settings page ----
  await page.evaluate(() => { location.hash = "#/settings/image"; });
  await page.waitForSelector(".ngd-set-pane", { timeout: 10000 });
  await page.waitForTimeout(800);
  const st = await page.locator(".ngd-set-pane").innerText();
  log("SETTINGS has 配图与暗面:", st.includes("配图与暗面"), "| FLUX.2:", st.includes("FLUX.2 klein 4B"), "| NSFW LoRA:", st.includes("NSFW LoRA"), "| Party Time:", st.includes("Party Time"), "| old Z-Image:", st.includes("Z-Image"));
  log("SETTINGS model selects:", await page.locator('select[aria-label="生图模型"]').count(), "| fixed model:", (await page.locator(".ngd-set-fixedmodel").innerText().catch(() => "")).replace(/\n/g, " "));
  await page.screenshot({ path: "/tmp/ngplus-darkqa-06-settings.png" });

  // ---- min window overflow check on home dark ----
  await page.evaluate(() => { location.hash = "#/home"; });
  await page.waitForTimeout(800);
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1180, 760); });
  await page.waitForTimeout(700);
  const metrics = await page.evaluate(() => ({ w: window.innerWidth, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, ih: window.innerHeight }));
  log("MIN 1180x760 metrics", JSON.stringify(metrics), "| dark card vis:", await page.locator(".ngd-darkscenes").isVisible().catch(() => false));
  await page.screenshot({ path: "/tmp/ngplus-darkqa-07-minwindow.png" });
  log("ERRORS", errors.length ? errors.slice(0, 6) : "none");
} catch (e) {
  log("FATAL", e instanceof Error ? e.stack : String(e));
  log("ERRORS", errors.slice(0, 8));
  try { await page.screenshot({ path: "/tmp/ngplus-darkqa-fail.png" }); } catch {}
} finally { await app.close(); }
