import { _electron as electron } from "playwright-core";
const env = { ...process.env, NGPLUS_APP_SUPPORT: "/tmp/ngplus-doc-support", NGPLUS_DATA_DIR: "/tmp/ngplus-doc-data", NGPLUS_ENV_FILE: "/tmp/ngplus-doc-env.local", NGPLUS_INITIAL_PAGE: "home" };
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 250)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 250)));
await page.waitForURL(/\/desktop/, { timeout: 45000 });
await page.waitForTimeout(2400);
await page.screenshot({ path: "/tmp/ngd-doc-final/01-home-quest.png" });
await page.getByRole("button", { name: "酒馆" }).first().click();
await page.waitForTimeout(1700);
await page.screenshot({ path: "/tmp/ngd-doc-final/02-home-chat.png" });

const shots = [
  ["03-quests", "#/quests", "委托告示板"],
  ["04-character", "#/character", "你的第二份人生"],
  ["05-shop", "#/shop", "买一点仪式感"],
  ["06-skills", "#/skills", "让习惯长出枝桠"],
  ["07-worldbook", "#/worldbook", "为故事写下的设定册"],
  ["08-memory", "#/memory", "会长记得的那些小事"],
  ["09-records", "#/records", "协会的旧档案"],
  ["10-masters", "#/masters", "今夜，谁在灯下等你"],
  ["11-settings-general", "#/settings/general", "协会章程"],
  ["12-settings-model", "#/settings/model", "协会章程"],
  ["13-settings-image", "#/settings/image", "协会章程"],
  ["14-settings-data", "#/settings/data", "协会章程"],
];
for (const [name, hash, expect] of shots) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  try { await page.waitForFunction((exp) => (document.querySelector("h1")?.innerText || "").includes(exp), expect, { timeout: 6000 }); } catch {}
  await page.waitForFunction(() => !/正在翻|正在读取|正在读|正在点亮/.test(document.querySelector(".ngd-page")?.innerText || ""), { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(1000);
  await page.screenshot({ path: "/tmp/ngd-doc-final/" + name + ".png" });
  console.log("shot", name, (await page.locator(".ngd-page").innerText()).length);
}
console.log("ERRORS", errors.length ? errors.slice(0, 4) : "none");
await app.close();
