import { _electron as electron } from "playwright-core";
import fs from "node:fs";
const env = {
  ...process.env,
  NGPLUS_APP_SUPPORT: "/tmp/ngplus-chat-qa-support",
  NGPLUS_DATA_DIR: "/tmp/ngplus-chat-qa-data",
  NGPLUS_ENV_FILE: "/tmp/ngplus-chat-qa-env.local",
  NGPLUS_INITIAL_PAGE: "home",
  NGPLUS_INITIAL_MODE: "chat",
};
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 300)));
await page.waitForURL(/\/desktop/, { timeout: 45000 });
await page.waitForTimeout(2300);
console.log("URL", page.url());
console.log("MODE", await page.locator(".ngd-h1").count(), "|", (await page.locator("h1").innerText()).replace(/\n/g, " "), "| subbar:", await page.locator(".ngd-chatsub").count());
console.log("MESSAGES BEFORE", await page.locator(".ngd-msgrow").count(), "| errors so far", errors.length);
const cfg = await page.evaluate(async () => {
  const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save", provider: "local", baseUrl: "http://127.0.0.1:39321/v1", apiKey: "sk-mock", model: "mock-model", judgeModel: "" }) });
  const d = await r.json();
  return { status: r.status, provider: d.provider, model: d.model, hasKey: d.hasKey, error: d.error };
});
console.log("CFG", cfg);
await page.waitForTimeout(500);
const ta = page.locator(".ngd-composer-input");
await ta.fill("【QA】今晚的夜风很轻，你还在吗？");
await ta.press("Enter");
let streamSeen = false;
let partialLen = 0;
for (let i = 0; i < 25; i++) {
  await page.waitForTimeout(80);
  const n = await page.locator(".ngd-streamrow").count();
  if (n > 0) { streamSeen = true; partialLen = (await page.locator(".ngd-streamtext").innerText().catch(() => "")).length; }
  if (streamSeen && i > 4) break;
}
console.log("STREAM SEEN", streamSeen, "partialLen", partialLen);
let finalText = "";
for (let i = 0; i < 80; i++) {
  await page.waitForTimeout(300);
  const busy = await page.locator(".ngd-streamrow").count();
  if (busy === 0) {
    finalText = await page.locator(".ngd-messagearea").innerText();
    break;
  }
}
console.log("AFTER SEND messages", await page.locator(".ngd-msgrow").count(), "| reply present?", finalText.includes("路上的灯，我替你留着"), "| user present?", finalText.includes("今晚的夜风很轻"));
console.log("ERROR UI", await page.locator(".ngd-inline-error").count(), "| errors", errors.length ? errors.slice(0, 4) : "none");
const apiState = await page.evaluate(async () => { const d = await (await fetch("/api/chat?mode=chat")).json(); return { n: d.messages?.length, last: d.messages?.slice(-1)[0]?.content?.slice(0, 40), role: d.messages?.slice(-1)[0]?.role }; });
console.log("API AFTER", apiState);
await page.screenshot({ path: "/tmp/ngd-installed-chat-after-mock.png" });
await app.close();
console.log("DONE");
