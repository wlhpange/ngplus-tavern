import { chromium } from "playwright-core";

const BASE = "http://127.0.0.1:39002";
const SHOTS = "/tmp/mst-shots";
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--no-sandbox", "--disable-gpu"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
const page = await context.newPage();
page.on("console", (m) => { if (m.type() === "error") errors.push("[console] " + m.text().slice(0, 500)); });
page.on("pageerror", (e) => errors.push("[pageerror] " + e.message));
const api = async (path, init) => {
  const res = await context.request.fetch(BASE + path, init);
  return { status: res.status(), json: await res.json().catch(() => null) };
};
const card = (id) => page.locator('.ngd-mst-card[data-master-id="' + id + '"]');
let failures = 0;
const assert = (c, m) => { if (c) console.log("  ok: " + m); else { failures++; console.log("  ASSERT FAIL: " + m); } };
const run = async (name, fn) => {
  try { await fn(); console.log("PASS " + name); }
  catch (e) {
    failures++;
    console.log("FAIL " + name + ": " + String(e.message ?? e).split("\n")[0]);
    try { await page.screenshot({ path: SHOTS + "/fail-" + name + ".png" }); } catch {}
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(600);
  }
};

await api("/api/masters/activate", { method: "POST", data: { masterId: "master_vila" } });
await page.goto(BASE + "/desktop#/masters", { waitUntil: "domcontentloaded" });
await page.waitForSelector(".ngd-mst-card", { timeout: 30000 });
await page.waitForTimeout(800);

let createdId = null;
await run("create-master", async () => {
  await page.getByRole("button", { name: "新增会长", exact: true }).click();
  const dialog = page.locator('.ngd-modal[aria-label="请一位新会长入席"]');
  await dialog.waitFor({ timeout: 8000 });
  await page.screenshot({ path: SHOTS + "/06-create-empty.png" });
  assert(await dialog.getByRole("button", { name: "创建这位会长", exact: true }).isDisabled(), "空表单时创建按钮 disabled");
  await dialog.locator("input.ngd-input").nth(0).fill("测试来客");
  await dialog.locator("textarea.ngd-textarea").nth(0).fill("来自 QA 的临时会长，用来验证新增与删除流程。");
  await dialog.locator("textarea.ngd-textarea").nth(2).fill("灯还亮着。你推门进来，我把登记簿翻到了新的一页。");
  await page.screenshot({ path: SHOTS + "/07-create-filled.png" });
  await dialog.getByRole("button", { name: "创建这位会长", exact: true }).click();
  await dialog.waitFor({ state: "detached", timeout: 30000 });
  await page.waitForFunction(() => {
    const a = document.querySelector(".ngd-mst-card.is-active");
    return a && (a.textContent ?? "").includes("测试来客");
  }, null, { timeout: 30000 });
  await page.waitForTimeout(900);
  const custom = page.locator(".ngd-mst-card", { hasText: "测试来客" });
  createdId = await custom.getAttribute("data-master-id");
  assert(Boolean(createdId), "新会长出现在名册: " + createdId);
  assert((await page.locator(".ngd-mst-seatname").innerText()).trim() === "测试来客", "新会长自动接过钥匙");
  await custom.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: SHOTS + "/08-created.png" });
  // 切回薇拉 → 删除自定义会长
  await card("master_vila").getByRole("button", { name: "换人", exact: true }).click();
  await page.waitForSelector('.ngd-mst-card[data-master-id="master_vila"].is-active', { timeout: 15000 });
  await page.waitForTimeout(500);
  await custom.scrollIntoViewIfNeeded();
  await custom.getByRole("button", { name: "删除", exact: true }).click();
  const cf = page.locator('.ngd-modal[aria-label="删除这位会长？"]');
  await cf.waitFor({ timeout: 6000 });
  await page.screenshot({ path: SHOTS + "/08b-delete-confirm.png" });
  await cf.locator(".ngd-modal-foot").getByRole("button", { name: "删除", exact: true }).click();
  await page.waitForFunction((id) => !document.querySelector('.ngd-mst-card[data-master-id="' + id + '"]'), createdId, { timeout: 15000 });
  await page.waitForTimeout(700);
  assert((await page.locator(".ngd-mst-card").count()) === 4, "删除后回到 4 张卡");
  const toast = await page.locator(".ngd-toast").last().innerText().catch(() => "");
  assert(toast.includes("离开了协会"), "删除 toast: " + toast);
  createdId = null;
});

let jsonId = null;
await run("import-json", async () => {
  await page.getByRole("button", { name: "导入角色卡", exact: true }).click();
  const dialog = page.locator('.ngd-modal[aria-label="导入角色卡"]');
  await dialog.waitFor({ timeout: 8000 });
  await page.screenshot({ path: SHOTS + "/09-import-pick.png" });
  await dialog.locator('input[type="file"]').setInputFiles("/tmp/mst-cards/import-zh.json");
  await dialog.locator(".ngd-mst-importpreview").waitFor({ timeout: 25000 });
  assert((await dialog.locator(".ngd-mst-importname").innerText()).trim() === "灯下访客", "JSON 预览显示卡名");
  assert((await dialog.locator(".ngd-mst-importok").count()) === 1, "中文卡无需翻译");
  await page.screenshot({ path: SHOTS + "/10-import-json-preview.png" });
  await dialog.getByRole("button", { name: "确认导入", exact: true }).click();
  await dialog.waitFor({ state: "detached", timeout: 30000 });
  await page.waitForFunction(() => [...document.querySelectorAll(".ngd-mst-card")].some((c) => (c.textContent ?? "").includes("灯下访客")), null, { timeout: 25000 });
  await page.waitForTimeout(700);
  const el = page.locator(".ngd-mst-card", { hasText: "灯下访客" });
  jsonId = await el.getAttribute("data-master-id");
  assert(Boolean(jsonId), "JSON 导入会长已入册: " + jsonId);
  assert((await el.locator(".ngd-portrait-img").count()) === 0, "JSON 卡无肖像 → 星象牌兜底");
  const toast = await page.locator(".ngd-toast").last().innerText().catch(() => "");
  assert(toast.includes("灯下访客") && toast.includes("已请来"), "导入 toast: " + toast);
  await el.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: SHOTS + "/11-imported-json.png" });
});

await run("import-png", async () => {
  if (jsonId) {
    const el = page.locator('.ngd-mst-card[data-master-id="' + jsonId + '"]');
    await el.scrollIntoViewIfNeeded();
    await el.getByRole("button", { name: "删除", exact: true }).click();
    const cf = page.locator('.ngd-modal[aria-label="删除这位会长？"]');
    await cf.waitFor({ timeout: 6000 });
    await cf.locator(".ngd-modal-foot").getByRole("button", { name: "删除", exact: true }).click();
    await page.waitForFunction((id) => !document.querySelector('.ngd-mst-card[data-master-id="' + id + '"]'), jsonId, { timeout: 15000 });
    jsonId = null;
    await page.waitForTimeout(500);
  }
  await page.getByRole("button", { name: "导入角色卡", exact: true }).click();
  const dialog = page.locator('.ngd-modal[aria-label="导入角色卡"]');
  await dialog.waitFor({ timeout: 8000 });
  await dialog.locator('input[type="file"]').setInputFiles("/tmp/mst-cards/import-png.png");
  await dialog.locator(".ngd-mst-importpreview").waitFor({ timeout: 25000 });
  assert((await dialog.locator(".ngd-mst-importbadges").innerText()).includes("PNG 卡面作肖像"), "PNG 卡面识别");
  await page.screenshot({ path: SHOTS + "/12-import-png-preview.png" });
  await dialog.getByRole("button", { name: "确认导入", exact: true }).click();
  await dialog.waitFor({ state: "detached", timeout: 30000 });
  await page.waitForFunction(() => [...document.querySelectorAll(".ngd-mst-card")].some((c) => (c.textContent ?? "").includes("灯下访客")), null, { timeout: 25000 });
  await page.waitForTimeout(1200);
  const el = page.locator(".ngd-mst-card", { hasText: "灯下访客" });
  const pngId = await el.getAttribute("data-master-id");
  assert(Boolean(pngId), "PNG 导入会长已入册: " + pngId);
  assert((await el.locator(".ngd-portrait-img").count()) === 1, "PNG 卡面自动成为肖像");
  await el.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: SHOTS + "/13-imported-png.png" });
  await el.getByRole("button", { name: "删除", exact: true }).click();
  const cf = page.locator('.ngd-modal[aria-label="删除这位会长？"]');
  await cf.waitFor({ timeout: 6000 });
  await cf.locator(".ngd-modal-foot").getByRole("button", { name: "删除", exact: true }).click();
  await page.waitForFunction((id) => !document.querySelector('.ngd-mst-card[data-master-id="' + id + '"]'), pngId, { timeout: 15000 });
  await page.waitForTimeout(500);
});

await run("import-foreign-preview", async () => {
  await page.getByRole("button", { name: "导入角色卡", exact: true }).click();
  const dialog = page.locator('.ngd-modal[aria-label="导入角色卡"]');
  await dialog.waitFor({ timeout: 8000 });
  await dialog.locator('input[type="file"]').setInputFiles("/tmp/mst-cards/import-en.json");
  await dialog.locator(".ngd-mst-importpreview").waitFor({ timeout: 25000 });
  assert((await dialog.locator(".ngd-mst-translatebox").count()) === 1, "外文卡出现翻译选项");
  assert((await dialog.locator(".ngd-mst-translatebox").innerText()).includes("翻译成中文后导入"), "翻译 Toggle 文案");
  await page.screenshot({ path: SHOTS + "/14-import-foreign-preview.png" });
  await dialog.locator('button[aria-label="关闭"]').click();
  await dialog.waitFor({ state: "detached", timeout: 5000 });
});

try {
  const list = await api("/api/masters");
  const all = list.json?.masters ?? [];
  await api("/api/masters/activate", { method: "POST", data: { masterId: "master_vila" } });
  for (const m of all.filter((x) => x.isCustom && (x.name === "测试来客" || x.name === "灯下访客"))) {
    await api("/api/masters/delete", { method: "POST", data: { masterId: m.id } });
    console.log("cleanup removed", m.name);
  }
} catch (e) { console.log("cleanup error", e.message); }

console.log("FINAL_API", JSON.stringify({ active: (await api("/api/masters")).json?.activeMasterId, count: (await api("/api/masters")).json?.masters?.length }));
console.log("ERRORS", JSON.stringify(errors));
console.log("FAILURES", failures);
await browser.close();
process.exitCode = failures ? 1 : 0;
