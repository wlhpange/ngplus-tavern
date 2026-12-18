import { _electron as electron } from "playwright-core";
import fs from "node:fs";

const key = (process.env.VENICE_API_KEY || "").trim();
if (!key) throw new Error("VENICE_API_KEY env required");
const support = process.env.NGPLUS_QA_SUPPORT || "/tmp/ngplus-proxyqa-support";
const data = process.env.NGPLUS_QA_DATA || "/tmp/ngplus-proxyqa-data";
const envFile = process.env.NGPLUS_QA_ENV || "/tmp/ngplus-proxyqa-env.local";
const appExe = process.env.NGPLUS_QA_APP || "/Applications/二周目协会.app/Contents/MacOS/Electron";
fs.mkdirSync(support, { recursive: true });
const env = { ...process.env, NGPLUS_APP_SUPPORT: support, NGPLUS_DATA_DIR: data, NGPLUS_ENV_FILE: envFile, NGPLUS_INITIAL_PAGE: "home", NGPLUS_INITIAL_MODE: "chat" };
// 模拟 Finder 启动：删除所有代理变量与 NODE_USE_ENV_PROXY
for (const k of ["http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NODE_USE_ENV_PROXY", "no_proxy", "NO_PROXY", "VENICE_API_KEY"]) delete env[k];

const app = await electron.launch({ executablePath: appExe, args: [], env });
const page = await app.firstWindow();
const errs = [];
page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errs.push("pageerror: " + e.message.slice(0, 200)));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (p) => page.evaluate(async (u) => await (await fetch(u)).json(), p);
try {
  await page.waitForURL(/\/desktop/, { timeout: 60000 });
  await page.waitForTimeout(2200);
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
  await page.locator(".ngd-portraitswitch-btn.is-dark").click();
  await page.waitForSelector(".ngd-darkscenes", { timeout: 8000 });
  await page.waitForTimeout(400);
  log("dark card ready");
  const t0 = Date.now();
  await page.locator(".ngd-darkscenes-actions button").click();
  await page.waitForSelector(".ngd-reqmodal", { timeout: 30000 });
  log("preview modal opened after", Date.now() - t0, "ms");
  await page.waitForTimeout(300);
  const title = await page.locator(".ngd-modal-title").innerText();
  log("modal title:", title, "| model:", await page.locator("#ngd-reqmodel").inputValue());
  await page.screenshot({ path: "/tmp/ngplus-proxyqa-modal.png" });
  const t1 = Date.now();
  await page.locator(".ngd-modal-foot").getByRole("button", { name: /确认发送/ }).click();
  await page.waitForSelector(".ngd-reqmodal", { state: "detached", timeout: 10000 });
  let got = false;
  for (let i = 0; i < 20; i++) {
    await sleep(2000);
    const err = await page.locator(".ngd-darkscenes-error").allInnerTexts();
    if (err.length) { log("ERROR UI:", err[0].slice(0, 300)); break; }
    if (await page.locator(".ngd-darkthumb").count() >= 1) { got = true; break; }
  }
  log("generation result:", got ? "OK" : "FAIL", "elapsed", Math.round((Date.now() - t1) / 1000) + "s");
  const d = await api("/api/chat/dark-scenes?masterId=master_vila");
  log("API images:", d.images?.length, "job:", d.job?.status, "prompt:", JSON.stringify((d.images?.[0]?.prompt || "").slice(0, 80)));
  // read backend log proxy line
  const logfile = support + "/logs/backend.log";
  let proxyLine = "";
  try {
    const t = fs.readFileSync(logfile, "utf8");
    proxyLine = t.split("\n").filter((l) => l.includes("outbound proxy")).slice(-1)[0] || "";
  } catch {}
  log("BACKEND_PROXY_LINE:", proxyLine.trim());
  log("CONSOLE_ERRORS:", errs.length, errs.slice(0, 4));
  console.log("PROXY_QA_RESULT", got && errs.length === 0 ? "ALL_PASS" : "CHECK_FAILED");
} catch (e) {
  console.log("FATAL", e instanceof Error ? e.stack : String(e), errs.slice(0, 5));
  try { await page.screenshot({ path: "/tmp/ngplus-proxyqa-fail.png" }); } catch {}
  console.log("PROXY_QA_RESULT CHECK_FAILED");
} finally { await app.close(); }