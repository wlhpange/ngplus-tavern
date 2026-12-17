import { _electron as electron } from "playwright-core";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const SUPPORT = "/tmp/ngplus-buground-support";
const env = { ...process.env, NGPLUS_APP_SUPPORT: SUPPORT, NGPLUS_DATA_DIR: "/tmp/ngplus-buground-data", NGPLUS_ENV_FILE: "/tmp/ngplus-buground-env.local", NGPLUS_INITIAL_PAGE: "home" };
fs.writeFileSync("/tmp/ngplus-buground-env.local", "# QA env\n");
const app = await electron.launch({ executablePath: "/Applications/二周目协会.app/Contents/MacOS/Electron", args: [], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));
const log = (...a) => console.log(...a);
try {
  await page.waitForURL(/\/desktop/, { timeout: 45000 });
  await page.waitForTimeout(2500);
  const port = new URL(page.url()).port;
  const rt = SUPPORT + "/runtime-electron-2026121721";
  log("RUNTIME link next ->", fs.readlinkSync(rt + "/node_modules/next"));
  log("RUNTIME link better-sqlite3 ->", fs.readlinkSync(rt + "/node_modules/better-sqlite3"));
  log("READY marker", JSON.stringify(fs.readFileSync(rt + "/.ready", "utf8").trim()));
  log("SYMLINKS relative?", !fs.readlinkSync(rt + "/node_modules/next").startsWith("/"), "| marker has v2", fs.readFileSync(rt + "/.ready", "utf8").startsWith("v2|"));
  log("FIRST LOAD", await page.locator(".ngd-page").getAttribute("class"));

  // --- Key save + clear (same-port restart) ---
  let r = await page.evaluate(() => window.ngd.saveBuiltinKey("DEEPSEEK_API_KEY", "sk-bugfix-test-123456"));
  const hasKey = await page.evaluate(async () => (await (await fetch("/api/settings")).json()).hasKey);
  r = await page.evaluate(() => window.ngd.saveBuiltinKey("DEEPSEEK_API_KEY", ""));
  const hasKey2 = await page.evaluate(async () => (await (await fetch("/api/settings")).json()).hasKey);
  log("KEY restart", hasKey, "->", hasKey2);

  // --- backend kill -> auto recovery ---
  const pid = execFileSync("/bin/sh", ["-c", "lsof -tiTCP:" + port + " -sTCP:LISTEN | head -1"]).toString().trim();
  log("BACKEND pid", pid);
  process.kill(Number(pid), "SIGKILL");
  let recovered = false;
  for (let i = 0; i < 30; i++) {
    await new Promise((res) => setTimeout(res, 300));
    const ok = await page.evaluate(async () => { try { const r = await fetch("/api/health"); return r.ok; } catch { return false; } });
    if (ok) { recovered = true; break; }
  }
  log("RECOVERED", recovered);
  await page.waitForTimeout(700);
  log("TOAST present", (await page.locator("body").innerText()).includes("本地服务已自动重新连上"), "| errors", errors.length ? errors.slice(0, 4) : "none");
  await page.screenshot({ path: "/tmp/ngd-bugfix-recovered.png" });

  // --- close menu item ---
  let closed = false; app.on("close", () => { closed = true; });
  const clickInfo = await app.evaluate(({ Menu }) => {
    const w = Menu.getApplicationMenu().items.find((i) => i.label === "窗口");
    const c = w && w.submenu.items.find((i) => i.label === "关闭窗口");
    if (!c) return "NO_CLOSE_ITEM";
    c.click();
    return "CLICKED";
  });
  for (let i = 0; i < 40; i++) { await new Promise((res) => setTimeout(res, 200)); if (closed) break; }
  await new Promise((res) => setTimeout(res, 700));
  const listening = execFileSync("/bin/sh", ["-c", "lsof -nP -iTCP:" + port + " -sTCP:LISTEN 2>/dev/null | tail -n +2 | wc -l | tr -d ' '"]).toString().trim();
  log("CLOSE", clickInfo, "| closed", closed, "| listeners after", listening);
  try { await app.close(); } catch {}
} catch (e) { log("FATAL", e instanceof Error ? e.stack : String(e)); try { await app.close(); } catch {} }
