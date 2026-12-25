import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MarkdownBody from "@/components/MarkdownBody";
import {
  CSS_SCOPE_ATTR,
  MAX_CSS_INPUT_LENGTH,
  MAX_CSS_RULES,
  MAX_DECLARATIONS_PER_RULE,
  MAX_SELECTORS_PER_RULE,
  MAX_VAR_FALLBACK_LENGTH,
  SCOPED_CLASS_NAME_PATTERN,
  extractStyleBlocks,
  hashScopeKey,
  makeScopedCss,
  prefixClassToken,
  rewriteClassValue,
  scopeClassPrefix,
} from "@/lib/tavern/scopedCss";

const FENCE = "```";

function renderMarkdown(text: string, scopeId?: string): string {
  return renderToStaticMarkup(
    createElement(MarkdownBody, scopeId === undefined ? { text } : { text, scopeId }),
  );
}

function scopeOf(html: string): string {
  const match = /data-tavern-scope="([^"]+)"/.exec(html);
  if (!match) throw new Error("no data-tavern-scope in output");
  return match[1];
}

function styleOf(html: string): string {
  const match = /<style>([\s\S]*?)<\/style>/.exec(html);
  return match ? match[1] : "";
}

describe("scoped CSS helpers", () => {
  it("hashScopeKey is a stable tw-prefixed 8-hex FNV hash", () => {
    const a = hashScopeKey("card-a");
    expect(a).toMatch(/^tw[0-9a-f]{8}$/);
    expect(hashScopeKey("card-a")).toBe(a);
    expect(hashScopeKey("card-b")).not.toBe(a);
    expect(hashScopeKey("")).toBe(hashScopeKey(""));
  });

  it("prefixes valid class tokens and drops invalid ones", () => {
    expect(scopeClassPrefix("abc123")).toBe("tw-abc123-");
    expect(scopeClassPrefix("bad scope")).toBe("");
    expect(prefixClassToken("card", "abc123")).toBe("tw-abc123-card");
    expect(prefixClassToken("card_2-x", "abc123")).toBe("tw-abc123-card_2-x");
    expect(prefixClassToken("1bad", "abc123")).toBeNull();
    expect(prefixClassToken("bad.class", "abc123")).toBeNull();
    expect(prefixClassToken("card", "bad scope")).toBeNull();
    expect(rewriteClassValue("  card\tfixed\n1bad foo.bar ok_name foo-bar  ", "abc123")).toBe(
      "tw-abc123-card tw-abc123-fixed tw-abc123-ok_name tw-abc123-foo-bar",
    );
    expect(rewriteClassValue("", "abc123")).toBe("");
    expect(rewriteClassValue("1bad", "abc123")).toBe("");
  });

  it("hash-derived class names match the sanitize schema pattern", () => {
    const scope = hashScopeKey("demo");
    const className = prefixClassToken("card", scope) ?? "";
    expect(SCOPED_CLASS_NAME_PATTERN.test(className)).toBe(true);
    expect(SCOPED_CLASS_NAME_PATTERN.test("fixed")).toBe(false);
    expect(SCOPED_CLASS_NAME_PATTERN.test("tw-foo-bar")).toBe(false);
    expect(SCOPED_CLASS_NAME_PATTERN.test("tw-abcdef-card")).toBe(true);
  });
});

describe("extractStyleBlocks", () => {
  it("extracts multiple style blocks (case-insensitive, with attributes) and keeps the body text", () => {
    const text =
      "前言\n<STYLE type=\"text/css\" MEDIA=\"screen\">.a{color:red}</STYLE>\n中段\n" +
      "<style>.b{color:blue}</style>\n后文";
    const result = extractStyleBlocks(text);
    expect(result.blocks).toEqual([".a{color:red}", ".b{color:blue}"]);
    expect(result.strippedText).toContain("前言");
    expect(result.strippedText).toContain("中段");
    expect(result.strippedText).toContain("后文");
    expect(result.strippedText.toLowerCase()).not.toContain("</style");
    expect(result.strippedText).not.toContain("<style");
    expect(result.errors).toEqual([]);
  });

  it("does not extract style literals inside backtick or tilde fences", () => {
    const text = [
      FENCE + "html",
      "<style>.fenced{color:red}</style>",
      FENCE,
      "~~~",
      "<STYLE>.tilde{color:red}</STYLE>",
      "~~~",
      "正文仍在这里",
    ].join("\n");
    const result = extractStyleBlocks(text);
    expect(result.blocks).toEqual([]);
    expect(result.strippedText).toBe(text);
  });

  it("does not extract style literals inside inline code", () => {
    const single = "看 `<style>.inline{color:red}</style>` 字样";
    const double = "看 ``<style>.inline2{color:red}</style>`` 字样";
    for (const text of [single, double]) {
      const result = extractStyleBlocks(text);
      expect(result.blocks).toEqual([]);
      expect(result.strippedText).toBe(text);
    }
  });

  it("leaves unclosed or malformed style tags in place for the existing sanitizer", () => {
    for (const text of ["before <style>.x{color:red}", "<style attr", "<style>"]) {
      const result = extractStyleBlocks(text);
      expect(result.blocks).toEqual([]);
      expect(result.strippedText).toBe(text);
    }
  });

  it("skips style text in HTML comments and in another tag's quoted attribute", () => {
    const commented = "<!-- <style>.comment{color:red}</style> --> 正文";
    expect(extractStyleBlocks(commented).blocks).toEqual([]);
    const inAttribute = '<div title="<style>.attr{color:red}</style>">x</div>';
    expect(extractStyleBlocks(inAttribute).blocks).toEqual([]);
  });

  it("handles > inside a quoted attribute of the style open tag", () => {
    const result = extractStyleBlocks('<style data-x="a>b">.a{color:red}</style>tail');
    expect(result.blocks).toEqual([".a{color:red}"]);
    expect(result.strippedText).toBe("tail");
  });

  it("drops over-limit blocks and reports errors (single block and total)", () => {
    const single = extractStyleBlocks(
      "<style>" + "a".repeat(MAX_CSS_INPUT_LENGTH + 1) + "</style>after",
    );
    expect(single.blocks).toEqual([]);
    expect(single.errors.length).toBeGreaterThan(0);
    expect(single.strippedText).toBe("after");

    const half = "a".repeat(60_000);
    const total = extractStyleBlocks(
      "<style>" + half + "</style><style>" + half + "</style>",
    );
    expect(total.blocks).toHaveLength(1);
    expect(total.errors.length).toBeGreaterThan(0);
  });

  it("never throws on non-string input or empty text", () => {
    const nonString = extractStyleBlocks(null as unknown as string);
    expect(nonString.strippedText).toBe("");
    expect(nonString.blocks).toEqual([]);
    expect(nonString.errors.length).toBeGreaterThan(0);
    expect(extractStyleBlocks("")).toEqual({ strippedText: "", blocks: [], errors: [] });
  });
});

describe("makeScopedCss selectors", () => {
  const scope = hashScopeKey("card-a");
  const prefixed = `[${CSS_SCOPE_ATTR}=${scope}]`;

  it("prefixes a normal rule and rewrites its class selector", () => {
    const result = makeScopedCss(".card { color: red; }", scope);
    expect(result.errors).toEqual([]);
    expect(result.css).toContain(`${prefixed} .tw-${scope}-card {`);
    expect(result.css).toContain("color: red;");
    expect(result.css).not.toContain("<style");
  });

  it("rewrites classes recursively inside pseudo classes and keeps ::before", () => {
    const result = makeScopedCss(
      ".card:hover, .card:not(.foo):is(.bar, .baz)::before { border-color: blue; }" +
        ".list:has(> .item) { color: green; }" +
        ".row:nth-child(2n+1 of .row) { color: pink; }",
      scope,
    );
    expect(result.css).toContain(`.tw-${scope}-card:hover`);
    expect(result.css).toContain(
      `:not(.tw-${scope}-foo):is(.tw-${scope}-bar, .tw-${scope}-baz)::before`,
    );
    expect(result.css).toMatch(new RegExp(":has\\(\\s*\\.tw-" + scope + "-item\\)"));
    expect(result.css).toContain(`:nth-child(2n+1 of .tw-${scope}-row)`);
  });

  it("drops :root/html/body/:host/:host-context/:global selectors but keeps safe siblings", () => {
    const result = makeScopedCss(
      ":root { color: red } html .a { color: red } body { color: red }" +
        " :host(.x) { color: red } :host-context(.x) { color: red }" +
        " :global(.x) { color: red } .ok { color: green }",
      scope,
    );
    expect(result.css).toContain(`.tw-${scope}-ok`);
    expect(result.css).not.toContain(":root");
    expect(result.css).not.toContain(":host");
    expect(result.css).not.toContain(":global");
    expect(result.css).not.toMatch(/(?:^|[,\s])(?:html|body)\b/);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("rejects nested selector lists containing html/body/:root", () => {
    for (const selector of [".a:is(.b, body)", ".a:not(:root)", ".a:where(:host)"]) {
      const result = makeScopedCss(`${selector} { color: red }`, scope);
      expect(result.css, selector).toBe("");
      expect(result.errors.length, selector).toBeGreaterThan(0);
    }
  });

  it("drops selectors beginning with a combinator, and drops invalid class tokens", () => {
    const leading = makeScopedCss("> .a, .b { color: red }", scope);
    expect(leading.css).toContain(`.tw-${scope}-b`);
    expect(leading.css).not.toContain(`.tw-${scope}-a`);

    const invalidClass = makeScopedCss(".bad\\:name { color: red } .😀 { color: blue } .good { color: pink }", scope);
    expect(invalidClass.css).toContain(`.tw-${scope}-good`);
    expect(invalidClass.css).not.toContain("bad");
    expect(invalidClass.css).not.toContain("😀");
  });

  it("keeps id/attribute/type selectors inside the scope and escapes quoted attribute values for SSR", () => {
    const result = makeScopedCss(
      'div#main[data-x="y z"] span { color: red } a[href^="https" i] { color: blue }',
      scope,
    );
    expect(result.css).toContain(`${prefixed} div#main[data-x=y\\ z] span`);
    expect(result.css).toContain(`${prefixed} a[href^=https i]`);
    expect(result.css).not.toContain('"');
  });

  it("degrades > to a descendant combinator (SSR-safe output has no > or quotes)", () => {
    const result = makeScopedCss(".a > .b + .c ~ .d { color: red }", scope);
    expect(result.css).toContain(`.tw-${scope}-a`);
    expect(result.css).toContain(`.tw-${scope}-b`);
    expect(result.css).toContain(`.tw-${scope}-c`);
    expect(result.css).toContain(`.tw-${scope}-d`);
    expect(result.css).not.toContain(">");
  });

  it("is stable and isolates two different scopes", () => {
    const other = hashScopeKey("card-b");
    const a = makeScopedCss(".card { color: red } .other { color: red }", scope).css;
    const b = makeScopedCss(".card { color: blue }", other).css;
    expect(a).not.toContain(other);
    expect(b).not.toContain(scope);
    expect(a).not.toContain(`.tw-${other}-card`);
    expect(b).not.toContain(`.tw-${scope}-card`);
    expect(a).toBe(makeScopedCss(".card { color: red } .other { color: red }", scope).css);
  });
});

describe("makeScopedCss at-rules and limits", () => {
  const scope = hashScopeKey("at-rules");

  it("keeps @media with safe params and scopes nested rules", () => {
    const result = makeScopedCss(
      "@media (max-width: 600px) { .card { color: blue; } body { display: none; } }",
      scope,
    );
    expect(result.css).toContain("@media (max-width: 600px) {");
    expect(result.css).toContain(`[${CSS_SCOPE_ATTR}=${scope}] .tw-${scope}-card`);
    expect(result.css).toContain("color: blue;");
    expect(result.css).not.toMatch(/\bbody\b/);
  });

  it("rejects @media with unsafe params and rejects @supports", () => {
    for (const css of [
      "@media (url(https://evil.example/x)) { .a { color: red } }",
      "@media (max-width: expression(1)) { .a { color: red } }",
      "@media screen and (script: 1) { .a { color: red } }",
      "@supports (display: grid) { .a { color: red } }",
    ]) {
      const result = makeScopedCss(css, scope);
      expect(result.css, css).toBe("");
      expect(result.errors.length, css).toBeGreaterThan(0);
    }
  });

  it("drops every dangerous at-rule but keeps a safe sibling rule", () => {
    const css = [
      '@import url(https://evil.example/x.css);',
      '@font-face { font-family: x; src: url(https://evil.example/f.woff); }',
      '@keyframes spin { from { opacity: 0 } to { opacity: 1 } }',
      '@-webkit-keyframes spin2 { from { opacity: 0 } to { opacity: 1 } }',
      '@page { margin: 1cm; }',
      '@charset "utf-8";',
      '@namespace svg url(http://www.w3.org/2000/svg);',
      '@property --x { syntax: "<color>"; inherits: false; initial-value: red; }',
      '@layer demo { .layer { color: red } }',
      '@scope (.card) { .x { color: red } }',
      '@unknown { .x { color: red } }',
      '.ok { color: green; }',
    ].join("\n");
    const result = makeScopedCss(css, scope);
    expect(result.css).toContain(`.tw-${scope}-ok`);
    expect(result.css).toContain("color: green;");
    for (const token of [
      "@import",
      "@font-face",
      "@keyframes",
      "@-webkit-keyframes",
      "@page",
      "@charset",
      "@namespace",
      "@property",
      "@layer",
      "@scope",
      "@unknown",
    ]) {
      expect(result.css, token).not.toContain(token);
    }
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("drops the whole block when CSS is malformed, empty, or has an invalid scope id", () => {
    expect(makeScopedCss(".a { color: red;", scope).css).toBe("");
    expect(makeScopedCss(".a { color: red;", scope).errors.length).toBeGreaterThan(0);
    expect(makeScopedCss("", scope)).toEqual({ css: "", errors: [] });
    expect(makeScopedCss(".a { color: red }", "BAD SCOPE").css).toBe("");
    expect(makeScopedCss(".a { color: red }", "BAD SCOPE").errors.length).toBeGreaterThan(0);
    expect(makeScopedCss(null as unknown as string, scope).css).toBe("");
    expect(makeScopedCss("body { display: none } :root { color: red }", scope).css).toBe("");
  });

  it("enforces the rule count, per-rule selector count and declaration count limits", () => {
    const rules = (count: number) =>
      Array.from({ length: count }, (_, index) => `.a${index} { color: red }`).join("");
    expect(makeScopedCss(rules(MAX_CSS_RULES), scope).css.length).toBeGreaterThan(0);
    const tooManyRules = makeScopedCss(rules(MAX_CSS_RULES + 1), scope);
    expect(tooManyRules.css).toBe("");
    expect(tooManyRules.errors.length).toBeGreaterThan(0);

    const manySelectors =
      Array.from({ length: MAX_SELECTORS_PER_RULE + 1 }, () => ".a").join(",") +
      " { color: red }";
    expect(makeScopedCss(manySelectors, scope).css).toBe("");

    const manyDeclarations =
      ".a {" +
      Array.from({ length: MAX_DECLARATIONS_PER_RULE + 1 }, () => "color: red").join(";") +
      "}";
    expect(makeScopedCss(manyDeclarations, scope).css).toBe("");
  });

  it("enforces the input and output length limits", () => {
    expect(makeScopedCss("a".repeat(MAX_CSS_INPUT_LENGTH + 1), scope).css).toBe("");
    const rule =
      Array.from({ length: MAX_SELECTORS_PER_RULE }, () => ".a").join(",") +
      " { color: red }";
    const huge = Array.from({ length: 200 }, () => rule).join("\n");
    expect(huge.length).toBeLessThan(MAX_CSS_INPUT_LENGTH);
    const result = makeScopedCss(huge, scope);
    expect(result.css).toBe("");
    expect(result.errors.some((error) => error.includes("output length"))).toBe(true);
  });
});

describe("makeScopedCss declarations and CSS variables", () => {
  const scope = hashScopeKey("decls");

  it("keeps allowed typography/colour/border/spacing declarations and drops unsafe properties", () => {
    const result = makeScopedCss(
      ".x { position: fixed; inset: 0; z-index: 999; transform: scale(2); animation: spin 1s;" +
        " transition: all 1s; filter: blur(1px); pointer-events: none; behavior: url(x.htc);" +
        " -moz-binding: url(x.xml); background-image: url(https://evil.example/x.png);" +
        " content: \"x\"; display: flex; color: red; border-radius: 8px; padding: 4px;" +
        " box-shadow: 0 1px 2px rgba(0,0,0,0.2); } ",
      scope,
    );
    expect(result.css).toContain(`.tw-${scope}-x`);
    expect(result.css).toContain("display: flex;");
    expect(result.css).toContain("color: red;");
    expect(result.css).toContain("border-radius: 8px;");
    expect(result.css).toContain("box-shadow: 0 1px 2px rgba(0,0,0,0.2);");
    for (const token of [
      "position",
      "inset",
      "z-index",
      "transform",
      "animation",
      "transition",
      "filter",
      "pointer-events",
      "behavior",
      "-moz-binding",
      "background-image",
      "content",
      "url(",
    ]) {
      expect(result.css, token).not.toContain(token);
    }
  });

  it("drops unsafe values, !important and CSS comments per declaration", () => {
    const result = makeScopedCss(
      ".x { background: url(https://evil.example/x.png); width: expression(alert(1));" +
        " border-color: red !important; color: blue; text-shadow: 0 0 2px rgb(0,0,0);" +
        " cursor: item; display: contents; }" +
        " .c { color: red /* comment */; background-color: green; }" +
        " .d { color: red; } .imp { color: red !important; }",
      scope,
    );
    expect(result.css).toContain("color: blue;");
    expect(result.css).toContain("text-shadow: 0 0 2px rgb(0,0,0);");
    expect(result.css).toContain("background-color: green;");
    expect(result.css).toContain(`.tw-${scope}-d`);
    expect(result.css).not.toContain("url(");
    expect(result.css).not.toContain("expression");
    expect(result.css).not.toContain("important");
    expect(result.css).not.toContain("/*");
    expect(result.css).not.toContain("border-color");
    expect(result.css).not.toContain("cursor");
    expect(result.css).not.toContain("display");
    expect(result.css).not.toContain(`.tw-${scope}-imp`);
  });

  it("rewrites custom properties and var() references (including recursive fallbacks) to scope internals", () => {
    const result = makeScopedCss(
      ".card { --accent: #f00; color: var(--accent);" +
        " border-color: var(--accent, var(--fallback, red)); }" +
        " .other { color: var(--missing); } ",
      scope,
    );
    expect(result.css).toContain(`--tw-${scope}-accent: #f00;`);
    expect(result.css).toContain(`color: var(--tw-${scope}-accent);`);
    expect(result.css).toContain(
      `border-color: var(--tw-${scope}-accent, var(--tw-${scope}-fallback, red));`,
    );
    expect(result.css).toContain(`color: var(--tw-${scope}-missing);`);
    expect(result.css).not.toContain("--accent:");
    expect(result.css).not.toContain("var(--accent");
    expect(result.css).not.toContain("var(--host");
  });

  it("drops custom properties with unsafe values and long or malformed var fallbacks", () => {
    const unsafe = makeScopedCss(
      ".a { --bg: url(https://evil.example/x.png); color: var(--bg, red); }",
      scope,
    );
    expect(unsafe.css).not.toContain(`--tw-${scope}-bg:`);
    expect(unsafe.css).not.toContain("url(");
    expect(unsafe.css).toContain(`color: var(--tw-${scope}-bg, red);`);

    const longFallback =
      ".a { color: var(--x, " + "r".repeat(MAX_VAR_FALLBACK_LENGTH + 1) + "); }";
    expect(makeScopedCss(longFallback, scope).css).toBe("");

    const malformed = makeScopedCss(".a { color: var(--x, var(--y); }", scope);
    expect(malformed.css).toBe("");
  });

  it("rejects backslash escapes and at-sign values", () => {
    expect(makeScopedCss(".a { color: r\\65 d; }", scope).css).toBe("");
    expect(makeScopedCss(".a { color: red @import; }", scope).css).toBe("");
  });
});

describe("MarkdownBody scoped CSS SSR", () => {
  const SCOPED_TEXT = [
    "<style>",
    ".card { color: red; }",
    ".card::before { content: \"x\"; color: purple; }",
    ".bad { position: fixed; inset: 0; z-index: 50; color: blue; }",
    "body { display: none; }",
    ".extra:hover { text-decoration: underline; }",
    "</style>",
    "",
    '<div class="card fixed">Hello <span class="extra">extra</span></div>',
  ].join("\n");

  it("renders a style element inside the scoped container and rewrites raw class attributes", () => {
    const html = renderMarkdown(SCOPED_TEXT);
    const scope = scopeOf(html);
    const css = styleOf(html);

    expect(scope).toMatch(/^tw[0-9a-f]{8}$/);
    expect(css).toContain(`[${CSS_SCOPE_ATTR}=${scope}] .tw-${scope}-card {`);
    expect(css).toContain("color: red;");
    expect(css).toContain(".tw-" + scope + "-extra:hover");
    expect(html).toContain(`class="tw-${scope}-card tw-${scope}-fixed"`);
    expect(html).toContain(`class="tw-${scope}-extra"`);
    expect(html).toContain("Hello");
    expect(html).toContain("extra");
    expect(html).not.toContain("&lt;style");
    expect(html).not.toContain("display: none");
    expect(html).not.toMatch(/\bbody\b\s*\{/);
    expect(css).not.toContain("position");
    expect(css).not.toContain("z-index");
    expect(css).not.toContain("inset");
    expect(css).not.toContain("content");
    // SSR 的 style 是 raw text：若出现 HTML 实体说明 React 转义把 CSS 弄坏了。
    expect(css).not.toMatch(/&(?:quot|#x27|gt|lt|amp);/);
    expect(html.indexOf("<style>")).toBeLessThan(html.indexOf("Hello"));
  });

  it("keeps quote-free SSR CSS for attribute selectors, font-family and media rules", () => {
    const text = [
      "<style>",
      'a[href^="https"] { color: red; font-family: "Segoe UI", sans-serif; }',
      "@media (max-width: 600px) { .card { color: blue; } }",
      "</style>",
      '<a href="https://example.com">link</a><div class="card">c</div>',
    ].join("\n");
    const html = renderMarkdown(text);
    const css = styleOf(html);
    expect(css).toContain("a[href^=https]");
    expect(css).toContain("@media (max-width: 600px)");
    expect(css).toContain("font-family: Segoe\\20 UI , sans-serif;");
    expect(css).not.toContain('"');
    expect(css).not.toContain(">");
    expect(css).not.toContain("&quot;");
  });

  it("rewrites scoped CSS variables in SSR and leaves other cards alone", () => {
    const text =
      "<style>.card { --accent: #f00; color: var(--accent); }</style>" +
      '<div class="card">x</div>';
    const html = renderMarkdown(text);
    const scope = scopeOf(html);
    const css = styleOf(html);
    expect(css).toContain(`--tw-${scope}-accent: #f00;`);
    expect(css).toContain(`color: var(--tw-${scope}-accent);`);
    expect(css).not.toContain("var(--accent");
  });

  it("gives different stable scopes to different cards and the same scope to the same card", () => {
    const textA = "<style>.card { color: red; }</style>\n\n<div class=\"card\">A</div>";
    const textB = "<style>.card { color: blue; }</style>\n\n<div class=\"card\">B</div>";
    const htmlA1 = renderMarkdown(textA);
    const htmlA2 = renderMarkdown(textA);
    const htmlB = renderMarkdown(textB);
    const scopeA = scopeOf(htmlA1);
    const scopeB = scopeOf(htmlB);
    expect(scopeA).toBe(scopeOf(htmlA2));
    expect(scopeA).not.toBe(scopeB);
    expect(styleOf(htmlA1)).not.toContain(scopeB);
    expect(styleOf(htmlB)).not.toContain(scopeA);
    expect(htmlA1).toContain(`.tw-${scopeA}-card`);
    expect(htmlB).toContain(`.tw-${scopeB}-card`);

    const explicitA = renderMarkdown(textA, "master:alpha");
    const explicitB = renderMarkdown(textB, "master:beta");
    expect(scopeOf(explicitA)).toBe(hashScopeKey("master:alpha"));
    expect(scopeOf(explicitB)).toBe(hashScopeKey("master:beta"));
    expect(scopeOf(explicitA)).toBe(scopeOf(renderMarkdown(textA, "master:alpha")));
  });

  it("drops a malformed CSS block while keeping a valid one", () => {
    const text = "<style>.good { color: red; }</style><style>.bad { color: blue</style><div class=\"good\">x</div>";
    const html = renderMarkdown(text);
    const css = styleOf(html);
    expect(css).toContain("color: red;");
    expect(css).not.toContain("color: blue");
    expect(html).not.toContain(".bad");
  });

  it("keeps style literals in fenced and inline code as code, not CSS", () => {
    const fenced = [
      FENCE + "html",
      "<style>.leak { color: red; }</style>",
      FENCE,
    ].join("\n");
    const htmlFenced = renderMarkdown(fenced);
    expect(htmlFenced).toContain("<pre");
    expect(htmlFenced).toContain("<code");
    expect(htmlFenced).toContain("&lt;style&gt;.leak { color: red; }&lt;/style&gt;");
    expect(htmlFenced).not.toContain("<style>");

    const inline = "看 `<style>.leak { color: red; }</style>` 字样";
    const htmlInline = renderMarkdown(inline);
    expect(htmlInline).toContain("&lt;style&gt;");
    expect(htmlInline).not.toContain("<style>");
  });

  it("keeps ordinary Markdown, links and stci status-bar inline styles working", () => {
    const text = [
      "普通 **加粗** 与 [链接](https://example.com)",
      "",
      '<div id="stci_demo" style="color: red; position: fixed">状态栏</div>',
    ].join("\n");
    const html = renderMarkdown(text);
    expect(html).toContain("<strong>加粗</strong>");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('id="stci_demo"');
    expect(html).toContain("color:red");
    expect(html).not.toContain("position");
    expect(html).toContain('class="leading-relaxed"');
  });

  it("still recovers an indented stci status bar HTML after style extraction", () => {
    const bar = [
      '<div id="stci_user_container" style="color: #ffffff">',
      "  <details open><summary>状态</summary></details>",
      "</div>",
    ]
      .join("\n")
      .split("\n")
      .map((line) => "    " + line)
      .join("\n");
    const html = renderMarkdown("状态：\n\n" + bar);
    expect(html).toContain('id="stci_user_container"');
    expect(html).toContain("<details open");
    expect(html).not.toContain("<pre");
  });
});

describe("MarkdownBody scoped CSS security", () => {
  it("rewrites host Tailwind classes so they no longer match host styles", () => {
    const html = renderMarkdown('<div class="fixed inset-0 z-50">x</div>');
    const scope = scopeOf(html);
    expect(html).not.toContain('class="fixed');
    expect(html).not.toContain("inset-0 z-50");
    expect(html).toContain(`class="tw-${scope}-fixed tw-${scope}-inset-0 tw-${scope}-z-50"`);
    expect(html).not.toContain("<style");
  });

  it("drops invalid class tokens and still strips arbitrary raw class names", () => {
    const html = renderMarkdown('<div class="ok 1bad has.dot">x</div>');
    const scope = scopeOf(html);
    expect(html).toContain(`class="tw-${scope}-ok"`);
    expect(html).not.toContain("1bad");
    expect(html).not.toContain("has.dot");
    expect(html).not.toContain(' class="ok"');
  });

  it("never renders dangerous CSS or writes global selectors", () => {
    const text = [
      "<style>",
      "@import url(https://evil.example/x.css);",
      "body { display: none; } html { color: red; } :root { --x: red; }",
      ".card { background: url(https://evil.example/bg.png); width: expression(alert(1));" +
        " color: red; }",
      "</style>",
      '<div class="card">safe</div>',
    ].join("\n");
    const html = renderMarkdown(text);
    const css = styleOf(html);
    expect(css).toContain("color: red;");
    expect(html).not.toContain("url(");
    expect(html).not.toContain("expression");
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("display: none");
    expect(css).not.toContain(":root");
    expect(css).not.toMatch(/\bbody\b/);
    expect(css).not.toMatch(/\bhtml\b/);
    expect(css).not.toContain("@import");
    expect(html).toContain("safe");
  });

  it("drops a block whose only rules are global or only have unsafe declarations", () => {
    const onlyGlobal = renderMarkdown("<style>body{display:none} html{color:red} :root{color:red}</style>x");
    expect(onlyGlobal).not.toContain("<style");
    expect(onlyGlobal).not.toContain("display: none");
    const unsafeOnly = renderMarkdown(
      "<style>.bad { position: fixed; z-index: 99; }</style><div class=\"bad\">x</div>",
    );
    expect(unsafeOnly).not.toContain("<style");
    expect(unsafeOnly).not.toContain("position");
  });

  it("leaves an unclosed style tag to sanitize, so it never becomes live CSS", () => {
    const html = renderMarkdown("<style>.evil { color: red }", );
    expect(html).not.toContain("<style");
    expect(html).not.toContain("color: red");
  });
});
