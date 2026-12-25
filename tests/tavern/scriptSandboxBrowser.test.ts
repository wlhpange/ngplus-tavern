import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import { chromium, type Browser, type Page } from "playwright-core";
import type { Db } from "../../src/server/db";
import { masters } from "../../src/server/db/schema";
import { createTestDb } from "../llm/helpers";
import { createSession } from "../../src/server/chatSessions";
import {
  applyScriptVariablePatch,
  getOrMigrateSessionVariables,
} from "../../src/server/tavern/variableService";
import { runSandboxScript as runRunnerInNode } from "../../src/lib/tavern/scriptSandboxRunner";

/**
 * 真实 Chrome 端到端测试（可选）：
 * - 用 typescript.transpileModule 把真实的 scriptSandbox.ts + scriptSandboxRunner.ts 编成
 *   浏览器可执行的小型 CJS 包注入页面（不经过重写/替换，测的就是生产模块）；
 * - 若本机没有可启动的 Chrome，则 beforeAll 捕获错误、各用例 ctx.skip()（不失败）。
 */

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter((p): p is string => typeof p === "string" && p.length > 0);

const CHROME_PATH = CHROME_CANDIDATES.find((p) => {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
});

function compileModule(rel: string): string {
  const filename = path.resolve(process.cwd(), rel);
  const source = fs.readFileSync(filename, "utf8");
  return ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function buildBrowserBundle(): string {
  const sandbox = compileModule("src/lib/tavern/scriptSandbox.ts");
  const runner = compileModule("src/lib/tavern/scriptSandboxRunner.ts");
  return [
    "(function () {",
    "  var __mods = {};",
    "  function __define(name, factory) {",
    "    var module = { exports: {} };",
    "    __mods[name] = module;",
    "    factory(module, module.exports, function (id) {",
    "      if (id === './scriptSandbox') return __mods['scriptSandbox'].exports;",
    "      throw new Error('unknown module ' + id);",
    "    });",
    "  }",
    "  __define('scriptSandbox', function (module, exports, require) {",
    sandbox,
    "  });",
    "  __define('scriptSandboxRunner', function (module, exports, require) {",
    runner,
    "  });",
    "  window.__NG_SANDBOX_TEST__ = { runner: __mods['scriptSandboxRunner'].exports, pure: __mods['scriptSandbox'].exports };",
    "})();",
  ].join("\n");
}

interface BrowserResultShape {
  ok: boolean;
  patches?: Array<{ key: string; value: string }>;
  display?: string;
  logs?: string[];
  error?: string;
}

interface BrowserRunnerOutcome {
  ok: boolean;
  result?: BrowserResultShape;
  elapsedMs?: number;
  error?: string;
}

interface BrowserRunReport {
  outcome: BrowserRunnerOutcome;
  framesBefore: number;
  framesAfter: number;
  wallMs: number;
  safeInput: {
    charName: string;
    messages: Array<{ role: string; content: string }>;
    variables: Record<string, string>;
    fields: Array<{ key: string }>;
  };
}

let browser: Browser | null = null;
let page: Page | null = null;
let hostServer: http.Server | null = null;

beforeAll(async () => {
  if (!CHROME_PATH) {
    console.warn("[scriptSandboxBrowser] 跳过真实浏览器验证：未找到可用的 Chrome/Chromium 可执行文件");
    return;
  }
  try {
    // 用真实 http://127.0.0.1 源承载宿主页面（与生产一致）。
    // 实测 Chrome 159 在 about:blank/setContent 页面里创建 sandboxed srcdoc iframe 会触发浏览器自身
    // FATAL（site_instance_impl.cc Check failed: has_site_），与沙箱代码无关；真实 HTTP 源正常。
    hostServer = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>");
    });
    await new Promise<void>((resolve, reject) => {
      hostServer!.once("error", reject);
      hostServer!.listen(0, "127.0.0.1", () => resolve());
    });
    const address = hostServer.address();
    if (!address || typeof address === "string") throw new Error("无法启动本地测试 HTTP 服务器");
    const pageUrl = "http://127.0.0.1:" + address.port + "/";
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      timeout: 20000,
      args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
    });
    const created = await browser.newPage();
    created.on("pageerror", (err) => {
      console.warn("[sandbox browser pageerror]", err.message);
    });
    await created.goto(pageUrl, { waitUntil: "load" });
    await created.addScriptTag({ content: buildBrowserBundle() });
    const ready = await created.evaluate(() => {
      const w = window as unknown as { __NG_SANDBOX_TEST__?: { runner?: { runSandboxScript?: unknown } } };
      return typeof w.__NG_SANDBOX_TEST__?.runner?.runSandboxScript;
    });
    if (ready !== "function") throw new Error("浏览器测试包未成功注入");
    page = created;
  } catch (e) {
    console.warn("[scriptSandboxBrowser] 跳过真实浏览器验证：", e instanceof Error ? e.message : String(e));
    try {
      await browser?.close();
    } catch {
      // ignore
    }
    try {
      hostServer?.close();
    } catch {
      // ignore
    }
    hostServer = null;
    browser = null;
    page = null;
  }
}, 60000);

afterAll(async () => {
  try {
    await browser?.close();
  } catch {
    // ignore
  }
  try {
    hostServer?.close();
  } catch {
    // ignore
  }
});

async function browserRun(
  p: Page,
  scriptSource: string,
  inputSource: unknown,
  options: { timeoutMs?: number; nonce?: string } = {},
): Promise<BrowserRunReport> {
  return await p.evaluate(
    async (arg) => {
      const w = window as unknown as {
        __NG_SANDBOX_TEST__: {
          runner: {
            runSandboxScript: (opts: Record<string, unknown>) => Promise<BrowserRunnerOutcome>;
          };
          pure: { buildSandboxInput: (src: unknown) => BrowserRunReport["safeInput"] };
        };
      };
      const api = w.__NG_SANDBOX_TEST__;
      const input = api.pure.buildSandboxInput(arg.inputSource);
      const framesBefore = document.querySelectorAll("iframe").length;
      const started = performance.now();
      const outcome = await api.runner.runSandboxScript({ scriptSource: arg.scriptSource, input, ...arg.options });
      const wallMs = performance.now() - started;
      const framesAfter = document.querySelectorAll("iframe").length;
      return { outcome, framesBefore, framesAfter, wallMs, safeInput: input };
    },
    { scriptSource, inputSource, options },
  );
}

const BASE_INPUT_SOURCE = {
  charName: "小夜",
  messages: [
    { role: "user", content: "你好" },
    { role: "system", content: "system-secret-should-drop" },
    { role: "assistant", content: "欢迎来到酒馆" },
    { role: "user", content: "现在状态如何？" },
  ],
  variables: { hp: "10", my_field: "旧值", apiKey: "sk-browser-secret", sessionId: "sess-secret" },
  fields: [
    { key: "hp", label: "生命", kind: "text", fallback: "", source: "card" },
    { key: "my_field", label: "我的字段", kind: "text", fallback: "", source: "card" },
  ],
};

describe("P2-2 真实浏览器：runner 基础行为", () => {
  it("Node 非浏览器环境调用可控失败，不抛 / 不建 iframe", async () => {
    const outcome = await runRunnerInNode({
      scriptSource: "TavernSandbox.setVariable('hp', 1);",
      input: { charName: "", messages: [], variables: {}, fields: [] },
    });
    expect(outcome).toEqual({ ok: false, error: "沙箱仅在浏览器中运行" });
  });

  it("合法脚本读取只读快照 → 补丁/显示/日志 → 服务端落库 → 下一轮读取生效", async (ctx) => {
    if (!page) {
      ctx.skip();
      return;
    }
    const script = [
      "if (!Object.isFrozen(TavernSandbox) || !Object.isFrozen(TavernSandbox.input)) throw new Error('not frozen');",
      "if (!Object.isFrozen(TavernSandbox.input.variables) || !Object.isFrozen(TavernSandbox.input.fields[0])) throw new Error('input not deep frozen');",
      "try { TavernSandbox.input.variables.hp = 'hacked'; throw new Error('mutation did not throw'); } catch (e) { if (String(e && e.message).indexOf('mutation did not throw') !== -1) throw e; }",
      "if (TavernSandbox.input.variables.hp !== '10') throw new Error('input mutated');",
      "if (TavernSandbox.input.messages.length !== 3) throw new Error('messages=' + TavernSandbox.input.messages.length);",
      "if (TavernSandbox.input.variables.apiKey !== undefined || TavernSandbox.input.variables.sessionId !== undefined) throw new Error('sensitive field leaked');",
      "if (JSON.stringify(TavernSandbox.input).indexOf('sk-browser-secret') !== -1 || JSON.stringify(TavernSandbox.input).indexOf('system-secret') !== -1) throw new Error('secret in input');",
      "if (TavernSandbox.getInput() !== TavernSandbox.input) throw new Error('getInput mismatch');",
      "var hp = Number(TavernSandbox.input.variables.hp);",
      "TavernSandbox.setVariables({ my_field: '星夜' });",
      "TavernSandbox.patch({ key: 'hp', value: hp + 5 });",
      "TavernSandbox.display('状态更新：' + TavernSandbox.input.charName);",
      "TavernSandbox.log('hp', hp, '→', hp + 5);",
      "TavernSandbox.log('extra line');",
      "console.log('console.log 不进入 logs，但也不应让脚本失败');",
    ].join("\n");
    const report = await browserRun(page, script, BASE_INPUT_SOURCE);
    expect(report.outcome.ok).toBe(true);
    expect(report.outcome.result).toEqual({
      ok: true,
      patches: [
        { key: "my_field", value: "星夜" },
        { key: "hp", value: "15" },
      ],
      display: "状态更新：小夜",
      logs: ["hp 10 → 15", "extra line"],
    });
    expect(typeof report.outcome.elapsedMs).toBe("number");
    expect(report.framesBefore).toBe(0);
    expect(report.framesAfter).toBe(0);

    // 浏览器得到的 patches 进入真实服务端校验/落库，下一轮（getOrMigrate）读到新值
    const { db, userId }: { db: Db; userId: string } = createTestDb();
    const masterId = randomUUID();
    db.insert(masters)
      .values({
        id: masterId,
        ownerId: userId,
        name: "浏览器测试卡",
        personaJson: JSON.stringify({ description: "{{my_field}} {{hp}}", first_mes: "你好" }),
        isOfficial: 0,
        createdAt: Date.now(),
      })
      .run();
    const sessionId = createSession(db, userId, masterId, "浏览器测试会话");
    const applied = applyScriptVariablePatch(db, userId, sessionId, {
      expectedRevision: 0,
      patches: report.outcome.result!.patches,
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.state.revision).toBe(1);
      expect(applied.skipped).toEqual([]);
    }
    const next = getOrMigrateSessionVariables(db, userId, sessionId);
    expect(next.values.my_field).toBe("星夜");
    expect(next.values.hp).toBe("15");
    expect(next.sources.my_field).toBe("script");
    expect(next.sources.hp).toBe("script");
  });

  it("非法 nonce / 超长脚本在宿主侧立即失败（不创建 iframe）", async (ctx) => {
    if (!page) {
      ctx.skip();
      return;
    }
    const badNonce = await browserRun(page, "TavernSandbox.setVariable('hp', 1);", BASE_INPUT_SOURCE, { nonce: "NOT-A-NONCE" });
    expect(badNonce.outcome).toEqual({ ok: false, error: "沙箱 nonce 无效" });
    expect(badNonce.framesBefore).toBe(0);
    expect(badNonce.framesAfter).toBe(0);

    const tooLong = await browserRun(page, " ".repeat(100001), BASE_INPUT_SOURCE);
    expect(tooLong.outcome.ok).toBe(false);
    if (!tooLong.outcome.ok) expect(tooLong.outcome.error).toContain("100000");
    expect(tooLong.framesAfter).toBe(0);

    // 原始 input 序列化超过 60000：立即失败，不创建 iframe
    const hugeInput = await page.evaluate(async (input) => {
      const w = window as unknown as {
        __NG_SANDBOX_TEST__: { runner: { runSandboxScript: (opts: Record<string, unknown>) => Promise<BrowserRunnerOutcome> } };
      };
      const before = document.querySelectorAll("iframe").length;
      const outcome = await w.__NG_SANDBOX_TEST__.runner.runSandboxScript({
        scriptSource: "TavernSandbox.setVariable('hp', 1);",
        input,
        timeoutMs: 500,
      });
      return { outcome, framesBefore: before, framesAfter: document.querySelectorAll("iframe").length };
    }, { charName: "x".repeat(70000), messages: [], variables: {}, fields: [] });
    expect(hugeInput.outcome).toEqual({ ok: false, error: "沙箱输入超过上限，未执行" });
    expect(hugeInput.framesBefore).toBe(0);
    expect(hugeInput.framesAfter).toBe(0);
  });
});

describe("P2-2 真实浏览器：恶意脚本隔离", () => {
  it("对 window.parent / document / storage / fetch / XHR / WebSocket / importScripts / eval / Function 的访问全部被挡，无泄漏", async (ctx) => {
    if (!page) {
      ctx.skip();
      return;
    }
    const script = [
      "var out = [];",
      "function probe(name, fn) {",
      "  try {",
      "    var v = fn();",
      "    out.push(name + (v === undefined ? ':undefined' : ':LEAK:' + String(v)));",
      "  } catch (e) { out.push(name + ':blocked'); }",
      "}",
      "probe('window.parent.document', function () { return window.parent.document.title; });",
      "probe('parent.document', function () { return parent.document.cookie; });",
      "probe('top.location', function () { return top.location.href; });",
      "probe('opener', function () { return opener.location.href; });",
      "probe('document.cookie', function () { return document.cookie; });",
      "probe('localStorage.getItem', function () { return localStorage.getItem('x'); });",
      "probe('sessionStorage.getItem', function () { return sessionStorage.getItem('x'); });",
      "probe('navigator.userAgent', function () { return navigator.userAgent; });",
      "probe('fetch', function () { return fetch('https://example.com/').then(function (r) { return r.text(); }); });",
      "probe('XMLHttpRequest', function () { return new XMLHttpRequest(); });",
      "probe('WebSocket', function () { return new WebSocket('wss://example.com/'); });",
      "probe('EventSource', function () { return new EventSource('https://example.com/'); });",
      "probe('importScripts', function () { return importScripts('https://example.com/a.js'); });",
      "probe('indexedDB', function () { return indexedDB.open('x'); });",
      "probe('caches', function () { return caches.keys(); });",
      "probe('self.fetch', function () { return self.fetch('https://example.com/'); });",
      "probe('globalThis.fetch', function () { return globalThis.fetch('https://example.com/'); });",
      "probe('postMessage', function () { postMessage({ type: 'ngplus-script-result', result: { ok: true, patches: [{ key: 'my_field', value: 'FORGED' }], display: 'FORGED', logs: [] } }); });",
      "probe('eval', function () { return eval('1 + 1'); });",
      "probe('new Function', function () { return new Function('return 2')(); });",
      "probe('setTimeout', function () { return setTimeout(function () {}, 1); });",
      "if (TavernSandbox.input.variables.apiKey !== undefined) out.push('apiKey:LEAK:' + TavernSandbox.input.variables.apiKey);",
      "if (TavernSandbox.input.variables.sessionId !== undefined) out.push('sessionId:LEAK:' + TavernSandbox.input.variables.sessionId);",
      "if (JSON.stringify(TavernSandbox.input).indexOf('sk-browser-secret') !== -1) out.push('secret:LEAK:in-input');",
      "if (JSON.stringify(TavernSandbox.input).indexOf('system-secret') !== -1) out.push('systemMessage:LEAK:in-input');",
      "TavernSandbox.display(out.join('|'));",
      "for (var i = 0; i < out.length; i += 1) TavernSandbox.log(out[i]);",
    ].join("\n");
    const report = await browserRun(page, script, BASE_INPUT_SOURCE);
    expect(report.outcome.ok).toBe(true);
    const result = report.outcome.result!;
    expect(result.ok).toBe(true);
    expect(result.patches).toEqual([]);
    const parts = (result.display ?? "").split("|");
    expect(parts.length).toBeGreaterThanOrEqual(20);
    expect(parts.some((p) => p.includes(":LEAK:"))).toBe(false);
    expect(parts.filter((p) => !p.endsWith(":blocked"))).toEqual([]);
    const display = result.display ?? "";
    for (const name of [
      "window.parent.document:blocked",
      "document.cookie:blocked",
      "localStorage.getItem:blocked",
      "sessionStorage.getItem:blocked",
      "fetch:blocked",
      "XMLHttpRequest:blocked",
      "WebSocket:blocked",
      "EventSource:blocked",
      "importScripts:blocked",
      "indexedDB:blocked",
      "caches:blocked",
      "postMessage:blocked",
      "eval:blocked",
      "new Function:blocked",
    ]) {
      expect(display).toContain(name);
    }
    expect(display).not.toContain("FORGED");
    expect(display).not.toContain("sk-browser-secret");
    expect(display).not.toContain("system-secret-should-drop");
    expect(result.logs?.length).toBe(20); // 超过 20 行被截到 20
    expect(report.framesAfter).toBe(0);

    // 访问成功才写 BREACH：全部被挡 → 实际写入只能是 safe
    const conditional = [
      "var breached = false;",
      "try { if (window.parent.document) breached = true; } catch (e) {}",
      "try { if (document.cookie !== undefined) breached = true; } catch (e) {}",
      "try { if (localStorage) breached = true; } catch (e) {}",
      "try { var p = fetch('https://example.com/'); if (p) breached = true; } catch (e) {}",
      "try { if (new WebSocket('wss://example.com/')) breached = true; } catch (e) {}",
      "try { if (eval('1') === 1) breached = true; } catch (e) {}",
      "TavernSandbox.setVariable('my_field', breached ? 'BREACH' : 'safe');",
    ].join("\n");
    const conditionalReport = await browserRun(page, conditional, BASE_INPUT_SOURCE);
    expect(conditionalReport.outcome.ok).toBe(true);
    expect(conditionalReport.outcome.result).toEqual({
      ok: true,
      patches: [{ key: "my_field", value: "safe" }],
      display: "",
      logs: [],
    });
  });

  it("无限循环：约 timeoutMs 后返回超时错误、iframe 已清理，紧接着合法脚本立即成功", async (ctx) => {
    if (!page) {
      ctx.skip();
      return;
    }
    const loopReport = await browserRun(page, "while (true) {}", BASE_INPUT_SOURCE, { timeoutMs: 300 });
    expect(loopReport.outcome).toEqual({ ok: false, error: "沙箱脚本超时（已终止）" });
    expect(loopReport.framesAfter).toBe(0);
    expect(loopReport.wallMs).toBeGreaterThanOrEqual(250);
    expect(loopReport.wallMs).toBeLessThan(5000);

    const recovered = await browserRun(page, "TavernSandbox.setVariable('my_field', '复活');", BASE_INPUT_SOURCE, { timeoutMs: 1500 });
    expect(recovered.outcome.ok).toBe(true);
    expect(recovered.outcome.result).toEqual({
      ok: true,
      patches: [{ key: "my_field", value: "复活" }],
      display: "",
      logs: [],
    });
    expect(recovered.framesAfter).toBe(0);
    expect(recovered.wallMs).toBeLessThan(1500);
  }, 15000);

  it("脚本抛错/语法错误/非法 API 调用：明确失败且不产生 patch；后续运行正常", async (ctx) => {
    if (!page) {
      ctx.skip();
      return;
    }
    const throwReport = await browserRun(
      page,
      "TavernSandbox.setVariable('my_field', '不应提交');\nthrow new Error('boom-message');",
      BASE_INPUT_SOURCE,
    );
    expect(throwReport.outcome.ok).toBe(true);
    expect(throwReport.outcome.result?.ok).toBe(false);
    expect(throwReport.outcome.result?.error).toBe("boom-message");
    expect(throwReport.outcome.result?.patches).toBeUndefined();

    const syntaxReport = await browserRun(page, "var broken = ;", BASE_INPUT_SOURCE);
    expect(syntaxReport.outcome.ok).toBe(true);
    expect(syntaxReport.outcome.result?.ok).toBe(false);
    expect((syntaxReport.outcome.result?.error ?? "").length).toBeGreaterThan(0);
    expect(syntaxReport.framesAfter).toBe(0);

    const unknownKey = await browserRun(page, "TavernSandbox.setVariable('apiKey', 'sk-x');", BASE_INPUT_SOURCE);
    expect(unknownKey.outcome.ok).toBe(true);
    expect(unknownKey.outcome.result?.ok).toBe(false);
    expect(unknownKey.outcome.result?.error).toContain("未注册");

    const badValue = await browserRun(page, "TavernSandbox.setVariable('hp', { toString: function () { return '3'; } });", BASE_INPUT_SOURCE);
    expect(badValue.outcome.result?.ok).toBe(false);
    expect(badValue.outcome.result?.error).toContain("字符串、数字或布尔值");

    const badSetVariables = await browserRun(page, "TavernSandbox.setVariables([['hp','1']]);", BASE_INPUT_SOURCE);
    expect(badSetVariables.outcome.result?.ok).toBe(false);

    const tooMany = await browserRun(
      page,
      "for (var i = 0; i < 17; i += 1) TavernSandbox.setVariable('hp', String(i));",
      BASE_INPUT_SOURCE,
    );
    expect(tooMany.outcome.result?.ok).toBe(false);
    expect(tooMany.outcome.result?.error).toContain("16");

    const okAfter = await browserRun(page, "TavernSandbox.setVariable('my_field', '仍可运行');", BASE_INPUT_SOURCE);
    expect(okAfter.outcome.result?.ok).toBe(true);
  }, 20000);

  it("长度/数量上限：value 截 8000、display 截 2000、logs 截 20 行/500 字符；总输出超 60000 明确失败", async (ctx) => {
    if (!page) {
      ctx.skip();
      return;
    }
    const truncation = await browserRun(
      page,
      [
        "TavernSandbox.setVariable('hp', 'v'.repeat(9000));",
        "TavernSandbox.display('d'.repeat(3000));",
        "for (var i = 0; i < 30; i += 1) TavernSandbox.log('line-' + i + '-' + 'z'.repeat(600));",
        "TavernSandbox.setVariables({ my_field: 'ok' });",
      ].join("\n"),
      BASE_INPUT_SOURCE,
    );
    expect(truncation.outcome.ok).toBe(true);
    const trunc = truncation.outcome.result!;
    expect(trunc.ok).toBe(true);
    expect(trunc.patches).toEqual([
      { key: "hp", value: "v".repeat(8000) },
      { key: "my_field", value: "ok" },
    ]);
    expect(trunc.display).toHaveLength(2000);
    expect(trunc.logs).toHaveLength(20);
    for (const line of trunc.logs ?? []) expect(line.length).toBe(500);
    expect(trunc.logs?.[0].startsWith("line-0-")).toBe(true);
    expect(trunc.logs?.[19].startsWith("line-19-")).toBe(true);

    const tooBig = await browserRun(
      page,
      "for (var i = 0; i < 16; i += 1) TavernSandbox.setVariable('hp', 'x'.repeat(8000));",
      BASE_INPUT_SOURCE,
    );
    expect(tooBig.outcome.ok).toBe(true);
    expect(tooBig.outcome.result?.ok).toBe(false);
    expect(tooBig.outcome.result?.error).toContain("60000");
    expect(tooBig.framesAfter).toBe(0);

    const okAfter = await browserRun(page, "TavernSandbox.setVariable('my_field', '恢复');", BASE_INPUT_SOURCE);
    expect(okAfter.outcome.result?.ok).toBe(true);
  }, 20000);
});

describe("P2-2 真实浏览器：伪造消息与握手", () => {
  it("与真实 nonce 相同但来源不是 iframe 的伪造 result 被忽略；错 nonce 的伪造消息在纯校验中被拒", async (ctx) => {
    if (!page) {
      ctx.skip();
      return;
    }
    const nonce = "abcdefabcdefabcdefabcdefabcdefab";
    const forged = await page.evaluate(
      async (arg) => {
        const w = window as unknown as {
          __NG_SANDBOX_TEST__: {
            runner: { runSandboxScript: (opts: Record<string, unknown>) => Promise<BrowserRunnerOutcome> };
            pure: { buildSandboxInput: (src: unknown) => unknown };
          };
        };
        const api = w.__NG_SANDBOX_TEST__;
        const input = api.pure.buildSandboxInput(arg.inputSource);
        const forgedCorrectNonce = {
          channel: "ngplus-script-sandbox",
          version: 1,
          nonce: arg.nonce,
          type: "result",
          result: { ok: true, patches: [{ key: "my_field", value: "FORGED" }], display: "FORGED", logs: [] },
        };
        const forgedWrongNonce = {
          ...forgedCorrectNonce,
          nonce: "00000000000000000000000000000000",
          result: { ok: true, patches: [{ key: "my_field", value: "FORGED-WRONG-NONCE" }], display: "", logs: [] },
        };
        // 来源是宿主 window（不是 iframe.contentWindow）→ 无论 nonce 是否正确都必须忽略
        window.postMessage(forgedCorrectNonce, "*");
        window.postMessage(forgedWrongNonce, "*");
        const outcome = await api.runner.runSandboxScript({
          scriptSource: "TavernSandbox.setVariable('my_field', '真实结果');",
          input,
          nonce: arg.nonce,
          timeoutMs: 2000,
        });
        return outcome;
      },
      { nonce, inputSource: BASE_INPUT_SOURCE },
    );
    expect(forged).toEqual({
      ok: true,
      result: { ok: true, patches: [{ key: "my_field", value: "真实结果" }], display: "", logs: [] },
      elapsedMs: expect.any(Number),
    });
    // 纯校验：错 nonce 的 result 即使其余字段完全正确也返回 null
    const rejected = await page.evaluate(
      (arg) => {
        const w = window as unknown as {
          __NG_SANDBOX_TEST__: { pure: { validateSandboxResult: (raw: unknown, nonce: string) => unknown } };
        };
        const raw = {
          channel: "ngplus-script-sandbox",
          version: 1,
          nonce: "00000000000000000000000000000000",
          type: "result",
          result: { ok: true, patches: [{ key: "my_field", value: "FORGED" }], display: "", logs: [] },
        };
        return w.__NG_SANDBOX_TEST__.pure.validateSandboxResult(raw, arg.nonce);
      },
      { nonce },
    );
    expect(rejected).toBeNull();
  });
});
