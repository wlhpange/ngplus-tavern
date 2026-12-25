import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MarkdownBody from "@/components/MarkdownBody";
import TavernCardFrame, { TavernCardFrameView } from "@/components/TavernCardFrame";
import { extractStyleBlocks } from "@/lib/tavern/scopedCss";
import {
  DEFAULT_FRAME_HEIGHT,
  FALLBACK_FRAME_TITLE,
  FRAME_LIMIT_NOTICE,
  FRAME_SOURCE_TOO_LARGE_NOTICE,
  MAX_FRAME_ERROR_LENGTH,
  MAX_FRAME_HEIGHT,
  MAX_FRAME_SOURCE_CHARS,
  MAX_FRAME_TITLE_CHARS,
  MAX_FRAMES_PER_MESSAGE,
  MAX_SEND_TEXT,
  MIN_FRAME_HEIGHT,
  TAVERN_FRAME_CHANNEL,
  TAVERN_FRAME_VERSION,
  buildTavernFrameSrcdoc,
  clampFrameHeight,
  normalizeFrameTitle,
  splitTavernFrameBlocks,
  validateFrameAction,
  type FrameAction,
  type FrameSegment,
} from "@/lib/tavern/iframeSandbox";

const NONCE = "0123456789abcdef0123456789abcdef";
const BT = String.fromCharCode(96);
const FENCE = BT.repeat(3);

function frameText(source: string, info = "tavern-frame"): string {
  return FENCE + info + "\n" + source + "\n" + FENCE;
}

function framesOf(segments: FrameSegment[]): Array<Extract<FrameSegment, { kind: "frame" }>> {
  return segments.flatMap((segment) => (segment.kind === "frame" ? [segment] : []));
}

function markdownOf(segments: FrameSegment[]): string {
  return segments
    .flatMap((segment) => (segment.kind === "markdown" ? [segment.text] : []))
    .join("\n");
}

function wire(type: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    channel: TAVERN_FRAME_CHANNEL,
    version: TAVERN_FRAME_VERSION,
    nonce: NONCE,
    type,
    ...extra,
  };
}

function renderMarkdown(text: string, onFrameAction?: (action: FrameAction) => void): string {
  return renderToStaticMarkup(createElement(MarkdownBody, { text, onFrameAction }));
}

function decodeEntities(value: string): string {
  const table: Record<string, string> = {
    amp: "&",
    quot: '"',
    "#x27": "'",
    "#39": "'",
    lt: "<",
    gt: ">",
  };
  return value.replace(/&(#x27|#39|amp|quot|lt|gt);/g, (whole, key: string) => table[key] ?? whole);
}

function srcdocOf(html: string): string {
  const match = /srcdoc="([\s\S]*?)"(?=\s|>)/i.exec(html);
  if (!match) throw new Error("expected srcdoc attribute");
  return decodeEntities(match[1]);
}

function iframeTagOf(html: string): string {
  const match = /<iframe\b[^>]*>/.exec(html);
  if (!match) throw new Error("expected iframe tag");
  return match[0];
}

describe("splitTavernFrameBlocks", () => {
  it("returns the original text as one markdown segment when there is no frame", () => {
    const text =
      "before\n\n" +
      FENCE +
      "ts\nconst a = 1;\n" +
      FENCE +
      "\n\ninline " +
      BT +
      "x" +
      BT +
      "\n";
    const result = splitTavernFrameBlocks(text);
    expect(result.segments).toEqual([{ kind: "markdown", text }]);
    expect(result.errors).toEqual([]);
  });

  it("handles empty and non-string input safely", () => {
    expect(splitTavernFrameBlocks("")).toEqual({
      segments: [{ kind: "markdown", text: "" }],
      errors: [],
    });
    expect(() => splitTavernFrameBlocks(null as unknown as string)).not.toThrow();
    const bad = splitTavernFrameBlocks(null as unknown as string);
    expect(bad.segments).toEqual([]);
    expect(bad.errors.length).toBeGreaterThan(0);
  });

  it("splits multiple frames, both aliases, titles and surrounding markdown in order", () => {
    const sourceA = '<button onclick="TavernFrame.send(\'roll\')">dice</button>';
    const sourceB = "<div>two</div>";
    const text =
      "before\n\n" +
      frameText(sourceA, 'tavern-frame title="骰子"') +
      "\n\nmiddle\n\n" +
      frameText(sourceB, "Tavern-Iframe") +
      "\n\nafter";
    const result = splitTavernFrameBlocks(text);
    expect(result.errors).toEqual([]);
    expect(result.segments.map((segment) => segment.kind)).toEqual([
      "markdown",
      "frame",
      "markdown",
      "frame",
      "markdown",
    ]);

    const frames = framesOf(result.segments);
    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatchObject({ source: sourceA, title: "骰子", index: 0 });
    expect(frames[1]).toMatchObject({ source: sourceB, index: 1 });
    expect(frames[1].title).toBeUndefined();

    const markdown = markdownOf(result.segments);
    expect(markdown).toContain("before");
    expect(markdown).toContain("middle");
    expect(markdown).toContain("after");
    // frame 源码只出现在 frame 段，绝不泄露进 markdown 段
    expect(markdown).not.toContain("TavernFrame.send");
    expect(markdown).not.toContain("<div>two</div>");
  });

  it("parses quoted/single-quoted/remaining-info titles and truncates", () => {
    const quoted = framesOf(splitTavernFrameBlocks(frameText("x", 'tavern-frame title="A B"')).segments);
    expect(quoted[0].title).toBe("A B");

    const single = framesOf(splitTavernFrameBlocks(frameText("x", "tavern-iframe title='Taro'")).segments);
    expect(single[0].title).toBe("Taro");

    const rest = framesOf(splitTavernFrameBlocks(frameText("x", "tavern-frame My Card")).segments);
    expect(rest[0].title).toBe("My Card");

    const upper = framesOf(splitTavernFrameBlocks(frameText("x", "TAVERN-FRAME Title=T")).segments);
    expect(upper[0].title).toBe("T");

    const long = "长".repeat(200);
    const truncated = framesOf(splitTavernFrameBlocks(frameText("x", "tavern-frame " + long)).segments);
    expect(truncated[0].title).toBe("长".repeat(MAX_FRAME_TITLE_CHARS));
    expect(Array.from(truncated[0].title ?? "").length).toBe(MAX_FRAME_TITLE_CHARS);
  });

  it("accepts 1-3 leading spaces, longer fences and longer closing fences", () => {
    const text = "   " + BT.repeat(4) + "tavern-frame\n<p>ok</p>\n" + BT.repeat(5) + "\n";
    const result = splitTavernFrameBlocks(text);
    expect(result.errors).toEqual([]);
    expect(framesOf(result.segments)).toHaveLength(1);
    expect(framesOf(result.segments)[0].source).toBe("<p>ok</p>");
  });

  it("leaves ordinary fenced code, inline code and indented code untouched", () => {
    const samples = [
      FENCE + "js\nconst a = 1;\n" + FENCE + "\n",
      FENCE + "\ntavern-frame\n" + FENCE + "\n",
      "use " + FENCE + "tavern-frame\n<p>x</p>\n" + FENCE + "\n",
      "    " + FENCE + "tavern-frame\n<p>x</p>\n    " + FENCE + "\n",
      FENCE + "tavern-frame" + FENCE + "\n",
      BT + BT + " " + FENCE + "tavern-frame\n<p>x</p>\n" + FENCE + " " + BT + BT + "\n",
    ];
    for (const text of samples) {
      const result = splitTavernFrameBlocks(text);
      expect(result.segments).toEqual([{ kind: "markdown", text }]);
      expect(result.errors).toEqual([]);
    }
  });

  it("does not treat a frame fence nested inside a longer non-frame fence as a frame", () => {
    const text =
      BT.repeat(4) + "md\n" + FENCE + "tavern-frame\n<p>not a frame</p>\n" + FENCE + "\n" + BT.repeat(4) + "\n";
    const result = splitTavernFrameBlocks(text);
    expect(framesOf(result.segments)).toHaveLength(0);
    expect(result.segments).toEqual([{ kind: "markdown", text }]);
  });

  it("keeps unclosed or mismatched fences as ordinary markdown", () => {
    const unclosed = "intro\n\n" + FENCE + "tavern-frame\n<p>oops</p>\n";
    expect(splitTavernFrameBlocks(unclosed).segments).toEqual([
      { kind: "markdown", text: unclosed },
    ]);

    const shorterClose = BT.repeat(4) + "tavern-frame\n<p>oops</p>\n" + FENCE + "\n";
    expect(splitTavernFrameBlocks(shorterClose).segments).toEqual([
      { kind: "markdown", text: shorterClose },
    ]);

    const mismatched = FENCE + "tavern-frame\n<p>oops</p>\n~~~\n";
    expect(splitTavernFrameBlocks(mismatched).segments).toEqual([
      { kind: "markdown", text: mismatched },
    ]);

    const trailingJunk = FENCE + "tavern-frame\n<p>oops</p>\n" + FENCE + " x\n";
    expect(splitTavernFrameBlocks(trailingJunk).segments).toEqual([
      { kind: "markdown", text: trailingJunk },
    ]);
  });

  it("postpones CRLF sources exactly like LF sources", () => {
    const text = FENCE + "tavern-frame\r\n<button>hi</button>\r\n" + FENCE + "\r\n";
    const result = splitTavernFrameBlocks(text);
    expect(framesOf(result.segments)[0].source).toBe("<button>hi</button>");
  });

  it("replaces overlong sources with a safe markdown notice and records an error", () => {
    const tooLong = "x".repeat(MAX_FRAME_SOURCE_CHARS + 1);
    const text = "A\n\n" + frameText(tooLong) + "\n\nB";
    const result = splitTavernFrameBlocks(text);
    expect(framesOf(result.segments)).toHaveLength(0);
    expect(result.errors.length).toBe(1);
    expect(result.errors[0]).toContain("source length");
    const markdown = markdownOf(result.segments);
    expect(markdown).toContain(FRAME_SOURCE_TOO_LARGE_NOTICE);
    expect(markdown).toContain("A");
    expect(markdown).toContain("B");
    expect(markdown).not.toContain("x".repeat(50));
  });

  it("accepts a source exactly at MAX_FRAME_SOURCE_CHARS", () => {
    const atLimit = "y".repeat(MAX_FRAME_SOURCE_CHARS);
    const result = splitTavernFrameBlocks(frameText(atLimit));
    const frames = framesOf(result.segments);
    expect(frames).toHaveLength(1);
    expect(frames[0].source.length).toBe(MAX_FRAME_SOURCE_CHARS);
    expect(result.errors).toEqual([]);
  });

  it("skips frames beyond MAX_FRAMES_PER_MESSAGE with a notice and no throw", () => {
    const blocks: string[] = [];
    for (let index = 0; index < MAX_FRAMES_PER_MESSAGE + 1; index += 1) {
      blocks.push(frameText("<b>" + index + "</b>"));
    }
    const text = blocks.join("\n\n");
    const result = splitTavernFrameBlocks(text);
    const frames = framesOf(result.segments);
    expect(frames).toHaveLength(MAX_FRAMES_PER_MESSAGE);
    expect(frames.map((frame) => frame.index)).toEqual([0, 1, 2, 3]);
    expect(result.errors.length).toBe(1);
    expect(markdownOf(result.segments)).toContain(FRAME_LIMIT_NOTICE);
    expect(markdownOf(result.segments)).not.toContain("<b>4</b>");
  });

  it("does not throw for a failing fence info title", () => {
    expect(() => splitTavernFrameBlocks(frameText("x", "tavern-frame title='unterminated"))).not.toThrow();
  });
});

describe("validateFrameAction", () => {
  it("accepts the four whitelisted action kinds", () => {
    expect(validateFrameAction(wire("ready"), NONCE)).toEqual({ kind: "ready" });
    expect(validateFrameAction(wire("send", { text: "  hello  " }), NONCE)).toEqual({
      kind: "send",
      text: "hello",
    });
    expect(validateFrameAction(wire("setHeight", { height: 200.4 }), NONCE)).toEqual({
      kind: "setHeight",
      height: 200,
    });
    expect(validateFrameAction(wire("error", { message: "boom" }), NONCE)).toEqual({
      kind: "error",
      message: "boom",
    });
  });

  it("accepts kind as the action field and rejects conflicting type/kind", () => {
    const kindOnly = { ...wire("ready") };
    delete kindOnly.type;
    kindOnly.kind = "ready";
    expect(validateFrameAction(kindOnly, NONCE)).toEqual({ kind: "ready" });

    expect(validateFrameAction(wire("ready", { kind: "ready" }), NONCE)).toEqual({ kind: "ready" });
    expect(validateFrameAction(wire("ready", { kind: "send", text: "x" }), NONCE)).toBeNull();
  });

  it("rejects wrong channel, version, and nonce", () => {
    expect(validateFrameAction(wire("ready", { channel: "evil" }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("ready", { version: 2 }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("ready", { version: "1" }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("ready", { nonce: "" }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("ready", { nonce: "f".repeat(32) }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("ready", { nonce: undefined }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("ready", { nonce: 123 }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("ready"), "not-a-nonce")).toBeNull();
    expect(validateFrameAction(wire("ready"), NONCE.toUpperCase())).toBeNull();
    expect(validateFrameAction(wire("ready"), "")).toBeNull();
  });

  it("ignores unknown fields and never returns them", () => {
    const action = validateFrameAction(
      wire("ready", {
        command: "launch",
        url: "https://evil.example",
        html: "<script>alert(1)</script>",
        callback: () => 1,
        nested: { host: "secret" },
      }),
      NONCE,
    );
    expect(action).toEqual({ kind: "ready" });
    expect(Object.keys(action ?? {}).sort()).toEqual(["kind"]);
    expect(JSON.stringify(action)).not.toContain("evil");
  });

  it("rejects non-whitelisted types and arbitrary command objects", () => {
    for (const type of ["navigate", "eval", "command", "host", "SEND", "SET_VARIABLES", ""]) {
      expect(validateFrameAction(wire(type), NONCE)).toBeNull();
    }
    expect(validateFrameAction({ command: "send", text: "hi" }, NONCE)).toBeNull();
    expect(validateFrameAction(wire("send", { text: "hi", href: "javascript:alert(1)" }), NONCE)).toEqual({
      kind: "send",
      text: "hi",
    });
  });

  it("validates send.text strictly (trim, non-empty, <= MAX_SEND_TEXT)", () => {
    expect(validateFrameAction(wire("send", { text: "" }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("send", { text: "   \n\t " }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("send", { text: 42 }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("send", { text: null }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("send"), NONCE)).toBeNull();
    expect(validateFrameAction(wire("send", { text: "a".repeat(MAX_SEND_TEXT) }), NONCE)).toEqual({
      kind: "send",
      text: "a".repeat(MAX_SEND_TEXT),
    });
    expect(validateFrameAction(wire("send", { text: "a".repeat(MAX_SEND_TEXT + 1) }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("send", { text: "  " + "a".repeat(MAX_SEND_TEXT) + "  " }), NONCE)).toEqual({
      kind: "send",
      text: "a".repeat(MAX_SEND_TEXT),
    });
  });

  it("validates setHeight: finite, rounded, 80..1200", () => {
    expect(validateFrameAction(wire("setHeight", { height: MIN_FRAME_HEIGHT }), NONCE)).toEqual({
      kind: "setHeight",
      height: MIN_FRAME_HEIGHT,
    });
    expect(validateFrameAction(wire("setHeight", { height: MAX_FRAME_HEIGHT }), NONCE)).toEqual({
      kind: "setHeight",
      height: MAX_FRAME_HEIGHT,
    });
    expect(validateFrameAction(wire("setHeight", { height: 79.6 }), NONCE)).toEqual({
      kind: "setHeight",
      height: 80,
    });
    expect(validateFrameAction(wire("setHeight", { height: 1200.4 }), NONCE)).toEqual({
      kind: "setHeight",
      height: 1200,
    });
    for (const height of [79, 1201, -100, NaN, Infinity, -Infinity, "100", null, undefined]) {
      expect(validateFrameAction(wire("setHeight", { height }), NONCE)).toBeNull();
    }
  });

  it("validates error.message as a <=200-char string", () => {
    expect(validateFrameAction(wire("error", { message: "" }), NONCE)).toEqual({
      kind: "error",
      message: "",
    });
    expect(validateFrameAction(wire("error", { message: "x".repeat(MAX_FRAME_ERROR_LENGTH) }), NONCE)).toEqual({
      kind: "error",
      message: "x".repeat(MAX_FRAME_ERROR_LENGTH),
    });
    expect(validateFrameAction(wire("error", { message: "x".repeat(MAX_FRAME_ERROR_LENGTH + 1) }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("error", { message: 5 }), NONCE)).toBeNull();
    expect(validateFrameAction(wire("error"), NONCE)).toBeNull();
  });

  it("rejects arrays, null, primitives, class instances, and throwing getters without throwing", () => {
    expect(validateFrameAction(null, NONCE)).toBeNull();
    expect(validateFrameAction([wire("ready")], NONCE)).toBeNull();
    expect(validateFrameAction("ready", NONCE)).toBeNull();
    expect(validateFrameAction(42, NONCE)).toBeNull();
    expect(validateFrameAction(new Date(), NONCE)).toBeNull();
    expect(validateFrameAction(new (class X {})(), NONCE)).toBeNull();

    const inherited = Object.create(wire("ready"));
    expect(validateFrameAction(inherited, NONCE)).toBeNull();

    const nasty = wire("send");
    Object.defineProperty(nasty, "text", {
      enumerable: true,
      get() {
        throw new Error("boom");
      },
    });
    expect(() => validateFrameAction(nasty, NONCE)).not.toThrow();
    expect(validateFrameAction(nasty, NONCE)).toBeNull();
  });
});

describe("buildTavernFrameSrcdoc", () => {
  const source = '<div id="card"><button onclick="TavernFrame.send(\'roll\')">Roll</button></div>';

  it("returns a doctype document whose head starts with the strict CSP meta", () => {
    const doc = buildTavernFrameSrcdoc({ source, nonce: NONCE, title: "Dice" });
    expect(doc.startsWith("<!doctype html>")).toBe(true);
    const headAt = doc.indexOf("<head>");
    const cspAt = doc.indexOf('<meta http-equiv="Content-Security-Policy"');
    expect(headAt).toBeGreaterThanOrEqual(0);
    expect(cspAt).toBe(headAt + "<head>".length);

    for (const directive of [
      "default-src 'none'",
      "script-src 'unsafe-inline'",
      "style-src 'unsafe-inline'",
      "img-src data:",
      "font-src data:",
      "connect-src 'none'",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "worker-src 'none'",
      "manifest-src 'none'",
    ]) {
      expect(doc).toContain(directive);
    }
    expect(doc).not.toContain("unsafe-eval");
    expect(doc).not.toContain("allow-same-origin");
    expect(doc).not.toContain("https://");
    expect(doc).not.toContain("http://");
  });

  it("embeds the static bridge with channel, version, nonce and source checks before the user source", () => {
    const doc = buildTavernFrameSrcdoc({ source, nonce: NONCE, title: "Dice" });
    expect(doc).toContain('var TAVERN_FRAME_CHANNEL = "ngplus-tavern-frame";');
    expect(doc).toContain("var TAVERN_FRAME_VERSION = 1;");
    expect(doc).toContain('var TAVERN_FRAME_NONCE = "' + NONCE + '";');
    expect(doc).toContain('post("ready")');
    expect(doc).toContain("event.source !== window.parent");
    expect(doc).toContain("window.parent.postMessage");
    expect(doc).toContain("window.TavernFrame");
    expect(doc).toContain("send: function (text)");
    expect(doc).toContain("setHeight: function (height)");
    expect(doc).toContain("hostReady");
    expect(doc).toContain("event.preventDefault");
    expect(doc).toContain("MutationObserver");
    expect(doc.indexOf("<script>")).toBeLessThan(doc.indexOf("<body>"));
    expect(doc).toContain("<body>" + source + "</body>");
    expect(doc).not.toContain("localStorage");
    expect(doc).not.toContain("document.cookie");
  });

  it("escapes the title and cannot be broken out by </title><script>", () => {
    const evilTitle = "</title><script>alert(1)</script>";
    const doc = buildTavernFrameSrcdoc({ source: "<p>ok</p>", nonce: NONCE, title: evilTitle });
    const titleMatch = /<title>([\s\S]*?)<\/title>/.exec(doc);
    expect(titleMatch).not.toBeNull();
    expect(titleMatch?.[1]).not.toContain("<");
    expect(titleMatch?.[1]).toContain("&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(doc).not.toContain("</title><script>alert(1)");
  });

  it("falls back to the default title when title is missing or blank", () => {
    const doc = buildTavernFrameSrcdoc({ source: "<p>x</p>", nonce: NONCE });
    expect(doc).toContain("<title>" + FALLBACK_FRAME_TITLE + "</title>");
    expect(doc).toContain("<body><p>x</p></body>");
  });

  it("returns a safe error document for invalid nonces without echoing the input", () => {
    const badNonces: unknown[] = [
      "",
      "abc",
      "a".repeat(31),
      "A".repeat(32),
      "g".repeat(32),
      "a".repeat(32) + "\";alert(1);//",
      123,
      null,
    ];
    for (const nonce of badNonces) {
      const doc = buildTavernFrameSrcdoc({ source: "<p>x</p>", nonce: nonce as string });
      expect(doc.startsWith("<!doctype html>")).toBe(true);
      expect(doc).toContain("default-src 'none'");
      expect(doc).toContain('role="alert"');
      expect(doc).not.toContain("TAVERN_FRAME_NONCE");
      expect(doc).not.toContain("window.parent.postMessage");
      expect(doc).not.toContain("alert(1)");
    }
  });

  it("rejects overlong or non-string sources with a small safe error document", () => {
    const doc = buildTavernFrameSrcdoc({
      source: "z".repeat(MAX_FRAME_SOURCE_CHARS + 1),
      nonce: NONCE,
    });
    expect(doc.length).toBeLessThan(2000);
    expect(doc).toContain("exceeds");
    expect(doc).not.toContain("zzzzzzzzzz");
    expect(doc).not.toContain("TAVERN_FRAME_NONCE");

    for (const bad of [null, 42, undefined]) {
      const errorDoc = buildTavernFrameSrcdoc({
        source: bad as unknown as string,
        nonce: NONCE,
      });
      expect(errorDoc).toContain('role="alert"');
      expect(errorDoc).not.toContain("window.parent.postMessage");
    }
  });

  it("does not throw for malformed options", () => {
    expect(() => buildTavernFrameSrcdoc(undefined as unknown as { source: string; nonce: string })).not.toThrow();
    expect(() => buildTavernFrameSrcdoc(null as unknown as { source: string; nonce: string })).not.toThrow();
  });

  it("clamps and normalizes frame heights and titles", () => {
    expect(clampFrameHeight(99999)).toBe(MAX_FRAME_HEIGHT);
    expect(clampFrameHeight(-1)).toBe(MIN_FRAME_HEIGHT);
    expect(clampFrameHeight(NaN)).toBe(DEFAULT_FRAME_HEIGHT);
    expect(clampFrameHeight(200.6)).toBe(201);
    expect(clampFrameHeight("200")).toBe(DEFAULT_FRAME_HEIGHT);
    expect(normalizeFrameTitle("  a\n b  ")).toBe("a b");
    expect(normalizeFrameTitle(42)).toBe("");
    expect(normalizeFrameTitle("x".repeat(200)).length).toBe(MAX_FRAME_TITLE_CHARS);
  });
});

describe("TavernCardFrameView SSR", () => {
  const source = '<div id="card">hello</div>';

  function renderView(overrides: Record<string, unknown> = {}): string {
    return renderToStaticMarkup(
      createElement(TavernCardFrameView, {
        source,
        nonce: NONCE,
        title: "Dice",
        height: 200,
        ...overrides,
      } as never),
    );
  }

  it("renders an iframe with only allow-scripts, no-referrer and the strict CSP srcdoc", () => {
    const html = renderView();
    const tag = iframeTagOf(html);
    expect(tag).toContain('sandbox="allow-scripts"');
    expect(tag).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups|allow-forms/);
    expect(tag).not.toMatch(/allow-modals|allow-downloads|allow-presentation|allow-pointer-lock/);
    expect(tag).toMatch(/referrerpolicy="no-referrer"/i);
    expect(tag).toMatch(/title="Dice"/);
    expect(tag).toContain("height:200px");
    expect(tag).not.toMatch(/\sallow=/);
    expect(srcdocOf(tag)).toBe(buildTavernFrameSrcdoc({ source, nonce: NONCE, title: "Dice" }));
    expect(html).not.toContain("dangerously");
  });

  it("escapes hostile titles and keeps source payloads out of raw script nodes", () => {
    const evilTitle = '</title><script>alert(1)</script> "q"';
    const evilSource = "<script>window.__pwned = true</script><img src=x onerror=alert(2)>";
    const html = renderView({ title: evilTitle, source: evilSource });
    expect(html).not.toContain("</title><script>alert(1)");
    expect(html).toContain("&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>window.__pwned");
    expect(html).not.toContain("<img src=x onerror=alert(2)>");
    const decoded = srcdocOf(html);
    expect(decoded).toContain("<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(decoded).toContain(evilSource);
  });

  it("clamps height to 80..1200 and falls back to the default for invalid values", () => {
    const cases: Array<[number, number]> = [
      [-100, MIN_FRAME_HEIGHT],
      [0, MIN_FRAME_HEIGHT],
      [80, 80],
      [123.6, 124],
      [99999, MAX_FRAME_HEIGHT],
      [NaN, DEFAULT_FRAME_HEIGHT],
      [Infinity, DEFAULT_FRAME_HEIGHT],
    ];
    for (const [height, expected] of cases) {
      const tag = iframeTagOf(renderView({ height }));
      expect(tag).toContain("height:" + expected + "px");
    }
  });

  it("renders an error placeholder rather than an iframe when nonce is invalid", () => {
    for (const nonce of ["", "short", "A".repeat(32), "g".repeat(32)]) {
      const html = renderView({ nonce });
      expect(html).not.toContain("<iframe");
      expect(html).toContain("data-tavern-frame-placeholder");
      expect(html).not.toContain("srcdoc");
    }
  });

  it("is deterministic for SSR (same nonce/source/title render identical markup)", () => {
    expect(renderView()).toBe(renderView());
  });
});

describe("TavernCardFrame SSR placeholder", () => {
  it("does not render an iframe before mount and shows a title/border placeholder", () => {
    const source = '<script>window.__pwned = true</script><button onclick="TavernFrame.send(\'x\')">x</button>';
    const html = renderToStaticMarkup(
      createElement(TavernCardFrame, { source, title: "Dice", initialHeight: 99999 }),
    );
    expect(html).toContain("data-tavern-frame-placeholder");
    expect(html).toContain("data-tavern-frame-state=\"loading\"");
    expect(html).toContain("Dice");
    expect(html).toContain("height:1200px");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("srcdoc");
    expect(html).not.toContain("__pwned");
    expect(html).not.toContain("<button");
  });

  it("uses the default height and fallback title when not provided", () => {
    const html = renderToStaticMarkup(createElement(TavernCardFrame, { source: "<p>x</p>" }));
    expect(html).toContain("height:" + DEFAULT_FRAME_HEIGHT + "px");
    expect(html).toContain(FALLBACK_FRAME_TITLE);
  });
});

describe("MarkdownBody frame integration SSR", () => {
  it("renders fenced tavern frames as placeholders between ordinary markdown", () => {
    const source =
      '<button onclick="TavernFrame.send(\'roll\')">Roll</button><script>window.__tavernPwned = true</script>';
    const text =
      "Intro **bold**\n\n" +
      frameText(source, 'tavern-frame title="Dice"') +
      "\n\nOutro *em*";
    const html = renderMarkdown(text);
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>em</em>");
    expect(html).toContain("data-tavern-frame-placeholder");
    expect(html).toContain('title="Dice"');
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("__tavernPwned");
    expect(html).not.toContain("TavernFrame.send");
    expect(html).not.toContain("<button");
    expect(html.indexOf("Intro")).toBeLessThan(html.indexOf("data-tavern-frame-placeholder"));
    expect(html.indexOf("data-tavern-frame-placeholder")).toBeLessThan(html.indexOf("Outro"));
  });

  it("keeps ordinary markdown / no-frame output free of frame markup", () => {
    const html = renderMarkdown("hello **world**");
    expect(html).toContain("<strong>world</strong>");
    expect(html).not.toContain("data-tavern-frame");
    expect(html).not.toContain("tavern-frame");
  });

  it("does not extract <style> inside a tavern-frame fence into scoped CSS", () => {
    const source = "<style>.inner { color: blue; }</style><button>go</button>";
    const text = frameText(source, 'tavern-frame title="Styled"');
    const extracted = extractStyleBlocks(text);
    expect(extracted.blocks).toEqual([]);
    expect(extracted.strippedText).toBe(text);
    expect(framesOf(splitTavernFrameBlocks(extracted.strippedText).segments)[0].source).toContain(
      "color: blue",
    );

    const html = renderMarkdown(text);
    expect(html).toContain("data-tavern-frame-placeholder");
    expect(html).not.toContain("color: blue");
    expect(html).not.toContain("<style>");
  });

  it("keeps top-level <style> extraction and scoped CSS working alongside frames", () => {
    const text =
      "<style>.card { color: red; }</style>\n\n" +
      "before\n\n" +
      frameText("<button>go</button>") +
      "\n\nafter";
    const html = renderMarkdown(text);
    expect(html).toContain("<style>");
    expect(html).toContain("color: red");
    expect(html).toContain("data-tavern-frame-placeholder");
    expect(html).toContain("before");
    expect(html).toContain("after");
  });

  it("keeps ordinary code fences as code and unclosed frame fences as markdown", () => {
    const normal = renderMarkdown(FENCE + "ts\nconst a = 1;\n" + FENCE);
    expect(normal).not.toContain("data-tavern-frame-placeholder");
    expect(normal).toContain("const a = 1;");

    const unclosedText = FENCE + "tavern-frame\n<button>oops</button>";
    const unclosed = renderMarkdown(unclosedText);
    expect(unclosed).not.toContain("data-tavern-frame-placeholder");
    expect(unclosed).toContain("tavern-frame");
    expect(unclosed).toContain("oops");
  });

  it("renders over-limit frames as markdown notices (max 4 placeholders)", () => {
    const blocks: string[] = [];
    for (let index = 0; index < MAX_FRAMES_PER_MESSAGE + 1; index += 1) {
      blocks.push(frameText("<p>frame " + index + "</p>"));
    }
    const html = renderMarkdown(blocks.join("\n\n"));
    expect(html.match(/data-tavern-frame-placeholder/g)?.length).toBe(MAX_FRAMES_PER_MESSAGE);
    expect(html).toContain(FRAME_LIMIT_NOTICE);
  });

  it("renders an overlong frame as a notice only", () => {
    const html = renderMarkdown(frameText("x".repeat(MAX_FRAME_SOURCE_CHARS + 1)));
    expect(html).not.toContain("data-tavern-frame-placeholder");
    expect(html).toContain(FRAME_SOURCE_TOO_LARGE_NOTICE);
  });

  it("passes the optional onFrameAction callback without affecting SSR", () => {
    const seen: FrameAction[] = [];
    const html = renderMarkdown(frameText("<button>go</button>"), (action) => seen.push(action));
    expect(html).toContain("data-tavern-frame-placeholder");
    expect(seen).toEqual([]);
  });
});
