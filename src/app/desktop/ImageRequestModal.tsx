"use client";

import { useMemo, useState } from "react";
import { Images, Sparkles } from "lucide-react";
import { Btn, Kicker, Modal, cx } from "./ui";
import type { ImageRequestDraft, ImageRequestEdits } from "./types";

const EDIT_ASPECT_RATIOS = [
  "auto", "1:1", "5:4", "4:3", "3:2", "16:9", "21:9", "4:5", "3:4", "2:3", "9:16", "9:21",
];

function dollars(v: number | undefined): string {
  if (v === undefined) return "";
  return "$" + (v < 0.1 ? v.toFixed(2) : v.toFixed(2));
}

/**
 * API 模式的「生图请求预览 / 编辑」弹层。
 *
 * 第一次点「生成当前暗面场景」只打开这里——还不会发送给 API。
 * （消息级「为这一幕配图」已移除；这里只负责暗面时刻的请求预览。）
 * 用户可以改模型、prompt、尺寸 / 画幅、负面词、safe_mode；再次点
 * 「确认发送」才真正调 API，或点「改用本地生成」走本地 FLUX.2 klein 4B。
 */
export function ImageRequestModal({
  draft,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  draft: ImageRequestDraft;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (edits: ImageRequestEdits) => void;
}) {
  const isVenice = draft.backend === "venice";
  const [prompt, setPrompt] = useState(draft.prompt);
  const [model, setModel] = useState(draft.model);
  const [widthText, setWidthText] = useState(String(draft.width));
  const [heightText, setHeightText] = useState(String(draft.height));
  const [aspectRatio, setAspectRatio] = useState(draft.aspectRatio || "2:3");
  const [negativePrompt, setNegativePrompt] = useState(draft.negativePrompt);
  const [safeMode, setSafeMode] = useState(draft.safeMode);
  const [localError, setLocalError] = useState<string | null>(null);

  const selectedModel = isVenice ? draft.models.find((m) => m.id === model) ?? null : null;
  const editMode = isVenice && selectedModel?.kind === "edit";
  const width = Number(widthText);
  const height = Number(heightText);
  const integerSize = Number.isInteger(width) && Number.isInteger(height);
  const sizeInRange = integerSize && width >= 256 && width <= 1536 && height >= 256 && height <= 1536;
  const promptLimit = isVenice && selectedModel ? selectedModel.promptLimit : draft.maxPromptChars;
  const promptLen = prompt.trim().length;
  const promptTooLong = promptLen > promptLimit;
  const promptEmpty = promptLen === 0;
  const effectiveWidth = editMode ? draft.width : width;
  const effectiveHeight = editMode ? draft.height : height;

  const endpointBase = draft.endpoint.replace(/\/(?:image\/(?:generate|edit)|images\/generations)$/, "");
  const endpoint = isVenice
    ? `${endpointBase || "https://api.venice.ai/api/v1"}/${editMode ? "image/edit" : "image/generate"}`
    : draft.endpoint || "（未配置接口地址）";

  const payload = useMemo(() => {
    if (!isVenice) {
      return {
        model: model.trim(),
        prompt: prompt.trim(),
        n: 1,
        size: `${Number(widthText) || 0}x${Number(heightText) || 0}`,
        response_format: "b64_json",
      };
    }
    if (editMode) {
      return {
        model,
        prompt: prompt.trim(),
        image: draft.reference ? `<参考图 ${draft.reference.filename} · base64>` : "<无参考图>",
        aspect_ratio: aspectRatio,
        safe_mode: safeMode,
        output_format: "webp",
      };
    }
    return {
      model,
      prompt: prompt.trim(),
      width: Number(widthText) || 0,
      height: Number(heightText) || 0,
      ...(negativePrompt.trim() ? { negative_prompt: negativePrompt.trim() } : {}),
      safe_mode: safeMode,
      format: "webp",
    };
  }, [isVenice, editMode, model, prompt, widthText, heightText, aspectRatio, negativePrompt, safeMode, draft.reference]);

  function validateApi(): string | null {
    if (promptEmpty) return "提示词不能为空。";
    if (promptTooLong) return `提示词太长：当前模型最多 ${promptLimit} 个字符（现在 ${promptLen} 个）。`;
    if (!editMode && !sizeInRange) return "宽度和高度需要是 256–1536 之间的整数。";
    if (!isVenice && !model.trim()) return "请填写自定义生图接口的模型名。";
    if (isVenice && !selectedModel) return "请选择一个 Venice 模型。";
    if (isVenice && !editMode && selectedModel) {
      const d = selectedModel.id === "wai-Illustrious" ? 16 : selectedModel.id === "lustify-v8" ? 8 : 1;
      if (width % d !== 0 || height % d !== 0) return `${selectedModel.label} 的宽高需要是 ${d} 的倍数。`;
    }
    return null;
  }

  function handleApi() {
    const issue = validateApi();
    if (issue) { setLocalError(issue); return; }
    setLocalError(null);
    onSubmit({
      backend: draft.backend,
      prompt: prompt.trim(),
      model: isVenice ? model : model.trim(),
      width: effectiveWidth,
      height: effectiveHeight,
      ...(editMode ? { aspectRatio } : {}),
      ...(isVenice && !editMode ? { negativePrompt: negativePrompt.trim() } : {}),
      ...(isVenice ? { safeMode } : {}),
      ...(draft.sourceMessageId ? { sourceMessageId: draft.sourceMessageId } : {}),
    });
  }

  function handleLocal() {
    if (promptEmpty) { setLocalError("提示词不能为空。"); return; }
    if (promptLen > 4000) { setLocalError("提示词太长（本地模型最多 4000 个字符）。"); return; }
    if (!editMode && !sizeInRange) { setLocalError("宽度和高度需要是 256–1536 之间的整数。"); return; }
    setLocalError(null);
    onSubmit({
      backend: "mflux",
      prompt: prompt.trim(),
      width: effectiveWidth,
      height: effectiveHeight,
      ...(draft.sourceMessageId ? { sourceMessageId: draft.sourceMessageId } : {}),
    });
  }

  const shownError = localError ?? error;

  return (
    <Modal
      title={draft.kind === "dark" ? "确认暗面生图请求" : "确认为这一幕配图"}
      kicker="REQUEST PREVIEW · 可编辑"
      icon={<Images size={18} strokeWidth={1.7} />}
      width={760}
      onClose={onCancel}
      footer={
        <>
          <Btn tone="quiet" size="sm" onClick={onCancel} disabled={busy}>取消</Btn>
          <Btn
            tone="quiet"
            size="sm"
            onClick={handleLocal}
            disabled={busy || promptEmpty || promptLen > 4000 || (!editMode && !sizeInRange)}
            title="不调用 API，用本机 FLUX.2 klein 4B 生成（约 2–5 分钟）"
          >
            改用本地生成
          </Btn>
          <Btn
            tone={draft.kind === "dark" ? "rose" : "gold"}
            size="sm"
            icon={<Sparkles size={12} strokeWidth={1.9} />}
            loading={busy}
            disabled={busy || promptEmpty || promptTooLong}
            onClick={handleApi}
          >
            {editMode ? "确认发送 · 参考图编辑" : "确认发送 · 生成"}
            {selectedModel ? `（≈${dollars(selectedModel.priceUsd)}）` : isVenice ? "" : " · API"}
          </Btn>
        </>
      }
    >
      <div className="ngd-reqmodal">
        <div className="ngd-reqmodal-banner">
          <strong>现在还没有发送，也不会扣费。</strong>
          <span>下面就是将要发给 API 的请求内容，全部可以直接改。改好后再次点击下方的「确认发送 · 生成」才会真正调用 API；也可以点「改用本地生成」。</span>
        </div>

        {draft.notice ? <p className="ngd-reqmodal-notice">{draft.notice}</p> : null}

        <div className="ngd-reqmodal-target">
          <div>
            <Kicker text={isVenice ? "VENICE API" : "CUSTOM API"} tint="var(--n-gold)" />
            <span className="ngd-reqmodal-endpoint">POST {endpoint}</span>
          </div>
          <span className="ngd-reqmodal-r18">
            {draft.kind === "dark" ? "暗面场景图 · 独立图库" : "消息情景配图"}
          </span>
        </div>

        <div className="ngd-reqmodal-field">
          <label htmlFor="ngd-reqmodel">模型</label>
          {isVenice ? (
            <select
              id="ngd-reqmodel"
              className="ngd-select"
              value={model}
              onChange={(e) => { setModel(e.target.value); setLocalError(null); }}
              aria-label="生图模型"
            >
              {draft.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}{m.kind === "edit" ? " · $0.04/次" : ` · $${m.priceUsd.toFixed(2)}/张`}
                </option>
              ))}
            </select>
          ) : (
            <input
              id="ngd-reqmodel"
              className="ngd-input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="自定义 API 的模型名"
              aria-label="生图模型"
            />
          )}
          {selectedModel ? (
            <p className="ngd-reqmodal-modelnote">
              {selectedModel.note}
              {editMode && draft.reference ? " · 参考图：" + draft.reference.filename : ""}
            </p>
          ) : null}
        </div>

        {draft.reference ? (
          <div className={cx("ngd-reqmodal-ref", editMode ? "is-used" : "is-ignored")}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={draft.reference.url} alt={draft.reference.label} />
            <div>
              <strong>参考图 · {draft.reference.label}</strong>
              <span>{draft.reference.filename}</span>
              <small>
                {editMode
                  ? "会把这张明面肖像以 base64 放进 /image/edit，要求模型保持同一张脸与画风。"
                  : "只有「参考图编辑 · Qwen Edit Uncensored」会使用这张图；当前模型不发送参考图，会长长相可能不一致。"}
              </small>
            </div>
          </div>
        ) : null}

        <div className="ngd-reqmodal-field">
          <div className="ngd-reqmodal-fieldhead">
            <label htmlFor="ngd-reqprompt">画面描述 Prompt</label>
            <span className={cx("ngd-reqmodal-count", promptTooLong && "is-over")}>
              {promptLen} / {promptLimit}
            </span>
          </div>
          <textarea
            id="ngd-reqprompt"
            className="ngd-input ngd-reqmodal-prompt"
            value={prompt}
            onChange={(e) => { setPrompt(e.target.value); setLocalError(null); }}
            rows={7}
            spellCheck={false}
          />
          <p className="ngd-reqmodal-hint">
            {isVenice
              ? editMode
                ? "这段文字会和明面肖像一起发给 /image/edit。保持当前场景描述，可直接改动作、衣着与光线。"
                : "这段文字就是发给 Venice /image/generate 的 prompt。WAI / Lustify 建议英文；Qwen Image 3 中英文都可。"
              : "这段文字就是发给自定义 API 的 prompt；底部 JSON 预览和发送内容会实时同步。"}
          </p>
        </div>

        {editMode ? (
          <div className="ngd-reqmodal-field">
            <label htmlFor="ngd-reqratio">画幅（aspect_ratio）</label>
            <select
              id="ngd-reqratio"
              className="ngd-select"
              value={aspectRatio}
              onChange={(e) => setAspectRatio(e.target.value)}
            >
              {EDIT_ASPECT_RATIOS.map((r) => <option key={r} value={r}>{r === "auto" ? "auto · 跟随参考图" : r}</option>)}
            </select>
          </div>
        ) : (
          <div className="ngd-reqmodal-grid2">
            <div className="ngd-reqmodal-field">
              <label htmlFor="ngd-reqw">宽度（px）</label>
              <input
                id="ngd-reqw"
                className="ngd-input"
                type="number"
                min={256}
                max={1536}
                step={isVenice && selectedModel?.id === "wai-Illustrious" ? 16 : isVenice && selectedModel?.id === "lustify-v8" ? 8 : 1}
                value={widthText}
                onChange={(e) => setWidthText(e.target.value)}
              />
            </div>
            <div className="ngd-reqmodal-field">
              <label htmlFor="ngd-reqh">高度（px）</label>
              <input
                id="ngd-reqh"
                className="ngd-input"
                type="number"
                min={256}
                max={1536}
                step={isVenice && selectedModel?.id === "wai-Illustrious" ? 16 : isVenice && selectedModel?.id === "lustify-v8" ? 8 : 1}
                value={heightText}
                onChange={(e) => setHeightText(e.target.value)}
              />
            </div>
          </div>
        )}

        {isVenice && !editMode ? (
          <div className="ngd-reqmodal-field">
            <label htmlFor="ngd-reqneg">负面提示词（negative_prompt，可选）</label>
            <textarea
              id="ngd-reqneg"
              className="ngd-input ngd-reqmodal-neg"
              value={negativePrompt}
              onChange={(e) => setNegativePrompt(e.target.value)}
              rows={2}
              placeholder="例如 watermark, text, logo, blurry, low quality"
              spellCheck={false}
            />
          </div>
        ) : null}

        {isVenice ? (
          <label className="ngd-reqmodal-check">
            <input type="checkbox" checked={safeMode} onChange={(e) => setSafeMode(e.target.checked)} />
            <span>
              <strong>safe_mode</strong>：勾选 = 成人内容会打码 / 模糊；R18 场景建议<em>不勾</em>（safe_mode: {String(safeMode)}）。
            </span>
          </label>
        ) : null}

        <details className="ngd-reqmodal-json">
          <summary>查看将发送的 API JSON（不含 API Key）</summary>
          <pre>{JSON.stringify(payload, null, 2)}</pre>
        </details>

        {shownError ? <div className="ngd-reqmodal-error" role="alert">{shownError}</div> : null}
      </div>
    </Modal>
  );
}
