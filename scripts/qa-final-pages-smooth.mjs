import { _electron as electron } from "playwright-core";
import fs from "node:fs";
const env = {
  ...process.env,
  NGPLUS_APP_SUPPORT: "/tmp/ngplus-final-pages-support",
  NGPLUS_DATA_DIR: "/tmp/ngplus-final-qa-data",
  NGPLUS_ENV_FILE: "/tmp/ngplus-final-qa-env.local",
  NGPLUS_INITIAL_PAGE: "home",
};
fs.writeFileSync("/tmp/ngplus-final-qa-env.local", "# QA env\n");
fs.rmSync("/tmp/ngplus-final-pages-support", { recursive: true, force: true });
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 300)));
await page.waitForURL(/\/desktop/, { timeout: 45000 });
await page.waitForTimeout(2600);

function stats(list) {
  const f = list.slice().sort((a, b) => a - b);
  const sum = f.reduce((x, y) => x + y, 0);
  return { n: f.length, avg: +(sum / Math.max(1, f.length)).toFixed(1), median: +(f[Math.floor(f.length * 0.5)] || 0).toFixed(1), p95: +(f[Math.floor(f.length * 0.95)] || 0).toFixed(1), max: +(f[f.length - 1] || 0).toFixed(1) };
}
await page.evaluate(() => {
  window.__ft = []; window.__lt = [];
  let last = performance.now();
  const loop = (t) => { window.__ft.push(t - last); last = t; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(Math.round(e.duration)); }).observe({ entryTypes: ["longtask"] }); } catch {}
});
await page.waitForTimeout(1200);
console.log("IDLE frames", JSON.stringify(stats(await page.evaluate(() => window.__ft.splice(0)))));
await page.locator(".ngd-messagearea").hover();
for (let i = 0; i < 14; i++) { await page.mouse.wheel(0, -460); await page.waitForTimeout(22); }
await page.waitForTimeout(180);
for (let i = 0; i < 14; i++) { await page.mouse.wheel(0, 460); await page.waitForTimeout(22); }
await page.waitForTimeout(500);
console.log("SCROLL frames", JSON.stringify(stats(await page.evaluate(() => window.__ft.splice(0)))), "longtasks", await page.evaluate(() => window.__lt.splice(0)));
const ta = page.locator(".ngd-composer-input");
await ta.click();
await page.keyboard.type("今晚想把书桌收拾干净，再写下明天最想做的三件小事。", { delay: 24 });
await page.waitForTimeout(300);
console.log("TYPE frames", JSON.stringify(stats(await page.evaluate(() => window.__ft.splice(0)))), "typed", (await ta.inputValue()).length);
await ta.fill("");

const pages = [
  ["quests", "ngd-quests", "委托告示板"], ["character", "ch-page", "你的第二份人生"], ["shop", "ngd-shop-page", "买一点仪式感"],
  ["skills", "ngd-sk-page", "让习惯长出枝桠"], ["worldbook", null, "为故事写下的设定册"], ["memory", null, "会长记得的那些小事"],
  ["records", "ngd-rec-page", "协会的旧档案"], ["masters", "ngd-mst-page", "今夜，谁在灯下等你"], ["settings", null, "协会章程"],
];
for (const [key, cls, expect] of pages) {
  const t0 = Date.now();
  await page.evaluate((h) => { location.hash = h; }, "#/" + key);
  try { await page.waitForFunction((exp) => (document.querySelector("h1")?.innerText || "").includes(exp), expect, { timeout: 6000 }); } catch {}
  await page.waitForTimeout(1100);
  const info = await page.evaluate(() => {
    const pg = document.querySelector(".ngd-page");
    return { h1: (document.querySelector("h1")?.innerText || "").replace(/\n/g, " "), cls: pg?.className || null, len: pg?.innerText.length || 0, stub: /正在重新装潢|即将开放/.test(pg?.innerText || ""), hs: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  console.log("PAGE", key, (Date.now() - t0) + "ms", JSON.stringify(info));
}
// menu command: scale up then reset
const before = await page.evaluate(() => getComputedStyle(document.querySelector(".ngd")).getPropertyValue("--ui-scale"));
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("ngd:command", "scale-up"));
await page.waitForTimeout(350);
const up = await page.evaluate(() => getComputedStyle(document.querySelector(".ngd")).getPropertyValue("--ui-scale"));
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("ngd:command", "scale-reset"));
await page.waitForTimeout(350);
const reset = await page.evaluate(() => getComputedStyle(document.querySelector(".ngd")).getPropertyValue("--ui-scale"));
console.log("SCALE CMD", before.trim(), "->", up.trim(), "->", reset.trim());
console.log("ERRORS", errors.length ? errors.slice(0, 6) : "none");
await app.close();
