"use strict";

/**
 * 二周目协会 · Electron desktop shell.
 *
 * It owns the whole desktop experience: a hidden-inset window, the native menu,
 * file dialogs, and the bundled Next.js backend (spawned with the bundled Node
 * runtime so better-sqlite3's ABI always matches). The renderer is the new
 * /desktop React layer served by that same loopback server.
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const { spawn } = require("node:child_process");

const APP_NAME = "二周目协会";
const APP_VERSION = "2.0.0";
const DEFAULT_BUILD_TAG = "2026121719";

app.setName(APP_NAME);

const DEV_URL = process.env.NGPLUS_DEV_URL || "";
const DEV_BACKEND = process.env.NGPLUS_BACKEND_DIR || "";
const IS_DEV = Boolean(DEV_URL || DEV_BACKEND);

let mainWindow = null;
let backendProc = null;
let backendStopping = false;
let backendPort = 0;
let backendOrigin = "";
let appOrigin = "";
let appSupportRoot = "";
let dataDir = "";
let logsDir = "";
let logFile = "";
let envFile = "";
let runtimeDir = "";
let buildTag = DEFAULT_BUILD_TAG;
let appReady = false;
let lastBackendError = "";

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readText(file, fallback = "") {
  try { return fs.readFileSync(file, "utf8"); } catch { return fallback; }
}

function setupPaths() {
  appSupportRoot = process.env.NGPLUS_APP_SUPPORT || path.join(app.getPath("appData"), "NgPlusGuild");
  dataDir = process.env.NGPLUS_DATA_DIR || path.join(appSupportRoot, "data");
  logsDir = path.join(appSupportRoot, "logs");
  logFile = path.join(logsDir, "backend.log");
  envFile = process.env.NGPLUS_ENV_FILE || path.join(appSupportRoot, "env.local");
  ensureDir(appSupportRoot);
  ensureDir(dataDir);
  ensureDir(logsDir);

  const backendRoot = DEV_BACKEND || path.join(process.resourcesPath, "Backend");
  const versionText = readText(path.join(backendRoot, "backend-version.txt"), "").trim();
  const m = versionText.match(/\(([^)]+)\)/);
  buildTag = m ? m[1] : (process.env.NGPLUS_BUILD_TAG || DEFAULT_BUILD_TAG);
  runtimeDir = path.join(appSupportRoot, "runtime-electron-" + buildTag);
}

function backendSourceDir() {
  return DEV_BACKEND || path.join(process.resourcesPath, "Backend");
}

function nodeBinary() {
  if (process.env.NGPLUS_NODE_BIN) return process.env.NGPLUS_NODE_BIN;
  if (!DEV_BACKEND) {
    const bundled = path.join(process.resourcesPath, "Runtime", "node");
    if (fs.existsSync(bundled)) return bundled;
  }
  for (const candidate of ["/usr/local/bin/node", "/opt/homebrew/bin/node", "/usr/bin/node"]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return process.execPath;
}

function ensureRuntime() {
  if (DEV_BACKEND) return DEV_BACKEND;
  const src = path.join(process.resourcesPath, "Backend");
  if (!fs.existsSync(path.join(src, "server.js"))) {
    throw new Error("应用资源缺少内置服务（Backend/server.js）。");
  }
  const marker = path.join(runtimeDir, ".ready");
  if (!fs.existsSync(marker) || !fs.existsSync(path.join(runtimeDir, "server.js"))) {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
    ensureDir(runtimeDir);
    fs.cpSync(src, runtimeDir, { recursive: true });
    fs.writeFileSync(marker, buildTag + "\n");
  }
  return runtimeDir;
}

function seedIfNeeded() {
  const db = path.join(dataDir, "ngplus.db");
  if (fs.existsSync(db)) return;
  const seed = path.join(backendSourceDir(), "seed-data", "ngplus.db");
  if (fs.existsSync(seed)) {
    fs.copyFileSync(seed, db);
  }
}

function parseEnvFile(file) {
  const out = {};
  const text = readText(file, "");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

function writeEnvKey(file, envName, value) {
  const existing = readText(file, "# 二周目协会 · 本机环境变量（由 Electron 应用生成；仅保存在这台 Mac 上）\n");
  const lines = existing.split(/\r?\n/);
  const out = [];
  let replaced = false;
  for (const line of lines) {
    const i = line.indexOf("=");
    if (i > 0 && line.slice(0, i).trim() === envName) {
      if (value) { out.push(envName + "=" + value); replaced = true; }
      continue;
    }
    out.push(line);
  }
  if (value && !replaced) {
    while (out.length && out[out.length - 1] === "") out.pop();
    out.push(envName + "=" + value);
  }
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, out.join("\n") + "\n", { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function waitForHealth(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch("http://127.0.0.1:" + port + "/api/health", { signal: AbortSignal.timeout(1500) });
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function stopBackend() {
  if (!backendProc) return Promise.resolve();
  backendStopping = true;
  const proc = backendProc;
  backendProc = null;
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; backendStopping = false; resolve(); } };
    proc.once("exit", finish);
    try { proc.kill("SIGTERM"); } catch { finish(); return; }
    const timer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* ignore */ } finish(); }, 4000);
    proc.once("exit", () => clearTimeout(timer));
  });
}

async function startBackend() {
  if (DEV_URL && !DEV_BACKEND) {
    backendOrigin = new URL(DEV_URL).origin;
    appOrigin = backendOrigin;
    return;
  }
  const cwd = ensureRuntime();
  seedIfNeeded();
  if (!backendPort) backendPort = Number(process.env.NGPLUS_PORT) || (await getFreePort());
  ensureDir(logsDir);
  const logFd = fs.openSync(logFile, "a");
  const envFileValues = parseEnvFile(envFile);
  const env = {
    ...process.env,
    ...envFileValues,
    DATABASE_PATH: path.join(dataDir, "ngplus.db"),
    PORT: String(backendPort),
    HOSTNAME: "127.0.0.1",
    NODE_ENV: "production",
    CRON_ENABLED: "1",
    NEXT_TELEMETRY_DISABLED: "1",
  };
  const serverPath = path.join(cwd, "server.js");
  const proc = spawn(nodeBinary(), [serverPath], {
    cwd,
    env,
    stdio: ["ignore", logFd, logFd],
  });
  backendProc = proc;
  proc.on("exit", (code) => {
    if (!backendStopping && backendProc === proc) {
      backendProc = null;
      lastBackendError = "本地服务意外退出（" + code + "）";
    }
  });
  const healthy = await waitForHealth(backendPort, 45000);
  if (!healthy) {
    lastBackendError = readText(logFile, "").slice(-1500);
    throw new Error("本地服务没有在预期时间内启动。\n" + lastBackendError);
  }
  backendOrigin = "http://127.0.0.1:" + backendPort;
  appOrigin = backendOrigin;
}

async function restartBackend() {
  await stopBackend();
  // Keep the same loopback port: the renderer is already loaded from this
  // origin and all relative /api fetches must keep working after the restart.
  await startBackend();
  return true;
}

function applyCommand(command) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("ngd:command", command);
  }
}

function buildMenu() {
  const navItems = [
    ["主厅", "home", "1"],
    ["委托告示板", "quests", "2"],
    ["冒险者档案", "character", "3"],
    ["协会商店", "shop", "4"],
    ["技能星图", "skills", "5"],
    ["世界书", "worldbook", "6"],
    ["记忆书", "memory", "7"],
    ["聊天记录", "records", "8"],
    ["会长们", "masters", "9"],
  ];
  const navSubmenu = navItems.map(([label, key, accel]) => ({
    label,
    accelerator: "CmdOrCtrl+" + accel,
    click: () => applyCommand("nav:" + key),
  }));
  navSubmenu.push({ type: "separator" });
  navSubmenu.push({ label: "协会设置…", accelerator: "CmdOrCtrl+,", click: () => applyCommand("settings") });

  const template = [
    {
      label: APP_NAME,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { role: "undo" }, { role: "redo" }, { type: "separator" },
        { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
      ],
    },
    { label: "前往", submenu: navSubmenu },
    {
      label: "显示",
      submenu: [
        { label: "放大界面字号", accelerator: "CmdOrCtrl+=", click: () => applyCommand("scale-up") },
        { label: "缩小界面字号", accelerator: "CmdOrCtrl+-", click: () => applyCommand("scale-down") },
        { label: "恢复默认字号", accelerator: "CmdOrCtrl+0", click: () => applyCommand("scale-reset") },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(IS_DEV ? [{ type: "separator" }, { role: "reload" }, { role: "toggleDevTools" }] : []),
      ],
    },
    {
      label: "窗口",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function initialURL() {
  const raw = DEV_URL || "http://127.0.0.1:" + backendPort + "/desktop";
  const url = new URL(raw);
  const page = process.env.NGPLUS_INITIAL_PAGE || "";
  const tab = process.env.NGPLUS_INITIAL_TAB || "general";
  const valid = ["home", "quests", "character", "shop", "skills", "worldbook", "memory", "records", "masters", "settings"];
  if (valid.includes(page)) {
    url.hash = page === "settings" ? "#/settings/" + tab : "#/" + page;
  }
  const mode = process.env.NGPLUS_INITIAL_MODE;
  if (mode === "chat" || mode === "quest") url.searchParams.set("mode", mode);
  if (process.env.NGPLUS_QA_TEXT_SCALE) url.searchParams.set("scale", process.env.NGPLUS_QA_TEXT_SCALE);
  return url.toString();
}

function loadingPath() {
  return path.join(__dirname, "loading.html");
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1180,
    minHeight: 760,
    show: false,
    title: APP_NAME,
    backgroundColor: "#050812",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 18 },
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.once("ready-to-show", () => {
    if (mainWindow) mainWindow.show();
  });
  mainWindow.on("closed", () => { mainWindow = null; });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http:") || url.startsWith("https:")) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    try {
      const target = new URL(url);
      if (appOrigin && target.origin !== appOrigin) {
        event.preventDefault();
        if (url.startsWith("http:") || url.startsWith("https:")) shell.openExternal(url);
      }
    } catch { /* ignore */ }
  });

  mainWindow.loadFile(loadingPath()).catch(() => {});
  return mainWindow;
}

async function bootApplication() {
  try {
    await startBackend();
    if (!mainWindow) mainWindow = createWindow();
    await mainWindow.loadURL(initialURL());
    appReady = true;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    lastBackendError = message;
    if (!mainWindow) mainWindow = createWindow();
    const html = "<!doctype html><meta charset='utf-8'><body style='margin:0;background:#050812;color:#f4eddf;font-family:-apple-system,PingFang SC,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh'><div style='max-width:560px;text-align:center'><div style='font-family:Songti SC,serif;font-size:26px;margin-bottom:12px'>协会的门卡住了</div><p style='color:#9698ae;line-height:1.7'>" + message.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c])) + "</p><p style='color:#646a80;margin-top:18px'>请退出后重试；如果仍然失败，可在日志目录查看 backend.log。</p></div></body>";
    mainWindow.loadURL("data:text/html;charset=UTF-8," + encodeURIComponent(html)).catch(() => {});
  }
}

function resolvePathKind(kind) {
  switch (kind) {
    case "data": return dataDir;
    case "logs": return fs.existsSync(logFile) ? logFile : logsDir;
    case "avatars": return path.join(dataDir, "avatars");
    case "backgrounds": return path.join(dataDir, "backgrounds");
    case "scenes": return path.join(dataDir, "scenes");
    case "env":
      if (!fs.existsSync(envFile)) {
        ensureDir(path.dirname(envFile));
        fs.writeFileSync(envFile, "# 二周目协会 · 本机环境变量\n# DEEPSEEK_API_KEY=\n# OPENCODE_API_KEY=\n", { mode: 0o600 });
      }
      return envFile;
    default: return null;
  }
}

function mimeFromName(name) {
  const ext = path.extname(name).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "application/octet-stream";
}

function registerIpc() {
  ipcMain.handle("ngd:save-text", async (_e, payload) => {
    const defaultName = typeof payload?.defaultName === "string" ? payload.defaultName : "ngplus-export.txt";
    const content = typeof payload?.content === "string" ? payload.content : "";
    const ext = path.extname(defaultName).toLowerCase();
    const filters = ext === ".csv" ? [{ name: "CSV 表格", extensions: ["csv"] }]
      : ext === ".md" ? [{ name: "Markdown", extensions: ["md"] }]
      : [{ name: "文本", extensions: [ext.replace(".", "") || "txt"] }];
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "保存文件",
      defaultPath: path.join(app.getPath("documents"), defaultName),
      filters,
    });
    if (result.canceled || !result.filePath) return false;
    try {
      fs.writeFileSync(result.filePath, content, "utf8");
      return true;
    } catch { return false; }
  });

  ipcMain.handle("ngd:open-path", async (_e, kind) => {
    const target = resolvePathKind(String(kind ?? ""));
    if (!target) return false;
    try {
      if (kind === "logs" || kind === "env") {
        if (fs.existsSync(target)) await shell.openPath(target);
        else await shell.openPath(path.dirname(target));
      } else {
        await shell.openPath(target);
      }
      return true;
    } catch { return false; }
  });

  ipcMain.handle("ngd:pick-avatar", async () => {
    const avatars = path.join(dataDir, "avatars");
    ensureDir(avatars);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "从数据目录选一张已上传过的图片",
      defaultPath: avatars,
      properties: ["openFile"],
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    try {
      const file = result.filePaths[0];
      const stat = fs.statSync(file);
      if (stat.size > 8 * 1024 * 1024) return { canceled: false, error: "图片超过 8MB，请换一张小一点的。" };
      const buf = fs.readFileSync(file);
      return { canceled: false, name: path.basename(file), mime: mimeFromName(file), base64: buf.toString("base64") };
    } catch (e) {
      return { canceled: false, error: e instanceof Error ? e.message : "读取图片失败。" };
    }
  });

  ipcMain.handle("ngd:save-builtin-key", async (_e, payload) => {
    const envName = String(payload?.envName ?? "");
    const value = String(payload?.value ?? "");
    if (!["DEEPSEEK_API_KEY", "OPENCODE_API_KEY"].includes(envName)) {
      return { ok: false, error: "不支持的 Key 名称。" };
    }
    if (/[\r\n]/.test(value)) return { ok: false, error: "Key 不能包含换行。" };
    try {
      writeEnvKey(envFile, envName, value.trim());
      if (DEV_URL && !DEV_BACKEND) {
        return { ok: true };
      }
      await restartBackend();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "写入 Key 或重启服务失败。" };
    }
  });
}

app.whenReady().then(async () => {
  setupPaths();
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: APP_VERSION,
    version: buildTag,
    copyright: "© 2026 二周目协会",
  });
  buildMenu();
  registerIpc();
  createWindow();
  await bootApplication();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      if (appReady) mainWindow.loadURL(initialURL()).catch(() => {});
    }
  });
});

app.on("before-quit", () => {
  void stopBackend();
});

app.on("window-all-closed", () => {
  app.quit();
});

process.on("uncaughtException", (err) => {
  try { ensureDir(logsDir); fs.appendFileSync(logFile, "\n[electron] " + (err && err.stack ? err.stack : String(err)) + "\n"); } catch { /* ignore */ }
});
process.on("unhandledRejection", (err) => {
  try { fs.appendFileSync(logFile, "\n[electron:rejection] " + String(err) + "\n"); } catch { /* ignore */ }
});
