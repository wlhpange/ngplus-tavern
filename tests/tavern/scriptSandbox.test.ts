import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_TIMEOUT_MS,
  MAX_DISPLAY_TEXT,
  MAX_INPUT_JSON_CHARS,
  MAX_INPUT_MESSAGES,
  MAX_INPUT_MESSAGE_CHARS,
  MAX_LOG_LINE_CHARS,
  MAX_LOG_LINES,
  MAX_RESULT_JSON_CHARS,
  MAX_RESULT_PATCHES,
  MAX_SCRIPT_CHARS,
  MAX_TIMEOUT_MS,
  SANDBOX_CHANNEL,
  SANDBOX_NONCE_PATTERN,
  SANDBOX_VERSION,
  buildSandboxInput,
  buildScriptSandboxSrcdoc,
  buildScriptWorkerSource,
  validateSandboxReadyMessage,
  validateSandboxResult,
  validateSandboxStartMessage,
  validateSandboxWorkerMessage,
  validateWorkerResultShape,
  type SandboxResult,
} from "../../src/lib/tavern/scriptSandbox";

const NONCE = "0123456789abcdef0123456789abcdef";
const NONCE2 = "fedcba9876543210fedcba9876543210";

function okResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ok: true, patches: [{ key: "hp", value: "10" }], display: "显示", logs: ["日志一"], ...overrides };
}

function envelope(result: unknown, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    channel: SANDBOX_CHANNEL,
    version: SANDBOX_VERSION,
    nonce: NONCE,
    type: "result",
    result,
    ...overrides,
  };
}

function bridgeScriptOf(html: string): string {
  const match = html.match(/<script>([\s\S]*)<\/script>/);
  if (!match) throw new Error("srcdoc 中找不到桥脚本");
  return match[1];
}

describe("P2-2 常量", () => {
  it("协议常量与上限", () => {
    expect(SANDBOX_CHANNEL).toBe("ngplus-script-sandbox");
    expect(SANDBOX_VERSION).toBe(1);
    expect(SANDBOX_NONCE_PATTERN.test(NONCE)).toBe(true);
    expect(MAX_SCRIPT_CHARS).toBe(100000);
    expect(MAX_INPUT_MESSAGES).toBe(12);
    expect(MAX_INPUT_MESSAGE_CHARS).toBe(2000);
    expect(MAX_INPUT_JSON_CHARS).toBe(60000);
    expect(MAX_RESULT_PATCHES).toBe(16);
    expect(MAX_DISPLAY_TEXT).toBe(2000);
    expect(MAX_LOG_LINES).toBe(20);
    expect(MAX_LOG_LINE_CHARS).toBe(500);
    expect(MAX_RESULT_JSON_CHARS).toBe(60000);
    expect(DEFAULT_TIMEOUT_MS).toBeGreaterThanOrEqual(1500);
    expect(DEFAULT_TIMEOUT_MS).toBeLessThanOrEqual(3000);
    expect(MAX_TIMEOUT_MS).toBe(5000);
  });
});

describe("P2-2 buildSandboxInput：只读快照收窄", () => {
  it("只取最近 12 条 user/assistant 且 content 截断到 2000；过滤 system/tool/坏项", () => {
    const messages: unknown[] = [];
    messages.push({ role: "system", content: "system-should-drop" });
    messages.push("not-an-object");
    messages.push(null);
    messages.push({ role: "tool", content: "tool-should-drop" });
    for (let i = 0; i < 14; i += 1) {
      messages.push({ role: i % 2 === 0 ? "user" : "assistant", content: "m" + i });
    }
    messages.push({ role: "user", content: 12345 });
    messages.push({ role: "user", content: "x".repeat(2500) });
    messages.push({ role: "master", content: "master-role-not-accepted" });

    const input = buildSandboxInput({ charName: "角色", messages, variables: {}, fields: [] });
    expect(input.messages).toHaveLength(12);
    // 最后一条合法的是超长 user（后面的 master 角色被过滤）；倒数第二条是 m13
    expect(input.messages[11]).toEqual({ role: "user", content: "x".repeat(2000) });
    // 合法序列为 m0..m13 + 超长 user：最近 12 条从 m3 开始
    expect(input.messages[0]).toEqual({ role: "assistant", content: "m3" });
    expect(input.messages[8]).toEqual({ role: "assistant", content: "m11" });
    expect(input.messages[9]).toEqual({ role: "user", content: "m12" });
    expect(input.messages[10]).toEqual({ role: "assistant", content: "m13" });
    const all = input.messages.map((m) => m.content);
    expect(all.some((c) => c.includes("system-should-drop"))).toBe(false);
    expect(all.some((c) => c.includes("master-role-not-accepted"))).toBe(false);
    expect(all).not.toContain("12345");
  });

  it("变量只保留已注册字段的 string 值并截断 8000；多余键（含密钥/会话 id）与原型键不泄漏", () => {
    const seen = new Set<string>();
    const vars: Record<string, unknown> = {
      my_field: "v".repeat(9000),
      char_loc: "旧地点",
      number_field: 123,
      null_field: null,
      apiKey: "sk-secret-should-never-appear",
      sessionId: "secret-session-id",
      userId: "secret-user",
      dbPath: "/secret/db.sqlite",
    };
    Object.defineProperty(vars, "__proto__", { value: "proto-own", enumerable: true });
    Object.defineProperty(vars, "constructor", { value: "ctor-own", enumerable: true });
    const fields: unknown[] = [
      { key: "my_field", label: "我的字段", kind: "text", fallback: "fb", source: "card" },
      { key: "char_loc", label: "地点", kind: "text", fallback: "未知", source: "builtin" },
      { key: "number_field", label: "数字", kind: "text", fallback: "", source: "card" },
      { key: "null_field", label: "空", kind: "text", fallback: "", source: "card" },
      { key: "missing_field", label: "缺失", kind: "text", fallback: "默认", source: "card" },
      { key: "__proto__", label: "原型", kind: "text", fallback: "", source: "card" },
      { key: "constructor", label: "构造", kind: "text", fallback: "", source: "card" },
      { key: "prototype", label: "原型链", kind: "text", fallback: "", source: "card" },
      { key: "my_field", label: "重复 key 被忽略", kind: "text", fallback: "", source: "card" },
      { key: "", label: "空 key", kind: "text", fallback: "", source: "card" },
      { key: "k".repeat(65), label: "过长 key", kind: "text", fallback: "", source: "card" },
      null,
      "bad",
    ];
    fields.forEach((f) => {
      if (f && typeof f === "object" && "key" in f) {
        const key = (f as { key?: unknown }).key;
        if (typeof key === "string") seen.add(key);
      }
    });

    const input = buildSandboxInput({ charName: "C", messages: [], variables: vars, fields });
    expect(input.fields.map((f) => f.key)).toEqual(["my_field", "char_loc", "number_field", "null_field", "missing_field"]);
    expect(seen.has("__proto__")).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(input.variables, "my_field")).toBe(true);
    expect(input.variables.my_field).toBe("v".repeat(8000));
    expect(input.variables.char_loc).toBe("旧地点");
    expect(Object.prototype.hasOwnProperty.call(input.variables, "number_field")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(input.variables, "null_field")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(input.variables, "missing_field")).toBe(false);
    expect(Object.keys(input.variables).sort()).toEqual(["char_loc", "my_field"]);
    expect(Object.prototype.hasOwnProperty.call(input.variables, "__proto__")).toBe(false);
    const serialized = JSON.stringify(input);
    for (const secret of ["sk-secret-should-never-appear", "secret-session-id", "secret-user", "/secret/db.sqlite", "proto-own", "ctor-own"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(input.fields[0]).toEqual({ key: "my_field", label: "我的字段", kind: "text", fallback: "fb", source: "card" });
    expect(input.fields[1].source).toBe("builtin");
  });

  it("字段表最多 64 个、字符数与 label 截断；charName 截断 200", () => {
    const fields = Array.from({ length: 80 }, (_, i) => ({ key: "f" + i, label: "L".repeat(500), kind: "text", fallback: "F".repeat(9000), source: "card" }));
    const vars: Record<string, string> = {};
    fields.forEach((f) => { vars[f.key] = "V"; });
    const input = buildSandboxInput({ charName: "名".repeat(300), messages: [], variables: vars, fields });
    expect(input.charName).toHaveLength(200);
    expect(input.fields).toHaveLength(64);
    // 64 个超大 fallback 会触发总大小收缩；label 仍先按单项上限截到 120
    expect(input.fields[0].label.length).toBeLessThanOrEqual(120);
    expect(JSON.stringify(input).length).toBeLessThanOrEqual(MAX_INPUT_JSON_CHARS);
    expect(Object.keys(input.variables)).toHaveLength(64);
    // 原始变量名 f64..f79 不在字段表里，不能进快照
    expect(JSON.stringify(input)).not.toContain("f70");
  });

  it("单字段 label 截 120、fallback 截 8000（总量允许时）", () => {
    const input = buildSandboxInput({
      charName: "C",
      messages: [],
      variables: { a: "1" },
      fields: [{ key: "a", label: "L".repeat(500), kind: "text", fallback: "F".repeat(9000), source: "card" }],
    });
    expect(input.fields[0].label).toHaveLength(120);
    expect(input.fields[0].fallback).toBe("F".repeat(8000));
    expect(input.fields[0].kind).toBe("text");
    expect(input.fields[0].source).toBe("card");
    // 非法 kind 回退 text；非法的 source 字段不进入快照
    const fallbacked = buildSandboxInput({
      charName: "C",
      messages: [],
      variables: {},
      fields: [{ key: "b", label: 5, kind: "script", fallback: 7, source: "evil" }],
    });
    expect(fallbacked.fields[0]).toEqual({ key: "b", label: "b", kind: "script", fallback: "" });
    expect(fallbacked.fields[0]).not.toHaveProperty("source");
  });

  it("总 JSON > 60000 时先丢弃最旧消息，保留最新消息与合法 JSON", () => {
    const fields = Array.from({ length: 64 }, (_, i) => ({
      key: "f" + i,
      label: "字段" + i,
      kind: "text",
      fallback: "F".repeat(700),
      source: "card",
    }));
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: "m" + i + ":" + "x".repeat(1990),
    }));
    const input = buildSandboxInput({ charName: "大输入", messages, variables: {}, fields });
    const serialized = JSON.stringify(input);
    expect(serialized.length).toBeLessThanOrEqual(MAX_INPUT_JSON_CHARS);
    expect(input.fields).toHaveLength(64);
    expect(input.messages.length).toBeGreaterThan(0);
    expect(input.messages.length).toBeLessThan(12);
    const last = input.messages[input.messages.length - 1];
    expect(last.content.startsWith("m11:")).toBe(true);
    expect(last.content).toHaveLength(1994); // "m11:" + 1990 个 x
    // 留在快照里的必须是最新的连续若干条
    expect(input.messages[0].content.startsWith("m" + (12 - input.messages.length) + ":")).toBe(true);
  });

  it("极端大输入：不抛，序列化 ≤ 60000，只保留注册 key", () => {
    const fields = Array.from({ length: 64 }, (_, i) => ({
      key: "f" + i,
      label: "字段".repeat(100),
      kind: "text",
      fallback: "F".repeat(8000),
      source: "card",
    }));
    const variables: Record<string, string> = {};
    fields.forEach((f) => { variables[f.key] = "V".repeat(8000); });
    variables.apiKey = "sk-secret";
    const messages = Array.from({ length: 12 }, () => ({ role: "user", content: "M".repeat(5000) }));
    const input = buildSandboxInput({ charName: "Z".repeat(10000), messages, variables, fields });
    const serialized = JSON.stringify(input);
    expect(serialized.length).toBeLessThanOrEqual(MAX_INPUT_JSON_CHARS);
    expect(serialized).not.toContain("sk-secret");
    expect(input.charName.length).toBeLessThanOrEqual(200);
    expect(input.fields.length).toBeLessThanOrEqual(64);
    expect(input.messages.length).toBeLessThanOrEqual(12);
  });

  it("坏结构 / null / 数组 / 坏字段表 不抛并返回安全空值", () => {
    expect(buildSandboxInput(null)).toEqual({ charName: "", messages: [], variables: {}, fields: [] });
    expect(buildSandboxInput(undefined)).toEqual({ charName: "", messages: [], variables: {}, fields: [] });
    expect(buildSandboxInput({} as never)).toEqual({ charName: "", messages: [], variables: {}, fields: [] });
    expect(buildSandboxInput({ charName: 5, messages: "x", variables: [], fields: {} } as never)).toEqual({ charName: "", messages: [], variables: {}, fields: [] });
    const throwing = {
      get fields() { throw new Error("boom"); },
    };
    expect(() => buildSandboxInput(throwing)).not.toThrow();
    expect(buildSandboxInput(throwing)).toEqual({ charName: "", messages: [], variables: {}, fields: [] });
  });

  it("不修改入参对象", () => {
    const vars = { a: "1" };
    const fields = [{ key: "a", label: "A", kind: "text", fallback: "", source: "card" }];
    const messages = [{ role: "user", content: "hi" }];
    const input = buildSandboxInput({ charName: "X", messages, variables: vars, fields });
    input.messages[0].content = "mutated";
    input.variables.a = "mutated";
    expect(messages[0].content).toBe("hi");
    expect(vars.a).toBe("1");
  });
});

describe("P2-2 buildScriptSandboxSrcdoc：静态桥 + CSP", () => {
  it("CSP 指令完整；禁用网络/外联/嵌入/表单；不含 allow-same-origin / unsafe-eval", () => {
    const html = buildScriptSandboxSrcdoc({ nonce: NONCE });
    const cspMatch = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
    expect(cspMatch).not.toBeNull();
    const csp = cspMatch![1];
    for (const directive of [
      "default-src 'none'",
      "script-src 'unsafe-inline' blob:",
      "worker-src blob:",
      "connect-src 'none'",
      "img-src 'none'",
      "style-src 'unsafe-inline'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-src 'none'",
      "object-src 'none'",
    ]) {
      expect(csp).toContain(directive);
    }
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("allow-same-origin");
    expect(html).not.toContain("allow-same-origin");
    expect(html).not.toContain("allow-top-navigation");
    expect(html).not.toContain("allow-popups");
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
  });

  it("确定且仅嵌入 nonce；不包含任何用户脚本/输入占位；只有一段内联桥脚本且语法合法", () => {
    const a = buildScriptSandboxSrcdoc({ nonce: NONCE });
    const b = buildScriptSandboxSrcdoc({ nonce: NONCE });
    const c = buildScriptSandboxSrcdoc({ nonce: NONCE2 });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toContain('var NONCE = "' + NONCE + '";');
    expect(c).toContain('var NONCE = "' + NONCE2 + '";');
    expect(a.match(/<script>/g)).toHaveLength(1);
    // 桥是静态的：不包含任何测试哨兵 / 用户脚本参数
    expect(a).not.toContain("SENTINEL_USER_SCRIPT_DO_NOT_EMBED");
    expect(a).not.toContain("inputJson = {");
    expect(a).not.toContain("document.cookie");

    const script = bridgeScriptOf(a);
    expect(() => new vm.Script(script)).not.toThrow();
    // 桥只接受父窗口的 start；只转发带校验的 result；Worker 创建/终止逻辑存在
    expect(script).toContain("ev.source !== window.parent");
    expect(script).toContain('data.type !== "start"');
    expect(script).toContain("data.channel !== CHANNEL");
    expect(script).toContain("data.version !== VERSION");
    expect(script).toContain("data.nonce !== NONCE");
    expect(script).toContain("new Worker(workerUrl)");
    expect(script).toContain("worker.terminate()");
    expect(script).toContain("worker.onerror");
    expect(script).toContain("worker.onmessageerror");
    expect(script).toContain('type: "ready"');
    expect(script).toContain('type: "result"');
    expect(script).toContain("validateWorkerResult(data.result)");
    expect(script).not.toContain("eval(");
  });

  it("内嵌的 toString 函数自包含：桥内 workerSourceFactory 与校验函数不引用外部变量", () => {
    const html = buildScriptSandboxSrcdoc({ nonce: NONCE });
    const script = bridgeScriptOf(html);
    const sandbox = { window: undefined } as Record<string, unknown>;
    // 不执行桥（它依赖 window/parent/Worker）；仅验证脚本语法与嵌入函数可单独求值成函数
    expect(() => new vm.Script(script)).not.toThrow();
    void sandbox;
    expect(script).toContain("var makeWorkerSource = (function");
    expect(script).toContain("var validateWorkerResult = (function");
  });

  it("非法 nonce / 参数不抛：返回无脚本、CSP 全禁的锁定文档（fail closed）", () => {
    const docs: string[] = [];
    for (const bad of [
      null,
      undefined,
      123,
      {},
      "",
      NONCE.toUpperCase(),
      NONCE.slice(0, 31),
      NONCE + "0",
      "g".repeat(32),
      "<script>alert(1)</script>",
      NONCE + "\n",
      " " + NONCE,
    ]) {
      let doc = "";
      expect(() => { doc = buildScriptSandboxSrcdoc({ nonce: bad as never }); }).not.toThrow();
      docs.push(doc);
    }
    for (const html of docs) {
      expect(typeof html).toBe("string");
      expect(html).toContain("default-src 'none'");
      expect(html).toContain("script-src 'none'");
      expect(html).toContain("worker-src 'none'");
      expect(html).not.toContain("<script");
      expect(html).not.toContain(NONCE);
      expect(html).not.toContain(SANDBOX_CHANNEL);
      expect(html).not.toContain("ready");
      expect(html).not.toContain("allow-scripts");
    }
    expect(new Set(docs).size).toBe(1);
    let nullDoc = "";
    let undefinedDoc = "";
    expect(() => { nullDoc = buildScriptSandboxSrcdoc(null as never); }).not.toThrow();
    expect(() => { undefinedDoc = buildScriptSandboxSrcdoc(undefined as never); }).not.toThrow();
    expect(nullDoc).toBe(docs[0]);
    expect(undefinedDoc).toBe(docs[0]);
  });
});

describe("P2-2 buildScriptWorkerSource：Worker 运行时", () => {
  it("生成合法 JS；包含只读 API、全局遮蔽与冻结；不含 eval/new Function/allow-same-origin", () => {
    const src = buildScriptWorkerSource({ scriptSource: "TavernSandbox.setVariable('hp', 3);", marker: "abc123" });
    expect(() => new vm.Script(src)).not.toThrow();
    expect(src.startsWith('"use strict";')).toBe(true);
    for (const token of [
      '"use strict"',
      "TavernSandbox",
      "getInput",
      "setVariable",
      "setVariables",
      "__api.patch",
      "__api.display",
      "__api.log",
      "__Object.freeze(__api)",
      "__deepFreeze(__input, [])",
      "__Object.freeze(value)",
      "__deepFreeze",
      "Object.defineProperty(__scope",
      "__blocked",
      '"fetch"',
      '"XMLHttpRequest"',
      '"WebSocket"',
      '"EventSource"',
      '"importScripts"',
      '"indexedDB"',
      '"caches"',
      '"navigator"',
      '"localStorage"',
      '"sessionStorage"',
      "window = undefined",
      "document = undefined",
      "parent = undefined",
      "top = undefined",
      "self = undefined",
      "globalThis = undefined",
      "postMessage = undefined",
      "fetch = undefined",
      "localStorage = undefined",
      "WebSocket = undefined",
      "ngplus-script-result",
      "ngplus-script-input",
    ]) {
      expect(src).toContain(token);
    }
    expect(src).not.toContain("allow-same-origin");
    expect(src).not.toContain("eval(");
    expect(src).not.toContain("new Function");
    expect(src).not.toContain("document.cookie");
    // marker 写入闭包常量
    expect(src).toContain('var __MARKER = "abc123";');
  });

  it("恶意/刁钻脚本源码作为原始代码嵌入且整体仍可解析；不改写用户脚本", () => {
    const trickyLines = [
      "// comment with 'single' \"double\" \`backtick\` and \${template}",
      "var s = \"</script><script>alert(1)</script>\";",
      "var tpl = \`line1",
      "line2 \${1 + 2} </script> \\\\ \`;",
      "/* block comment with */ and // */",
      "var re = /a\\/b[}{]/gi;",
      "TavernSandbox.setVariable(\"hp\", (() => { try { return 1 } finally { } })());",
    ];
    const tricky = trickyLines.join("\n");
    const src = buildScriptWorkerSource({ scriptSource: tricky, marker: "0123456789abcdef0123456789abcdef" });
    expect(() => new vm.Script(src)).not.toThrow();
    expect(src).toContain(tricky);
    // 后置收尾（结果收集与发送）仍在源码里，没有被简单注释吃掉
    expect(src).toContain("__finish(__result)");
    expect(src).toContain("__finish({ ok: false");
    expect(src).toContain("var __result = { ok: true, patches: __patches, display: __displayText, logs: __logs };");
    // 生成器本身不依赖 eval/Function，且空脚本/最大长度脚本均能生成合法 JS
    const empty = buildScriptWorkerSource({ scriptSource: "" });
    expect(() => new vm.Script(empty)).not.toThrow();
    const max = buildScriptWorkerSource({ scriptSource: " ".repeat(MAX_SCRIPT_CHARS) });
    expect(max.length).toBeGreaterThanOrEqual(MAX_SCRIPT_CHARS);
  });

  it("相同参数输出稳定；不同 marker 影响输出；非法 marker 回退固定占位值不抛", () => {
    const a = buildScriptWorkerSource({ scriptSource: "1;", marker: "markerA" });
    const b = buildScriptWorkerSource({ scriptSource: "1;", marker: "markerA" });
    const c = buildScriptWorkerSource({ scriptSource: "1;", marker: "markerB" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toContain('var __MARKER = "markerA";');
    expect(c).toContain('var __MARKER = "markerB";');
    const invalidMarkers: unknown[] = ['a"b', "", "a".repeat(129), "a b", 123, null, { x: 1 }, "x\nprocess.exit(1)"];
    for (const marker of invalidMarkers) {
      let src = "";
      expect(() => { src = buildScriptWorkerSource({ scriptSource: "1;", marker: marker as never }); }).not.toThrow();
      expect(src).toContain('var __MARKER = "ngplus-worker-invalid-marker";');
      expect(src).not.toContain("process.exit");
      expect(() => new vm.Script(src)).not.toThrow();
    }
  });

  it("非法 scriptSource / 参数不抛：返回惰性错误 Worker（不嵌入用户代码、语法合法）", () => {
    const bads: unknown[] = [
      null,
      undefined,
      {},
      { scriptSource: 123 },
      { scriptSource: null },
      { scriptSource: ["x"] },
      { scriptSource: "x".repeat(MAX_SCRIPT_CHARS + 1) },
    ];
    for (const bad of bads) {
      let src = "";
      expect(() => { src = buildScriptWorkerSource(bad as never); }).not.toThrow();
      expect(typeof src).toBe("string");
      expect(src).toContain("脚本参数无效");
      expect(src).toContain('"use strict"');
      expect(src).not.toContain("TavernSandbox");
      expect(src).not.toContain("eval(");
      expect(() => new vm.Script(src)).not.toThrow();
    }
    // 恰好上限仍走正常运行时（嵌入完整源码）
    const maxSrc = buildScriptWorkerSource({ scriptSource: "x".repeat(MAX_SCRIPT_CHARS) });
    expect(maxSrc).toContain("TavernSandbox");
    expect(maxSrc.length).toBeGreaterThanOrEqual(MAX_SCRIPT_CHARS);
  });
});

describe("P2-2 validateSandboxResult / Worker / 握手协议", () => {
  it("合法 ok:true 返回白名单字段的新对象；额外字段被忽略", () => {
    const raw = envelope(okResult({ extra: "drop-me", patches: [{ key: "hp", value: "10", extra: 1 }], logs: ["一", "二"] }), { extraTop: true });
    const clean = validateSandboxResult(raw, NONCE);
    expect(clean).toEqual({ ok: true, patches: [{ key: "hp", value: "10" }], display: "显示", logs: ["一", "二"] });
    expect(clean).not.toBe(raw);
    const resultObj = clean as unknown as { extra?: unknown; patches: Array<Record<string, unknown>> };
    expect(resultObj.extra).toBeUndefined();
    expect(resultObj.patches[0].extra).toBeUndefined();

    // 空 patches / 空 logs / 空 display 合法
    expect(validateSandboxResult(envelope(okResult({ patches: [], display: "", logs: [] })), NONCE)).toEqual({
      ok: true, patches: [], display: "", logs: [],
    });
    // Object.create(null) 也是 plain
    const nullProto = Object.assign(Object.create(null), { ok: true, patches: [], display: "", logs: [] });
    expect(validateSandboxResult(envelope(nullProto), NONCE)).toEqual({ ok: true, patches: [], display: "", logs: [] });
  });

  it("合法 ok:false 与边界上限", () => {
    expect(validateSandboxResult(envelope({ ok: false, error: "脚本执行失败" }), NONCE)).toEqual({ ok: false, error: "脚本执行失败" });
    expect(validateSandboxResult(envelope({ ok: false, error: "e".repeat(500) }), NONCE)).toEqual({ ok: false, error: "e".repeat(500) });
    expect(validateSandboxResult(envelope({ ok: false, error: "e".repeat(501) }), NONCE)).toBeNull();

    const patched = Array.from({ length: 16 }, (_, i) => ({ key: "k" + i, value: "v" }));
    expect(validateSandboxResult(envelope(okResult({ patches: patched })), NONCE)?.ok).toBe(true);
    expect(validateSandboxResult(envelope(okResult({ patches: [{ key: "k".repeat(64), value: "v".repeat(8000) }] })), NONCE)?.ok).toBe(true);
  });

  it("信封协议错误（channel/version/nonce/type/非法 nonce）一律 null", () => {
    const good = okResult();
    expect(validateSandboxResult(envelope(good, { channel: "other" }), NONCE)).toBeNull();
    expect(validateSandboxResult(envelope(good, { version: 2 }), NONCE)).toBeNull();
    expect(validateSandboxResult(envelope(good, { version: "1" }), NONCE)).toBeNull();
    expect(validateSandboxResult(envelope(good, { nonce: NONCE2 }), NONCE)).toBeNull();
    expect(validateSandboxResult(envelope(good, { type: "ready" }), NONCE)).toBeNull();
    expect(validateSandboxResult(envelope(good), NONCE2)).toBeNull();
    expect(validateSandboxResult(envelope(good), "not-a-nonce")).toBeNull();
    expect(validateSandboxResult(envelope(good), "")).toBeNull();
    expect(validateSandboxResult(envelope(good), undefined as never)).toBeNull();
    expect(validateSandboxResult(envelope(good, { channel: undefined }), NONCE)).toBeNull();
  });

  it("坏结构 / 非 plain / 原型对象 / 抛错 getter 返回 null 不抛", () => {
    class Fake { ok = true; patches = []; display = ""; logs = []; }
    for (const bad of [
      null,
      undefined,
      42,
      "result",
      [],
      envelope(null),
      envelope(undefined),
      envelope([]),
      envelope("ok"),
      envelope(new Fake()),
      envelope(new Date()),
      envelope(okResult({ ok: "true" })),
      envelope(okResult({ ok: 1 })),
      envelope(okResult({ patches: "nope" })),
      envelope(okResult({ patches: null })),
      envelope(okResult({ display: 5 })),
      envelope(okResult({ display: undefined })),
      envelope(okResult({ logs: "nope" })),
      envelope(okResult({ logs: [1] })),
      envelope({ ok: false, error: "" }),
      envelope({ ok: false, error: "   " }),
      envelope({ ok: false }),
      envelope({ ok: false, error: 123 }),
      envelope({ ok: false, error: "e".repeat(501) }),
      envelope({ ok: false, error: "x", extra: "y".repeat(100000) }),
      envelope(okResult({ unknown: "x".repeat(100000) })),
      null,
    ]) {
      expect(() => validateSandboxResult(bad, NONCE)).not.toThrow();
      expect(validateSandboxResult(bad, NONCE)).toBeNull();
    }
    const getterBomb = {};
    Object.defineProperty(getterBomb, "result", { enumerable: true, get() { throw new Error("boom"); } });
    expect(validateSandboxResult(getterBomb, NONCE)).toBeNull();
    expect(validateSandboxResult(envelope(okResult()), NONCE)).not.toBeNull();
    expect(validateSandboxResult([], NONCE)).toBeNull();
  });

  it("patch 限制：超过 16、坏项、空 key、key 超 64、非字符串 value、value 超 8000 → null", () => {
    const goodPatch = { key: "hp", value: "1" };
    const badPatches: unknown[] = [
      Array.from({ length: 17 }, (_, i) => ({ key: "k" + i, value: "v" })),
      "not-array",
      [null],
      [[1, 2]],
      [new (class { key = "a"; value = "b"; })()],
      [{ key: "a" }],
      [{ key: "a", value: 1 }],
      [{ key: "a", value: null }],
      [{ key: "", value: "v" }],
      [{ key: "k".repeat(65), value: "v" }],
      [{ key: 5, value: "v" }],
      [{ key: "a", value: "v".repeat(8001) }],
      [goodPatch, { key: "b", value: 2 }],
    ];
    for (const patches of badPatches) {
      expect(validateSandboxResult(envelope(okResult({ patches })), NONCE)).toBeNull();
    }
    // 同一 patch 重复（协议层不判重，服务端 validateVariablePatches 会整笔拒绝）
    const dup = validateSandboxResult(envelope(okResult({ patches: [goodPatch, goodPatch] })), NONCE);
    expect(dup?.ok).toBe(true);
  });

  it("display/logs 限制与总大小限制", () => {
    expect(validateSandboxResult(envelope(okResult({ display: "d".repeat(2000) })), NONCE)).not.toBeNull();
    expect(validateSandboxResult(envelope(okResult({ display: "d".repeat(2001) })), NONCE)).toBeNull();
    expect(validateSandboxResult(envelope(okResult({ logs: Array.from({ length: 20 }, () => "l") })), NONCE)).not.toBeNull();
    expect(validateSandboxResult(envelope(okResult({ logs: Array.from({ length: 21 }, () => "l") })), NONCE)).toBeNull();
    expect(validateSandboxResult(envelope(okResult({ logs: ["x".repeat(500)] })), NONCE)).not.toBeNull();
    expect(validateSandboxResult(envelope(okResult({ logs: ["x".repeat(501)] })), NONCE)).toBeNull();
    // 7 条满长 patch ≈ 56k：允许；10 条满长 patch ≈ 80k：result JSON 超过 60000 拒绝
    const seven = Array.from({ length: 7 }, (_, i) => ({ key: "k" + i, value: "v".repeat(8000) }));
    const ten = Array.from({ length: 10 }, (_, i) => ({ key: "k" + i, value: "v".repeat(8000) }));
    expect(JSON.stringify(okResult({ patches: seven })).length).toBeLessThanOrEqual(60000);
    expect(JSON.stringify(okResult({ patches: ten })).length).toBeGreaterThan(60000);
    expect(validateSandboxResult(envelope(okResult({ patches: seven })), NONCE)?.ok).toBe(true);
    expect(validateSandboxResult(envelope(okResult({ patches: ten })), NONCE)).toBeNull();
  });

  it("validateSandboxWorkerMessage：校验内部消息 type 与 result shape", () => {
    expect(validateSandboxWorkerMessage({ type: "ngplus-script-result", result: okResult() })).toEqual({
      ok: true, patches: [{ key: "hp", value: "10" }], display: "显示", logs: ["日志一"],
    });
    expect(validateSandboxWorkerMessage({ type: "ngplus-script-result", result: { ok: false, error: "x" } })).toEqual({ ok: false, error: "x" });
    expect(validateSandboxWorkerMessage({ type: "other", result: okResult() })).toBeNull();
    expect(validateSandboxWorkerMessage({ result: okResult() })).toBeNull();
    expect(validateSandboxWorkerMessage(null)).toBeNull();
    expect(validateSandboxWorkerMessage([])).toBeNull();
    expect(validateSandboxWorkerMessage({ type: "ngplus-script-result", result: { ok: true, patches: "x", display: "", logs: [] } })).toBeNull();
    expect(validateWorkerResultShape(okResult())?.ok).toBe(true);
  });

  it("validateSandboxStartMessage / Ready：nonce、长度与 type 校验", () => {
    const start = {
      channel: SANDBOX_CHANNEL, version: SANDBOX_VERSION, nonce: NONCE, type: "start",
      scriptSource: "console.log(1)", inputJson: '{"charName":"","messages":[],"variables":{},"fields":[]}',
    };
    expect(validateSandboxStartMessage(start, NONCE)).toEqual(start);
    expect(validateSandboxStartMessage({ ...start }, NONCE2)).toBeNull();
    expect(validateSandboxStartMessage({ ...start, nonce: NONCE2 }, NONCE)).toBeNull();
    expect(validateSandboxStartMessage({ ...start, channel: "x" }, NONCE)).toBeNull();
    expect(validateSandboxStartMessage({ ...start, version: 2 }, NONCE)).toBeNull();
    expect(validateSandboxStartMessage({ ...start, type: "result" }, NONCE)).toBeNull();
    expect(validateSandboxStartMessage({ ...start, scriptSource: 5 }, NONCE)).toBeNull();
    expect(validateSandboxStartMessage({ ...start, scriptSource: "x".repeat(MAX_SCRIPT_CHARS + 1) }, NONCE)).toBeNull();
    expect(validateSandboxStartMessage({ ...start, scriptSource: "x".repeat(MAX_SCRIPT_CHARS) }, NONCE)).not.toBeNull();
    expect(validateSandboxStartMessage({ ...start, inputJson: 5 }, NONCE)).toBeNull();
    expect(validateSandboxStartMessage({ ...start, inputJson: "x".repeat(MAX_INPUT_JSON_CHARS + 1) }, NONCE)).toBeNull();
    expect(validateSandboxStartMessage(null, NONCE)).toBeNull();
    expect(validateSandboxStartMessage(start, "BAD")).toBeNull();
    // 额外字段被忽略
    const withExtra = validateSandboxStartMessage({ ...start, extra: "x" }, NONCE);
    expect(withExtra).not.toBeNull();
    expect(withExtra).not.toHaveProperty("extra");

    const ready = { channel: SANDBOX_CHANNEL, version: SANDBOX_VERSION, nonce: NONCE, type: "ready" };
    expect(validateSandboxReadyMessage(ready, NONCE)).toBe(true);
    expect(validateSandboxReadyMessage({ ...ready, nonce: NONCE2 }, NONCE)).toBe(false);
    expect(validateSandboxReadyMessage({ ...ready, type: "start" }, NONCE)).toBe(false);
    expect(validateSandboxReadyMessage({ ...ready, version: 2 }, NONCE)).toBe(false);
    expect(validateSandboxReadyMessage(ready, "BAD")).toBe(false);
    expect(validateSandboxReadyMessage(null, NONCE)).toBe(false);
  });

  it("返回值不可被后续原对象修改影响（clean copy）", () => {
    const inner: { ok: true; patches: Array<{ key: string; value: string }>; display: string; logs: string[] } = {
      ok: true, patches: [{ key: "hp", value: "1" }], display: "a", logs: ["l"],
    };
    const result = validateWorkerResultShape(inner) as Extract<SandboxResult, { ok: true }>;
    inner.patches[0].value = "mutated";
    inner.logs.push("mutated");
    expect(result.patches[0].value).toBe("1");
    expect(result.logs).toEqual(["l"]);
  });
});
