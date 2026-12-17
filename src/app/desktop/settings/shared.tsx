"use client";

import type { ReactNode } from "react";
import { CheckCircle2, CircleAlert, Info, RotateCw } from "lucide-react";
import type { SettingsState } from "../types";
import { Btn, Kicker, Modal, cx } from "../ui";

export type SettingsActionResponse = Partial<SettingsState> & {
  ok?: boolean;
  error?: string;
  cancelled?: boolean;
  latencyMs?: number;
  url?: string;
  ms?: number;
  prompt?: string;
};

export interface ActionResult {
  httpOk: boolean;
  data: SettingsActionResponse;
}

/** POST /api/settings —— 网络异常不抛出，交由调用方给出中文提示。 */
export async function settingsAction(body: Record<string, unknown>): Promise<ActionResult> {
  const res = await fetch("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  let data: SettingsActionResponse = {};
  try {
    data = (await res.json()) as SettingsActionResponse;
  } catch {
    /* 非 JSON 响应按失败处理 */
  }
  return { httpOk: res.ok, data };
}

export async function getSettingsSnapshot(): Promise<SettingsState | null> {
  try {
    const res = await fetch("/api/settings", { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as SettingsState;
  } catch {
    return null;
  }
}

const SNAPSHOT_KEYS: (keyof SettingsState)[] = [
  "hasKey",
  "apiKeyMasked",
  "baseUrl",
  "model",
  "judgeModel",
  "provider",
  "models",
  "providers",
  "rp",
  "image",
  "imageModels",
  "chatMasterId",
  "chatMasterEffectiveId",
  "activeMasterId",
  "masters",
];

/** 把一次 action 返回的完整快照合并进页面状态，不把 ok/error 等杂项混进来。 */
export function mergeSnapshot(prev: SettingsState, data: SettingsActionResponse): SettingsState {
  const next: SettingsState = { ...prev };
  for (const key of SNAPSHOT_KEYS) {
    if (data[key] !== undefined) {
      (next as unknown as Record<string, unknown>)[key] = data[key];
    }
  }
  return next;
}

/** 内置渠道的 Key 对应的 env.local 变量名；自定义 API 返回 null。 */
export function envNameFor(provider: string): "OPENCODE_API_KEY" | "DEEPSEEK_API_KEY" | null {
  if (provider === "opencode-go") return "OPENCODE_API_KEY";
  if (provider === "deepseek") return "DEEPSEEK_API_KEY";
  return null;
}

export const PROVIDER_HINTS: Record<string, string> = {
  deepseek: "官方直连 · 内置 Key",
  "opencode-go": "套餐额度 · zen/go 端点",
  local: "OpenAI 兼容 · 自己的端点",
};

export const FONT_PRESETS: { label: string; pct: number }[] = [
  { label: "紧凑", pct: 108 },
  { label: "标准", pct: 118 },
  { label: "舒适", pct: 128 },
  { label: "大号", pct: 138 },
];

export const DEFAULT_FONT_PCT = 118;

/** 轻量提示条：错误 / 成功 / 信息共用一套样式，保持全页一致。 */
export function Banner({
  tone = "error",
  children,
  onRetry,
  retryLabel = "重试",
  action,
}: {
  tone?: "error" | "success" | "info" | "aqua";
  children: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  action?: ReactNode;
}) {
  const Icon = tone === "success" ? CheckCircle2 : tone === "error" ? CircleAlert : Info;
  return (
    <div className={cx("ngd-set-banner", `is-${tone}`)} role={tone === "error" ? "alert" : "status"}>
      <Icon size={14} strokeWidth={1.9} aria-hidden className="ngd-set-banner-icon" />
      <div className="ngd-set-banner-body">{children}</div>
      {onRetry ? (
        <button type="button" className="ngd-set-linkbtn" onClick={onRetry}>
          {retryLabel}
        </button>
      ) : null}
      {action}
    </div>
  );
}

export function PaneHead({
  kicker,
  title,
  lead,
  tint,
  right,
}: {
  kicker: string;
  title: string;
  lead?: ReactNode;
  tint?: string;
  right?: ReactNode;
}) {
  return (
    <header className="ngd-set-panehead">
      <div className="ngd-set-panehead-text">
        <Kicker text={kicker} tint={tint} />
        <h2 className="ngd-set-panetitle">{title}</h2>
        {lead ? <p className="ngd-set-lead">{lead}</p> : null}
      </div>
      {right ? <div className="ngd-set-panehead-right">{right}</div> : null}
    </header>
  );
}


/** 设置页专用的确认弹窗：本地状态管理，不依赖全局 confirm 的清理时机。 */
export function ConfirmDialog({
  open,
  title,
  kicker,
  message,
  confirmText = "确认",
  cancelText = "取消",
  tone = "gold",
  icon,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  kicker?: string;
  message: ReactNode;
  confirmText?: string;
  cancelText?: string;
  tone?: "gold" | "danger";
  icon?: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!open) return null;
  return (
    <Modal
      title={title}
      kicker={kicker}
      icon={icon}
      width={470}
      onClose={onCancel}
      footer={
        <>
          <Btn tone="ghost" size="sm" onClick={onCancel}>{cancelText}</Btn>
          <Btn tone={tone} size="sm" onClick={onConfirm}>{confirmText}</Btn>
        </>
      }
    >
      <p className="ngd-set-confirmmsg">{message}</p>
    </Modal>
  );
}
export function ReloadButton({
  onClick,
  loading = false,
  label = "重新读取",
}: {
  onClick: () => void;
  loading?: boolean;
  label?: string;
}) {
  return (
    <button type="button" className="ngd-set-textbtn" onClick={onClick} disabled={loading}>
      <RotateCw size={11} strokeWidth={1.9} className={loading ? "ngd-spin" : undefined} aria-hidden />
      <span>{loading ? "读取中…" : label}</span>
    </button>
  );
}
