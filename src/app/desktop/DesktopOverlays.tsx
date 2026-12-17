"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Search, X } from "lucide-react";
import {
  Btn,
  IconBtn,
  Kicker,
  Modal,
  cx,
} from "./ui";
import { NAV_GROUPS } from "./Sidebar";
import type {
  CeremonyEvent,
  ConfirmOptions,
  PageKey,
  PromptOptions,
  ToastItem,
} from "./types";

// MARK: - Toast stack

export function ToastStack({ toasts }: { toasts: ToastItem[] }) {
  return (
    <div className="ngd-toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cx("ngd-toast", `is-${t.kind}`)}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

// MARK: - Confirm

export interface ConfirmRequest extends ConfirmOptions {
  resolve: (value: boolean) => void;
}

export function ConfirmHost({ request }: { request: ConfirmRequest }) {
  const close = (ok: boolean) => request.resolve(ok);
  return (
    <Modal title={request.title} onClose={() => close(false)} width={460} footer={
      <>
        <Btn tone="ghost" size="sm" onClick={() => close(false)}>{request.cancelText ?? "取消"}</Btn>
        <Btn tone={request.tone ?? "gold"} size="sm" onClick={() => close(true)}>{request.confirmText ?? "确认"}</Btn>
      </>
    }>
      {request.message ? <p className="ngd-dialog-msg">{request.message}</p> : null}
    </Modal>
  );
}

// MARK: - Prompt

export interface PromptRequest extends PromptOptions {
  resolve: (value: string | null) => void;
}

export function PromptHost({ request }: { request: PromptRequest }) {
  const [value, setValue] = useState(request.initial ?? "");
  const close = (ok: boolean) => request.resolve(ok ? value.trim() : null);
  return (
    <Modal
      title={request.title}
      width={480}
      onClose={() => close(false)}
      footer={
        <>
          <Btn tone="ghost" size="sm" onClick={() => close(false)}>取消</Btn>
          <Btn tone="gold" size="sm" disabled={!value.trim()} onClick={() => close(true)}>
            {request.confirmText ?? "确认"}
          </Btn>
        </>
      }
    >
      <div className="ngd-field">
        {request.label ? <span className="ngd-label">{request.label}</span> : null}
        {request.multiline ? (
          <textarea
            className="ngd-textarea"
            value={value}
            autoFocus
            maxLength={request.maxLength ?? 800}
            placeholder={request.placeholder}
            rows={3}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && value.trim()) close(true);
            }}
          />
        ) : (
          <input
            className="ngd-input"
            value={value}
            autoFocus
            maxLength={request.maxLength ?? 80}
            placeholder={request.placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && value.trim()) close(true);
            }}
          />
        )}
        {request.hint ? <span className="ngd-hint">{request.hint}</span> : null}
      </div>
    </Modal>
  );
}

// MARK: - Lightbox

export function LightboxOverlay({ url, onClose }: { url: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="ngd-lightbox" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="大图预览" />
      <IconBtn icon={<X size={18} />} label="关闭预览" size={38} onClick={onClose} className="ngd-lightbox-close" />
    </div>
  );
}

// MARK: - Command palette

export interface PaletteAction {
  label: string;
  hint?: string;
  page?: PageKey;
  run?: () => void;
  icon?: ReactNode;
}

export function CommandPalette({
  onClose,
  onNavigate,
  extraActions = [],
}: {
  onClose: () => void;
  onNavigate: (page: PageKey) => void;
  extraActions?: PaletteAction[];
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const actions = useMemo<PaletteAction[]>(() => {
    const nav: PaletteAction[] = [
      ...NAV_GROUPS.flatMap((g) =>
        g.items.map((it) => ({ label: it.label, hint: `⌘${it.shortcut}`, page: it.page })),
      ),
      { label: "协会设置", hint: "⌘,", page: "settings" as PageKey },
    ];
    return [...nav, ...extraActions];
  }, [extraActions]);

  const q = query.trim().toLowerCase();
  const filtered = q ? actions.filter((a) => a.label.toLowerCase().includes(q)) : actions;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  function run(a: PaletteAction) {
    onClose();
    if (a.page) onNavigate(a.page);
    a.run?.();
  }

  return (
    <div className="ngd-scrim ngd-palette-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ngd-palette" role="dialog" aria-label="快速前往">
        <div className="ngd-palette-input">
          <Search size={16} strokeWidth={1.7} />
          <input
            ref={inputRef}
            value={query}
            placeholder="去哪里？输入页面名字…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(filtered.length - 1, i + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
              if (e.key === "Enter" && filtered[index]) { e.preventDefault(); run(filtered[index]); }
            }}
          />
          <kbd>ESC</kbd>
        </div>
        <div className="ngd-palette-list ngd-scroll">
          {filtered.length === 0 ? <p className="ngd-palette-empty">协会里没有这个地方。</p> : null}
          {filtered.map((a, i) => (
            <button
              key={`${a.label}-${i}`}
              type="button"
              className={cx("ngd-palette-item", i === index && "is-on")}
              onMouseEnter={() => setIndex(i)}
              onClick={() => run(a)}
            >
              <span>{a.label}</span>
              {a.hint ? <kbd>{a.hint}</kbd> : null}
              <ArrowRight size={12} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// MARK: - Ceremony

export function CeremonyLayer({ event, onDone }: { event: CeremonyEvent; onDone: () => void }) {
  const isRank = event.type === "rank_up";
  useEffect(() => {
    const t = window.setTimeout(onDone, isRank ? 3100 : 2500);
    return () => window.clearTimeout(t);
  }, [event, isRank, onDone]);

  return (
    <div className="ngd-ceremony" onClick={onDone} role="status" aria-live="polite">
      <div className={cx("ngd-ceremony-card", isRank ? "is-rank" : "is-level")}>
        <Kicker text={isRank ? "RANK ASCENSION" : "LEVEL UP"} tint="var(--n-gold)" />
        <p className="ngd-ceremony-title">{isRank ? "评定章 · 重铸" : "等级提升"}</p>
        <div className="ngd-ceremony-seal">{isRank ? String(event.to) : `Lv.${event.to}`}</div>
        <p className="ngd-ceremony-from">
          {isRank ? `${event.from} → ${event.to}` : `Lv.${event.from} → Lv.${event.to}`}
        </p>
        {event.gold ? <p className="ngd-ceremony-gold">✦ +{event.gold} 金币</p> : null}
        {event.items?.length ? (
          <p className="ngd-ceremony-items">{event.items.map((it) => `${it.name} ×${it.count}`).join(" · ")}</p>
        ) : null}
        <p className="ngd-ceremony-hint">点击任意处收起</p>
      </div>
    </div>
  );
}
