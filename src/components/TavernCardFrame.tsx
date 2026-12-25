"use client";

/**
 * P2-3：沙箱 iframe 前端卡。
 *
 * - SSR / 水合首帧只渲染安全占位 div；挂载后的 effect 才生成 nonce 并挂 iframe，
 *   避免 Math.random 造成 SSR/客户端 nonce 不一致。
 * - iframe 只有 sandbox="allow-scripts"（绝无 allow-same-origin / top-navigation /
 *   popups / forms / modals / downloads），referrerPolicy="no-referrer"，srcDoc 是
 *   静态可信桥接 + 用户 source，CSP 由 iframeSandbox.buildTavernFrameSrcdoc 注入。
 * - 只接受 event.source === iframe.contentWindow 的消息，再用 validateFrameAction
 *   校验 channel/version/nonce 与白名单类型；非法消息直接丢弃。
 * - 不把任何 host 对象 / API / DB / localStorage 传进 iframe，也不用 dangerouslySetInnerHTML。
 */

import * as React from "react";
import {
  buildTavernFrameSrcdoc,
  clampFrameHeight,
  DEFAULT_FRAME_HEIGHT,
  FALLBACK_FRAME_TITLE,
  FRAME_NONCE_PATTERN,
  normalizeFrameTitle,
  TAVERN_FRAME_ACTION_EVENT,
  validateFrameAction,
  type FrameAction,
} from "@/lib/tavern/iframeSandbox";

export type TavernCardFrameProps = {
  source: string;
  title?: string;
  onAction?: (action: FrameAction) => void;
  initialHeight?: number;
};

export type TavernCardFrameViewProps = {
  source: string;
  nonce: string;
  title?: string;
  height: number;
  /** 仅由默认导出的有状态组件在 window message 校验通过后调用；View 自身不监听 */
  onAction?: (action: FrameAction) => void;
  iframeRef?: React.RefObject<HTMLIFrameElement>;
  /** 仅用于展示态 data 属性；缺省 ready */
  state?: "loading" | "ready" | "error";
};

type FramePhase = "loading" | "ready" | "error";

function frameLabel(title?: string): string {
  return normalizeFrameTitle(title) || FALLBACK_FRAME_TITLE;
}

function FrameShell({
  label,
  state,
  children,
}: {
  label: string;
  state: FramePhase;
  children: React.ReactNode;
}) {
  return (
    <div
      className="my-2 overflow-hidden rounded-tile border border-border bg-surface-2"
      data-tavern-frame-root=""
      data-tavern-frame-state={state}
    >
      <div className="flex items-center gap-2 border-b border-border px-2 py-1 text-fs-micro text-muted">
        <span className="min-w-0 flex-1 truncate" title={label}>
          {label}
        </span>
        <span className="shrink-0 whitespace-nowrap" aria-hidden="true">
          沙箱隔离
        </span>
      </div>
      {children}
    </div>
  );
}

function FramePlaceholder({
  label,
  height,
  message,
}: {
  label: string;
  height: number;
  message: string;
}) {
  return (
    <div
      data-tavern-frame-placeholder=""
      role="status"
      aria-label={label}
      style={{ height }}
      className="flex items-center justify-center px-3 text-center text-fs-micro text-muted"
    >
      {message}
    </div>
  );
}

/**
 * 可 SSR 的纯展示层：给定合法 nonce 时直接输出 iframe，否则输出同样的占位壳。
 * 消息监听在默认导出的 TavernCardFrame 中（本组件不做任何副作用）。
 */
export function TavernCardFrameView(props: TavernCardFrameViewProps) {
  const { source, nonce, title, height, iframeRef } = props;
  const label = React.useMemo(() => frameLabel(title), [title]);
  const safeHeight = clampFrameHeight(height, DEFAULT_FRAME_HEIGHT);
  const validNonce = typeof nonce === "string" && FRAME_NONCE_PATTERN.test(nonce);
  const state: FramePhase = validNonce ? props.state ?? "ready" : "error";

  const srcdoc = React.useMemo(
    () => (validNonce ? buildTavernFrameSrcdoc({ source, nonce, title: label }) : ""),
    [validNonce, source, nonce, label],
  );

  if (!validNonce) {
    return (
      <FrameShell label={label} state={state}>
        <FramePlaceholder
          label={label}
          height={safeHeight}
          message="交互卡片未启用：缺少有效的安全随机数。"
        />
      </FrameShell>
    );
  }

  return (
    <FrameShell label={label} state={state}>
      <iframe
        ref={iframeRef}
        data-tavern-frame-iframe=""
        title={label}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={srcdoc}
        style={{ width: "100%", border: 0, display: "block", height: safeHeight }}
      />
    </FrameShell>
  );
}

/** 浏览器 / 客户端每次实例挂载生成新的 32 位 hex nonce（crypto.getRandomValues）。 */
function createFrameNonce(): string | null {
  try {
    const cryptoApi = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
    if (!cryptoApi || typeof cryptoApi.getRandomValues !== "function") return null;
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    let nonce = "";
    for (let index = 0; index < bytes.length; index += 1) {
      nonce += bytes[index].toString(16).padStart(2, "0");
    }
    return FRAME_NONCE_PATTERN.test(nonce) ? nonce : null;
  } catch {
    return null;
  }
}

type FrameInstance = { source: string; nonce: string };

export default function TavernCardFrame({
  source,
  title,
  onAction,
  initialHeight,
}: TavernCardFrameProps) {
  const label = frameLabel(title);
  const [frame, setFrame] = React.useState<FrameInstance | null>(null);
  const [height, setHeight] = React.useState(() =>
    clampFrameHeight(initialHeight, DEFAULT_FRAME_HEIGHT),
  );
  const [phase, setPhase] = React.useState<FramePhase>("loading");
  const [mountError, setMountError] = React.useState<string | null>(null);
  const iframeRef = React.useRef<HTMLIFrameElement>(null);
  const onActionRef = React.useRef(onAction);
  const readySeenRef = React.useRef(false);

  React.useEffect(() => {
    onActionRef.current = onAction;
  }, [onAction]);

  // 挂载 / source 改变：上一轮 frame 立即失效（activeFrame 必须匹配 source），随后生成新 nonce。
  React.useEffect(() => {
    setFrame(null);
    setPhase("loading");
    setMountError(null);
    readySeenRef.current = false;
    setHeight(clampFrameHeight(initialHeight, DEFAULT_FRAME_HEIGHT));
    const nonce = createFrameNonce();
    if (!nonce) {
      setMountError("当前环境缺少 crypto.getRandomValues，交互卡片未启用。");
      return;
    }
    setFrame({ source, nonce });
    // initialHeight 只作为该 source 的初始高度；之后卡片可经 setHeight 调整。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const activeFrame = frame && frame.source === source ? frame : null;
  const activeNonce = activeFrame?.nonce ?? null;

  React.useEffect(() => {
    if (!activeNonce) return;
    const handleMessage = (event: MessageEvent) => {
      const iframe = iframeRef.current;
      if (!iframe || event.source !== iframe.contentWindow) return;

      const action = validateFrameAction(event.data, activeNonce);
      if (!action) return;

      if (action.kind === "ready") {
        if (readySeenRef.current) return;
        readySeenRef.current = true;
        setPhase("ready");
        return;
      }
      if (action.kind === "setHeight") {
        setHeight(clampFrameHeight(action.height, DEFAULT_FRAME_HEIGHT));
        return;
      }
      if (action.kind === "error") {
        setPhase("error");
        console.warn("[tavern-frame] 卡片报错：" + action.message);
      }

      // 只有需要宿主响应的 send / error 才交给 onAction 与 window CustomEvent；
      // ready / setHeight 只更新本组件状态（不再打扰宿主）。
      try {
        onActionRef.current?.(action);
      } catch (error) {
        console.error("[tavern-frame] onAction 回调出错", error);
      }
      try {
        window.dispatchEvent(
          new CustomEvent(TAVERN_FRAME_ACTION_EVENT, { detail: action }),
        );
      } catch {
        // CustomEvent 不可用时不派发；onAction 已经调用过。
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [activeNonce]);

  const viewState: FramePhase = activeFrame
    ? phase
    : mountError
      ? "error"
      : "loading";

  if (activeFrame) {
    return (
      <TavernCardFrameView
        key={activeFrame.nonce}
        source={activeFrame.source}
        nonce={activeFrame.nonce}
        title={label}
        height={height}
        iframeRef={iframeRef}
        state={phase}
        onAction={onAction}
      />
    );
  }

  return (
    <FrameShell label={label} state={viewState}>
      <FramePlaceholder
        label={label}
        height={height}
        message={mountError ?? "交互卡片加载中…"}
      />
    </FrameShell>
  );
}
