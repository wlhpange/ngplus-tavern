import { _electron as electron } from "playwright-core";
import fs from "node:fs";

const exe = "/Applications/二周目协会.app/Contents/MacOS/Electron";
const env = {
  ...process.env,
  NGPLUS_APP_SUPPORT: "/tmp/ngplus-final-qa-appsupport",
  NGPLUS_DATA_DIR: "/tmp/ngplus-final-qa-data",
  NGPLUS_ENV_FILE: "/tmp/ngplus-final-qa-env.local",
  NGPLUS_INITIAL_PAGE: "home",
};
const app = await electron.launch({ executablePath: exe, args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 350)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 350)));
await page.waitForURL(/\/desktop/, { timeout: 45000 });
await page.waitForTimeout(2400);
console.log("URL", page.url(), "| TITLE", await page.title());
console.log("HOME", await page.locator(".ngd-page").getAttribute("class"), "| h1:", (await page.locator("h1").innerText()).replace(/\n/g, " "));
const menu = await app.evaluate(({ Menu }) => {
  const m = Menu.getApplicationMenu();
  return m ? m.items.map((it) => it.label + "[" + (it.submenu ? it.submenu.items.filter((s) => s.label).map((s) => s.label).join("/") : "") + "]") : null;
});
console.log("MENU", menu);
await page.screenshot({ path: "/tmp/ngd-installed-home.png" });

// --- bridge stubs
await app.evaluate(({ dialog }) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: "/tmp/ngd-installed-save.txt" });
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: ["/tmp/ngplus-final-qa-data/avatars/demo_vila.webp"] });
});
console.log("SAVE", await page.evaluate(() => window.ngd.saveTextFile("导出.txt", "来自安装版\nOK")), fs.existsSync("/tmp/ngd-installed-save.txt") && fs.readFileSync("/tmp/ngd-installed-save.txt", "utf8"));
const picked = await page.evaluate(() => window.ngd.pickAvatarFromDataDir());
console.log("PICK", picked && { name: picked.name, mime: picked.mime, b64: (picked.base64 || "").length });
await app.evaluate(({ shell }) => { globalThis.__opened = []; shell.openPath = async (p) => { globalThis.__opened.push(p); return ""; }; });
console.log("OPEN", await page.evaluate(async () => { const o = {}; for (const k of ["data","logs","env"]) o[k] = await window.ngd.openPath(k); return o; }), await app.evaluate(() => globalThis.__opened));

// --- key save + restart
const before = await page.evaluate(async () => { const d = await (await fetch("/api/settings")).json(); return { hasKey: d.hasKey, masked: d.apiKeyMasked, provider: d.provider, model: d.model }; });
console.log("SETTINGS BEFORE", before);
const t0 = Date.now();
const saveRes = await page.evaluate(() => window.ngd.saveBuiltinKey("DEEPSEEK_API_KEY", "sk-installed-qa-123456"));
console.log("SAVE KEY", saveRes, "elapsed_ms", Date.now() - t0, "env:", JSON.stringify(fs.readFileSync("/tmp/ngplus-final-qa-env.local", "utf8")));
await page.waitForTimeout(700);
const after = await page.evaluate(async () => { const r = await fetch("/api/settings"); const d = await r.json(); return { status: r.status, hasKey: d.hasKey, masked: d.apiKeyMasked }; });
console.log("SETTINGS AFTER", after);
const clearRes = await page.evaluate(() => window.ngd.saveBuiltinKey("DEEPSEEK_API_KEY", ""));
await page.waitForTimeout(500);
const cleared = await page.evaluate(async () => { const d = await (await fetch("/api/settings")).json(); return { hasKey: d.hasKey }; });
console.log("CLEAR KEY", clearRes, cleared);

// --- native accelerator navigation: Cmd+2 should reach quests via menu command
await page.keyboard.press("Meta+2");
await page.waitForTimeout(1200);
console.log("AFTER CMD+2", page.url(), "| page class", await page.locator(".ngd-page").getAttribute("class"));
await page.keyboard.press("Meta+9");
await page.waitForTimeout(1400);
console.log("AFTER CMD+9", page.url(), "| page class", await page.locator(".ngd-page").getAttribute("class"));
await page.keyboard.press("Meta+,");
await page.waitForTimeout(1000);
console.log("AFTER CMD+,", page.url(), "|", (await page.locator("h1").innerText()).replace(/\n/g, " "));
console.log("ERRORS", errors.length ? errors.slice(0, 6) : "none");
await app.close();
console.log("DONE");
