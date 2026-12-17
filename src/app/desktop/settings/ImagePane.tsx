"use client";

import { useEffect, useRef, useState } from "react";
import { CircleStop, Save, WandSparkles } from "lucide-react";
import { useDesktop } from "../context";
import type { ImageConfig, SettingsState } from "../types";
import { Badge, Btn, Field, Kicker, Spinner, TextArea, TextInput, Toggle } from "../ui";
import {
  Banner,
  PaneHead,
  ReloadButton,
  getSettingsSnapshot,
  mergeSnapshot,
  settingsAction,
  type SettingsActionResponse,
} from "./shared";

const RESOLUTIONS = [
  { key: "512x768", label: "快速 512×768" },
  { key: "832x1216", label: "标准 832×1216（默认）" },
  { key: "1024x1536", label: "高清 1024×1536" },
];

type ImageTestView =
  | { kind: "ok"; url: string; ms: number; prompt: string }
  | { kind: "error"; error: string }
  | { kind: "cancelled" };

type Busy = "toggle" | "saveImage" | "testImage" | null;

export default function ImagePane({ initial }: { initial: SettingsState }) {
  const { toast, refreshShell, openLightbox } = useDesktop();
  const [snap, setSnap] = useState<SettingsState>(initial);
  const [image, setImage] = useState<ImageConfig>(initial.image);
  const [imageModels, setImageModels] = useState(initial.imageModels ?? []);
  const [stepsText, setStepsText] = useState(String(initial.image.steps));
  const [loraScaleText, setLoraScaleText] = useState(String(initial.image.loraScale));
  const [testPrompt, setTestPrompt] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [reloading, setReloading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ImageTestView | null>(null);
  const [testStartedAt, setTestStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const testTokenRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  // 测试生图进行中：每秒刷新已等待时间。
  useEffect(() => {
    if (testStartedAt == null) {
      setElapsed(0);
      return;
    }
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - testStartedAt) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [testStartedAt]);

  // 离开页签 / 卸载时，若还有测试生图在跑，通知后端停止它。
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const token = testTokenRef.current;
      testTokenRef.current = null;
      if (token) {
        void fetch("/api/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "cancelTestImage", token }),
          keepalive: true,
        }).catch(() => undefined);
      }
    };
  }, []);

  function update(patch: Partial<ImageConfig>) {
    setImage((prev) => ({ ...prev, ...patch }));
  }

  function applySnapshot(next: SettingsState) {
    setSnap(next);
    setImage(next.image);
    setImageModels(next.imageModels ?? []);
    setStepsText(String(next.image.steps));
    setLoraScaleText(String(next.image.loraScale));
  }

  function absorb(data: SettingsActionResponse): SettingsState {
    const next = mergeSnapshot(snap, data);
    applySnapshot(next);
    return next;
  }

  function fail(message: string) {
    setError(message);
    toast(message, "error");
  }

  /** 校验数值字段并组装完整的 image；任何一步不合法都返回中文原因。 */
  function buildImagePayload(): { payload?: ImageConfig; error?: string } {
    const isApi = image.backend === "api";
    const parsedSteps = Number.parseInt(stepsText, 10);
    const parsedScale = Number.parseFloat(loraScaleText);
    let steps = Number.isFinite(parsedSteps) ? parsedSteps : image.steps;
    let loraScale = Number.isFinite(parsedScale) ? parsedScale : image.loraScale;
    if (!isApi) {
      // 步数与 LoRA 权重只属于 mflux；切到自定义 API 时隐藏的字段不参与校验。
      if (!Number.isFinite(parsedSteps) || parsedSteps < 1 || parsedSteps > 50) {
        return { error: "步数需要是 1 到 50 之间的整数。" };
      }
      if (!Number.isFinite(parsedScale) || parsedScale < 0 || parsedScale > 2) {
        return { error: "LoRA 权重需要是 0 到 2 之间的数字。" };
      }
      steps = parsedSteps;
      loraScale = parsedScale;
    }
    const next: ImageConfig = { ...image, steps, loraScale };
    if (isApi) {
      const base = next.apiBaseUrl.trim();
      if (!base) return { error: "请填写自定义生图接口的地址（到 /v1 为止）。" };
      if (!/^https?:\/\//i.test(base)) return { error: "生图接口地址需要以 http:// 或 https:// 开头。" };
      if (!next.apiModel.trim()) return { error: "请填写自定义生图接口的模型名。" };
    }
    return { payload: next };
  }

  async function postSave(next: ImageConfig, mode: "toggle" | "saveImage", successText: string) {
    if (busy || reloading) return;
    setBusy(mode);
    setError(null);
    try {
      const { httpOk, data } = await settingsAction({ action: "saveImage", image: next });
      if (!httpOk || data.error) {
        fail(data.error ?? "生图设置没有保存成功，请稍后再试。");
        return;
      }
      absorb(data);
      await refreshShell();
      toast(successText, "success");
    } catch {
      fail("网络不通，生图设置没有保存成功。");
    } finally {
      setBusy(null);
    }
  }

  async function saveImage() {
    if (busy || reloading) return;
    const built = buildImagePayload();
    if (!built.payload) {
      fail(built.error ?? "请检查生图设置。");
      return;
    }
    await postSave(built.payload, "saveImage", "生图设置已保存并生效。");
  }

  async function toggleEnabled(next: boolean) {
    if (busy || reloading) return;
    const built = buildImagePayload();
    if (!built.payload) {
      fail(built.error ?? "请检查生图设置。");
      return;
    }
    await postSave(
      { ...built.payload, enabled: next },
      "toggle",
      next ? "情景配图已开启。" : "情景配图已关闭。",
    );
  }

  async function reload() {
    if (busy) return;
    setReloading(true);
    setError(null);
    setTestResult(null);
    try {
      const fresh = await getSettingsSnapshot();
      if (!fresh) {
        const message = "没能重新读到生图设置，请稍后再试。";
        setError(message);
        toast(message, "error");
        return;
      }
      applySnapshot(fresh);
      await refreshShell();
      toast("已重新读取生图设置。", "info");
    } finally {
      setReloading(false);
    }
  }

  async function startTestImage() {
    if (busy || reloading) return;
    setError(null);
    setTestResult(null);
    if (!image.enabled) {
      const message = "请先开启情景配图并保存，再测试生图。";
      fail(message);
      return;
    }
    const token = globalThis.crypto?.randomUUID?.() ?? `t_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    testTokenRef.current = token;
    setBusy("testImage");
    setTestStartedAt(Date.now());
    setStopping(false);
    try {
      const body: Record<string, unknown> = { action: "testImage", token };
      const prompt = testPrompt.trim();
      if (prompt) body.imagePrompt = prompt;
      const { httpOk, data } = await settingsAction(body);
      if (testTokenRef.current !== token) return;
      if (data.cancelled) {
        setTestResult({ kind: "cancelled" });
        toast("已停止生图。", "info");
      } else if (httpOk && data.ok && data.url) {
        setTestResult({ kind: "ok", url: data.url, ms: data.ms ?? 0, prompt: data.prompt ?? "" });
        toast("测试图已生成。", "success");
      } else {
        setTestResult({ kind: "error", error: data.error ?? "生图失败，请稍后再试。" });
        toast("生图失败，详情见下方。", "error");
      }
    } catch {
      if (testTokenRef.current === token) {
        const message = "网络不通，测试生图没有发出去。";
        setTestResult({ kind: "error", error: message });
        toast(message, "error");
      }
    } finally {
      if (testTokenRef.current === token) {
        testTokenRef.current = null;
        if (mountedRef.current) {
          setBusy(null);
          setTestStartedAt(null);
          setStopping(false);
        }
      }
    }
  }

  async function stopTestImage() {
    const token = testTokenRef.current;
    if (!token || stopping) return;
    setStopping(true);
    try {
      const { data } = await settingsAction({ action: "cancelTestImage", token });
      if (data.ok) {
        if (mountedRef.current) toast("正在停止生图……", "info");
        return;
      }
      if (mountedRef.current) {
        setStopping(false);
        toast("停止请求没有生效，请再点一次。", "error");
      }
    } catch {
      if (mountedRef.current) {
        setStopping(false);
        toast("停止请求没有送达，请稍后再试。", "error");
      }
    }
  }

  const modelOptions = imageModels.length > 0 ? imageModels : [{ id: image.model, label: image.model }];
  const resolutionValue = `${image.width}x${image.height}`;
  const resolutionKnown = RESOLUTIONS.some((r) => r.key === resolutionValue);
  const isMflux = image.backend === "mflux";
  const actionsDisabled = busy !== null || reloading;

  return (
    <div className="ngd-set-pane ngd-set-image">
      <PaneHead
        kicker="SCENES"
        title="情景配图"
        tint="var(--n-aqua)"
        lead="给聊天模式的会长消息配「此刻」的情景图。可用本地 mflux，或你自己的 OpenAI 兼容生图接口。画风、分辨率与 LoRA 都在这里定。"
        right={
          <>
            <Badge tint={image.enabled ? "gold" : "muted"}>{image.enabled ? "已开启" : "已关闭"}</Badge>
            <ReloadButton onClick={() => void reload()} loading={reloading} />
          </>
        }
      />

      <section className="ngd-panel ngd-set-card" aria-labelledby="ngd-set-image-title">
        <div className="ngd-set-imagetop">
          <div className="ngd-set-imagetoggle">
            <Toggle
              checked={image.enabled}
              onChange={(next) => void toggleEnabled(next)}
              label="开启情景配图"
              hint="开启后，酒馆里的会长消息可以配「此刻」的情景图；关闭后不会自动生图。切换立即保存。"
              tint="var(--n-gold)"
              disabled={actionsDisabled}
            />
          </div>
          <Badge tint={image.enabled ? "gold" : "muted"}>
            {busy === "toggle" ? "正在保存…" : image.enabled ? "开" : "关"}
          </Badge>
        </div>
        <hr className="ngd-set-hr" />

        <div className="ngd-set-formstack">
          <div className="ngd-set-grid2">
            <Field label="生图后端" hint="本地 mflux（Apple Silicon），或你自己的 OpenAI 兼容生图接口。">
              <select
                className="ngd-select"
                value={image.backend}
                onChange={(e) => update({ backend: e.target.value === "api" ? "api" : "mflux" })}
                aria-label="生图后端"
              >
                <option value="mflux">本地 mflux（Apple Silicon）</option>
                <option value="api">自定义 API（OpenAI 兼容）</option>
              </select>
            </Field>
            {isMflux ? (
              <Field label="模型" hint="换模型会改变画风与速度。">
                <select
                  className="ngd-select"
                  value={image.model}
                  onChange={(e) => update({ model: e.target.value })}
                  aria-label="生图模型"
                >
                  {modelOptions.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
              </Field>
            ) : (
              <TextInput
                label="模型名"
                value={image.apiModel}
                onChange={(v) => update({ apiModel: v })}
                placeholder="例如 gpt-image-1 / flux"
                hint="会随请求发给你的生图服务。"
              />
            )}
          </div>

          {image.backend === "api" ? (
            <div className="ngd-set-grid2">
              <TextInput
                label="接口地址"
                value={image.apiBaseUrl}
                onChange={(v) => update({ apiBaseUrl: v })}
                placeholder="https://api.example.com/v1"
                hint="写到 /v1 为止；会请求 {地址}/images/generations。"
              />
              <TextInput
                label="API Key（可选）"
                value={image.apiKey}
                onChange={(v) => update({ apiKey: v })}
                type="password"
                placeholder="可留空"
                hint="本机服务通常不校验；只保存在这台电脑上。"
              />
            </div>
          ) : null}

          <div className="ngd-set-grid2">
            <Field label="分辨率" hint="越低越快、越省内存；也会作为自定义接口的 size 发送。">
              <select
                className="ngd-select"
                value={resolutionValue}
                onChange={(e) => {
                  const [w, h] = e.target.value.split("x").map(Number);
                  if (Number.isFinite(w) && Number.isFinite(h)) update({ width: w, height: h });
                }}
                aria-label="生图分辨率"
              >
                {!resolutionKnown ? (
                  <option value={resolutionValue}>自定义 {image.width}×{image.height}</option>
                ) : null}
                {RESOLUTIONS.map((r) => (
                  <option key={r.key} value={r.key}>{r.label}</option>
                ))}
              </select>
            </Field>
            <div className="ngd-set-placeholder" aria-hidden />
          </div>

          <TextArea
            label="画风前缀（可选）"
            value={image.style}
            onChange={(v) => update({ style: v })}
            rows={2}
            placeholder="cinematic lighting, detailed background, illustration, high quality"
            hint="每张图都会加在描述前面，用来统一画风。"
          />

          {isMflux ? (
            <>
              <div className="ngd-set-subhead">
                <span>LORA · 可选</span>
                <i aria-hidden />
              </div>
              <div className="ngd-set-grid2">
                <TextInput
                  label="LoRA 路径（可选）"
                  value={image.loraPath}
                  onChange={(v) => update({ loraPath: v })}
                  placeholder="~/mflux-loras/xxx.safetensors"
                  hint="本地 .safetensors 路径或 HF 仓库 id；挂上后 mflux 会打印「Applied to N layers」。"
                />
                <Field label="LoRA 权重" hint="0–2；默认 0.8。作用太弱可调到 1.0 以上。">
                  <input
                    className="ngd-input ngd-set-num"
                    type="number"
                    min={0}
                    max={2}
                    step={0.05}
                    inputMode="decimal"
                    value={loraScaleText}
                    onChange={(e) => setLoraScaleText(e.target.value)}
                  />
                </Field>
              </div>
              <div className="ngd-set-grid2">
                <Field label="LoRA 只用于哪个模型" hint="切到别的模型时自动不挂，避免错配。">
                  <select
                    className="ngd-select"
                    value={image.loraModel}
                    onChange={(e) => update({ loraModel: e.target.value })}
                    aria-label="LoRA 限定模型"
                  >
                    <option value="">不限</option>
                    {modelOptions.map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                  </select>
                </Field>
                <TextInput
                  label="LoRA 触发词（可选）"
                  value={image.loraTrigger}
                  onChange={(v) => update({ loraTrigger: v })}
                  placeholder="例如 LoRA 作者给的触发词"
                  hint="挂 LoRA 时会追加在提示词最前。"
                />
              </div>
              <p className="ngd-set-note">
                提示：4-bit 量化底模上 LoRA 的影响会被明显削弱（mflux 会把相关层提升到 q8 尽量保真）。若作用太弱，可把权重调到 1.0+、补上触发词，或改用未量化的底模。
              </p>

              <details className="ngd-set-adv">
                <summary>高级选项 · 步数、量化与模型路径</summary>
                <div className="ngd-set-advbody">
                  <div className="ngd-set-grid2">
                    <Field label="步数" hint="1–50；4 步最快，步数越多越细。">
                      <input
                        className="ngd-input ngd-set-num"
                        type="number"
                        min={1}
                        max={50}
                        step={1}
                        inputMode="numeric"
                        value={stepsText}
                        onChange={(e) => setStepsText(e.target.value)}
                      />
                    </Field>
                    <Field label="量化" hint="4-bit 更省内存，8-bit 更精细，0 = 不量化。">
                      <select
                        className="ngd-select"
                        value={String(image.quantize)}
                        onChange={(e) => update({ quantize: Number(e.target.value) })}
                        aria-label="量化位宽"
                      >
                        <option value="4">4-bit · 省内存（默认）</option>
                        <option value="8">8-bit · 更精细</option>
                        <option value="0">不量化 · 最精细</option>
                      </select>
                    </Field>
                  </div>
                  <div className="ngd-set-grid2">
                    <TextInput
                      label="mflux 路径（可选）"
                      value={image.mfluxBin}
                      onChange={(v) => update({ mfluxBin: v })}
                      placeholder="留空则自动查找"
                      hint="mflux 可执行文件的完整路径。"
                    />
                    <TextInput
                      label="HF 端点"
                      value={image.hfEndpoint}
                      onChange={(v) => update({ hfEndpoint: v })}
                      placeholder="https://hf-mirror.com"
                      hint="下载模型时使用的 HuggingFace 端点。"
                    />
                  </div>
                </div>
              </details>
            </>
          ) : null}
        </div>

        <div className="ngd-set-actions">
          <Btn
            tone="gold"
            icon={<Save size={13} strokeWidth={1.9} />}
            loading={busy === "saveImage"}
            disabled={actionsDisabled}
            onClick={() => void saveImage()}
          >
            保存生图设置
          </Btn>
          {busy === "saveImage" ? <Spinner size={13} label="正在写入本机……" /> : null}
          {image.backend === "api" ? (
            <span className="ngd-set-note">自定义接口按当前分辨率发送 size，不经过 mflux。</span>
          ) : null}
        </div>
        {error ? <Banner tone="error">{error}</Banner> : null}
      </section>

      <section className="ngd-panel ngd-set-card ngd-set-testcard" aria-labelledby="ngd-set-test-title">
        <header className="ngd-set-cardhead">
          <div>
            <Kicker text="A TEST SCENE" tint="var(--n-aqua)" />
            <h2 id="ngd-set-test-title" className="ngd-set-cardtitle">试画一张</h2>
          </div>
          <Badge tint="aqua">不挂到任何消息</Badge>
        </header>
        <p className="ngd-set-lead">
          用已保存的生图设置生成一张样例图，看看画风与耗时。测试会读取<strong>已保存</strong>的设置：改完字段请先点上面的「保存生图设置」。
        </p>
        <TextInput
          label="测试画面描述（可选）"
          value={testPrompt}
          onChange={setTestPrompt}
          placeholder="不填则用默认画面：黄昏里安静的房间，暖灯"
          hint="只用于这一次测试，不会保存进设置。"
          maxLength={400}
        />
        <div className="ngd-set-actions">
          {busy === "testImage" ? (
            <>
              <Btn
                tone="danger"
                icon={<CircleStop size={13} strokeWidth={1.9} />}
                loading={stopping}
                onClick={() => void stopTestImage()}
              >
                停止生图
              </Btn>
              <span className="ngd-set-timer" aria-live="polite">
                <Spinner size={12} /> 生图中… 已等待 {elapsed}s
              </span>
            </>
          ) : (
            <Btn
              tone="quiet"
              icon={<WandSparkles size={13} strokeWidth={1.9} />}
              disabled={actionsDisabled}
              onClick={() => void startTestImage()}
            >
              测试生图
            </Btn>
          )}
        </div>
        {busy === "testImage" ? (
          <p className="ngd-set-note">
            mflux 首次加载模型通常要 1–3 分钟，生成好会在这里出图。等不及可点「停止生图」；切换页签也会自动停止本次测试。
          </p>
        ) : null}
        {testResult?.kind === "ok" ? (
          <div className="ngd-set-testresult">
            <button
              type="button"
              className="ngd-set-testimg"
              onClick={() => openLightbox(testResult.url)}
              aria-label="查看测试大图"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={testResult.url} alt="测试生图预览" />
              <span className="ngd-set-testimg-hint">点击查看大图</span>
            </button>
            <div className="ngd-set-testmeta">
              <Kicker text="TEST SCENE" tint="var(--n-aqua)" />
              <h3 className="ngd-set-testtitle">测试图已生成</h3>
              <p className="ngd-set-testprompt">{testResult.prompt || "（未返回画面描述）"}</p>
              <p className="ngd-set-note">
                耗时 {(testResult.ms / 1000).toFixed(1)} 秒（{testResult.ms}ms）。
              </p>
            </div>
          </div>
        ) : null}
        {testResult?.kind === "error" ? (
          <Banner tone="error" onRetry={() => void startTestImage()} retryLabel="再试一次">
            生图失败：{testResult.error}
          </Banner>
        ) : null}
        {testResult?.kind === "cancelled" ? (
          <Banner tone="info">已停止生图。可以调整设置后再试一次。</Banner>
        ) : null}
      </section>
    </div>
  );
}
