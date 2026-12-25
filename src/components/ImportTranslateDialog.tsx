"use client";

import { useState } from "react";
import type { CardSupportReport } from "@/lib/tavern/cardFeatures";

/**
 * P11 导入角色卡的翻译确认弹窗。
 * 当卡里有外语提示词时弹出：是否翻译成中文（人名保持原文）。翻译忠实原文，
 * 包含R18 内容也如实译出、不做审查。
 */
export default function ImportTranslateDialog({
  cardName,
  fields,
  entries,
  support,
  onChoose,
  onCancel,
}: {
  cardName: string;
  /** 需要翻译的卡字段数 */
  fields: number;
  /** 需要翻译的世界书条目数 */
  entries: number;
  /** P1-5 导入预览的静态兼容性报告（旧版后端可能不返回） */
  support?: CardSupportReport;
  onChoose: (translate: boolean) => void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);

  const parts: string[] = [];
  if (fields > 0) parts.push(`${fields} 处卡字段`);
  if (entries > 0) parts.push(`${entries} 条世界书`);

  function choose(translate: boolean) {
    if (busy) return;
    setBusy(true);
    onChoose(translate);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-6"
      style={{ background: "color-mix(in oklch, var(--bg) 72%, transparent)" }}
      onClick={onCancel}
    >
      <div
        className="border-gold-line bg-surface rounded-card max-h-[85vh] w-full max-w-sm overflow-y-auto border p-4"
        style={{ boxShadow: "var(--inset-gold)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="font-display text-fs-h2">这张卡是外语的</h2>
        <p className="text-fs-sm text-muted mt-2 leading-relaxed">
          「{cardName}」里有 {parts.join("、")} 是外语。
        </p>
        <p className="text-fs-sm text-fg mt-2 leading-relaxed">
          是否把卡里所有提示词翻译成中文？（人名保持原文）
        </p>
        <p className="text-fs-micro text-faint mt-2 leading-relaxed">
          翻译会忠实原文：格式、标记、语气都保留；原文若含R18 内容也如实译出，不做删改。
        </p>

        {support && support.findings.length === 0 ? (
          <p className="text-fs-micro text-success mt-3 leading-relaxed">
            兼容检查通过：没有发现当前版本不支持的特性。
            {support.supported.length > 0 ? (
              <span className="text-faint"> 可直接使用：{support.supported.join("、")}</span>
            ) : null}
          </p>
        ) : null}

        {support && support.findings.length > 0 ? (
          <div className="border-border-strong bg-surface-2 rounded-tile mt-3 border px-3 py-2">
            <p className="text-fs-micro text-muted">酒馆兼容提示（不影响继续导入）</p>
            <ul className="mt-1.5 space-y-1.5">
              {support.findings.map((finding) => (
                <li key={finding.id} className="text-fs-micro leading-relaxed break-words">
                  <span
                    className={
                      finding.severity === "unsupported"
                        ? "text-danger-text font-medium"
                        : "text-gold font-medium"
                    }
                  >
                    {finding.label}
                  </span>
                  {finding.count > 1 ? <span className="text-muted"> ×{finding.count}</span> : null}
                  <span className="text-muted"> · {finding.detail}</span>
                  {finding.examples && finding.examples.length > 0 ? (
                    <span className="text-faint"> 例：{finding.examples.join(" · ")}</span>
                  ) : null}
                </li>
              ))}
            </ul>
            {support.supported.length > 0 ? (
              <p className="text-fs-micro text-faint mt-1.5 leading-relaxed">
                已适配：{support.supported.join("、")}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="mt-4 space-y-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => choose(true)}
            className="bg-gold text-on-gold rounded-btn w-full py-2 text-fs-sm font-medium transition-transform active:translate-y-px disabled:opacity-40"
          >
            {busy ? "处理中……" : "翻译成中文并导入"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => choose(false)}
            className="border-border-strong rounded-btn w-full border py-2 text-fs-sm text-fg transition-colors hover:bg-surface-2 disabled:opacity-40"
          >
            保持原文导入
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="text-fs-micro text-muted hover:text-fg w-full py-1 transition-colors disabled:opacity-40"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
