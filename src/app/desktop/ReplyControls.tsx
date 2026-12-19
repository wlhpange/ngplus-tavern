"use client";

import { RefreshCw, Sparkles } from "lucide-react";
import {
  REPLY_LENGTH_TIERS,
  getReplyLengthSpec,
  type ReplyLengthTier,
} from "@/lib/chatReplyLength";
import type { ReplyOption } from "./types";
import { Spinner, cx } from "./ui";

// MARK: - 酒馆回复字数滑动条（输入框下方）

export function ReplyLengthSlider({
  tier,
  onChange,
  disabled,
}: {
  tier: ReplyLengthTier;
  onChange: (tier: ReplyLengthTier) => void;
  disabled?: boolean;
}) {
  const spec = getReplyLengthSpec(tier);
  return (
    <div className={cx("ngd-lengthctl", disabled && "is-disabled")} aria-label="回复字数档位">
      <div className="ngd-lengthctl-head">
        <span className="ngd-lengthctl-title">
          <span className="ngd-lengthctl-dot" aria-hidden />
          本轮回复字数
          <em>滑动选择 · 点回复选项也生效</em>
        </span>
        <strong className="ngd-lengthctl-current">{spec.label} · {spec.rangeText}</strong>
      </div>
      <input
        className="ngd-lengthctl-range"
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
      <div className="ngd-lengthctl-marks">
        {REPLY_LENGTH_TIERS.map((t) => (
          <button
            key={t.tier}
            type="button"
            className={cx("ngd-lengthctl-mark", tier === t.tier && "is-on")}
            aria-pressed={tier === t.tier}
            disabled={disabled}
            onClick={() => onChange(t.tier)}
            title={t.hint}
          >
            <span>{t.label}</span>
            <b>{t.rangeText}</b>
          </button>
        ))}
      </div>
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
  onPick,
  onRefresh,
  onRetry,
}: {
  options: ReplyOption[];
  loading: boolean;
  error: string | null;
  disabled?: boolean;
  onPick: (text: string) => void;
  onRefresh: () => void;
  onRetry: () => void;
}) {
  return (
    <section className="ngd-replyopts" aria-label="回复选项">
      <div className="ngd-replyopts-head">
        <span className="ngd-replyopts-title">
          <Sparkles size={12} strokeWidth={1.8} />
          回复选项
          <em>根据当前场景 · 点一条直接发送</em>
        </span>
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
