import { _electron as electron } from "playwright-core";
const env = {
  ...process.env,
  NGPLUS_APP_SUPPORT: "/tmp/ngplus-quest-qa-support",
  NGPLUS_DATA_DIR: "/tmp/ngplus-quest-qa-data",
  NGPLUS_ENV_FILE: "/tmp/ngplus-quest-qa-env.local",
  NGPLUS_INITIAL_PAGE: "home",
  NGPLUS_INITIAL_MODE: "quest",
};
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 300)));
await page.waitForURL(/\/desktop/, { timeout: 45000 });
await page.waitForTimeout(2200);
console.log("MODE", (await page.locator("h1").innerText()).replace(/\n/g, " "), "| msgs", await page.locator(".ngd-msgrow").count());
await page.evaluate(async () => {
  await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save", provider: "local", baseUrl: "http://127.0.0.1:39321/v1", apiKey: "sk-mock", model: "mock-model", judgeModel: "" }) });
});
await page.waitForTimeout(400);
const ta = page.locator(".ngd-composer-input");
await ta.fill("【QA·任务】今天想把房间收拾一下，帮我记下来好吗？");
await ta.press("Enter");
let streamSeen = false;
for (let i = 0; i < 30; i++) { await page.waitForTimeout(70); if (await page.locator(".ngd-streamrow").count()) { streamSeen = true; break; } }
console.log("STREAM SEEN", streamSeen);
let areaText = "";
for (let i = 0; i < 80; i++) {
  await page.waitForTimeout(300);
  if ((await page.locator(".ngd-streamrow").count()) === 0) { areaText = await page.locator(".ngd-messagearea").innerText(); break; }
}
console.log("REPLY PRESENT", areaText.includes("路上的灯，我替你留着"), "| msgs", await page.locator(".ngd-msgrow").count());
console.log("ERROR UI", await page.locator(".ngd-inline-error").count(), "| ERRORS", errors.length ? errors.slice(0,4) : "none");
await page.screenshot({ path: "/tmp/ngd-installed-quest-after-mock.png" });
await app.close();
