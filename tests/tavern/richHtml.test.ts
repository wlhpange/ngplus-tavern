import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MarkdownBody from "@/components/MarkdownBody";
import { sanitizeInlineStyle } from "@/lib/tavern/inlineStyle";

function renderMarkdown(text: string): string {
  return renderToStaticMarkup(createElement(MarkdownBody, { text }));
}

const FENCE = String.fromCharCode(96).repeat(3);

const STATUS_STYLE =
  "background-color: #4a5463; border-radius: 10px; margin: 10px; padding: 15px; box-shadow: 0 4px 8px rgba(0,0,0,0.2); font-family: 'Segoe UI', 'Microsoft YaHei', sans-serif; color: #ffffff;";

const SUMMARY_STYLE =
  "font-size: 1.2em; font-weight: bold; cursor: pointer; color: #a9e0a2; text-shadow: 0 0 5px #a9e0a2";

const STATUS_BAR = [
  '<div id="stci_user_container" style="' + STATUS_STYLE + '">',
  "  <details open>",
  '    <summary style="' + SUMMARY_STYLE + '">👑 你\'s Status 👑</summary>',
  '    <ul style="list-style-type: \'🌟\';">',
  '      <li style="margin-bottom: 8px;"><strong style="color: #f7c579;">名字:</strong> <span style="background-color: #596575; padding: 2px 6px; border-radius: 5px;">你</span></li>',
  "    </ul>",
  "  </details>",
  "</div>",
].join("\n");

describe("sanitizeInlineStyle", () => {
  it("keeps the target SillyTavern status bar styles and normalizes them", () => {
    expect(sanitizeInlineStyle(STATUS_STYLE)).toBe(STATUS_STYLE.slice(0, -1));
    expect(sanitizeInlineStyle(SUMMARY_STYLE)).toBe(SUMMARY_STYLE);
    expect(sanitizeInlineStyle("background-color: #4a5463; border-radius: 10px;")).toBe(
      "background-color: #4a5463; border-radius: 10px",
    );
    expect(sanitizeInlineStyle("box-shadow: 0 4px 8px rgba(0,0,0,0.2)")).toBe(
      "box-shadow: 0 4px 8px rgba(0,0,0,0.2)",
    );
    expect(sanitizeInlineStyle("text-shadow: 0 0 6px rgba(0, 0, 0, 0.45)")).toBe(
      "text-shadow: 0 0 6px rgba(0, 0, 0, 0.45)",
    );
    expect(sanitizeInlineStyle("font-family: 'Segoe UI', 'Microsoft YaHei', sans-serif")).toBe(
      "font-family: 'Segoe UI', 'Microsoft YaHei', sans-serif",
    );
    expect(sanitizeInlineStyle("list-style-type: '🌟'")).toBe("list-style-type: '🌟'");
  });

  it("lowercases property names, drops empty declarations and lets the last duplicate win", () => {
    expect(sanitizeInlineStyle("  COLOR :  #AbC ; ; DISPLAY : FLEX ; color: #fff  ")).toBe(
      "color: #fff; display: flex",
    );
    expect(sanitizeInlineStyle("color: ; background: ; padding:")).toBe("");
    expect(sanitizeInlineStyle("")).toBe("");
    expect(sanitizeInlineStyle("   ")).toBe("");
    expect(sanitizeInlineStyle("not-a-declaration")).toBe("");
  });

  it("keeps the full safe display/typography/box property whitelist", () => {
    const declarations = [
      "color: #fff",
      "background: linear-gradient(90deg, #111 0%, #222 100%)",
      "background-color: #4a5463",
      "border: 1px solid #fff",
      "border-top: 1px solid #fff",
      "border-right: 1px solid #fff",
      "border-bottom: 1px solid #fff",
      "border-left: 1px solid #fff",
      "border-color: #fff",
      "border-style: solid",
      "border-width: 1px",
      "border-radius: 10px",
      "border-top-left-radius: 4px",
      "border-top-right-radius: 4px",
      "border-bottom-right-radius: 4px",
      "border-bottom-left-radius: 4px",
      "border-collapse: collapse",
      "border-spacing: 2px 4px",
      "margin: 10px",
      "margin-top: 1px",
      "margin-right: 2px",
      "margin-bottom: 3px",
      "margin-left: 4px",
      "padding: 15px",
      "padding-top: 1px",
      "padding-right: 2px",
      "padding-bottom: 3px",
      "padding-left: 4px",
      "font: italic bold 12px/1.5 'Segoe UI', sans-serif",
      "font-size: 14px",
      "font-weight: 700",
      "font-style: italic",
      "font-family: 'Segoe UI', 'Microsoft YaHei', sans-serif",
      "line-height: 1.5",
      "letter-spacing: 0.5px",
      "text-align: center",
      "text-decoration: underline",
      "text-shadow: 0 1px 2px rgba(0, 0, 0, 0.4)",
      "text-transform: uppercase",
      "white-space: pre-wrap",
      "word-break: break-word",
      "overflow-wrap: anywhere",
      "list-style: square inside",
      "list-style-type: disc",
      "list-style-position: outside",
      "display: inline-flex",
      "gap: 8px",
      "row-gap: 4px",
      "column-gap: 6px",
      "flex: 1 1 auto",
      "flex-direction: column",
      "flex-wrap: wrap",
      "align-items: center",
      "justify-content: space-between",
      "width: calc(100% - 20px)",
      "min-width: 0",
      "max-width: 320px",
      "height: auto",
      "min-height: 24px",
      "max-height: 200px",
      "opacity: 0.9",
      "vertical-align: middle",
      "overflow: hidden",
      "overflow-x: auto",
      "overflow-y: hidden",
      "box-shadow: 0 4px 8px rgba(0, 0, 0, 0.2)",
      "box-sizing: border-box",
      "cursor: grab",
    ];
    const style = declarations.join("; ");
    expect(sanitizeInlineStyle(style)).toBe(style);
  });

  it("drops layout escape, linking and motion properties entirely", () => {
    const unsafeDeclarations = [
      "position: fixed",
      "position: absolute",
      "position: sticky",
      "inset: 0",
      "top: 0",
      "right: 0",
      "bottom: 0",
      "left: 0",
      "z-index: 9999",
      "transform: translate(999px)",
      "translate: 100px 0",
      "animation: spin 1s infinite",
      "transition: all 1s",
      "filter: blur(2px)",
      "backdrop-filter: blur(2px)",
      "background-image: url(https://evil.example/bg.png)",
      "mask-image: url(https://evil.example/mask.svg)",
      "-webkit-mask-image: url(https://evil.example/mask.svg)",
      "clip-path: polygon(0 0, 100% 0, 100% 100%, 0 100%)",
      "content: 'x'",
      "behavior: url(evil.htc)",
      "pointer-events: none",
      "-moz-binding: url(evil.xml)",
    ];
    for (const declaration of unsafeDeclarations) {
      expect(sanitizeInlineStyle(declaration), declaration).toBe("");
    }
    expect(
      sanitizeInlineStyle(
        "color: red; position: fixed; background-image: url(//evil.example/bg.png); display: block; z-index: 2",
      ),
    ).toBe("color: red; display: block");
  });

  it("drops declarations with dangerous values or tokens", () => {
    const unsafeValues = [
      "background: url(https://evil.example/x.png)",
      "background: url( //evil.example/x.png )",
      "background: URL(https://evil.example/x.png)",
      "background: u r l(//evil.example/x.png)",
      "width: expression(alert(1))",
      "width: EXPRESSION(alert(1))",
      "background: javascript:alert(1)",
      "background: JaVaScRiPt:alert(1)",
      "background: vbscript:msgbox(1)",
      "background: data:text/html,<script>alert(1)</script>",
      "background: data:image/svg+xml;base64,PHN2Zz4=",
      "color: red @import",
      "@import url(https://evil.example/x.css)",
      "width: calc(1px + var(--evil))",
      "padding: env(safe-area-inset-top)",
      "color: red !important",
      "color: red ! important",
      "font-family: 'Segoe UI'\\, sans-serif",
      "color: red /* comment */",
      "color: red */",
      "font-family: '<script>alert(1)</script>'",
      "font-family: red > blue",
      "background: image-set('https://evil.example/x.png' 1x)",
      "width: attr(data-width)",
      "background: paint(evil)",
      "background: -webkit-image-set('x' 1x)",
      "width: calc(1px + calc(var(--x)))",
      "color: rgb(0, 0, 0",
      "color: red)",
      "font-family: 'unterminated",
      "color: red\nbackground: blue",
      "color: red\tblue",
      "color: red\rblue",
      "color: red\u0000blue",
      "color: " + "a".repeat(301),
    ];
    for (const declaration of unsafeValues) {
      expect(sanitizeInlineStyle(declaration), declaration).toBe("");
    }
    // 恰好 300 字符仍允许；301 才丢弃
    expect(sanitizeInlineStyle("color: " + "a".repeat(300))).toBe("color: " + "a".repeat(300));
  });

  it("keeps only safe display keywords", () => {
    const safeDisplays = [
      "block",
      "inline",
      "inline-block",
      "flex",
      "inline-flex",
      "grid",
      "inline-grid",
      "none",
      "list-item",
      "table",
      "table-cell",
      "table-row",
      "flow-root",
    ];
    for (const keyword of safeDisplays) {
      expect(sanitizeInlineStyle("display: " + keyword)).toBe("display: " + keyword);
    }
    expect(sanitizeInlineStyle("display: FLEX")).toBe("display: flex");
    for (const unsafeDisplay of [
      "display: fixed",
      "display: contents",
      "display: run-in",
      "display: -webkit-box",
      "display: inline flex",
      "display: flex !important",
      "display: url(//evil.example/x.css)",
      "display: expression(alert(1))",
    ]) {
      expect(sanitizeInlineStyle(unsafeDisplay), unsafeDisplay).toBe("");
    }
  });

  it("validates white-space and cursor keyword whitelists", () => {
    for (const keyword of ["normal", "nowrap", "pre", "pre-wrap", "pre-line", "break-spaces"]) {
      expect(sanitizeInlineStyle("white-space: " + keyword)).toBe("white-space: " + keyword);
    }
    for (const keyword of ["auto", "default", "pointer", "text", "grab", "grabbing", "not-allowed", "wait"]) {
      expect(sanitizeInlineStyle("cursor: " + keyword)).toBe("cursor: " + keyword);
    }
    expect(sanitizeInlineStyle("white-space: wrap")).toBe("");
    expect(sanitizeInlineStyle("white-space: nowrap !important")).toBe("");
    expect(sanitizeInlineStyle("cursor: url(//evil.example/cursor.cur), auto")).toBe("");
    expect(sanitizeInlineStyle("cursor: hand")).toBe("");
    expect(sanitizeInlineStyle("cursor: pointer; cursor: grab")).toBe("cursor: grab");
  });

  it("allows list-style-type keywords and short quoted strings/emoji only", () => {
    for (const keyword of [
      "none",
      "disc",
      "circle",
      "square",
      "decimal",
      "decimal-leading-zero",
      "lower-roman",
      "upper-roman",
      "lower-alpha",
      "upper-alpha",
      "lower-greek",
      "disclosure-open",
      "disclosure-closed",
    ]) {
      expect(sanitizeInlineStyle("list-style-type: " + keyword)).toBe("list-style-type: " + keyword);
    }
    for (const quoted of ["'🌟'", '"📦"', "'→'", "'❤'"]) {
      expect(sanitizeInlineStyle("list-style-type: " + quoted)).toBe("list-style-type: " + quoted);
    }
    expect(sanitizeInlineStyle("list-style-type: 🌟")).toBe("list-style-type: 🌟");
    expect(sanitizeInlineStyle("list-style: square inside")).toBe("list-style: square inside");

    for (const unsafeListStyle of [
      "list-style-type: evil",
      "list-style-type: '" + "a".repeat(17) + "'",
      "list-style-type: '<img>'",
      "list-style-type: 'unterminated",
      "list-style-type: 'a' 'b'",
      "list-style-type: url(//evil.example/list.png)",
      "list-style-type: expression(alert(1))",
      "list-style: url(//evil.example/list.png) inside",
    ]) {
      expect(sanitizeInlineStyle(unsafeListStyle), unsafeListStyle).toBe("");
    }
  });
});

describe("MarkdownBody raw HTML status bar rendering", () => {
  it("renders markdown plus a multiline stci status bar with details and safe inline styles", () => {
    const text = "普通段落，含 **加粗强调** 与 *斜体*。\n\n" + STATUS_BAR;
    const html = renderMarkdown(text);

    expect(html).toContain('<p class="leading-relaxed">');
    expect(html).toContain("<strong>加粗强调</strong>");
    expect(html).toContain("<em>斜体</em>");
    expect(html).toContain('<div id="stci_user_container"');
    expect(html).toContain("<details open");
    expect(html).toContain("<summary");
    expect(html).toContain("👑 你&#x27;s Status 👑");
    expect(html).toContain("<ul");
    expect(html).toContain("<li");
    expect(html).toContain('style="color:#f7c579"');
    expect(html).toContain(">名字:</strong>");
    expect(html).toContain(">你</span>");
    expect(html).toContain("background-color:#4a5463");
    expect(html).toContain("border-radius:10px");
    expect(html).toContain("box-shadow:0 4px 8px rgba(0,0,0,0.2)");
    expect(html).toContain("font-family:&#x27;Segoe UI&#x27;");
    expect(html).toContain("background-color:#596575");
    expect(html).toContain("list-style-type:&#x27;🌟&#x27;");
    expect(html).toContain("color:#a9e0a2");
    expect(html).toContain("text-shadow:0 0 5px #a9e0a2");
    expect(html).not.toContain("&lt;div");
    expect(html).not.toContain("<pre");
    expect(html).not.toContain("<code");
  });

  it("recovers a 4-space-indented stci status bar instead of exposing an escaped code block", () => {
    const indentedBar = STATUS_BAR.split("\n")
      .map((line) => "    " + line)
      .join("\n");
    const html = renderMarkdown("状态栏：\n\n" + indentedBar);

    expect(html).toContain('<div id="stci_user_container"');
    expect(html).toContain("<details open");
    expect(html).toContain("<summary");
    expect(html).toContain("👑 你&#x27;s Status 👑");
    expect(html).toContain('style="color:#f7c579"');
    expect(html).toContain(">名字:</strong>");
    expect(html).toContain("background-color:#4a5463");
    expect(html).toContain("border-radius:10px");
    expect(html).toContain("list-style-type:&#x27;🌟&#x27;");
    expect(html).not.toContain("&lt;");
    expect(html).not.toContain("<pre");
    expect(html).not.toContain("<code");
  });

  it("keeps normal indented code blocks when they are not stci status bars", () => {
    const text = "    const answer = 42;\n    console.log(answer);";
    const html = renderMarkdown(text);
    expect(html).toContain("<pre");
    expect(html).toContain("<code");
    expect(html).toContain("const answer = 42;");
  });

  it("keeps explicit fenced code blocks (even without a language) as code", () => {
    const html = renderMarkdown(FENCE + "\n" + STATUS_BAR + "\n" + FENCE);
    expect(html).toContain("<pre");
    expect(html).toContain("<code");
    expect(html).toContain("&lt;div id=&quot;stci_user_container&quot;");
    expect(html).not.toContain('<div id="stci_user_container"');
  });

  it("allows safe status-bar structural attributes (ol/li/font/td/th)", () => {
    const text = [
      '<ol start="3" type="A" reversed><li value="7">列表项</li></ol>',
      '<table><thead><tr><th colspan="2" rowspan="1" align="center" valign="top">表头</th></tr></thead><tbody><tr><td colspan="2" rowspan="3" align="right" valign="bottom">单元格</td></tr></tbody></table>',
      '<font color="#ff0000" face="Arial" size="4">字体</font>',
    ].join("\n\n");
    const html = renderMarkdown(text);

    expect(html).toContain('start="3"');
    expect(html).toContain('type="A"');
    expect(html).toContain("reversed");
    expect(html).toContain('value="7"');
    expect(html).toMatch(/colspan="2"/i);
    expect(html).toMatch(/rowspan="3"/i);
    expect(html).toContain('valign="top"');
    expect(html).toContain('valign="bottom"');
    expect(html).toMatch(/text-align:\s*center|align="center"/);
    expect(html).toMatch(/vertical-align:\s*top|valign="top"/);
    expect(html).toContain('color="#ff0000"');
    expect(html).toContain('face="Arial"');
    expect(html).toContain('size="4"');
    expect(html).toContain("列表项");
    expect(html).toContain("单元格");
    expect(html).toContain("字体");
  });
});

describe("MarkdownBody security", () => {
  it("strips dangerous tags, event handlers and unsafe styles while keeping safe markup", () => {
    const text = [
      '<script>alert("script")</script>',
      '<img src="x" onerror="alert(1)">',
      '<a href="javascript:alert(1)">bad link</a>',
      '<iframe src="https://evil.example/frame"></iframe>',
      '<div style="position:fixed;inset:0;background-image:url(//evil.example/bg.png)">bad style</div>',
      "<style>body{display:none}</style>",
      '<svg onload="alert(1)"><text>svg text</text></svg>',
      "<details open><summary>安全状态</summary><ul><li><strong>安全内容</strong></li></ul></details>",
    ].join("\n\n");
    const html = renderMarkdown(text);

    expect(html).not.toContain("<script");
    expect(html).not.toContain("<style");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("<image");
    expect(html).not.toContain("<object");
    expect(html).not.toContain("<embed");
    expect(html).not.toMatch(/onerror/i);
    expect(html).not.toMatch(/onload/i);
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("position:fixed");
    expect(html).not.toContain("background-image");
    expect(html).not.toContain("url(");
    expect(html).not.toContain("display:none");
    expect(html).not.toContain("alert(");
    expect(html).not.toContain("svg text");

    expect(html).toContain("<details open");
    expect(html).toContain("<summary>安全状态</summary>");
    expect(html).toContain("<ul");
    expect(html).toContain("<li");
    expect(html).toContain("<strong>安全内容</strong>");
    expect(html).toContain("bad link");
    expect(html).toContain("bad style");
  });

  it("filters styles inside status-bar elements per declaration", () => {
    const text =
      '<div id="stci_safe" style="color: #fff; position: fixed; background-image: url(https://evil.example/bg.png); display: flex; cursor: url(//evil.example/cursor.cur), auto; border-radius: 8px;">保持</div>';
    const html = renderMarkdown(text);

    expect(html).toContain('id="stci_safe"');
    expect(html).toContain("color:#fff");
    expect(html).toContain("display:flex");
    expect(html).toContain("border-radius:8px");
    expect(html).toContain("保持");
    expect(html).not.toContain("position");
    expect(html).not.toContain("background-image");
    expect(html).not.toContain("cursor");
    expect(html).not.toContain("url(");
  });

  it("restricts attributes, ids, protocols, forms and className while preserving safe props", () => {
    const text = [
      '<div id="not_stci" class="fixed inset-0 z-50" onclick="alert(1)" title="ok" lang="zh" dir="rtl" style="color: red">content</div>',
      '<form action="https://evil.example"><input name="x" value="y"><button>按钮</button></form>',
      '<p style="position: absolute; color: blue">p</p>',
      '<a href="https://example.com" title="t" target="_self" rel="opener" style="color: blue">link</a>',
      '<img src="data:image/svg+xml,<svg onload=alert(1)>" alt="bad">',
      '<img src="https://example.com/a.png" alt="ok" width="24" height="24" style="border-radius: 4px" onerror="alert(1)">',
      '<div srcdoc="<script>alert(1)</script>" onmouseover="alert(1)">x</div>',
    ].join("\n\n");
    const html = renderMarkdown(text);

    expect(html).not.toContain('id="not_stci"');
    expect(html).not.toContain("fixed inset-0");
    // class 不再是任意放行：raw HTML 的 class token 会被改写成 tw-<scope>-<name>，
    // sanitize schema 只放行这个前缀（宿主 Tailwind 的 fixed/inset-0/z-50 不会命中）。
    const scope = /data-tavern-scope="([^"]+)"/.exec(html)?.[1] ?? "";
    expect(scope).toMatch(/^tw[0-9a-f]{8}$/);
    expect(html).toContain(
      `class="tw-${scope}-fixed tw-${scope}-inset-0 tw-${scope}-z-50"`,
    );
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("onmouseover");
    expect(html).not.toContain("srcdoc");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("data:image");
    expect(html).not.toContain("alert(1)");
    expect(html).not.toContain("position:absolute");
    expect(html).not.toContain('target="_self"');
    expect(html).not.toContain('rel="opener"');

    expect(html).toContain("content");
    expect(html).toContain('title="ok"');
    expect(html).toContain('lang="zh"');
    expect(html).toContain('dir="rtl"');
    expect(html).toContain("color:red");
    expect(html).toContain("color:blue");
    expect(html).toContain(">p</p>");
    expect(html).toContain(">link</a>");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('src="https://example.com/a.png"');
    expect(html).toContain('alt="ok"');
    expect(html).toContain('width="24"');
    expect(html).toContain('height="24"');
    expect(html).toContain("border-radius:4px");
    expect(html).toContain(">x</div>");
  });
});

describe("MarkdownBody regression", () => {
  it("keeps ordinary Markdown bold, links, tables and code blocks working", () => {
    const text = [
      "**粗体**",
      "",
      "[链接](https://example.com)",
      "",
      "~~删除线~~",
      "",
      "| 列A | 列B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      FENCE + "js",
      "const answer = 42;",
      FENCE,
    ].join("\n");
    const html = renderMarkdown(text);

    expect(html).toContain("<strong>粗体</strong>");
    expect(html).toContain('<a href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("<del>删除线</del>");
    expect(html).toContain("<table");
    expect(html).toContain("<thead>");
    expect(html).toContain("<tbody>");
    expect(html).toContain("<th");
    expect(html).toContain("列A");
    expect(html).toContain("<td");
    expect(html).toContain(">1</td>");
    expect(html).toContain("<pre");
    expect(html).toContain("<code");
    expect(html).toContain("const answer = 42;");
    expect(html).not.toContain("&lt;strong&gt;");
  });

  it("renders **粗体** as a real strong element", () => {
    expect(renderMarkdown("**粗体**")).toContain("<strong>粗体</strong>");
  });
});
