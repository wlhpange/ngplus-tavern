import { chromium } from "playwright-core";

const url = process.argv[2] ?? "http://127.0.0.1:39002/desktop";
const out = process.argv[3] ?? "/tmp/ngd-shot.png";
const wait = Number(process.argv[4] ?? 1600);
const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu", "--hide-scrollbars"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
page.on("console", (m) => { if (m.type() === "error") console.error("[console]", m.text()); });
page.on("pageerror", (e) => console.error("[pageerror]", e.message));
await page.goto(url, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(wait);
await page.screenshot({ path: out });
console.log("saved", out, await page.title());
await browser.close();
