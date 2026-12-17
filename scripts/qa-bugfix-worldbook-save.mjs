import { _electron as electron } from "playwright-core";
const env = { ...process.env, NGPLUS_APP_SUPPORT: "/tmp/ngplus-inputqa-support", NGPLUS_DATA_DIR: "/tmp/ngplus-inputqa-data", NGPLUS_ENV_FILE: "/tmp/ngplus-inputqa-env.local", NGPLUS_INITIAL_PAGE: "worldbook" };
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
try {
  await page.waitForURL(/\/desktop/, { timeout: 45000 });
  await page.waitForSelector(".ngd-wb-entry", { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.locator(".ngd-wb-entry").first().getByRole("button", { name: "编辑" }).click();
  await page.waitForSelector(".ngd-modal");
  const ta = page.locator(".ngd-modal textarea").first();
  await ta.click();
  await page.keyboard.type("【QA保存】");
  const typed = await ta.inputValue();
  await page.getByRole("button", { name: "保存条目" }).click();
  await page.waitForFunction(() => !document.querySelector(".ngd-modal"), { timeout: 8000 });
  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForSelector(".ngd-wb-entry", { timeout: 15000 });
  await page.waitForTimeout(700);
  await page.locator(".ngd-wb-entry").first().getByRole("button", { name: "编辑" }).click();
  await page.waitForSelector(".ngd-modal");
  await page.waitForTimeout(300);
  const reopened = await page.locator(".ngd-modal textarea").first().inputValue();
  console.log("WB save: typed tail", JSON.stringify(typed.slice(-6)), "| reopened has QA保存?", reopened.includes("【QA保存】"), "| same value?", reopened === typed);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
} catch (e) { console.log("FATAL", e instanceof Error ? e.stack : String(e)); }
finally { await app.close(); }
