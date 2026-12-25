"use client";

/**
 * Markdown 渲染主体（重依赖：react-markdown / remark-gfm / rehype-raw / rehype-sanitize）。
 *
 * 单独成文件是为了让 ChatText 用 lazy 动态加载它：首屏与只有纯文本的页面
 * 不必为 Markdown 解析器付出首包体积；聊天消息出现时再按需加载。
 *
 * 安全：原始 HTML 先由 rehype-raw 解析成 hast，再由 rehype-sanitize 按白名单
 * 过滤（允许酒馆状态栏需要的安全标签/属性/协议，禁止 script/style/iframe/form/
 * input/svg 等危险标签、所有 on* 事件、className 与任意协议），随后自定义
 * rehype 插件把每个元素的 inline style 经过 sanitizeInlineStyle 白名单过滤。
 * 因此可以保留状态栏的内联配色/圆角/阴影与 details 折叠交互，但不会执行脚本、
 * 加载外部 CSS 资源或覆盖整个应用界面，也不使用原生 innerHTML 注入。
 * 另外，模型常见的 4 空格缩进 stci_ 状态栏会被 Markdown 先解析成缩进代码块，
 * 这里用轻量 remark 插件把它恢复为 HTML（仍走同一套 sanitize 管道）。
 * 图片走 Markdown 语法或安全 img 标签，链接强制新窗口 + noopener。
 */

import * as React from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import type { Options as SanitizeOptions } from "rehype-sanitize";
import { sanitizeInlineStyle } from "@/lib/tavern/inlineStyle";
import {
  extractStyleBlocks,
  hashScopeKey,
  makeScopedCss,
  rewriteClassValue,
  SCOPED_CLASS_NAME_PATTERN,
} from "@/lib/tavern/scopedCss";
import TavernCardFrame from "@/components/TavernCardFrame";
import {
  DEFAULT_FRAME_HEIGHT,
  splitTavernFrameBlocks,
  type FrameAction,
} from "@/lib/tavern/iframeSandbox";

/** 只允许状态栏命名空间下的 id，防止 DOM clobbering（如 id="body" / id="forms"） */
const STCI_ID_PATTERN = /^stci_[a-zA-Z0-9_-]+$/;
const STCI_ID_ATTR: [string, RegExp] = ["id", STCI_ID_PATTERN];
/** 只放行带 scope 前缀的 class（由 rehypeScopeClassNames 改写生成），宿主 Tailwind 类不命中 */
const SCOPED_CLASS_ATTR: [string, RegExp] = ["className", SCOPED_CLASS_NAME_PATTERN];

/** 默认白名单是 GitHub 风格；状态栏还需要这些纯展示标签（不包含任何可执行/嵌入标签） */
const EXTRA_TAG_NAMES = [
  "article",
  "header",
  "footer",
  "aside",
  "figure",
  "figcaption",
  "u",
  "mark",
  "small",
  "abbr",
  "time",
  "font",
  "center",
];

/**
 * 从默认白名单中额外剔除的标签：
 * - input：默认 schema 为 GFM 任务列表放行，但它可承载任意表单值/焦点，按安全要求禁用；
 * - picture/source：source 的 srcSet 不走 src 协议校验，避免绕过协议白名单。
 */
const BLOCKED_DEFAULT_TAG_NAMES = new Set(["input", "picture", "source"]);

const ALLOWED_TAG_NAMES = Array.from(
  new Set([
    ...(defaultSchema.tagNames ?? []).filter((tag) => !BLOCKED_DEFAULT_TAG_NAMES.has(tag)),
    ...EXTRA_TAG_NAMES,
  ]),
);

/** 危险容器标签连同其文本内容一起丢弃，不把 style/script 内容当文本吐出来 */
const EXTRA_STRIP_TAG_NAMES = [
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "template",
  "noscript",
  "noembed",
  "noframes",
  "xmp",
  "textarea",
  "select",
  "title",
];

/** 在 GitHub 默认白名单基础上，放开酒馆状态栏所需的安全属性与协议 */
const SCHEMA: SanitizeOptions = {
  ...defaultSchema,
  tagNames: ALLOWED_TAG_NAMES,
  strip: Array.from(new Set([...(defaultSchema.strip ?? []), ...EXTRA_STRIP_TAG_NAMES])),
  // id 已由上面的 stci_ 正则严格约束，不再加 user-content- 前缀，保证状态栏 id 选择器可用。
  clobber: (defaultSchema.clobber ?? []).filter((name) => name !== "id"),
  required: {},
  attributes: {
    // 全局只放行展示/无障碍基础属性、经过白名单过滤的 style，以及 scoped 前缀的 className；
    // 不包含 on* / srcdoc，也不放行未加 scope 前缀的任意 class。
    "*": ["style", "title", "lang", "dir", STCI_ID_ATTR, SCOPED_CLASS_ATTR],
    a: [
      "href",
      "title",
      "target",
      "rel",
      "ariaDescribedBy",
      "ariaLabel",
      "ariaLabelledBy",
      "dataFootnoteBackref",
      "dataFootnoteRef",
    ],
    img: ["src", "alt", "title", "width", "height"],
    details: ["open"],
    ol: ["start", "type", "reversed", "ariaDescribedBy", "ariaLabel", "ariaLabelledBy"],
    li: ["value"],
    font: ["color", "face", "size"],
    th: [
      ["colSpan", /^\d{1,3}$/],
      ["rowSpan", /^\d{1,3}$/],
      ["align", "left", "center", "right", "justify"],
      ["vAlign", "top", "middle", "bottom", "baseline"],
    ],
    td: [
      ["colSpan", /^\d{1,3}$/],
      ["rowSpan", /^\d{1,3}$/],
      ["align", "left", "center", "right", "justify"],
      ["vAlign", "top", "middle", "bottom", "baseline"],
    ],
    blockquote: ["cite"],
    q: ["cite"],
    del: ["cite"],
    ins: ["cite"],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: ["http", "https", "mailto"],
    src: ["http", "https"],
  },
};

type MutableHastNode = {
  properties?: Record<string, unknown>;
  children?: MutableHastNode[];
};

/** 递归遍历 hast：style 必须是字符串且经 sanitizeInlineStyle 过滤，空则整个属性删除 */
function sanitizeTreeStyles(node: unknown): void {
  if (!node || typeof node !== "object") return;
  const current = node as MutableHastNode;
  const properties = current.properties;
  if (properties && Object.prototype.hasOwnProperty.call(properties, "style")) {
    if (typeof properties.style === "string") {
      const safeStyle = sanitizeInlineStyle(properties.style);
      if (safeStyle) properties.style = safeStyle;
      else delete properties.style;
    } else {
      delete properties.style;
    }
  }
  if (Array.isArray(current.children)) {
    for (const child of current.children) sanitizeTreeStyles(child);
  }
}

function rehypeSafeInlineStyles() {
  return (tree: unknown): void => {
    sanitizeTreeStyles(tree);
  };
}

/**
 * rehype-raw 之后、rehype-sanitize 之前：把 hast 元素的 className 用
 * rewriteClassValue 改写成 tw-<scopeId>-<name>（只保留合法 class token）。
 * sanitize schema 仍只放行这个前缀模式的 className，其它 class 会被剥掉。
 */
function rewriteTreeClassNames(node: unknown, scopeId: string): void {
  if (!node || typeof node !== "object") return;
  const current = node as MutableHastNode;
  const properties = current.properties;
  if (properties && Object.prototype.hasOwnProperty.call(properties, "className")) {
    const raw = properties.className;
    let joined = "";
    if (Array.isArray(raw)) {
      joined = raw.filter((part): part is string => typeof part === "string").join(" ");
    } else if (typeof raw === "string") {
      joined = raw;
    }
    const rewritten = rewriteClassValue(joined, scopeId);
    if (rewritten) properties.className = rewritten.split(" ");
    else delete properties.className;
  }
  if (Array.isArray(current.children)) {
    for (const child of current.children) rewriteTreeClassNames(child, scopeId);
  }
}

function rehypeScopeClassNames(scopeId: string) {
  return (tree: unknown): void => {
    rewriteTreeClassNames(tree, scopeId);
  };
}

type MutableMdastNode = {
  type?: string;
  value?: unknown;
  lang?: unknown;
  children?: MutableMdastNode[];
  position?: {
    start?: { offset?: unknown };
    end?: { offset?: unknown };
  };
};

/** 仅识别以 stci_ 命名空间 id 开头的 HTML 块，避免普通缩进代码被误当成 HTML */
const STCI_HTML_START = /^\s*<[a-zA-Z][^>]*\s+id\s*=\s*["']?stci_[a-zA-Z0-9_-]+/;

/**
 * 把 4 空格缩进的 stci 状态栏（被解析成无语言 code 块）恢复为原始 HTML 节点。
 * 通过 position 对应的原始 Markdown 片段区分缩进代码块（原始片段以空白+< 开头）
 * 与显式 fenced 代码块（以 ``` 或 ~~~ 开头），后者保持代码块语义。
 */
function recoverStciHtml(node: unknown, source: string): void {
  if (!node || typeof node !== "object") return;
  const current = node as MutableMdastNode;
  if (!Array.isArray(current.children)) return;

  for (let index = 0; index < current.children.length; index += 1) {
    const child = current.children[index];
    if (!child || typeof child !== "object") continue;
    const hasLang = typeof child.lang === "string" && child.lang.length > 0;
    const start = child.position?.start?.offset;
    const end = child.position?.end?.offset;
    const rawSlice =
      typeof start === "number" && typeof end === "number" ? source.slice(start, end) : "";
    const isIndentedHtml = /^[ \t]*</.test(rawSlice);
    if (
      child.type === "code" &&
      !hasLang &&
      isIndentedHtml &&
      typeof child.value === "string" &&
      STCI_HTML_START.test(child.value)
    ) {
      current.children[index] = { type: "html", value: child.value };
      continue;
    }
    recoverStciHtml(child, source);
  }
}

function remarkRecoverStciHtml(source: string) {
  return (tree: unknown): void => {
    recoverStciHtml(tree, source);
  };
}

function mergeClassName(defaultClass: string, className?: string): string {
  return className ? defaultClass + " " + className : defaultClass;
}

/** react-markdown 会传入 hast node，DOM 组件不透传它，只把其余安全属性展开到 DOM */
function withoutNode<P extends { node?: unknown }>(props: P): Omit<P, "node"> {
  const { node, ...rest } = props;
  void node;
  return rest;
}

function normalizeVerticalAlign(value: unknown): "top" | "middle" | "bottom" | "baseline" | undefined {
  return value === "top" || value === "middle" || value === "bottom" || value === "baseline"
    ? value
    : undefined;
}

/** rehype 用 hast 的 vAlign 属性名，React DOM 只接受小写 valign；顺手做一次关键字收窄 */
function splitTableCellProps<P extends { node?: unknown; children?: React.ReactNode }>(props: P) {
  const { children, vAlign, ...rest } = withoutNode(props) as Omit<P, "node"> & {
    vAlign?: unknown;
  };
  const verticalAlign = normalizeVerticalAlign(vAlign);
  const verticalAlignProps: { valign?: "top" | "middle" | "bottom" | "baseline" } = verticalAlign
    ? { valign: verticalAlign }
    : {};
  return { children, rest, verticalAlignProps };
}

const IMG_CLASS = "my-1 max-w-full rounded-btn border border-border";

const MARKDOWN_COMPONENTS: Components = {
  a: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <a
        {...rest}
        target="_blank"
        rel="noopener noreferrer"
        className={mergeClassName("text-accent underline", rest.className)}
      >
        {children}
      </a>
    );
  },
  img: (props) => {
    const { children, className, alt, ...rest } = withoutNode(props);
    void children;
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img {...rest} alt={alt ?? ""} className={mergeClassName(IMG_CLASS, className)} />
    );
  },
  p: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <p {...rest} className={mergeClassName("leading-relaxed", rest.className)}>
        {children}
      </p>
    );
  },
  ul: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <ul {...rest} className={mergeClassName("list-disc pl-5 leading-relaxed", rest.className)}>
        {children}
      </ul>
    );
  },
  ol: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <ol {...rest} className={mergeClassName("list-decimal pl-5 leading-relaxed", rest.className)}>
        {children}
      </ol>
    );
  },
  li: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <li {...rest} className={mergeClassName("my-0.5", rest.className)}>
        {children}
      </li>
    );
  },
  blockquote: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <blockquote
        {...rest}
        className={mergeClassName("border-l-2 border-border pl-3 text-muted", rest.className)}
      >
        {children}
      </blockquote>
    );
  },
  h1: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <p {...rest} className={mergeClassName("font-display text-fs-h3", rest.className)}>
        {children}
      </p>
    );
  },
  h2: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <p {...rest} className={mergeClassName("font-display text-fs-h3", rest.className)}>
        {children}
      </p>
    );
  },
  h3: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <p {...rest} className={mergeClassName("font-semibold", rest.className)}>
        {children}
      </p>
    );
  },
  h4: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <p {...rest} className={mergeClassName("font-semibold", rest.className)}>
        {children}
      </p>
    );
  },
  h5: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <p {...rest} className={mergeClassName("font-semibold", rest.className)}>
        {children}
      </p>
    );
  },
  h6: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <p {...rest} className={mergeClassName("font-semibold", rest.className)}>
        {children}
      </p>
    );
  },
  code: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <code
        {...rest}
        className={mergeClassName(
          "rounded-chip bg-surface-3 px-1 py-0.5 font-numeric text-fs-micro",
          rest.className,
        )}
      >
        {children}
      </code>
    );
  },
  pre: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <pre
        {...rest}
        className={mergeClassName(
          "my-1 overflow-x-auto rounded-tile bg-surface-3 p-2 text-fs-micro leading-relaxed",
          rest.className,
        )}
      >
        {children}
      </pre>
    );
  },
  hr: (props) => {
    const { children, ...rest } = withoutNode(props);
    void children;
    return <hr {...rest} className={mergeClassName("border-border my-2", rest.className)} />;
  },
  table: (props) => {
    const { children, ...rest } = withoutNode(props);
    return (
      <div className="my-1 overflow-x-auto">
        <table {...rest} className={mergeClassName("border-collapse text-fs-micro", rest.className)}>
          {children}
        </table>
      </div>
    );
  },
  th: (props) => {
    const { children, rest, verticalAlignProps } = splitTableCellProps(props);
    return (
      <th
        {...rest}
        {...verticalAlignProps}
        className={mergeClassName("border border-border px-2 py-0.5 text-left", rest.className)}
      >
        {children}
      </th>
    );
  },
  td: (props) => {
    const { children, rest, verticalAlignProps } = splitTableCellProps(props);
    return (
      <td {...rest} {...verticalAlignProps} className={mergeClassName("border border-border px-2 py-0.5", rest.className)}>
        {children}
      </td>
    );
  },
};

function MarkdownBody({
  text,
  scopeId,
  onFrameAction,
}: {
  text: string;
  scopeId?: string;
  onFrameAction?: (action: FrameAction) => void;
}) {
  const { strippedText, blocks } = React.useMemo(() => extractStyleBlocks(text), [text]);
  // P2-3：style 提取之后、Markdown 解析之前，把围栏里的 tavern-frame 拆出来。
  // 围栏内的 <style> 已在 extractStyleBlocks 中被围栏掩码跳过，不会被 scoped CSS 抽走。
  const { segments } = React.useMemo(() => splitTavernFrameBlocks(strippedText), [strippedText]);
  // 同输入 SSR/客户端稳定：传入 scopeId 用其哈希，否则按去掉 style 后的正文 + CSS 哈希。
  const scope = React.useMemo(() => {
    const seed = typeof scopeId === "string" && scopeId.length > 0
      ? scopeId
      : strippedText + "\u0000" + blocks.join("\u0000");
    return hashScopeKey(seed);
  }, [scopeId, strippedText, blocks]);
  const scopedCss = React.useMemo(() => {
    if (blocks.length === 0) return "";
    const chunks: string[] = [];
    for (const block of blocks) {
      const result = makeScopedCss(block, scope);
      if (result.css) chunks.push(result.css);
    }
    return chunks.join("\n");
  }, [blocks, scope]);

  // 没有任何 frame 改动时走原来的单 Markdown 路径：输出与接入前逐字符一致。
  const usesSegmentLayout = !(
    segments.length === 1 &&
    segments[0].kind === "markdown" &&
    segments[0].text === strippedText
  );

  return (
    <div className="chat-md break-words" data-tavern-scope={scope}>
      {scopedCss ? <style>{scopedCss}</style> : null}
      {usesSegmentLayout ? (
        segments.map((segment, index) =>
          segment.kind === "frame" ? (
            <TavernCardFrame
              key={"tavern-frame-" + segment.index + "-" + index}
              source={segment.source}
              title={segment.title}
              initialHeight={DEFAULT_FRAME_HEIGHT}
              onAction={onFrameAction}
            />
          ) : (
            <Markdown
              key={"tavern-md-" + index}
              remarkPlugins={[remarkGfm, [remarkRecoverStciHtml, segment.text]]}
              rehypePlugins={[
                rehypeRaw,
                [rehypeScopeClassNames, scope],
                [rehypeSanitize, SCHEMA],
                rehypeSafeInlineStyles,
              ]}
              components={MARKDOWN_COMPONENTS}
            >
              {segment.text}
            </Markdown>
          ),
        )
      ) : (
        <Markdown
          remarkPlugins={[remarkGfm, [remarkRecoverStciHtml, strippedText]]}
          rehypePlugins={[
            rehypeRaw,
            [rehypeScopeClassNames, scope],
            [rehypeSanitize, SCHEMA],
            rehypeSafeInlineStyles,
          ]}
          components={MARKDOWN_COMPONENTS}
        >
          {strippedText}
        </Markdown>
      )}
    </div>
  );
}

export default React.memo(MarkdownBody);
