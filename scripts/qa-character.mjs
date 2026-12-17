import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = "http://127.0.0.1:39002/desktop#/character";
const API = "http://127.0.0.1:39002";
const OUT = "/tmp";
const results = [];
let failed = 0;

function check(name, ok, extra = "") {
  results.push({ name, ok: Boolean(ok), extra });
  if (!ok) failed += 1;
  console.log((ok ? "PASS " : "FAIL ") + name + (extra ? " :: " + extra : ""));
}

const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});

async function makePage(init) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  return { ctx, page, errors };
}
const waitRows = (page, n) => page.waitForFunction((nn) => document.querySelectorAll(".ch-billrow").length === nn, n, { timeout: 25000 });
const text = async (page, sel) => (await page.locator(sel).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
const overflowReport = (page) => page.evaluate(() => {
  const body = document.querySelector(".ngd-pagebody");
  const bad = [];
  for (const el of document.querySelectorAll(".ch-page *")) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    if (el.closest(".ngd-scroll") && el === document.querySelector(".ngd-pagebody")) continue;
    if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX === "visible") {
      bad.push({ tag: el.tagName, cls: typeof el.className === "string" ? el.className : "", sw: el.scrollWidth, cw: el.clientWidth });
    }
  }
  const cards = Array.from(document.querySelectorAll(".ch-card, .ch-hero")).map((el) => {
    const r = el.getBoundingClientRect();
    return { cls: el.className, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
  });
  return {
    bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth,
    docScrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
    bodyScrollHeight: body.scrollHeight, bodyClientHeight: body.clientHeight,
    bad, cards,
  };
});

// ===========================================================================
// A. Default render + structure + overflow
// ===========================================================================
{
  const { ctx, page, errors } = await makePage();
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".ch-hero", { timeout: 20000 });
  await waitRows(page, 10);
  await page.waitForTimeout(300);

  check("A1 title", (await page.locator("h1.ngd-title").innerText()).trim() === "你的第二份人生");
  check("A2 kicker", (await page.locator(".ngd-pagehead .ngd-kicker").innerText()).replace(/\s+/g, " ").includes("THE ARCHIVE · 冒险者档案"));
  check("A3 header badges", JSON.stringify(await text(page, ".ch-headactions .ngd-badge")) === JSON.stringify(["E 级", "Lv.8"]), JSON.stringify(await text(page, ".ch-headactions .ngd-badge")));
  check("A4 one export menu button", (await page.locator('button[aria-haspopup="menu"]').count()) === 1);
  check("A5 export button label", (await page.locator('button[aria-haspopup="menu"]').innerText()).includes("导出账单"));
  const exportLeaves = await page.evaluate(() => Array.from(document.querySelectorAll(".ch-page *")).filter((e) => e.children.length === 0 && (e.textContent || "").includes("导出")).map((e) => (e.textContent || "").trim()));
  check("A6 only one export control text", exportLeaves.length === 1, JSON.stringify(exportLeaves));
  check("A7 no export anchors", (await page.locator('a[href*="settlements"]').count()) === 0);

  check("A8 seal rank E", (await page.locator(".ch-seal-letter").innerText()).trim() === "E");
  check("A9 level Lv.8", (await page.locator(".ch-lv").innerText()).trim() === "Lv.8");
  check("A10 gold 1,350", (await page.locator(".ch-goldnum").innerText()).trim() === "1,350");
  check("A11 rank chips = 7", (await page.locator(".ch-rankchip").count()) === 7);
  check("A12 active rank chip E", (await page.locator(".ch-rankchip.is-active b").innerText()).trim() === "E");
  check("A13 passed rank chip F", (await page.locator(".ch-rankchip.is-passed b").allInnerTexts()).join(",") === "F");
  const breakline = (await page.locator(".ch-breakline").innerText()).replace(/\s+/g, " ");
  check("A14 breakthrough text", breakline.includes("下一次突破") && breakline.includes("E") && breakline.includes("D") && breakline.includes("还需 2 级"), breakline);
  check("A15 month stats", JSON.stringify(await text(page, ".ch-monthgrid strong")) === JSON.stringify(["+480", "-880", "10"]), JSON.stringify(await text(page, ".ch-monthgrid strong")));
  check("A16 two hero shortcuts only", JSON.stringify(await text(page, ".ch-hero .ngd-btn")) === JSON.stringify(["去商店", "技能树 · 2/4"]), JSON.stringify(await text(page, ".ch-hero .ngd-btn")));

  check("A17 radar svg", (await page.locator("svg.ch-radar-svg").count()) === 1);
  check("A18 radar rings = 4", (await page.locator(".ch-radar-ring").count()) === 4);
  check("A19 radar axes = 6", (await page.locator(".ch-radar-axis").count()) === 6);
  check("A20 radar labels = 6", (await page.locator(".ch-radar-labelname").count()) === 6);
  check("A21 radar center Lv.8", ((await page.locator(".ch-radar-center").textContent()) || "").trim() === "Lv.8");
  check("A22 attrs rows = 6", (await page.locator(".ch-attrrow").count()) === 6);
  check("A23 attr diff first = 差 110", (await page.locator(".ch-attrdiff").first().innerText()).trim() === "差 110");

  check("A24 weekly name", (await page.locator(".ch-weekly-name").innerText()).trim() === "勤勉之证");
  const wkProg = (await page.locator(".ch-weekly-progress").innerText()).replace(/\s+/g, " ").trim();
  check("A25 weekly progress 0 / 3", /^0\s*\/\s*3$/.test(wkProg), wkProg);
  check("A26 weekly steps = 3", (await page.locator(".ch-weekly-step").count()) === 3);
  const wkReward = (await page.locator(".ch-weekly-reward").innerText()).replace(/\s+/g, " ");
  check("A27 weekly reward", wkReward.includes("100 金币") && wkReward.includes("一盏热茶 ×2") && wkReward.includes("达标自动入袋"), wkReward);

  check("A28 achievements = 14", (await page.locator(".ch-achitem").count()) === 14);
  check("A29 all locked in demo", (await page.locator(".ch-achitem.is-locked").count()) === 14);
  check("A30 hidden = 2", (await page.locator(".ch-achitem.is-hidden").count()) === 2);
  check("A31 ach summary 0 / 14", (await page.locator(".ch-achcount").innerText()).replace(/\s+/g, " ").trim() === "0 / 14");
  check("A32 titles = 3", JSON.stringify(await text(page, ".ch-titlename")) === JSON.stringify(["七日不熄", "创造 Lv3", "突破徽记 · E"]), JSON.stringify(await text(page, ".ch-titlename")));
  check("A33 skills 2 / 4", (await page.locator(".ch-skills-count").innerText()).replace(/\s+/g, " ").trim() === "2 / 4");
  check("A34 skill pips on = 2", (await page.locator(".ch-skillpips i.is-on").count()) === 2);

  check("A35 bill rows = 10", (await page.locator(".ch-billrow").count()) === 10);
  check("A36 bill chips = 7", (await page.locator(".ch-chip").count()) === 7);
  const rowTexts = await text(page, ".ch-billrow");
  check("A37 review row", rowTexts[0].includes("收获复核") && rowTexts[0].includes("+12 XP") && rowTexts[0].includes("创造 +12") && rowTexts[0].includes("复核理由"), rowTexts[0]);
  check("A38 partial quest row", rowTexts[2].includes("完成度 60%") && rowTexts[2].includes("+34 XP") && rowTexts[2].includes("+19 金币") && rowTexts[2].includes("备注"), rowTexts[2]);
  const purchaseRow = rowTexts.find((t) => t.includes("商店购买")) || "";
  check("A39 purchase row", purchaseRow.includes("-1,200 金币") && !purchaseRow.includes("XP"), purchaseRow);
  const giftRow = rowTexts.find((t) => t.includes("礼物赠送")) || "";
  check("A40 gift row", giftRow.includes("-50 金币") && giftRow.includes("交情更进一步"), giftRow);
  const rewardItemRow = rowTexts.find((t) => t.includes("整理本月账单")) || "";
  check("A41 quest reward item label = 物品", rewardItemRow.includes("物品") && rewardItemRow.includes("一盏热茶") && !rewardItemRow.includes("送出"), rewardItemRow);
  check("A42 bill end note", (await page.locator(".ch-billend").innerText()).includes("本页共 10 笔"));
  check("A43 no 即将开放 placeholder", !(await page.locator(".ch-page").innerText()).includes("即将开放"));

  const ov = await overflowReport(page);
  check("A44 body no horizontal overflow", ov.bodyScrollWidth === ov.bodyClientWidth, JSON.stringify({ sw: ov.bodyScrollWidth, cw: ov.bodyClientWidth }));
  check("A45 doc no horizontal overflow", ov.docScrollWidth <= ov.innerWidth, JSON.stringify({ sw: ov.docScrollWidth, iw: ov.innerWidth }));
  check("A46 no overflowing visible elements", ov.bad.length === 0, JSON.stringify(ov.bad.slice(0, 8)));
  check("A47 cards within viewport horizontally", ov.cards.every((c) => c.left >= 236 && c.right <= 1440), JSON.stringify(ov.cards.map((c) => [c.left, c.right])));
  check("A48 no console/page errors", errors.length === 0, JSON.stringify(errors));
  await page.screenshot({ path: OUT + "/character-1440-top.png" });
  console.log("INFO page height", ov.bodyScrollHeight);

  // ---- export menu ----
  const exportBtn = page.locator('button[aria-haspopup="menu"]');
  await exportBtn.click();
  await page.locator(".ch-exportmenu").waitFor({ state: "visible" });
  check("A49 export menu has 2 items", (await page.locator(".ch-exportitem").count()) === 2);
  check("A50 export menu labels", JSON.stringify(await text(page, ".ch-exportitem b")) === JSON.stringify(["导出 CSV", "导出 Markdown"]), JSON.stringify(await text(page, ".ch-exportitem b")));
  const menuBox = await page.locator(".ch-exportmenu").boundingBox();
  check("A51 export menu inside viewport", !!menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= 1440 && menuBox.y >= 0 && menuBox.y + menuBox.height <= 900, JSON.stringify(menuBox));
  await page.waitForTimeout(280);
  await page.screenshot({ path: OUT + "/character-export-menu.png" });
  await page.locator(".ngd-title").click();
  await page.waitForTimeout(120);
  check("A52 menu closes on outside click", (await page.locator(".ch-exportmenu").count()) === 0);
  await exportBtn.click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
  check("A53 menu closes on Escape", (await page.locator(".ch-exportmenu").count()) === 0);

  // ---- CSV export via Blob download (window.ngd missing in browser) ----
  check("A54 window.ngd absent in browser", await page.evaluate(() => typeof window.ngd === "undefined"));
  await exportBtn.click();
  const dlPromise = page.waitForEvent("download", { timeout: 10000 });
  await page.locator(".ch-exportitem", { hasText: "导出 CSV" }).click();
  const dl = await dlPromise;
  const csvName = dl.suggestedFilename();
  await dl.saveAs(OUT + "/character-export.csv");
  const csv = fs.readFileSync(OUT + "/character-export.csv", "utf8");
  check("A55 csv filename", /^ngplus-settlements-\d{4}-\d{2}-\d{2}\.csv$/.test(csvName), csvName);
  check("A56 csv content header", csv.includes("时间,类型,委托,XP,金币,属性,备注"));
  check("A57 csv content 10 rows", csv.trim().split(/\r?\n/).length === 11, String(csv.trim().split(/\r?\n/).length));
  check("A58 csv has 收获复核", csv.includes("收获复核"));
  await page.locator(".ngd-toast", { hasText: "账单已导出。" }).first().waitFor({ timeout: 5000 });
  check("A59 csv toast", (await page.locator(".ngd-toast", { hasText: "账单已导出。" }).count()) >= 1);
  await page.waitForFunction(() => {
    const b = document.querySelector('button[aria-haspopup="menu"]');
    return b && !b.disabled && (b.textContent || "").includes("导出账单");
  });

  // ---- Markdown export via window.ngd.saveTextFile (preferred) ----
  await page.evaluate(() => {
    window.__saved = null;
    window.ngd = {
      isDesktop: true,
      platform: "test",
      saveTextFile: async (name, content) => { window.__saved = { name, content }; return true; },
    };
  });
  await exportBtn.click();
  await page.locator(".ch-exportitem", { hasText: "导出 Markdown" }).click();
  await page.waitForFunction(() => window.__saved !== null, null, { timeout: 10000 });
  const saved = await page.evaluate(() => window.__saved);
  check("A60 ngd saveTextFile preferred for md", /^ngplus-settlements-\d{4}-\d{2}-\d{2}\.md$/.test(saved.name), saved.name);
  check("A61 md content", saved.content.includes("# 二周目协会 · 结算流水") && saved.content.includes("共 10 条"));
  await page.locator(".ngd-toast", { hasText: "Markdown 账单已导出。" }).first().waitFor({ timeout: 5000 });
  check("A62 md toast", (await page.locator(".ngd-toast", { hasText: "Markdown 账单已导出。" }).count()) >= 1);

  // cancel path
  await page.evaluate(() => { window.ngd.saveTextFile = async () => false; });
  await exportBtn.click();
  await page.locator(".ch-exportitem", { hasText: "导出 CSV" }).click();
  await page.locator(".ngd-toast", { hasText: "已取消导出。" }).first().waitFor({ timeout: 5000 });
  check("A63 cancel toast", (await page.locator(".ngd-toast", { hasText: "已取消导出。" }).count()) >= 1);

  // ---- filters ----
  const reqs = [];
  page.on("request", (r) => { if (r.url().includes("/api/character/settlements?")) reqs.push(r.url()); });
  const waitResp = (part) => page.waitForResponse((r) => r.url().includes("/api/character/settlements?") && r.url().includes(part) && !r.url().includes("format="), { timeout: 10000 });
  let rp = waitResp("kinds=purchase");
  await page.locator(".ch-chip", { hasText: "购买" }).click();
  await rp;
  await waitRows(page, 1);
  check("A64 purchase filter rows = 1", (await page.locator(".ch-billrow").count()) === 1);
  check("A65 purchase filter row content", (await page.locator(".ch-billrow").innerText()).includes("-1,200 金币"));
  check("A66 purchase request kinds", reqs.some((u) => u.includes("kinds=purchase")));

  rp = waitResp("kinds=title_grant");
  await page.locator(".ch-chip", { hasText: "称号" }).click();
  await rp;
  await page.locator(".ngd-empty-title", { hasText: "这个筛选下还没有记录" }).waitFor({ timeout: 8000 });
  check("A67 empty filter state", (await page.locator(".ch-billrow").count()) === 0);
  await page.screenshot({ path: OUT + "/character-bill-empty.png" });

  rp = waitResp("kinds=quest_complete");
  await page.locator(".ch-chip", { hasText: "委托" }).click();
  await rp;
  await waitRows(page, 7);
  check("A68 quest filter rows = 7", (await page.locator(".ch-billrow").count()) === 7);
  check("A69 quest filter kinds param", reqs.some((u) => u.includes("kinds=quest_complete%2Cmainline_complete") || u.includes("kinds=quest_complete,mainline_complete")));

  rp = waitResp("kinds=review_adjustment");
  await page.locator(".ch-chip", { hasText: "复核" }).click();
  await rp;
  await waitRows(page, 1);
  check("A70 review filter rows = 1", (await page.locator(".ch-billrow").innerText()).includes("收获复核"));

  rp = waitResp("limit=30");
  await page.locator(".ch-chip", { hasText: "全部" }).click();
  await rp;
  await waitRows(page, 10);
  check("A71 back to all = 10 rows", (await page.locator(".ch-billrow").count()) === 10);

  // rapid switching should settle on the last filter
  await page.locator(".ch-chip", { hasText: "购买" }).click();
  await page.locator(".ch-chip", { hasText: "复核" }).click();
  await waitRows(page, 1);
  await page.waitForTimeout(350);
  check("A72 rapid filter switch settles on review", (await page.locator(".ch-billrow").innerText()).includes("收获复核"));
  await page.locator(".ch-chip", { hasText: "全部" }).click();
  await waitRows(page, 10);

  // ---- nav shortcuts ----
  await page.locator(".ch-hero .ngd-btn", { hasText: "去商店" }).click();
  await page.waitForFunction(() => window.location.hash === "#/shop", null, { timeout: 5000 });
  check("A73 shop shortcut navigates", (await page.evaluate(() => window.location.hash)) === "#/shop");
  await page.goBack();
  await page.waitForSelector(".ch-hero", { timeout: 10000 });
  await waitRows(page, 10);
  await page.locator(".ch-hero .ngd-btn", { hasText: "技能树" }).click();
  await page.waitForFunction(() => window.location.hash === "#/skills", null, { timeout: 5000 });
  check("A74 skills shortcut navigates", (await page.evaluate(() => window.location.hash)) === "#/skills");
  await page.goBack();
  await page.waitForSelector(".ch-hero", { timeout: 10000 });
  check("A75 no console/page errors after interactions", errors.length === 0, JSON.stringify(errors));
  await ctx.close();
}

// ===========================================================================
// B. Text scale 140% at 1440x900
// ===========================================================================
{
  const { ctx, page, errors } = await makePage(() => { window.localStorage.setItem("ngplus.desktop.textScale", "1.4"); });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".ch-hero", { timeout: 20000 });
  await waitRows(page, 10);
  await page.waitForTimeout(300);
  const scale = await page.evaluate(() => getComputedStyle(document.querySelector(".ngd")).getPropertyValue("--ui-scale").trim());
  check("B1 ui-scale = 1.4", scale === "1.4", scale);
  const ov = await overflowReport(page);
  check("B2 scale140 no body horizontal overflow", ov.bodyScrollWidth === ov.bodyClientWidth, JSON.stringify({ sw: ov.bodyScrollWidth, cw: ov.bodyClientWidth }));
  check("B3 scale140 no overflowing visible elements", ov.bad.length === 0, JSON.stringify(ov.bad.slice(0, 10)));
  const clipped = await page.evaluate(() => Array.from(document.querySelectorAll(".ch-btn, .ch-hero .ngd-btn, .ch-chip, .ch-exportbtn, .ch-rankchip, .ch-titleitem, .ch-achitem, .ch-billrow")).filter((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).map((el) => ({ cls: el.className, sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight })));
  check("B4 scale140 no clipped controls", clipped.length === 0, JSON.stringify(clipped.slice(0, 10)));
  await page.screenshot({ path: OUT + "/character-1440-scale140.png" });
  await page.locator('button[aria-haspopup="menu"]').click();
  const mb = await page.locator(".ch-exportmenu").boundingBox();
  check("B5 scale140 export menu in viewport", !!mb && mb.x >= 0 && mb.x + mb.width <= 1440 && mb.y + mb.height <= 900, JSON.stringify(mb));
  await page.keyboard.press("Escape");
  await page.evaluate(() => { document.querySelector(".ngd-pagebody").scrollTop = 660; });
  await page.waitForTimeout(250);
  await page.screenshot({ path: OUT + "/character-1440-scale140-mid.png" });
  check("B6 scale140 no console errors", errors.filter((e) => !e.startsWith("console: Failed to load resource")).length === 0, JSON.stringify(errors));
  await ctx.close();
}

// ===========================================================================
// C. Load more (mocked pagination) + load-more error + retry
// ===========================================================================
{
  const real = await (await fetch(API + "/api/character/settlements?limit=30")).json();
  const { ctx, page, errors } = await makePage();
  let failBefore = true;
  const seen = [];
  await page.route("**/api/character/settlements*", async (route) => {
    const u = new URL(route.request().url());
    if (u.searchParams.get("format")) return route.continue();
    seen.push(u.search);
    const before = u.searchParams.get("before");
    if (before) {
      if (failBefore) return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ settlements: real.settlements.slice(4), hasMore: false, nextBefore: null }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ settlements: real.settlements.slice(0, 4), hasMore: true, nextBefore: 12345 }) });
  });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".ch-hero", { timeout: 20000 });
  await waitRows(page, 4);
  check("C1 first page rows = 4", (await page.locator(".ch-billrow").count()) === 4);
  const moreBtn = page.locator(".ch-billfoot .ngd-btn", { hasText: "加载更早" });
  check("C2 load more button visible", (await moreBtn.count()) === 1);
  await moreBtn.click();
  await page.locator(".ch-billwarn").waitFor({ state: "visible", timeout: 8000 });
  check("C3 load more error keeps rows", (await page.locator(".ch-billrow").count()) === 4);
  check("C4 load more error text", (await page.locator(".ch-billwarn").innerText()).includes("更早的账页没能翻出来"));
  check("C5 before param sent", seen.some((s) => s.includes("before=12345")));
  await page.screenshot({ path: OUT + "/character-loadmore-error.png" });
  failBefore = false;
  await page.locator(".ch-billwarn .ngd-btn", { hasText: "重试" }).click();
  await waitRows(page, 10);
  check("C6 retry load more appends to 10", (await page.locator(".ch-billrow").count()) === 10);
  check("C7 load more button gone", (await page.locator(".ch-billfoot .ngd-btn").count()) === 0);
  check("C8 bill end note after load more", (await page.locator(".ch-billend").innerText()).includes("本页共 10 笔"));
  check("C9 no page errors", errors.filter((e) => e.startsWith("pageerror")).length === 0, JSON.stringify(errors));
  await page.screenshot({ path: OUT + "/character-loadmore.png" });
  await ctx.close();
}

// ===========================================================================
// D. Error / loading states
// ===========================================================================
{
  // D1: /api/character fails -> page-level error empty state -> retry recovers
  const { ctx, page, errors } = await makePage();
  let failChar = true;
  await page.route("**/api/character", async (route) => {
    if (failChar) return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    return route.continue();
  });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".ch-errorwrap", { timeout: 15000 });
  check("D1 character error title", (await page.locator(".ch-errorwrap .ngd-empty-title").innerText()).includes("档案没有打开"));
  check("D2 character error text", (await page.locator(".ch-errorwrap .ngd-empty-text").innerText()).includes("档案没能取出来"));
  await page.screenshot({ path: OUT + "/character-error.png" });
  failChar = false;
  await page.locator(".ch-errorwrap .ngd-btn", { hasText: "重新加载" }).click();
  await page.waitForSelector(".ch-hero", { timeout: 15000 });
  await waitRows(page, 10);
  check("D3 retry recovers character", (await page.locator(".ch-lv").innerText()).trim() === "Lv.8");
  await ctx.close();

  // D4: settlements fails -> bill error -> retry recovers
  const p2 = await makePage();
  let failBill = true;
  await p2.page.route("**/api/character/settlements*", async (route) => {
    if (failBill) return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    return route.continue();
  });
  await p2.page.goto(BASE, { waitUntil: "domcontentloaded" });
  await p2.page.waitForSelector(".ch-hero", { timeout: 20000 });
  await p2.page.waitForSelector(".ch-billerror", { timeout: 10000 });
  check("D4 bill error title", (await p2.page.locator(".ch-billerror-title").innerText()).includes("账本没能取出来"));
  await p2.page.screenshot({ path: OUT + "/character-bill-error.png" });
  failBill = false;
  await p2.page.locator(".ch-billerror .ngd-btn", { hasText: "重新加载" }).click();
  await waitRows(p2.page, 10);
  check("D5 bill retry recovers rows", (await p2.page.locator(".ch-billrow").count()) === 10);
  await p2.ctx.close();

  // D6: bill loading skeleton (delayed settlements)
  const p3 = await makePage();
  await p3.page.route("**/api/character/settlements*", async (route) => {
    await new Promise((r) => setTimeout(r, 1400));
    return route.continue();
  });
  await p3.page.goto(BASE, { waitUntil: "domcontentloaded" });
  await p3.page.waitForSelector(".ch-hero", { timeout: 20000 });
  await p3.page.waitForSelector(".ch-billskel", { timeout: 5000 });
  check("D6 bill skeleton visible", (await p3.page.locator(".ch-billskel").count()) === 1);
  await p3.page.screenshot({ path: OUT + "/character-bill-loading.png" });
  await waitRows(p3.page, 10);
  check("D7 bill skeleton resolves", (await p3.page.locator(".ch-billskel").count()) === 0);
  await p3.ctx.close();

  // D8: page-level loading skeleton (shell character 500 -> page fetch delayed)
  const p4 = await makePage();
  let charCalls = 0;
  await p4.page.route("**/api/character", async (route) => {
    charCalls += 1;
    if (charCalls === 1) return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    await new Promise((r) => setTimeout(r, 1400));
    return route.continue();
  });
  await p4.page.goto(BASE, { waitUntil: "domcontentloaded" });
  await p4.page.waitForSelector(".ch-loading", { timeout: 8000 });
  check("D8 character skeleton visible", (await p4.page.locator(".ch-loading .ngd-loading").innerText()).includes("正在翻开你的冒险者档案"));
  await p4.page.screenshot({ path: OUT + "/character-loading.png" });
  await p4.page.waitForSelector(".ch-hero", { timeout: 15000 });
  check("D9 character skeleton resolves", (await p4.page.locator(".ch-hero").count()) === 1);
  await p4.ctx.close();
}

// ===========================================================================
// E. Alternate data state (owned achievements, max rank, claimed weekly, no titles)
// ===========================================================================
{
  const base = await (await fetch(API + "/api/character")).json();
  const alt = JSON.parse(JSON.stringify(base));
  alt.rankBadge = { current: "S", next: null };
  alt.rank = "S";
  alt.titles = [];
  alt.weeklyBoss.claimed = true;
  alt.weeklyBoss.progress = alt.weeklyBoss.target;
  alt.monthSummary = { xp: 1234, gold: 560, count: 23 };
  alt.achievements = alt.achievements.map((a, i) => (i < 3 ? { ...a, owned: true, unlockedAt: 1797000000000 + i * 86400000 } : a));
  alt.achievementSummary = { owned: 3, total: alt.achievements.length };
  alt.skillSummary = { owned: alt.skillSummary.total, total: alt.skillSummary.total };
  const { ctx, page, errors } = await makePage();
  await page.route("**/api/character", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(alt) }));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".ch-hero", { timeout: 20000 });
  await waitRows(page, 10);
  check("E1 owned achievement cards = 3", (await page.locator(".ch-achitem.is-owned").count()) === 3);
  check("E2 owned check + date", (await page.locator(".ch-achcheck").count()) === 3 && (await page.locator(".ch-achdate").count()) === 3);
  check("E3 ach summary 3 / 14", (await page.locator(".ch-achcount").innerText()).replace(/\s+/g, " ").trim() === "3 / 14");
  check("E4 max rank text", (await page.locator(".ch-breakline").innerText()).replace(/\s+/g, " ").includes("已达最高评级 S · 突破圆满"));
  check("E5 claimed weekly", (await page.locator(".ch-weekly .ngd-badge").innerText()).trim() === "已达成" && (await page.locator(".ch-weekly-step.is-on").count()) === 3);
  check("E6 no titles empty text", (await page.locator(".ch-titles .ch-emptyline").innerText()).includes("还没有称号"));
  check("E7 all skills lit", (await page.locator(".ch-skillpips i.is-on").count()) === 4);
  check("E8 positive month gold", (await page.locator(".ch-monthgrid strong").nth(1).innerText()).trim() === "+560");
  const ov = await overflowReport(page);
  check("E9 alt state no overflow", ov.bad.length === 0, JSON.stringify(ov.bad.slice(0, 6)));
  check("E10 alt state no page errors", errors.filter((e) => e.startsWith("pageerror")).length === 0, JSON.stringify(errors));
  await page.evaluate(() => { document.querySelector(".ngd-pagebody").scrollTop = 690; });
  await page.waitForTimeout(250);
  await page.screenshot({ path: OUT + "/character-alt-state.png" });
  await ctx.close();
}

// ===========================================================================
// F. 1280x800 sanity (narrower desktop window)
// ===========================================================================
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".ch-hero", { timeout: 20000 });
  await waitRows(page, 10);
  const ov = await page.evaluate(() => {
    const body = document.querySelector(".ngd-pagebody");
    const bad = [];
    for (const el of document.querySelectorAll(".ch-page *")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX === "visible") bad.push({ cls: el.className, sw: el.scrollWidth, cw: el.clientWidth });
    }
    return { sw: body.scrollWidth, cw: body.clientWidth, bad, doc: document.documentElement.scrollWidth };
  });
  check("F1 1280 body no overflow", ov.sw === ov.cw, JSON.stringify(ov));
  check("F2 1280 no overflowing elements", ov.bad.length === 0, JSON.stringify(ov.bad.slice(0, 8)));
  await page.screenshot({ path: OUT + "/character-1280.png" });
  check("F3 1280 no console errors", errors.length === 0, JSON.stringify(errors));
  await ctx.close();
}

await browser.close();
console.log("\n==== SUMMARY ====");
console.log("total", results.length, "failed", failed);
if (failed) console.log(results.filter((r) => !r.ok).map((r) => r.name + " :: " + r.extra).join("\n"));
fs.writeFileSync(OUT + "/character-qa-results.json", JSON.stringify(results, null, 2));
process.exit(failed ? 1 : 0);
