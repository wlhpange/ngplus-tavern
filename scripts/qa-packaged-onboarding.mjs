import { _electron as electron } from "playwright-core";
import fs from "node:fs";

const exe = "/Applications/二周目协会.app/Contents/MacOS/Electron";
const envBase = { ...process.env, NGPLUS_ENV_FILE: "/tmp/ngplus-qa-env.local", NGPLUS_INITIAL_PAGE: "" };

async function flow(label, skip) {
  const data = "/tmp/ngplus-fresh-qa-" + label;
  const support = "/tmp/ngplus-qa-appsupport-fresh-" + label;
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(support, { recursive: true, force: true });
  fs.mkdirSync(data, { recursive: true });
  const app = await electron.launch({ executablePath: exe, args: [], env: { ...envBase, NGPLUS_DATA_DIR: data, NGPLUS_APP_SUPPORT: support } });
  const page = await app.firstWindow();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 250)); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 250)));
  await page.waitForURL(/\/desktop/, { timeout: 45000 });
  await page.waitForTimeout(1900);
  console.log(label, "gate?", await page.locator(".ngd-gate").count(), "|", (await page.locator("body").innerText()).slice(0, 80).replace(/\n/g, " | "));
  await page.screenshot({ path: "/tmp/ngd-qa-gate-" + label + ".png" });
  await page.getByRole("button", { name: /推开它/ }).click();
  await page.waitForTimeout(1800);
  console.log(label, "onboarding?", await page.locator(".ngd-mst-onboard").count(), "cards", await page.locator(".ngd-mst-card").count());
  await page.screenshot({ path: "/tmp/ngd-qa-onboarding-" + label + ".png" });
  if (skip) {
    await page.getByRole("button", { name: /先不选，直接进门/ }).click();
  } else {
    await page.getByRole("button", { name: /选 TA 执掌/ }).first().click();
  }
  await page.waitForTimeout(2400);
  console.log(label, "after:", page.url(), "| home page?", await page.locator(".ngd-page.ngd-home").count(), "| sidebar?", await page.locator(".ngd-sidebar").count());
  console.log(label, "h1:", (await page.locator("h1").first().innerText()).replace(/\n/g, " "));
  await page.screenshot({ path: "/tmp/ngd-qa-after-onboarding-" + label + ".png" });
  console.log(label, "ERRORS", errors.length ? errors.slice(0, 4) : "none");
  await app.close();
}

await flow("choose", false);
await flow("skip", true);
console.log("DONE");
