import { _electron as electron } from "playwright-core";
import fs from "node:fs";
const env = {
  ...process.env,
  NGPLUS_APP_SUPPORT: "/tmp/ngplus-final-ui-support",
  NGPLUS_DATA_DIR: "/tmp/ngplus-final-qa-data",
  NGPLUS_ENV_FILE: "/tmp/ngplus-final-qa-env.local",
  NGPLUS_INITIAL_PAGE: "settings",
  NGPLUS_INITIAL_TAB: "model",
};
fs.writeFileSync("/tmp/ngplus-final-qa-env.local", "# QA env\n");
fs.rmSync("/tmp/ngplus-final-ui-support", { recursive: true, force: true });
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 300)));
await page.waitForURL(/\/desktop/, { timeout: 45000 });
await page.waitForTimeout(2400);
console.log("URL", page.url());
console.log("BRIDGE NOTICE:", await page.locator("text=网页预览模式").count());
const keyInput = page.locator(".ngd-set-keyfield input[type=password]");
console.log("keyInput count:", await keyInput.count(), "disabled", await keyInput.isDisabled());
await keyInput.fill("sk-ui-key-abcdef123456");
await page.getByRole("button", { name: "保存并应用" }).click();
let state = null;
for (let i = 0; i < 30; i++) {
  await page.waitForTimeout(400);
  state = await page.evaluate(async () => { const d = await (await fetch("/api/settings")).json(); return { hasKey: d.hasKey, masked: d.apiKeyMasked }; });
  if (state.hasKey) break;
}
console.log("AFTER UI SAVE:", state, "env:", JSON.stringify(fs.readFileSync("/tmp/ngplus-final-qa-env.local", "utf8")));
await page.waitForTimeout(700);
console.log("UI has 清除本机 Key:", await page.getByRole("button", { name: "清除本机 Key" }).count());
await page.screenshot({ path: "/tmp/ngd-installed-settings-model.png" });
if (await page.getByRole("button", { name: "清除本机 Key" }).count()) {
  await page.getByRole("button", { name: "清除本机 Key" }).click();
  await page.waitForTimeout(500);
  console.log("CONFIRM TITLE:", await page.locator(".ngd-modal-title").innerText().catch(() => "none"));
  await page.screenshot({ path: "/tmp/ngd-installed-settings-clear-confirm.png" });
  await page.getByRole("button", { name: "清除 Key" }).click();
  for (let i = 0; i < 25; i++) {
    await page.waitForTimeout(400);
    state = await page.evaluate(async () => { const d = await (await fetch("/api/settings")).json(); return { hasKey: d.hasKey, masked: d.apiKeyMasked }; });
    if (!state.hasKey) break;
  }
  console.log("AFTER UI CLEAR:", state, "env:", JSON.stringify(fs.readFileSync("/tmp/ngplus-final-qa-env.local", "utf8")));
}
console.log("ERRORS:", errors.length ? errors.slice(0, 6) : "none");
await app.close();
