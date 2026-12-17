import { chromium } from "playwright-core";

const BASE = "http://127.0.0.1:39002";
const SHOTS = "/tmp/mst-shots";
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--no-sandbox", "--disable-gpu"] });
let failures = 0;
const assert = (c, m) => { if (c) console.log("  ok: " + m); else { failures++; console.log("  ASSERT FAIL: " + m); } };
const mk = async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errs = [];
  page.on("console", (m) => { if (m.type() === "error") errs.push("[console] " + m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errs.push("[pageerror] " + e.message));
  return { context, page, errs };
};

// ---------- 1) real context: final management + studio normal + ?portrait deep link
{
  const { context, page, errs } = await mk();
  try {
    await page.goto(BASE + "/desktop#/masters", { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".ngd-mst-card", { timeout: 30000 });
    await page.waitForTimeout(800);
    const m = await page.evaluate(() => {
      const b = document.querySelector(".ngd-mst-body");
      const last = [...document.querySelectorAll(".ngd-mst-card")].pop()?.getBoundingClientRect();
      return { ch: b?.clientHeight, sh: b?.scrollHeight, lastBottom: last ? Math.round(last.bottom) : 0, docW: document.documentElement.scrollWidth, innerW: innerWidth };
    });
    console.log("METRICS", JSON.stringify(m));
    assert(m.docW <= m.innerW, "1440 无横向溢出");
    assert(m.lastBottom <= 900, "四张卡都在 1440×900 视口内");
    assert((m.sh ?? 0) <= (m.ch ?? 0) + 1, "管理页 1440×900 无需滚动 (client " + m.ch + " / scroll " + m.sh + ")");
    await page.screenshot({ path: SHOTS + "/01-management-final.png" });
    await page.locator('.ngd-mst-card[data-master-id="master_vila"]').getByRole("button", { name: "肖像", exact: true }).click();
    const dialog = page.locator('.ngd-modal[aria-label="会长肖像"]');
    await dialog.waitFor({ timeout: 6000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: SHOTS + "/02-studio-normal.png" });
    await dialog.getByRole("button", { name: "完成", exact: true }).click();
    await dialog.waitFor({ state: "detached", timeout: 5000 });
    console.log("PASS real-management-and-studio");

    // deep link ?portrait=
    await page.goto(BASE + "/desktop?portrait=master_vila#/masters", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('.ngd-modal[aria-label="会长肖像"]', { timeout: 20000 });
    assert((await page.locator('.ngd-modal[aria-label="会长肖像"] .ngd-mst-studiotitle').innerText()).includes("薇拉"), "?portrait=master_vila 直达工作室");
    await page.locator('.ngd-modal[aria-label="会长肖像"]').getByRole("button", { name: "完成", exact: true }).click();
    await page.waitForTimeout(400);
    console.log("PASS portrait-deeplink");
  } catch (e) { failures++; console.log("FAIL real", e.message.split("\n")[0]); }
  console.log("ERRORS real", JSON.stringify(errs));
  await context.close();
}

// ---------- 2) R18 off (mocked settings GET): lock + go settings
{
  const { context, page, errs } = await mk();
  await context.route("**/api/settings", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const json = await res.json();
    json.rp = { enabled: false };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(json) });
  });
  try {
    await page.goto(BASE + "/desktop#/masters", { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".ngd-mst-card", { timeout: 30000 });
    await page.waitForTimeout(700);
    assert((await page.locator('.ngd-mst-card[data-master-id="master_vila"] .ngd-mst-altflag').count()) === 0, "R18 关闭时卡片不显示暗面标记");
    const vilaSrc = await page.locator('.ngd-mst-card[data-master-id="master_vila"] .ngd-portrait-img').getAttribute("src");
    assert((vilaSrc ?? "").includes("demo_vila.webp") && !(vilaSrc ?? "").includes("alt"), "R18 关闭时卡片用常服肖像: " + vilaSrc);
    assert((await page.locator(".ngd-mst-sidehead").innerText()).includes("仅常服"), "侧栏显示「仅常服」");
    await page.screenshot({ path: SHOTS + "/15-r18-off-management.png" });
    await page.locator('.ngd-mst-card[data-master-id="master_vila"]').getByRole("button", { name: "肖像", exact: true }).click();
    const dialog = page.locator('.ngd-modal[aria-label="会长肖像"]');
    await dialog.waitFor({ timeout: 6000 });
    await dialog.getByRole("tab", { name: /暗面/ }).click();
    await dialog.locator(".ngd-mst-lockpane").waitFor({ timeout: 5000 });
    assert((await dialog.locator(".ngd-mst-lockcard").count()) === 1, "暗面 tab 锁定态大预览");
    assert((await dialog.locator(".ngd-mst-lockpane").innerText()).includes("R18 内容尚未开启"), "锁定说明显示");
    assert((await dialog.locator(".ngd-mst-lockpane").innerText()).includes("去设置开启"), "出现「去设置开启」");
    await page.screenshot({ path: SHOTS + "/16-studio-locked.png" });
    await dialog.getByRole("button", { name: "去设置开启", exact: true }).click();
    await page.waitForFunction(() => location.hash.startsWith("#/settings/general"), null, { timeout: 8000 });
    await page.waitForTimeout(700);
    assert((await page.locator("body").innerText()).includes("暗门 · R18 内容"), "跳转到设置·协会并出现 R18 卡片");
    await page.screenshot({ path: SHOTS + "/17-settings-r18.png" });
    console.log("PASS r18-lock-and-settings");
  } catch (e) { failures++; console.log("FAIL r18", e.message.split("\n")[0]); try { await page.screenshot({ path: SHOTS + "/fail-r18.png" }); } catch {} }
  console.log("ERRORS r18", JSON.stringify(errs));
  await context.close();
}

// ---------- 3) onboarding: error retry → choose → home; skip → home
{
  const { context, page, errs } = await mk();
  let onboarded = false;
  let failActivate = true;
  await context.route("**/api/onboarding/state", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...json, onboarded, needsGate: !onboarded }) });
  });
  await context.route("**/api/onboarding/complete", async (route) => { onboarded = true; await route.continue(); });
  await context.route("**/api/masters/activate", async (route) => {
    if (failActivate) {
      failActivate = false;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: "交接仪式演练：请再试一次。" }) });
      return;
    }
    await route.continue();
  });
  try {
    await page.goto(BASE + "/desktop#/masters", { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".ngd-gate-btn", { timeout: 30000 });
    await page.click(".ngd-gate-btn");
    await page.waitForSelector(".ngd-mst-onboard", { timeout: 10000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: SHOTS + "/18-onboarding.png" });
    const c = await page.evaluate(() => ({
      cards: document.querySelectorAll(".ngd-mst-card").length,
      skip: [...document.querySelectorAll("button")].filter((b) => (b.textContent ?? "").includes("先不选，直接进门")).length,
      add: [...document.querySelectorAll("button")].filter((b) => (b.textContent ?? "").trim() === "新增会长").length,
      imp: [...document.querySelectorAll("button")].filter((b) => (b.textContent ?? "").trim() === "导入角色卡").length,
      title: document.querySelector(".ngd-mst-obtitle")?.textContent,
      sw: (() => { const el = document.querySelector(".ngd-onboarding-main"); return el ? [el.clientWidth, el.scrollWidth, el.clientHeight, el.scrollHeight] : null; })(),
    }));
    console.log("ONBOARD", JSON.stringify(c));
    assert(c.cards === 4, "onboarding 4 张会长卡");
    assert(c.skip === 1 && c.add === 0 && c.imp === 0, "只有一个跳过入口，无新增/导入入口");
    assert(c.title === "这间协会在等它的主人", "onboarding 标题正确");
    assert((c.sw?.[1] ?? 0) <= (c.sw?.[0] ?? 0), "onboarding 无横向溢出");
    const galo = page.locator('.ngd-mst-card[data-master-id="master_galo"]');
    await galo.getByRole("button", { name: "选 TA 执掌", exact: true }).click();
    await page.locator(".ngd-mst-obnotice .ngd-mst-notice").waitFor({ timeout: 10000 });
    assert((await page.locator(".ngd-mst-obnotice").innerText()).includes("交接仪式演练"), "激活失败时显示错误提示");
    assert((await page.locator(".ngd-mst-onboard").count()) === 1, "失败后仍停留在 onboarding");
    await page.screenshot({ path: SHOTS + "/19-onboarding-error.png" });
    await galo.getByRole("button", { name: "选 TA 执掌", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".ngd-mst-onboard"), null, { timeout: 30000 });
    await page.waitForTimeout(700);
    assert((await page.evaluate(() => location.hash)) === "#/home", "选完后进入主厅 #/home");
    const st = await (await context.request.get(BASE + "/api/masters")).json();
    assert(st.activeMasterId === "master_galo", "选中的加洛成为现任");
    console.log("PASS onboarding-choose");
    // 还原现任
    await context.request.post(BASE + "/api/masters/activate", { data: { masterId: "master_vila" } });

    // skip 流程
    onboarded = false;
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".ngd-gate-btn", { timeout: 15000 });
    await page.click(".ngd-gate-btn");
    await page.waitForSelector(".ngd-mst-onboard", { timeout: 10000 });
    await page.waitForTimeout(400);
    await page.getByRole("button", { name: "先不选，直接进门", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".ngd-mst-onboard"), null, { timeout: 30000 });
    await page.waitForTimeout(600);
    assert((await page.evaluate(() => location.hash)) === "#/home", "「先不选，直接进门」进入主厅");
    console.log("PASS onboarding-skip");
  } catch (e) { failures++; console.log("FAIL onboarding", e.message.split("\n")[0]); try { await page.screenshot({ path: SHOTS + "/fail-onboarding.png" }); } catch {} }
  console.log("ERRORS onboarding", JSON.stringify(errs));
  await context.close();
}

const s = await (await (await browser.newContext()).request.get(BASE + "/api/masters")).json();
console.log("FINAL_STATE", JSON.stringify({ active: s.activeMasterId, count: s.masters?.length, custom: (s.masters ?? []).filter((x) => x.isCustom).map((x) => x.name) }));
console.log("FAILURES", failures);
await browser.close();
process.exitCode = failures ? 1 : 0;
