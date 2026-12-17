import { chromium } from "playwright-core";
const BASE = "http://127.0.0.1:39002";
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--no-sandbox", "--disable-gpu"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const longName = "长夜灯下替旧友守门并收藏星象牌与旧信件与永不熄灭的夜航灯的看守人";
console.log("nameLen", longName.length);
const created = await (await context.request.post(BASE + "/api/masters/create", { data: { card: { name: longName, description: "用来验证超长名字在 2 列卡片里不会撑破版面的临时会长。", firstMes: "灯还亮着。" } } })).json();
console.log("created", created.masterId);
const page = await context.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));
try {
  await page.goto(BASE + "/desktop#/masters", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".ngd-mst-card", { timeout: 30000 });
  await page.waitForTimeout(900);
  const m = await page.evaluate((name) => {
    const card = [...document.querySelectorAll(".ngd-mst-card")].find((c) => (c.textContent ?? "").includes(name));
    const b = document.querySelector(".ngd-mst-body");
    if (!card) return null;
    const r = card.getBoundingClientRect();
    const nm = card.querySelector(".ngd-mst-name")?.getBoundingClientRect();
    return { cardW: Math.round(r.width), cardH: Math.round(r.height), nameW: nm ? Math.round(nm.width) : null, nameH: nm ? Math.round(nm.height) : null, scrollW: b?.scrollWidth, clientW: b?.clientWidth, docW: document.documentElement.scrollWidth, innerW: innerWidth };
  }, longName);
  console.log("LONG", JSON.stringify(m));
  await page.locator(".ngd-mst-card", { hasText: longName }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: "/tmp/mst-shots/20-long-name.png" });
} finally {
  await context.request.post(BASE + "/api/masters/delete", { data: { masterId: created.masterId } });
  await context.request.post(BASE + "/api/masters/activate", { data: { masterId: "master_vila" } });
  console.log("cleanup done, errors:", errs.length);
  await browser.close();
}
