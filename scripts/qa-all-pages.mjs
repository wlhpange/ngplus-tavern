import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = process.env.NGD_BASE || "http://127.0.0.1:39002/desktop";
const OUT = process.env.NGD_OUT || "/tmp/ngd-qa-pages";
const SCALE = process.env.NGD_SCALE || "";
fs.mkdirSync(OUT, { recursive: true });
const targets = [
  ["home", "#/home"],
  ["home-chat", "#/home"],
  ["quests", "#/quests"],
  ["character", "#/character"],
  ["shop", "#/shop"],
  ["skills", "#/skills"],
  ["worldbook", "#/worldbook"],
  ["memory", "#/memory"],
  ["records", "#/records"],
  ["masters", "#/masters"],
  ["settings", "#/settings/general"],
  ["settings-model", "#/settings/model"],
  ["settings-image", "#/settings/image"],
  ["settings-data", "#/settings/data"],
];

const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--no-sandbox", "--disable-gpu", "--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 300)));
page.on("console", (m) => { if (m.type() === "error") { const t = m.text(); if (!t.includes("favicon")) errors.push("console: " + t.slice(0, 250)); } });

const results = [];
for (const [name, hash] of targets) {
  errors.length = 0;
  const before = Date.now();
  const q = SCALE ? "?scale=" + encodeURIComponent(SCALE) : "";
  await page.goto(BASE + q + hash, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);
  if (name === "home-chat") {
    // switch to chat mode via UI to avoid relying on query/localStorage
    await page.getByRole("button", { name: "酒馆" }).first().click().catch(() => {});
    await page.waitForTimeout(1400);
  }
  const info = await page.evaluate(() => {
    const pg = document.querySelector(".ngd-page");
    const main = document.querySelector(".ngd-main") || document.body;
    const bodyText = (pg?.innerText || "").slice(0, 300);
    const stub = pg ? /正在重新装潢|即将开放|正在布置对话桌/.test(pg.innerText) : true;
    return {
      page: pg?.className || null,
      h1: (document.querySelector("h1")?.innerText || "").replace(/\n/g, " ").slice(0, 80),
      stub,
      hscroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      mainHscroll: main.scrollWidth - main.clientWidth,
      textLen: pg?.innerText.length || 0,
      buttons: pg?.querySelectorAll("button").length || 0,
      snippet: bodyText.replace(/\n/g, " | ").slice(0, 140),
    };
  });
  await page.screenshot({ path: OUT + "/" + name + ".png" });
  results.push({ name, ms: Date.now() - before, ...info, errors: errors.slice(0, 4) });
  console.log(JSON.stringify(results[results.length - 1]));
}
fs.writeFileSync(OUT + "/result.json", JSON.stringify(results, null, 2));
await browser.close();
