import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const BASE = "http://127.0.0.1:39002";
const SHOT = "/tmp/qa-shop-skills";
fs.mkdirSync(SHOT, { recursive: true });

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const realShop = await (await fetch(BASE + "/api/shop")).json();
const realSkills = await (await fetch(BASE + "/api/skills")).json();
const clone = (v) => JSON.parse(JSON.stringify(v));

/** 固定一份与种子演示档一致的商店 / 技能快照，避免与并发演示操作互相干扰。 */
function shopFixture() {
  const d = clone(realShop);
  d.gold = 1350;
  d.level = 8;
  d.rank = "E";
  d.intimacy = { stage: 2, label: "熟络", points: 58 };
  const set = (key, patch) => {
    const it = d.items.find((i) => i.key === key);
    if (it) Object.assign(it, patch);
  };
  set("rest_scroll", { count: 0, discount: null, unlocked: true, unlockHint: null });
  set("gift_tea", { count: 2, discount: null, unlocked: true, unlockHint: null });
  set("gift_book", { count: 1, discount: null, unlocked: true, unlockHint: null });
  set("gift_sweet", { count: 0, discount: null, unlocked: true, unlockHint: null });
  set("gift_pocket_watch", { count: 0, discount: null, unlocked: false, unlockHint: "需要 Lv.10" });
  set("gift_music_box", { count: 0, discount: null, unlocked: true, unlockHint: null });
  set("gift_star_chart", { count: 0, discount: null, unlocked: false, unlockHint: "需要 评级 C（突破解锁）" });
  return d;
}

function skillsFixture() {
  const d = clone(realSkills);
  const ownedKeys = ["early_bird", "checkin_boon"];
  d.gold = 1350;
  d.totalLevel = 8;
  d.skills = d.skills.map((s) => ({
    ...s,
    owned: ownedKeys.includes(s.key),
    levelOk: 8 >= s.min_level,
    affordable: 1350 >= s.cost_gold,
  }));
  return d;
}

let failures = 0;
function check(name, cond, extra = "") {
  if (cond) console.log("  PASS " + name + (extra ? " — " + extra : ""));
  else {
    failures++;
    console.log("  FAIL " + name + (extra ? " — " + extra : ""));
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--no-sandbox", "--disable-gpu", "--hide-scrollbars"],
});

function watch(page) {
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  return errors;
}

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = watch(page);
  return { ctx, page, errors };
}
const NETWORK_NOISE = /Failed to load resource|net::ERR|the server responded with a status/;
function appErrors(errors) {
  return errors.filter((e) => !NETWORK_NOISE.test(e));
}

async function layoutAudit(page, rootSelector) {
  return page.evaluate((rootSel) => {
    const root = document.querySelector(rootSel);
    const body = root?.querySelector(".ngd-pagebody");
    const all = root ? Array.from(root.querySelectorAll("*")) : [];
    const offscreen = [];
    const clipped = [];
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > window.innerWidth + 1 || r.left < 0)) {
        offscreen.push(el.className + " " + Math.round(r.left) + ">" + Math.round(r.right));
      }
      const cs = getComputedStyle(el);
      if (el.scrollWidth > el.clientWidth + 2 && cs.overflowX === "visible" && cs.display !== "inline") {
        clipped.push((el.className || el.tagName) + " " + el.scrollWidth + ">" + el.clientWidth);
      }
    }
    return {
      doc: [document.documentElement.scrollWidth, window.innerWidth],
      body: body
        ? [body.scrollWidth, body.clientWidth, body.scrollHeight, body.clientHeight, body.scrollTop]
        : null,
      offscreen: offscreen.slice(0, 12),
      clipped: clipped.slice(0, 12),
    };
  }, rootSelector);
}

async function scrollBody(page, selector, to) {
  await page.evaluate(({ sel, at }) => {
    const el = document.querySelector(sel);
    if (el) el.scrollTop = at === "bottom" ? el.scrollHeight : 0;
  }, { sel: selector, at: to });
  await page.waitForTimeout(120);
}

async function mockShop(page, state, opts = {}) {
  const log = { gets: 0, posts: [] };
  await page.route("**/api/shop", async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      log.gets++;
      if (state.failGet) {
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "mock down" }) });
        return;
      }
      if (opts.getDelay) await sleep(opts.getDelay);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state.data) });
      return;
    }
    if (req.method() === "POST") {
      const body = req.postDataJSON();
      log.posts.push(body);
      if (opts.postDelay) await sleep(opts.postDelay);
      if (state.postError) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: state.postError }) });
        return;
      }
      const item = state.data.items.find((i) => i.key === body.itemKey);
      if (!item) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: "没有这件商品" }) });
        return;
      }
      if (body.action === "gift") {
        item.count = Math.max(0, item.count - 1);
        const im = state.data.intimacy;
        im.points += 6;
        const stageUp = im.stage < 4 && im.points >= 60;
        if (stageUp) { im.stage = 4; im.label = "恋人"; }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            receipt: {
              itemKey: item.key,
              name: item.name,
              points: 6,
              pointsTotal: im.points,
              intimacyStage: im.stage,
              intimacyLabel: im.label,
              stageUp,
              countLeft: item.count,
            },
          }),
        });
        return;
      }
      const price = item.discount ? item.discount.priceAfter : item.price;
      state.data.gold -= price;
      item.count += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          receipt: { itemKey: item.key, name: item.name, price, goldLeft: state.data.gold, count: item.count },
        }),
      });
      return;
    }
    await route.continue();
  });
  return log;
}

async function mockSkills(page, state, opts = {}) {
  const log = { gets: 0, posts: [] };
  await page.route("**/api/skills", async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      log.gets++;
      if (state.failGet) {
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "mock down" }) });
        return;
      }
      if (opts.getDelay) await sleep(opts.getDelay);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state.data) });
      return;
    }
    if (req.method() === "POST") {
      const body = req.postDataJSON();
      log.posts.push(body);
      if (opts.postDelay) await sleep(opts.postDelay);
      if (state.postError) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: state.postError }) });
        return;
      }
      const skill = state.data.skills.find((s) => s.key === body.skillKey);
      if (!skill) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: "没有这个技能" }) });
        return;
      }
      state.data.gold -= skill.cost_gold;
      skill.owned = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, skill: { key: skill.key, name: skill.name }, goldLeft: state.data.gold }),
      });
      return;
    }
    await route.continue();
  });
  return log;
}

async function gotoShop(page) {
  await page.goto(BASE + "/desktop#/shop", { waitUntil: "domcontentloaded" });
  await page.locator(".ngd-shop-card").first().waitFor({ state: "visible", timeout: 20000 });
}
async function gotoSkills(page) {
  await page.goto(BASE + "/desktop#/skills", { waitUntil: "domcontentloaded" });
  await page.locator(".ngd-sk-card").first().waitFor({ state: "visible", timeout: 20000 });
}

// ===========================================================================
console.log("\n== 1. Shop · real data render & layout ==");
{
  const { ctx, page, errors } = await newPage();
  await gotoShop(page);
  await page.waitForTimeout(250);
  check("7 shop cards", (await page.locator(".ngd-shop-card").count()) === 7);
  const txt = await page.locator(".ngd-shop-page").innerText();
  check("sections present", txt.includes("道具") && txt.includes("给会长的礼物"));
  check("hero present", txt.includes("夜航柜台") && txt.includes("THE NIGHT COUNTER"));
  const snap = await (await fetch(BASE + "/api/shop")).json();
  check("gold pill", (await page.locator(".ngd-ss-goldpill").innerText()).replace(/\s/g, "").includes(snap.gold.toLocaleString("zh-CN") + "金币"));
  check("intimacy badge", txt.includes("交情 · " + (snap.intimacy?.label ?? "初识")));
  check("locked card", (await page.locator(".ngd-shop-card.is-locked").count()) === 2);
  check("no placeholder copy", !/即将开放|正在装潢/.test(txt));
  const audit = await layoutAudit(page, ".ngd-shop-page");
  check("no document horizontal overflow", audit.doc[0] <= audit.doc[1], JSON.stringify(audit.doc));
  check("no body horizontal overflow", audit.body && audit.body[0] <= audit.body[1], JSON.stringify(audit.body));
  check("no offscreen elements", audit.offscreen.length === 0, audit.offscreen.join(" | "));
  check("no clipped text", audit.clipped.length === 0, audit.clipped.join(" | "));
  await page.screenshot({ path: path.join(SHOT, "shop-real-top.png") });
  await scrollBody(page, ".ngd-shop-body", "bottom");
  const foot = page.locator(".ngd-shop-footnote");
  check("footnote visible after scroll", await foot.isVisible());
  const fb = await foot.boundingBox();
  check("footnote inside viewport", !!fb && fb.y >= 0 && fb.y + fb.height <= 900, JSON.stringify(fb));
  await page.screenshot({ path: path.join(SHOT, "shop-real-bottom.png") });
  await scrollBody(page, ".ngd-shop-body", "top");
  await page.getByRole("button", { name: "刷新货架" }).click();
  await page.waitForTimeout(500);
  check("refresh keeps 7 cards", (await page.locator(".ngd-shop-card").count()) === 7);
  check("shop: no app console errors", appErrors(errors).length === 0, appErrors(errors).join(" | "));
  await ctx.close();
}

// ===========================================================================
console.log("\n== 2. Skills · real data render & layout ==");
{
  const { ctx, page, errors } = await newPage();
  await gotoSkills(page);
  await page.waitForTimeout(250);
  check("4 skill cards", (await page.locator(".ngd-sk-card").count()) === 4);
  const snapSkills = await (await fetch(BASE + "/api/skills")).json();
  const snapOwned = snapSkills.skills.filter((s) => s.owned).length;
  const snapTotal = snapSkills.skills.length;
  const snapReady = snapSkills.skills.filter((s) => !s.owned && s.levelOk && s.affordable).length;
  check("owned cards match API", (await page.locator(".ngd-sk-card.is-owned").count()) === snapOwned, `${snapOwned}`);
  check("ready cards match API", (await page.locator(".ngd-sk-card.is-ready").count()) === snapReady, `${snapReady}`);
  const txt = await page.locator(".ngd-sk-page").innerText();
  check("hero 被动星图", txt.includes("被动星图") && txt.includes("PASSIVE CONSTELLATION"));
  check("header Lv.8", txt.includes("Lv.8"));
  check("header owned/total badge", txt.replace(/\s/g, "").includes(`${snapOwned}/${snapTotal}已点亮`));
  check("no placeholder copy", !/即将开放|正在装潢/.test(txt));
  const b0 = await page.locator(".ngd-sk-card").nth(0).boundingBox();
  const b1 = await page.locator(".ngd-sk-card").nth(1).boundingBox();
  check("2-column grid", !!b0 && !!b1 && Math.abs(b0.y - b1.y) < 2 && b1.x > b0.x + 100, JSON.stringify([b0, b1]));
  const audit = await layoutAudit(page, ".ngd-sk-page");
  check("no document horizontal overflow", audit.doc[0] <= audit.doc[1], JSON.stringify(audit.doc));
  check("no body horizontal overflow", audit.body && audit.body[0] <= audit.body[1], JSON.stringify(audit.body));
  check("no offscreen elements", audit.offscreen.length === 0, audit.offscreen.join(" | "));
  check("no clipped text", audit.clipped.length === 0, audit.clipped.join(" | "));
  await page.screenshot({ path: path.join(SHOT, "skills-real-top.png") });
  await page.getByRole("button", { name: "回到面板" }).click();
  await page.waitForTimeout(400);
  check("回到面板 navigates to #/character", (await page.evaluate(() => location.hash)) === "#/character", await page.evaluate(() => location.hash));
  check("skills: no app console errors", appErrors(errors).length === 0, appErrors(errors).join(" | "));
  await ctx.close();
}

// ===========================================================================
console.log("\n== 3. Shop · mocked buy / gift / cancel / loading / error ==");
{
  const { ctx, page, errors } = await newPage();
  const state = { data: shopFixture(), postError: null, failGet: false };
  const log = await mockShop(page, state, { postDelay: 450 });
  await gotoShop(page);
  await page.waitForTimeout(200);
  const card = (name) => page.locator(".ngd-shop-card").filter({ hasText: name });
  const modal = page.locator(".ngd-modal");

  // cancel a purchase
  await card("一盒点心").locator("button", { hasText: "买下" }).click();
  await modal.waitFor({ state: "visible" });
  check("buy confirm title", (await modal.locator(".ngd-modal-title").innerText()).includes("买下「一盒点心」？"));
  const buyMsg = await modal.locator(".ngd-modal-body").innerText();
  check("buy confirm message", buyMsg.includes("260") && buyMsg.includes("1,090"), buyMsg);
  await page.screenshot({ path: path.join(SHOT, "shop-confirm-buy.png") });
  await page.locator(".ngd-modal-foot button", { hasText: "再想想" }).click();
  await modal.waitFor({ state: "detached" });
  check("cancel sends no POST", log.posts.length === 0);

  // confirm a purchase
  await card("一盒点心").locator("button", { hasText: "买下" }).click();
  await modal.waitFor({ state: "visible" });
  await page.locator(".ngd-modal-foot button", { hasText: "买下" }).click();
  await card("一盒点心").locator("svg.ngd-spin").waitFor({ state: "visible", timeout: 1500 });
  check("buy button shows loading spinner", true);
  await page.locator(".ngd-toast", { hasText: "记上了" }).waitFor({ timeout: 8000 });
  await page.waitForFunction(() => document.querySelector(".ngd-ss-goldpill")?.textContent?.includes("1,090"));
  const boughtText = await card("一盒点心").innerText();
  check("buy POST body", log.posts.length === 1 && log.posts[0].itemKey === "gift_sweet" && log.posts[0].action === "buy", JSON.stringify(log.posts[0]));
  check("purchase updates card", boughtText.includes("持有 ×1") && boughtText.includes("送 ta 一份") && boughtText.includes("买一份"));
  check("purchase updates gold pill", (await page.locator(".ngd-ss-goldpill").innerText()).replace(/\s/g, "").includes("1,090金币"));
  await page.screenshot({ path: path.join(SHOT, "shop-after-buy.png") });

  // gift flow (stage up 58 + 6 => 恋人)
  await card("一盒点心").locator("button", { hasText: "送 ta 一份" }).click();
  await modal.waitFor({ state: "visible" });
  const giftTitle = await modal.locator(".ngd-modal-title").innerText();
  const giftMsg = await modal.locator(".ngd-modal-body").innerText();
  check("gift confirm title uses master name", giftTitle.includes("把「一盒点心」送给薇拉？"), giftTitle);
  check("gift confirm message last one", giftMsg.includes("最后一份"), giftMsg);
  await page.screenshot({ path: path.join(SHOT, "shop-confirm-gift.png") });
  await page.locator(".ngd-modal-foot button", { hasText: "送 ta 一份" }).click();
  await page.locator(".ngd-toast", { hasText: "收下了" }).waitFor({ timeout: 8000 });
  const giftToast = await page.locator(".ngd-toast").filter({ hasText: "收下了" }).innerText();
  check("gift stage-up toast", giftToast.includes("恋人"), giftToast);
  check("gift POST body", log.posts.length === 2 && log.posts[1].itemKey === "gift_sweet" && log.posts[1].action === "gift", JSON.stringify(log.posts[1]));
  await page.waitForFunction(() => {
    const c = [...document.querySelectorAll(".ngd-shop-card")].find((el) => el.textContent.includes("一盒点心"));
    const badge = [...document.querySelectorAll(".ngd-pagehead-actions .ngd-badge")].find((el) => el.textContent.includes("交情"));
    return !!c && c.textContent.includes("持有 ×0") && !c.textContent.includes("送 ta 一份") && !!badge && badge.textContent.includes("恋人");
  });
  check("gift updates intimacy badge to 恋人", true);
  check("gift keeps gold unchanged", (await page.locator(".ngd-ss-goldpill").innerText()).replace(/\s/g, "").includes("1,090金币"));
  await page.screenshot({ path: path.join(SHOT, "shop-after-gift.png") });

  // second buy with spinner + label change
  await card("休整卷轴").locator("button", { hasText: "买下" }).click();
  await modal.waitFor({ state: "visible" });
  await page.locator(".ngd-modal-foot button", { hasText: "买下" }).click();
  await card("休整卷轴").locator("svg.ngd-spin").waitFor({ state: "visible", timeout: 1500 });
  await page.locator(".ngd-toast", { hasText: "记上了" }).waitFor({ timeout: 8000 });
  await page.waitForFunction(() => {
    const c = [...document.querySelectorAll(".ngd-shop-card")].find((el) => el.textContent.includes("休整卷轴"));
    return !!c && c.textContent.includes("持有 ×1") && c.textContent.includes("再买一份") && document.querySelector(".ngd-ss-goldpill")?.textContent?.includes("990");
  });
  check("consumable buy: 再买一份 + gold 990", true);
  await page.screenshot({ path: path.join(SHOT, "shop-after-scroll-buy.png") });

  // server-side rejection -> inline alert + error toast + resync
  state.postError = "金币不够。休整卷轴要 100 金币，你还差 10。";
  await card("休整卷轴").locator("button", { hasText: "再买一份" }).click();
  await modal.waitFor({ state: "visible" });
  await page.locator(".ngd-modal-foot button", { hasText: "买下" }).click();
  await page.locator(".ngd-ss-alert").waitFor({ state: "visible", timeout: 8000 });
  const alertTxt = await page.locator(".ngd-ss-alert").innerText();
  check("action error alert", alertTxt.includes("金币不够"), alertTxt);
  check("action error toast", (await page.locator(".ngd-toast.is-error").count()) === 1);
  await page.waitForFunction(() => {
    const c = [...document.querySelectorAll(".ngd-shop-card")].find((el) => el.textContent.includes("休整卷轴"));
    const b = c && [...c.querySelectorAll("button")].find((x) => x.textContent.includes("再买一份"));
    return !!b && !b.disabled;
  });
  check("error re-enables buy button", true);
  await page.screenshot({ path: path.join(SHOT, "shop-error.png") });
  await page.locator(".ngd-ss-alert .ngd-iconbtn").click();
  await page.locator(".ngd-ss-alert").waitFor({ state: "detached" });
  check("alert dismiss works", true);
  state.postError = null;
  check("shop mocked flow: no app console errors", appErrors(errors).length === 0, appErrors(errors).join(" | "));
  await ctx.close();
}

// ===========================================================================
console.log("\n== 4. Shop · short gold / discount / empty / error / loading ==");
{
  const { ctx, page, errors } = await newPage();
  const state = { data: shopFixture(), postError: null, failGet: false };
  await mockShop(page, state);
  await gotoShop(page);
  await page.waitForTimeout(200);

  // not enough gold
  state.data = { ...shopFixture(), gold: 15 };
  await page.getByRole("button", { name: "刷新货架" }).click();
  await page.waitForFunction(() => document.querySelector(".ngd-ss-goldpill")?.textContent?.includes("15"));
  await page.waitForFunction(() => document.querySelectorAll(".ngd-shop-card.is-short").length === 5);
  const shortCard = page.locator(".ngd-shop-card").filter({ hasText: "休整卷轴" });
  const shortTxt = await shortCard.innerText();
  check("short gold note", shortTxt.replace(/\s+/g, "").includes("还差85金币"), shortTxt.replace(/\s+/g, ""));
  check("short gold disabled buy", await shortCard.locator("button", { hasText: "金币不够" }).isDisabled());
  const teaCard = page.locator(".ngd-shop-card").filter({ hasText: "一盏热茶" });
  check("gift button stays enabled when gold short", !(await teaCard.locator("button", { hasText: "送 ta 一份" }).isDisabled()));
  const auditShort = await layoutAudit(page, ".ngd-shop-page");
  check("short state: no horizontal overflow", auditShort.body[0] <= auditShort.body[1], JSON.stringify(auditShort.body));
  await page.screenshot({ path: path.join(SHOT, "shop-short.png") });

  // discount badge + struck price
  state.data = {
    ...shopFixture(),
    gold: 100,
    items: realShop.items.map((i) => i.key === "gift_tea" ? { ...i, discount: { ratio: 0.8, priceAfter: 40 } } : { ...i }),
  };
  await page.getByRole("button", { name: "刷新货架" }).click();
  await page.locator(".ngd-shop-card.is-sale").waitFor({ state: "visible", timeout: 6000 });
  const saleCard = page.locator(".ngd-shop-card.is-sale");
  const saleTxt = await saleCard.innerText();
  check("discount badge + struck price", saleTxt.includes("今日折扣") && (await saleCard.locator(".ngd-shop-price-old").innerText()) === "50" && (await saleCard.locator(".ngd-shop-price-now").innerText()).replace(/\s/g, "").includes("40金币"), saleTxt);
  const auditSale = await layoutAudit(page, ".ngd-shop-page");
  check("discount state: no horizontal overflow", auditSale.body[0] <= auditSale.body[1], JSON.stringify(auditSale.body));
  await page.screenshot({ path: path.join(SHOT, "shop-discount.png") });

  // empty state
  state.data = { ...shopFixture(), items: [] };
  await page.getByRole("button", { name: "刷新货架" }).click();
  await page.locator(".ngd-empty").waitFor({ state: "visible", timeout: 6000 });
  check("shop empty state copy", (await page.locator(".ngd-empty").innerText()).includes("货架暂时是空的"));
  await page.screenshot({ path: path.join(SHOT, "shop-empty.png") });
  state.data = shopFixture();
  await page.locator(".ngd-empty-action button").click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-shop-card").length === 7);
  check("empty state reload recovers", true);

  // refresh failure with data present -> inline alert with retry
  state.failGet = true;
  await page.getByRole("button", { name: "刷新货架" }).click();
  await page.locator(".ngd-ss-alert").waitFor({ state: "visible", timeout: 6000 });
  check("refresh failure alert", (await page.locator(".ngd-ss-alert").innerText()).includes("刷新货架时出了点状况"));
  await page.screenshot({ path: path.join(SHOT, "shop-refresh-error.png") });
  state.failGet = false;
  await page.locator(".ngd-ss-alert button", { hasText: "重新加载" }).click();
  await page.locator(".ngd-ss-alert").waitFor({ state: "detached", timeout: 6000 });
  check("refresh retry recovers", (await page.locator(".ngd-shop-card").count()) === 7);
  check("shop variants: no app console errors", appErrors(errors).length === 0, appErrors(errors).join(" | "));
  await ctx.close();
}

// fresh-load loading state (shop)
{
  const { ctx, page, errors } = await newPage();
  const state = { data: shopFixture(), postError: null, failGet: false };
  await mockShop(page, state, { getDelay: 2600 });
  await page.goto(BASE + "/desktop#/shop", { waitUntil: "domcontentloaded" });
  await page.locator(".ngd-ss-loading").waitFor({ state: "visible", timeout: 20000 });
  await page.screenshot({ path: path.join(SHOT, "shop-loading.png") });
  check("shop loading state visible", true);
  await page.locator(".ngd-shop-card").first().waitFor({ state: "visible", timeout: 20000 });
  check("shop loading resolves to cards", (await page.locator(".ngd-shop-card").count()) === 7);
  check("shop loading: no app console errors", appErrors(errors).length === 0, appErrors(errors).join(" | "));
  await ctx.close();
}

// fresh-load error state + retry (shop)
{
  const { ctx, page, errors } = await newPage();
  const state = { data: shopFixture(), postError: null, failGet: true };
  await mockShop(page, state);
  await page.goto(BASE + "/desktop#/shop", { waitUntil: "domcontentloaded" });
  await page.locator(".ngd-ss-errstate").waitFor({ state: "visible", timeout: 20000 });
  check("shop initial error state", (await page.locator(".ngd-ss-errstate").innerText()).includes("商店没有开门"));
  await page.screenshot({ path: path.join(SHOT, "shop-load-error.png") });
  state.failGet = false;
  await page.locator(".ngd-ss-errstate-action button").click();
  await page.locator(".ngd-shop-card").first().waitFor({ state: "visible", timeout: 10000 });
  check("shop load-error retry recovers", (await page.locator(".ngd-shop-card").count()) === 7);
  check("shop load-error: only expected network console noise", appErrors(errors).length === 0, appErrors(errors).join(" | "));
  await ctx.close();
}

// ===========================================================================
console.log("\n== 5. Skills · mocked unlock / cancel / loading / error / states ==");
{
  const { ctx, page, errors } = await newPage();
  const state = { data: skillsFixture(), postError: null, failGet: false };
  const log = await mockSkills(page, state, { postDelay: 450 });
  await gotoSkills(page);
  await page.waitForTimeout(200);
  const card = (name) => page.locator(".ngd-sk-card").filter({ hasText: name });
  const modal = page.locator(".ngd-modal");

  await card("连击铁律").locator("button", { hasText: "点亮" }).click();
  await modal.waitFor({ state: "visible" });
  check("skill confirm title", (await modal.locator(".ngd-modal-title").innerText()).includes("点亮「连击铁律」？"));
  const skMsg = await modal.locator(".ngd-modal-body").innerText();
  check("skill confirm message", skMsg.includes("500") && skMsg.includes("连击加成上限"), skMsg);
  await page.screenshot({ path: path.join(SHOT, "skills-confirm.png") });
  await page.locator(".ngd-modal-foot button", { hasText: "再想想" }).click();
  await modal.waitFor({ state: "detached" });
  check("skill cancel sends no POST", log.posts.length === 0);

  await card("连击铁律").locator("button", { hasText: "点亮" }).click();
  await modal.waitFor({ state: "visible" });
  await page.locator(".ngd-modal-foot button", { hasText: "点亮" }).click();
  await card("连击铁律").locator("svg.ngd-spin").waitFor({ state: "visible", timeout: 1500 });
  check("skill button shows loading spinner", true);
  await page.locator(".ngd-toast", { hasText: "点亮了「连击铁律」" }).waitFor({ timeout: 8000 });
  await page.waitForFunction(() => {
    const c = [...document.querySelectorAll(".ngd-sk-card")].find((el) => el.textContent.includes("连击铁律"));
    const badge = [...document.querySelectorAll(".ngd-pagehead-actions .ngd-badge")].find((el) => el.textContent.includes("已点亮"));
    return !!c && c.classList.contains("is-owned") && c.textContent.includes("已生效") && c.textContent.includes("已拥有") && !!badge && badge.textContent.replace(/\s/g, "").includes("3/4");
  });
  check("unlock POST body", log.posts.length === 1 && log.posts[0].skillKey === "iron_streak", JSON.stringify(log.posts[0]));
  check("unlock updates gold to 850", (await page.locator(".ngd-ss-goldpill").innerText()).replace(/\s/g, "").includes("850金币"));
  check("hero progress is 75%", (await page.locator(".ngd-sk-hero-progress .ngd-progress i").evaluate((el) => el.style.width)) === "75%");
  check("owned cards now 3", (await page.locator(".ngd-sk-card.is-owned").count()) === 3);
  await page.screenshot({ path: path.join(SHOT, "skills-after-unlock.png") });

  // error path
  state.postError = "金币不够：解锁「点金手」要 800 金币，你还差 50。";
  await card("点金手").locator("button", { hasText: "点亮" }).click();
  await modal.waitFor({ state: "visible" });
  await page.locator(".ngd-modal-foot button", { hasText: "点亮" }).click();
  await page.locator(".ngd-ss-alert").waitFor({ state: "visible", timeout: 8000 });
  check("skill error alert", (await page.locator(".ngd-ss-alert").innerText()).includes("金币不够"));
  check("skill error toast", (await page.locator(".ngd-toast.is-error").count()) === 1);
  await page.screenshot({ path: path.join(SHOT, "skills-error.png") });
  await page.locator(".ngd-ss-alert .ngd-iconbtn").click();
  await page.locator(".ngd-ss-alert").waitFor({ state: "detached" });
  state.postError = null;

  // level-locked state
  const makeSkills = (totalLevel, gold, ownedKeys) => realSkills.skills.map((s) => ({
    ...s,
    owned: ownedKeys.includes(s.key),
    levelOk: totalLevel >= s.min_level,
    affordable: gold >= s.cost_gold,
  }));
  state.data = { gold: 100, totalLevel: 3, skills: makeSkills(3, 100, ["early_bird"]) };
  await page.getByRole("button", { name: "刷新技能树" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-sk-card.is-level").length === 3);
  const levelTxt = await page.locator(".ngd-sk-card.is-level").first().innerText();
  check("level-locked badge + note", levelTxt.includes("等级不足") && levelTxt.replace(/\s+/g, "").includes("还差1级"), levelTxt.replace(/\s+/g, ""));
  check("level-locked disabled button", await page.locator(".ngd-sk-card.is-level").first().locator("button").isDisabled());
  check("level-locked button label", (await page.locator(".ngd-sk-card.is-level").first().locator("button").innerText()).includes("需要 Lv.4"));
  await page.screenshot({ path: path.join(SHOT, "skills-level-locked.png") });

  // gold-short state
  state.data = { gold: 100, totalLevel: 8, skills: makeSkills(8, 100, ["early_bird"]) };
  await page.getByRole("button", { name: "刷新技能树" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-sk-card.is-gold").length === 3);
  const goldTxt = await page.locator(".ngd-sk-card.is-gold").filter({ hasText: "连击铁律" }).innerText();
  check("gold-short badge + note", goldTxt.includes("金币不足") && goldTxt.replace(/\s+/g, "").includes("还差400金币"), goldTxt.replace(/\s+/g, ""));
  check("gold-short disabled button", await card("连击铁律").locator("button", { hasText: "金币不够" }).isDisabled());
  await page.screenshot({ path: path.join(SHOT, "skills-gold-short.png") });

  // empty state
  state.data = { gold: 100, totalLevel: 8, skills: [] };
  await page.getByRole("button", { name: "刷新技能树" }).click();
  await page.locator(".ngd-empty").waitFor({ state: "visible", timeout: 6000 });
  const emptyTxt = await page.locator(".ngd-sk-page").innerText();
  check("skills empty state", emptyTxt.includes("星图还没有落笔") && emptyTxt.includes("星图尚未落下第一颗星"), "");
  await page.screenshot({ path: path.join(SHOT, "skills-empty.png") });
  state.data = skillsFixture();
  await page.locator(".ngd-empty-action button").click();
  await page.waitForFunction(() => document.querySelectorAll(".ngd-sk-card").length === 4);
  check("skills empty reload recovers", true);
  check("skills mocked flow: no app console errors", appErrors(errors).length === 0, appErrors(errors).join(" | "));
  await ctx.close();
}

// fresh-load loading state (skills)
{
  const { ctx, page, errors } = await newPage();
  const state = { data: skillsFixture(), postError: null, failGet: false };
  await mockSkills(page, state, { getDelay: 2600 });
  await page.goto(BASE + "/desktop#/skills", { waitUntil: "domcontentloaded" });
  await page.locator(".ngd-ss-loading").waitFor({ state: "visible", timeout: 20000 });
  await page.screenshot({ path: path.join(SHOT, "skills-loading.png") });
  check("skills loading state visible", true);
  await page.locator(".ngd-sk-card").first().waitFor({ state: "visible", timeout: 20000 });
  check("skills loading resolves to cards", (await page.locator(".ngd-sk-card").count()) === 4);
  check("skills loading: no app console errors", appErrors(errors).length === 0, appErrors(errors).join(" | "));
  await ctx.close();
}

// fresh-load error state + retry (skills)
{
  const { ctx, page, errors } = await newPage();
  const state = { data: skillsFixture(), postError: null, failGet: true };
  await mockSkills(page, state);
  await page.goto(BASE + "/desktop#/skills", { waitUntil: "domcontentloaded" });
  await page.locator(".ngd-ss-errstate").waitFor({ state: "visible", timeout: 20000 });
  check("skills initial error state", (await page.locator(".ngd-ss-errstate").innerText()).includes("星图暂时暗着"));
  await page.screenshot({ path: path.join(SHOT, "skills-load-error.png") });
  state.failGet = false;
  await page.locator(".ngd-ss-errstate-action button").click();
  await page.locator(".ngd-sk-card").first().waitFor({ state: "visible", timeout: 10000 });
  check("skills load-error retry recovers", (await page.locator(".ngd-sk-card").count()) === 4);
  check("skills load-error: only expected network console noise", appErrors(errors).length === 0, appErrors(errors).join(" | "));
  await ctx.close();
}

console.log("\nQA all done. failures:", failures);
await browser.close();
process.exit(failures ? 1 : 0);
