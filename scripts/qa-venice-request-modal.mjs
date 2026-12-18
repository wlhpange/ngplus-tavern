import { _electron as electron } from "playwright-core";
import fs from "node:fs";

const key = (process.env.VENICE_API_KEY || (fs.existsSync("/tmp/ngplus-venice.key") ? fs.readFileSync("/tmp/ngplus-venice.key", "utf8") : "")).trim();
if (!key) throw new Error("missing Venice key file /tmp/ngplus-venice.key");
const env = {
  ...process.env,
  NGPLUS_APP_SUPPORT: "/tmp/ngplus-veniceqa-support",
  NGPLUS_DATA_DIR: "/tmp/ngplus-veniceqa-data",
  NGPLUS_ENV_FILE: "/tmp/ngplus-veniceqa-env.local",
  NGPLUS_INITIAL_PAGE: "home",
  NGPLUS_INITIAL_MODE: "chat",
};
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
function check(name, cond, detail = "") {
  if (cond) log("PASS", name, detail);
  else { log("FAIL", name, detail); failures.push(name); }
}
async function bal() {
  const r = await fetch("https://api.venice.ai/api/v1/api_keys/rate_limits", { headers: { Authorization: "Bearer " + key } });
  const j = await r.json();
  return Number(j?.data?.balances?.USD ?? NaN);
}
const api = (p) => page.evaluate(async (u) => await (await fetch(u)).json(), p);
async function confirmModal() {
  await page.locator(".ngd-modal-foot").getByRole("button", { name: /确认发送/ }).click();
  await page.waitForSelector(".ngd-reqmodal", { state: "detached", timeout: 10000 });
}
try {
  await page.waitForURL(/\/desktop/, { timeout: 60000 });
  await page.waitForTimeout(2200);

  // ---- configure: mock text LLM, R18 on, image enabled, backend=venice, key, default WAI ----
  const s = await api("/api/settings");
  const img = { ...s.image, enabled: true, backend: "venice", veniceApiKey: key, veniceModel: "wai-Illustrious" };
  await page.evaluate(async (image) => {
    const post = (body) => fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    await post({ action: "save", provider: "local", baseUrl: "http://127.0.0.1:39321/v1", apiKey: "sk-mock", model: "mock-model", judgeModel: "" });
    await post({ action: "saveRp", rpEnabled: true });
    await post({ action: "saveImage", image });
  }, img);
  await page.reload();
  await page.waitForURL(/\/desktop/, { timeout: 60000 });
  await page.waitForFunction(() => !!document.querySelector(".ngd-modeswitch-item.is-on"), { timeout: 30000 });
  await page.waitForTimeout(2200);
  await page.waitForFunction(() => !document.querySelector(".ngd-chat-loading"), { timeout: 15000 });
  await page.waitForTimeout(800);
  check("chat loaded with image buttons", (await page.locator(".ngd-msg-toolbtn").count()) >= 2, String(await page.locator(".ngd-msg-toolbtn").count()));

  await page.locator(".ngd-portraitswitch-btn.is-dark").click();
  await page.waitForSelector(".ngd-darkscenes", { timeout: 8000 });
  await page.waitForTimeout(400);
  log("dark card visible; count:", await page.locator(".ngd-darkcount").innerText());

  // ---- A. preview modal (cancel, must not spend or create image) ----
  const bal0 = await bal();
  log("balance start USD", bal0);
  await page.locator(".ngd-darkscenes-actions button").click();
  await page.waitForSelector(".ngd-reqmodal", { timeout: 25000 });
  await page.waitForTimeout(300);
  const modalText = await page.locator(".ngd-modal").innerText();
  check("dark preview modal appears", modalText.includes("确认暗面生图请求"));
  check("preview says not sent yet", modalText.includes("现在还没有发送"));
  check("default model is qwen edit", (await page.locator("#ngd-reqmodel").inputValue()) === "qwen-edit-uncensored");
  check("bright portrait shown as reference", modalText.includes("明面肖像") && modalText.includes("demo_vila.webp"));
  check("prompt is English scene", /window/i.test(await page.locator("#ngd-reqprompt").inputValue()));
  const json0 = await page.locator(".ngd-reqmodal-json").textContent();
  check("JSON preview shows image/edit + safe_mode false", json0.includes('"model": "qwen-edit-uncensored"') && json0.includes('"safe_mode": false') && json0.includes("aspect_ratio"));
  const balPreview = await bal();
  const ds0 = await api("/api/chat/dark-scenes?masterId=master_vila");
  check("preview spends $0 and creates no job/image", balPreview === bal0 && ds0.images.length === 0 && !ds0.job, `bal ${bal0}->${balPreview}, images ${ds0.images.length}`);
  await page.screenshot({ path: "/tmp/ngplus-veniceqa-01-dark-preview.png" });
  await page.locator(".ngd-modal-foot").getByRole("button", { name: "取消" }).click();
  await page.waitForSelector(".ngd-reqmodal", { state: "detached", timeout: 5000 });
  check("cancel leaves gallery count at 0", (await page.locator(".ngd-darkcount").innerText()).includes("0 张"));

  // ---- B. dark: edit prompt -> Qwen Edit confirm ----
  await page.locator(".ngd-darkscenes-actions button").click();
  await page.waitForSelector(".ngd-reqmodal", { timeout: 25000 });
  await page.waitForTimeout(250);
  const origPrompt = await page.locator("#ngd-reqprompt").inputValue();
  const suffix = " A faint smile, one hand resting on the windowsill.";
  await page.locator("#ngd-reqprompt").fill(origPrompt + suffix);
  const json1 = await page.locator(".ngd-reqmodal-json").textContent();
  check("editable prompt reflected in JSON preview", json1.includes("A faint smile"));
  check("safe_mode checkbox is unchecked for R18", !(await page.locator(".ngd-reqmodal-check input[type=checkbox]").isChecked()));
  const tEdit = Date.now();
  await confirmModal();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-darkthumb").length >= 1, { timeout: 90000 });
  const editMs = Date.now() - tEdit;
  const d1 = await api("/api/chat/dark-scenes?masterId=master_vila");
  check("Qwen Edit generated image 1", d1.images.length === 1, `${editMs}ms`);
  check("edited prompt was sent/stored verbatim", d1.images[0]?.prompt?.endsWith(suffix));
  check("image 1 within 25s", editMs < 25000, editMs + "ms");
  const bal1 = await bal();
  check("edit charged about $0.04", Math.abs((bal0 - bal1) - 0.04) < 0.011, `${bal0}->${bal1}`);
  await page.screenshot({ path: "/tmp/ngplus-veniceqa-02-after-qwen-edit.png" });

  // ---- C. dark: switch model to WAI (anime text-to-image, no ref) ----
  await page.locator(".ngd-darkscenes-actions button").click();
  await page.waitForSelector(".ngd-reqmodal", { timeout: 25000 });
  await page.locator("#ngd-reqmodel").selectOption("wai-Illustrious");
  await page.waitForTimeout(200);
  check("switch to WAI shows reference ignored", await page.locator(".ngd-reqmodal-ref.is-ignored").count() === 1);
  check("width/height fields appear for WAI", (await page.locator("#ngd-reqw").count()) === 1 && (await page.locator("#ngd-reqw").inputValue()) === "832");
  const tWai = Date.now();
  await confirmModal();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-darkthumb").length >= 2, { timeout: 60000 });
  const waiMs = Date.now() - tWai;
  const d2 = await api("/api/chat/dark-scenes?masterId=master_vila");
  check("WAI generated image 2", d2.images.length === 2, `${waiMs}ms`);
  check("WAI returned a new file", d2.images[0]?.filename !== d1.images[0]?.filename);
  check("WAI within 25s", waiMs < 25000, waiMs + "ms");
  const bal2 = await bal();
  check("WAI charged about $0.01", Math.abs((bal1 - bal2) - 0.01) < 0.006, `${bal1}->${bal2}`);

  // ---- D. dark: from modal, choose local mflux ----
  await page.locator(".ngd-darkscenes-actions button").click();
  await page.waitForSelector(".ngd-reqmodal", { timeout: 25000 });
  const tLocal = Date.now();
  await page.locator(".ngd-modal-foot").getByRole("button", { name: "改用本地生成" }).click();
  await page.waitForSelector(".ngd-reqmodal", { state: "detached", timeout: 5000 });
  await page.waitForFunction(() => document.body.innerText.includes("正在描摹当前这一幕"), { timeout: 8000 });
  log("local generation started; waiting...");
  for (let i = 0; i < 100; i++) {
    await sleep(3000);
    const n = await page.locator(".ngd-darkthumb").count();
    if (i % 6 === 0) log("local poll", Math.round((Date.now() - tLocal) / 1000) + "s", "thumbs=", n);
    if (n >= 3) break;
  }
  const localMs = Date.now() - tLocal;
  const d3 = await api("/api/chat/dark-scenes?masterId=master_vila");
  check("local mflux from modal succeeded", d3.images.length === 3, `${localMs}ms`);
  check("local generation takes 60-360s", localMs > 60000 && localMs < 360000, localMs + "ms");
  const bal3 = await bal();
  check("local generation spends $0", bal3 === bal2, `${bal2}->${bal3}`);
  await page.screenshot({ path: "/tmp/ngplus-veniceqa-03-after-local.png" });

  // ---- E. message scene: click -> modal -> WAI ----
  const toolbtnCount = await page.locator(".ngd-msg-toolbtn").count();
  check("message scene buttons available", toolbtnCount >= 1, String(toolbtnCount));
  await page.locator(".ngd-msg-toolbtn").last().click();
  await page.waitForSelector(".ngd-reqmodal", { timeout: 25000 });
  await page.waitForTimeout(250);
  const sceneModal = await page.locator(".ngd-modal").innerText();
  check("scene preview modal appears", sceneModal.includes("确认为这一幕配图"));
  check("scene default model WAI", (await page.locator("#ngd-reqmodel").inputValue()) === "wai-Illustrious");
  check("scene modal has no reference", (await page.locator(".ngd-reqmodal-ref").count()) === 0);
  check("scene prompt is English mock", /window/i.test(await page.locator("#ngd-reqprompt").inputValue()));
  await page.screenshot({ path: "/tmp/ngplus-veniceqa-04-scene-preview.png" });
  const tScene = Date.now();
  await confirmModal();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-msg-image").length >= 1, { timeout: 60000 });
  const sceneMs = Date.now() - tScene;
  check("scene image via WAI appeared", true, sceneMs + "ms");
  const d4 = await api("/api/chat/dark-scenes?masterId=master_vila");
  check("scene image did not touch dark gallery", d4.images.length === 3);
  const bal4 = await bal();
  check("scene WAI charged about $0.01", Math.abs((bal3 - bal4) - 0.01) < 0.006, `${bal3}->${bal4}`);

  // ---- F. message scene: second message -> Lustify (realistic) ----
  const left = await page.locator(".ngd-msg-toolbtn").count();
  check("another message scene button remains", left >= 1, String(left));
  await page.locator(".ngd-msg-toolbtn").last().click();
  await page.waitForSelector(".ngd-reqmodal", { timeout: 25000 });
  await page.locator("#ngd-reqmodel").selectOption("lustify-v8");
  await page.waitForTimeout(200);
  const lustModal = await page.locator(".ngd-reqmodal").innerText();
  check("Lustify selected shows realistic note", lustModal.includes("写实"));
  const tLust = Date.now();
  await confirmModal();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-msg-image").length >= 2, { timeout: 60000 });
  const lustMs = Date.now() - tLust;
  const bal5 = await bal();
  check("Lustify scene image appeared", true, lustMs + "ms");
  check("Lustify charged about $0.01", Math.abs((bal4 - bal5) - 0.01) < 0.006, `${bal4}->${bal5}`);
  await page.screenshot({ path: "/tmp/ngplus-veniceqa-05-after-scenes.png" });

  // ---- G. settings page shows Venice ----
  await page.evaluate(() => { location.hash = "#/settings/image"; });
  await page.waitForSelector(".ngd-set-pane", { timeout: 10000 });
  await page.waitForTimeout(700);
  const settingsText = await page.locator(".ngd-set-pane").innerText();
  check("settings shows Venice option", settingsText.includes("Venice API"));
  check("settings backend is venice", (await page.locator('select[aria-label="生图后端"]').inputValue()) === "venice");
  check("settings default model select exists", (await page.locator('select[aria-label="Venice 默认模型"]').inputValue()) === "wai-Illustrious");
  const keyLen = (await page.locator('input[placeholder="VENICE_INFERENCE_KEY_…"]').inputValue()).length;
  check("settings has stored Venice key", keyLen > 30, String(keyLen));
  await page.screenshot({ path: "/tmp/ngplus-veniceqa-06-settings.png" });

  log("ERRORS", errors.length ? errors.slice(0, 10) : "none");
  log("FAILURES", failures.length ? failures : "none");
  console.log("QA_RESULT", failures.length === 0 && errors.length === 0 ? "ALL_PASS" : "HAS_FAILURE");
} catch (e) {
  log("FATAL", e instanceof Error ? e.stack : String(e));
  log("FAILURES", failures);
  log("ERRORS", errors.slice(0, 10));
  try { await page.screenshot({ path: "/tmp/ngplus-veniceqa-fail.png" }); } catch {}
  console.log("QA_RESULT HAS_FAILURE");
} finally {
  await app.close();
}