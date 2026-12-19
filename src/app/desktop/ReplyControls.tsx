"use client";

import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import {
  REPLY_LENGTH_TIERS,
  getReplyLengthSpec,
  type ReplyLengthTier,
} from "@/lib/chatReplyLength";
import type { ReplyOption } from "./types";
import { Spinner, cx } from "./ui";

// MARK: - 酒馆回复字数：紧凑胶囊 + 上浮滑动条面板

export function ReplyLengthControl({
  tier,
  onChange,
  disabled,
}: {
  tier: ReplyLengthTier;
  onChange: (tier: ReplyLengthTier) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const spec = getReplyLengthSpec(tier);

  // 点外面 / 按 Esc 收起；打开时监听。
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  return (
    <div className="ngd-lengthwrap" ref={wrapRef}>
      <button
        type="button"
        className="ngd-lengthpill"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={"本轮回复字数：" + spec.label + " " + spec.rangeText + "，点击调整"}
        title="设置本轮会长回复字数"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <SlidersHorizontal size={11} strokeWidth={1.8} />
        <span className="ngd-lengthpill-k">字数</span>
        <b className="ngd-lengthpill-current">{spec.label} · {spec.rangeText}</b>
        <ChevronDown
          size={11}
          strokeWidth={1.8}
          className={cx("ngd-lengthpill-chev", open && "is-open")}
        />
      </button>
      {open ? (
        <div className="ngd-lengthpop" role="dialog" aria-label="本轮回复字数设置">
          <div className="ngd-lengthpop-head">
            <span className="ngd-lengthpop-title">
              <span className="ngd-lengthpop-dot" aria-hidden />
              本轮回复字数
            </span>
            <strong className="ngd-lengthpop-current">{spec.label} · {spec.rangeText}</strong>
          </div>
          <input
            className="ngd-lengthpop-range"
            type="range"
            min={1}
            max={3}
            step={1}
            value={tier}
            disabled={disabled}
            onChange={(e) => onChange(Number(e.target.value) as ReplyLengthTier)}
            aria-label="本轮会长回复字数档位"
            aria-valuemin={1}
            aria-valuemax={3}
            aria-valuenow={tier}
            aria-valuetext={spec.label + " " + spec.name + " " + spec.rangeText}
          />
          <div className="ngd-lengthpop-marks">
            {REPLY_LENGTH_TIERS.map((t) => (
              <button
                key={t.tier}
                type="button"
                className={cx("ngd-lengthpop-mark", tier === t.tier && "is-on")}
                aria-pressed={tier === t.tier}
                disabled={disabled}
                onClick={() => { onChange(t.tier); setOpen(false); }}
                title={t.hint}
              >
                <span>{t.label}</span>
                <b>{t.rangeText}</b>
              </button>
            ))}
          </div>
          <p className="ngd-lengthpop-note">滑动选择 · 每轮发送生效 · 点回复选项也沿用当前档</p>
        </div>
      ) : null}
    </div>
  );
}

// MARK: - AI 风月式回复选项

function styleTone(style: string): string {
  if (style.includes("正常")) return "normal";
  if (style.includes("搞怪") || style.includes("抽象")) return "violet";
  if (style.includes("幽默") || style.includes("阴阳")) return "aqua";
  if (style.includes("神人") || style.includes("疯")) return "gold";
  if (style.includes("调情") || style.includes("撒娇") || style.includes("温柔")) return "rose";
  if (style.includes("流氓") || style.includes("病娇") || style.includes("强势")) return "danger";
  return "violet";
}

export function ReplyOptionsPanel({
  options,
  loading,
  error,
  disabled,
  collapsed,
  onToggleCollapse,
  onPick,
  onRefresh,
  onRetry,
}: {
  options: ReplyOption[];
  loading: boolean;
  error: string | null;
  disabled?: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onPick: (text: string) => void;
  onRefresh: () => void;
  onRetry: () => void;
}) {
  if (collapsed) {
    const meta = loading ? "正在生成…" : error ? "生成失败" : options.length + " 条备选";
    return (
      <section className="ngd-replyopts is-collapsed" aria-label="回复选项（已收起）">
        <button
          type="button"
          className="ngd-replyopts-collapsedbar"
          aria-expanded={false}
          onClick={onToggleCollapse}
          title="展开回复选项"
        >
          <Sparkles size={12} strokeWidth={1.8} />
          <span className="ngd-replyopts-collapsedtitle">回复选项</span>
          <span className="ngd-replyopts-collapsedmeta">{meta} · 已收起</span>
          <span className="ngd-replyopts-expand">
            展开 <ChevronDown size={12} strokeWidth={1.8} />
          </span>
        </button>
      </section>
    );
  }

  return (
    <section className="ngd-replyopts" aria-label="回复选项">
      <div className="ngd-replyopts-head">
        <span className="ngd-replyopts-title">
          <Sparkles size={12} strokeWidth={1.8} />
          回复选项
          <em>根据当前场景 · 点一条直接发送</em>
        </span>
        <span className="ngd-replyopts-actions">
          <button
            type="button"
            className="ngd-replyopts-refresh"
            onClick={onRefresh}
            disabled={loading || disabled}
            title="按当前场景重新写一批"
          >
            <RefreshCw size={11} strokeWidth={1.8} className={loading ? "ngd-spin" : undefined} />
            换一批
          </button>
          <button
            type="button"
            className="ngd-replyopts-collapse"
            aria-expanded={true}
            onClick={onToggleCollapse}
            title="收起回复选项"
          >
            收起
            <ChevronUp size={12} strokeWidth={1.8} />
          </button>
        </span>
      </div>
      {loading ? (
        <div className="ngd-replyopts-state" aria-live="polite">
          <Spinner size={13} label="正在按当前场景写回复选项……" />
        </div>
      ) : error ? (
        <div className="ngd-replyopts-state is-error" role="alert">
          <span>{error}</span>
          <button type="button" className="ngd-replyopts-retry" onClick={onRetry} disabled={disabled}>重试</button>
        </div>
      ) : (
        <div className="ngd-replyopts-grid">
          {options.map((opt, i) => {
            const letter = String.fromCharCode(65 + i);
            return (
              <button
                key={letter + "-" + opt.style + "-" + i}
                type="button"
                className="ngd-replyopt"
                disabled={disabled}
                onClick={() => onPick(opt.text)}
                title={"点击直接发送：" + opt.text}
                aria-label={"选项 " + letter + " " + opt.style + "：" + opt.text}
              >
                <span className="ngd-replyopt-letter" aria-hidden>{letter}</span>
                <span className="ngd-replyopt-main">
                  <span className="ngd-replyopt-style" data-tone={styleTone(opt.style)}>{opt.style}</span>
                  <span className="ngd-replyopt-text">{opt.text}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
