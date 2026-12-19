import { _electron as electron } from "playwright-core";
import fs from "node:fs";

const appExe = process.env.NGPLUS_QA_APP || "/Applications/二周目协会.app/Contents/MacOS/Electron";
const support = "/tmp/ngplus-delqa-support";
const data = "/tmp/ngplus-delqa-data";
const envFile = "/tmp/ngplus-delqa-env.local";
const ACTIVE = "9dd308a1-58b8-4e0c-98db-fb64e944a8da";
const KEEP_MASTER = "144261b1-fca5-4366-8e1f-e93baec36554";
const DEL_MASTER = "048b53f8-0ba1-48b3-a7da-6c1c80671601";

fs.mkdirSync(support, { recursive: true });
const baseEnv = { ...process.env, NGPLUS_APP_SUPPORT: support, NGPLUS_DATA_DIR: data, NGPLUS_ENV_FILE: envFile };
for (const k of ["http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NODE_USE_ENV_PROXY", "no_proxy", "NO_PROXY"]) delete baseEnv[k];

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok: Boolean(ok) });
  console.log((ok ? "PASS " : "FAIL ") + name + (extra ? " | " + extra : ""));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function wire(page) {
  const errs = [];
  page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
  page.on("pageerror", (e) => errs.push("pageerror: " + e.message.slice(0, 200)));
  page.on("response", (r) => { if (r.status() >= 400) { const u = r.status() + " " + r.url(); errs.push("HTTP " + u); console.log("HTTP_FAIL", u); } });
  return errs;
}

async function launch(extra) {
  const app = await electron.launch({ executablePath: appExe, args: [], env: { ...baseEnv, ...extra }, timeout: 60000 });
  const page = await app.firstWindow({ timeout: 60000 });
  const errs = wire(page);
  await page.waitForURL(/\/desktop/, { timeout: 60000 });
  return { app, page, errs };
}

const apiJson = (page, url) => page.evaluate(async (u) => {
  const r = await fetch(u, { cache: "no-store" });
  return await r.json();
}, url);

async function phaseGallery() {
  console.log("\n===== PHASE 1: gallery deletion / message-image removal =====");
  const { app, page, errs } = await launch({ NGPLUS_INITIAL_PAGE: "home", NGPLUS_INITIAL_MODE: "chat" });
  try {
    await page.waitForSelector(".ngd-home", { timeout: 60000 });
    await page.waitForSelector(".ngd-msgrow", { timeout: 30000 });
    await page.waitForTimeout(800);

    const msgRows = await page.locator(".ngd-msgrow").count();
    const genBtns = await page.getByRole("button", { name: /为这一幕配图/ }).count();
    const msgImgs = await page.locator(".ngd-msg-image").count();
    const genMarks = await page.locator(".ngd-msg-generating").count();
    check("酒馆消息泡下没有「为这一幕配图」按钮", genBtns === 0, "messages=" + msgRows);
    check("酒馆消息泡下没有旧消息图（ngd-msg-image）", msgImgs === 0);
    check("没有『正在作画』占位", genMarks === 0);

    await page.waitForSelector(".ngd-portraitswitch-btn.is-dark:not([disabled])", { timeout: 15000 });
    await page.locator(".ngd-portraitswitch-btn.is-dark").click();
    await page.waitForSelector(".ngd-darkscenes", { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector(".ngd-darkcount")?.textContent || "").includes("20"), null, { timeout: 15000 });
    check("暗面右栏显示 20 张", true);
    check("右栏缩略图最多 4 张", (await page.locator(".ngd-darkthumb").count()) === 4);

    await page.locator(".ngd-darkopen").click();
    await page.waitForSelector(".ngd-darkgallery-toolbar", { timeout: 10000 });
    const items0 = await page.locator(".ngd-darkgallery-item").count();
    check("相册打开显示 20 张卡片", items0 === 20, "count=" + items0);
    const checkboxes0 = await page.locator(".ngd-darkgallery-check input").count();
    check("每张都有选择复选框", checkboxes0 === 20, "count=" + checkboxes0);
    const delBtn = page.locator(".ngd-darkgallery-toolbar-actions").getByRole("button", { name: /删除选中/ });
    check("未选时「删除选中」禁用", await delBtn.isDisabled());
    check("有「全选」按钮", await page.getByRole("button", { name: "全选", exact: true }).count() === 1);
    await page.screenshot({ path: "/tmp/ngplus-delqa-01-gallery.png" });

    // 单张删除（大图页）
    await page.locator(".ngd-darkgallery-card").first().click();
    await page.waitForSelector(".ngd-darkgallery-big", { timeout: 5000 });
    check("大图页显示『删除这张』", (await page.locator(".ngd-modal").getByRole("button", { name: "删除这张", exact: true }).count()) === 1);
    await page.screenshot({ path: "/tmp/ngplus-delqa-02-bigview.png" });
    await page.locator(".ngd-modal").getByRole("button", { name: "删除这张", exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll(".ngd-modal")].some((m) => (m.textContent || "").includes("删除这张暗面时刻？")), null, { timeout: 5000 });
    const singleConfirm = page.locator(".ngd-modal").filter({ hasText: "删除这张暗面时刻？" });
    await page.screenshot({ path: "/tmp/ngplus-delqa-03-single-confirm.png" });
    await singleConfirm.getByRole("button", { name: "删除这张", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll(".ngd-darkgallery-item").length === 19, null, { timeout: 15000 });
    check("单张删除后相册 19 张（回到网格）", true, "note=" + (await page.locator(".ngd-darkgallery-note").innerText()).slice(0, 30));
    let api = await apiJson(page, "/api/chat/dark-scenes?masterId=" + ACTIVE);
    check("单张删除后 API images=19", api.images?.length === 19, "n=" + api.images?.length);

    // 多选 2 张删除
    const boxes = page.locator(".ngd-darkgallery-check input");
    await boxes.nth(0).check({ force: true });
    await boxes.nth(1).check({ force: true });
    await page.waitForFunction(() => (document.querySelector(".ngd-darkgallery-selcount")?.textContent || "").includes("已选 2 张"), null, { timeout: 5000 });
    const del2 = page.locator(".ngd-darkgallery-toolbar-actions").getByRole("button", { name: "删除选中 (2)" });
    check("勾选 2 张后显示已选 2 张且可删", (await del2.isEnabled()));
    await page.screenshot({ path: "/tmp/ngplus-delqa-04-multi-selected.png" });
    await del2.click();
    await page.waitForFunction(() => [...document.querySelectorAll(".ngd-modal")].some((m) => (m.textContent || "").includes("删除选中的 2 张暗面时刻？")), null, { timeout: 5000 });
    const multiConfirm = page.locator(".ngd-modal").filter({ hasText: "删除选中的 2 张暗面时刻？" });
    await multiConfirm.getByRole("button", { name: "删除 2 张", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll(".ngd-darkgallery-item").length === 17, null, { timeout: 15000 });
    check("多选删除后相册 17 张", true);
    check("多选删除后选中计数归零", (await page.locator(".ngd-darkgallery-selcount").innerText()).includes("勾选图片后可批量删除"));

    // 全选 / 取消全选
    await page.getByRole("button", { name: "全选", exact: true }).click();
    await page.waitForFunction(() => (document.querySelector(".ngd-darkgallery-selcount")?.textContent || "").includes("已选 17 张"), null, { timeout: 5000 });
    check("全选选中全部 17 张", true);
    check("全选后按钮变为『取消全选』", (await page.getByRole("button", { name: "取消全选", exact: true }).count()) === 1);
    check("全选后『删除选中 (17)』出现", (await page.getByRole("button", { name: "删除选中 (17)" }).count()) === 1);
    await page.getByRole("button", { name: "取消全选", exact: true }).click();
    await page.waitForFunction(() => (document.querySelector(".ngd-darkgallery-selcount")?.textContent || "").includes("勾选图片后可批量删除"), null, { timeout: 5000 });
    check("取消全选后清空选择", true);

    // 全选删除（清空剩余 17 张）
    await page.getByRole("button", { name: "全选", exact: true }).click();
    await page.getByRole("button", { name: "删除选中 (17)" }).click();
    await page.waitForFunction(() => [...document.querySelectorAll(".ngd-modal")].some((m) => (m.textContent || "").includes("删除选中的 17 张暗面时刻？")), null, { timeout: 5000 });
    await page.locator(".ngd-modal").filter({ hasText: "删除选中的 17 张暗面时刻？" }).getByRole("button", { name: "删除 17 张", exact: true }).click();
    await page.waitForSelector(".ngd-darkgallery-empty", { timeout: 15000 });
    check("全选删除后相册为空（空态）", (await page.locator(".ngd-darkgallery-item").count()) === 0);
    api = await apiJson(page, "/api/chat/dark-scenes?masterId=" + ACTIVE);
    check("全选删除后 API images=0", api.images?.length === 0, "n=" + api.images?.length);
    await page.screenshot({ path: "/tmp/ngplus-delqa-05-gallery-empty.png" });

    await page.locator(".ngd-modal").getByRole("button", { name: "收起相册", exact: true }).click();
    await page.waitForSelector(".ngd-darkgallery-toolbar", { state: "detached", timeout: 5000 });
    await page.waitForFunction(() => (document.querySelector(".ngd-darkcount")?.textContent || "").includes("0 张"), null, { timeout: 8000 });
    check("关闭相册后右栏显示 0 张", true);

    // 刷新后仍为空（持久化）
    await page.reload();
    await page.waitForSelector(".ngd-home", { timeout: 60000 });
    await page.waitForTimeout(1600);
    if ((await page.locator(".ngd-darkscenes").count()) === 0) {
      await page.locator(".ngd-portraitswitch-btn.is-dark").click();
      await page.waitForSelector(".ngd-darkscenes", { timeout: 8000 });
    }
    await page.waitForFunction(() => (document.querySelector(".ngd-darkcount")?.textContent || "").includes("0 张"), null, { timeout: 15000 });
    check("刷新/重载后暗面图库仍为 0 张（持久化）", true);

    check("Phase1 console errors = 0", errs.length === 0, errs.slice(0, 4).join(" || "));
  } catch (e) {
    console.log("PHASE1 FATAL", e instanceof Error ? e.stack : String(e));
    results.push({ name: "phase1_fatal", ok: false });
    try { await page.screenshot({ path: "/tmp/ngplus-delqa-phase1-fail.png" }); } catch {}
  } finally {
    await app.close();
  }
}

async function phaseMasterDelete() {
  console.log("\n===== PHASE 2: master deletion dialog =====");
  const { app, page, errs } = await launch({ NGPLUS_INITIAL_PAGE: "masters" });
  try {
    await page.waitForSelector('article[data-master-id="' + KEEP_MASTER + '"]', { timeout: 60000 });
    const cardA = page.locator('article[data-master-id="' + KEEP_MASTER + '"]');
    const cardB = page.locator('article[data-master-id="' + DEL_MASTER + '"]');
    check("会长页同时显示 144… 与 048… 两张测试卡", (await cardA.count()) === 1 && (await cardB.count()) === 1);

    // 取消删除：弹窗显示 2 张，但取消后什么都不变
    await cardA.locator('button[title^="删除 "]').click();
    await page.waitForFunction(() => [...document.querySelectorAll(".ngd-modal")].some((m) => (m.textContent || "").includes("暗面时刻图库有 2 张")), null, { timeout: 10000 });
    let modal = page.locator(".ngd-modal").filter({ hasText: "暗面时刻图库有 2 张" });
    const modalText = await modal.innerText();
    check("144… 删卡弹窗提示有 2 张暗面时刻图", modalText.includes("暗面时刻图库有 2 张"));
    check("弹窗有『仅删会长，保留暗面图』按钮", (await modal.getByRole("button", { name: "仅删会长，保留暗面图", exact: true }).count()) === 1);
    check("弹窗有『删除会长并删 2 张暗面图』按钮", (await modal.getByRole("button", { name: "删除会长并删 2 张暗面图", exact: true }).count()) === 1);
    await page.waitForTimeout(900);
    await page.screenshot({ path: "/tmp/ngplus-delqa-06-master-delete-dialog.png" });
    await modal.getByRole("button", { name: "取消", exact: true }).click();
    await page.waitForFunction(() => ![...document.querySelectorAll(".ngd-modal")].some((m) => (m.textContent || "").includes("暗面时刻图库有 2 张")), null, { timeout: 5000 });
    check("取消删卡后会长仍在", (await cardA.count()) === 1);
    let api = await apiJson(page, "/api/chat/dark-scenes?masterId=" + KEEP_MASTER);
    check("取消后 144… 暗面图仍为 2 张", api.images?.length === 2, "n=" + api.images?.length);

    // 保留分支
    await cardA.locator('button[title^="删除 "]').click();
    await page.waitForFunction(() => [...document.querySelectorAll(".ngd-modal")].some((m) => (m.textContent || "").includes("暗面时刻图库有 2 张")), null, { timeout: 5000 });
    modal = page.locator(".ngd-modal").filter({ hasText: "暗面时刻图库有 2 张" });
    await modal.getByRole("button", { name: "仅删会长，保留暗面图", exact: true }).click();
    await page.waitForFunction((id) => !document.querySelector('article[data-master-id="' + id + '"]'), KEEP_MASTER, { timeout: 20000 });
    check("『仅删会长，保留暗面图』后会长卡消失", true);
    const afterKeep = await apiJson(page, "/api/chat/dark-scenes?masterId=" + KEEP_MASTER);
    check("保留分支后 144… 暗面图仍为 2 张（未删）", afterKeep.images?.length === 2, "n=" + afterKeep.images?.length);

    // 一并删除分支（048…，2 张 QA 合成图）
    await cardB.locator('button[title^="删除 "]').click();
    await page.waitForFunction(() => [...document.querySelectorAll(".ngd-modal")].some((m) => (m.textContent || "").includes("暗面时刻图库有 2 张")), null, { timeout: 5000 });
    modal = page.locator(".ngd-modal").filter({ hasText: "暗面时刻图库有 2 张" });
    await modal.getByRole("button", { name: "删除会长并删 2 张暗面图", exact: true }).click();
    await page.waitForFunction((id) => !document.querySelector('article[data-master-id="' + id + '"]'), DEL_MASTER, { timeout: 20000 });
    check("『删除会长并删 2 张暗面图』后会长卡消失", true);
    const afterDel = await apiJson(page, "/api/chat/dark-scenes?masterId=" + DEL_MASTER);
    check("删图分支后 048… 暗面图 = 0", afterDel.images?.length === 0, "n=" + afterDel.images?.length);

    const mastersRes = await apiJson(page, "/api/masters");
    const ids = (mastersRes.masters || []).map((m) => m.id);
    check("删后 /api/masters 不再包含两张卡", !ids.includes(KEEP_MASTER) && !ids.includes(DEL_MASTER));
    await page.screenshot({ path: "/tmp/ngplus-delqa-07-masters-after.png" });
    check("Phase2 console errors = 0", errs.length === 0, errs.slice(0, 4).join(" || "));
  } catch (e) {
    console.log("PHASE2 FATAL", e instanceof Error ? e.stack : String(e));
    results.push({ name: "phase2_fatal", ok: false });
    try { await page.screenshot({ path: "/tmp/ngplus-delqa-phase2-fail.png" }); } catch {}
  } finally {
    await app.close();
  }
}

await phaseGallery();
await phaseMasterDelete();
const failed = results.filter((r) => !r.ok);
console.log("\n===== SUMMARY =====");
console.log("checks:", results.length, "passed:", results.length - failed.length, "failed:", failed.length);
if (failed.length) console.log("FAILED:", failed.map((f) => f.name).join(" | "));
console.log("DELQA_RESULT", failed.length === 0 ? "ALL_PASS" : "CHECK_FAILED");
process.exit(failed.length ? 1 : 0);