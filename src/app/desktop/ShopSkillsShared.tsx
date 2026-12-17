"use client";

import { CircleAlert, Coins, RefreshCw, X } from "lucide-react";
import { Btn, IconBtn } from "./ui";

/** 金币数字的千分位写法（仅展示用，不参与计算）。 */
export function formatGold(n: number): string {
  if (!Number.isFinite(n)) return "0";
  return Math.round(n).toLocaleString("zh-CN");
}

/** 页面右上角的金币胶囊，商店与技能树共用。 */
export function GoldPill({ amount }: { amount: number }) {
  return (
    <span className="ngd-ss-goldpill" title={`当前金币 ${formatGold(amount)}`}>
      <Coins size={13} strokeWidth={1.8} aria-hidden />
      <b>{formatGold(amount)}</b>
      <span>金币</span>
    </span>
  );
}

/** 行内错误提示条：可带重试或关闭。 */
export function InlineAlert({
  text,
  onRetry,
  onDismiss,
}: {
  text: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  return (
    <div className="ngd-ss-alert" role="alert">
      <CircleAlert size={15} strokeWidth={1.8} aria-hidden />
      <p>{text}</p>
      {onRetry ? (
        <Btn tone="quiet" size="xs" icon={<RefreshCw size={11} strokeWidth={1.9} />} onClick={onRetry}>
          重新加载
        </Btn>
      ) : null}
      {onDismiss ? (
        <IconBtn icon={<X size={14} strokeWidth={1.9} />} label="关闭提示" size={26} onClick={onDismiss} />
      ) : null}
    </div>
  );
}
