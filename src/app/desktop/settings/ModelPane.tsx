"use client";

import { useEffect, useState } from "react";
import { Check, PlugZap, Save, ShieldCheck } from "lucide-react";
import { useDesktop } from "../context";
import type { SettingsState } from "../types";
import { Badge, Btn, Field, Kicker, Spinner, TextInput, cx } from "../ui";
import {
  Banner,
  ConfirmDialog,
  PaneHead,
  PROVIDER_HINTS,
  ReloadButton,
  envNameFor,
  getSettingsSnapshot,
  mergeSnapshot,
  settingsAction,
  type SettingsActionResponse,
} from "./shared";

interface ModelTestResult {
  ok: boolean;
  latencyMs?: number;
  model?: string;
  error?: string;
}

type Busy = "provider" | "save" | "test" | "clear" | null;

export default function ModelPane({ initial }: { initial: SettingsState }) {
  const { toast, refreshShell } = useDesktop();
  const [snap, setSnap] = useState<SettingsState>(initial);
  const [provider, setProvider] = useState(initial.provider);
  const [model, setModel] = useState(initial.model);
  const [judgeModel, setJudgeModel] = useState(initial.judgeModel ?? "");
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl ?? "");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [builtinKeyInput, setBuiltinKeyInput] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [reloading, setReloading] = useState(false);
  const [hasBridge, setHasBridge] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ModelTestResult | null>(null);
  const [clearOpen, setClearOpen] = useState(false);

  useEffect(() => {
    setHasBridge(typeof window !== "undefined" && typeof window.ngd?.saveBuiltinKey === "function");
  }, []);

  const isLocal = provider === "local";
  const envName = envNameFor(provider);
  const providers = snap.providers ?? [];
  const models = snap.models ?? [];
  const providerLabel = providers.find((p) => p.id === provider)?.label ?? provider;
  const modelLabel = models.find((m) => m.id === model)?.label ?? model;

  function applySnapshot(next: SettingsState) {
    setSnap(next);
    setProvider(next.provider);
    setModel(next.model);
    setJudgeModel(next.judgeModel ?? "");
    setBaseUrl(next.baseUrl ?? "");
  }

  function absorb(data: SettingsActionResponse): SettingsState {
    const next = mergeSnapshot(snap, data);
    applySnapshot(next);
    return next;
  }

  async function refreshFromServer(clearError: boolean): Promise<boolean> {
    const fresh = await getSettingsSnapshot();
    if (fresh) {
      applySnapshot(fresh);
      if (clearError) setError(null);
      return true;
    }
    return false;
  }

  async function reload() {
    if (busy) return;
    setReloading(true);
    setError(null);
    setTestResult(null);
    try {
      const fresh = await getSettingsSnapshot();
      if (!fresh) {
        const message = "没能重新读到模型设置，请稍后再试。";
        setError(message);
        toast(message, "error");
        return;
      }
      applySnapshot(fresh);
      setApiKeyInput("");
      setBuiltinKeyInput("");
      await refreshShell();
      toast("已重新读取模型设置。", "info");
    } finally {
      setReloading(false);
    }
  }

  async function switchProvider(id: string) {
    if (busy || reloading || id === provider) return;
    setBusy("provider");
    setError(null);
    setTestResult(null);
    try {
      const { httpOk, data } = await settingsAction({ action: "save", provider: id });
      if (!httpOk || data.error) {
        const message = data.error ?? "切换渠道失败，请稍后再试。";
        setError(message);
        toast(message, "error");
        return;
      }
      const next = absorb(data);
      setApiKeyInput("");
      setBuiltinKeyInput("");
      await refreshShell();
      const label = next.providers.find((p) => p.id === next.provider)?.label ?? next.provider;
      const tail = next.provider === "local"
        ? "，请填写接口地址与模型名"
        : next.model
          ? `，模型落到 ${next.models.find((m) => m.id === next.model)?.label ?? next.model}`
          : "";
      toast(`已切换到 ${label}${tail}。`, "success");
    } catch {
      const message = "网络不通，渠道没有切换成功。";
      setError(message);
      toast(message, "error");
    } finally {
      setBusy(null);
    }
  }

  function validateLocal(): string | null {
    const m = model.trim();
    const b = baseUrl.trim();
    if (!m) return "请先填写模型名（可访问「接口地址」/models 查看服务暴露的名字）。";
    if (!b) return "请填写自定义 API 的接口地址（一般以 /v1 结尾）。";
    if (!/^https?:\/\//i.test(b)) return "接口地址需要以 http:// 或 https:// 开头。";
    return null;
  }

  function fail(message: string) {
    setError(message);
    toast(message, "error");
  }

  async function saveModel() {
    if (busy || reloading) return;
    setError(null);
    setTestResult(null);
    if (isLocal) {
      const problem = validateLocal();
      if (problem) {
        fail(problem);
        return;
      }
    }
    const builtinKey = builtinKeyInput.trim();
    if (!isLocal && builtinKey && !hasBridge) {
      fail("当前环境读不到桌面桥接，无法写入本机 Key；请在桌面应用里重试。");
      return;
    }
    setBusy("save");
    try {
      const body: Record<string, unknown> = isLocal
        ? {
            action: "save",
            provider: "local",
            baseUrl: baseUrl.trim(),
            model: model.trim(),
            ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
          }
        : { action: "save", provider, model, judgeModel };
      const { httpOk, data } = await settingsAction(body);
      if (!httpOk || data.error) {
        fail(data.error ?? "模型设置没有保存成功，请稍后再试。");
        return;
      }
      absorb(data);
      setApiKeyInput("");

      if (!isLocal && builtinKey) {
        const env = envNameFor(provider);
        const bridge = window.ngd;
        if (!env || !bridge) {
          setError("模型设置已保存，但当前环境读不到桌面桥接，内置 Key 没有写入。");
          await refreshFromServer(false);
          await refreshShell();
          return;
        }
        let keyResult: { ok: boolean; error?: string } | undefined;
        try {
          keyResult = await bridge.saveBuiltinKey(env, builtinKey);
        } catch {
          keyResult = undefined;
        }
        if (!keyResult?.ok) {
          const message = keyResult?.error
            ? `模型设置已保存，但内置 Key 写入失败：${keyResult.error}`
            : "模型设置已保存，但内置 Key 写入失败，请稍后再试。";
          setError(message);
          toast(message, "error");
          await refreshFromServer(false);
          await refreshShell();
          return;
        }
        setBuiltinKeyInput("");
        await refreshShell();
        const fresh = await getSettingsSnapshot();
        if (fresh) {
          applySnapshot(fresh);
        } else {
          setSnap((prev) => ({ ...prev, hasKey: true, apiKeyMasked: prev.apiKeyMasked ?? "已写入 env.local" }));
        }
        toast("模型设置与内置 Key 已保存并生效。", "success");
        return;
      }

      await refreshShell();
      toast("模型设置已保存并生效。", "success");
    } catch {
      fail("网络不通，模型设置没有保存成功。");
    } finally {
      setBusy(null);
    }
  }

  async function testModel() {
    if (busy || reloading) return;
    setError(null);
    setTestResult(null);
    if (isLocal) {
      const problem = validateLocal();
      if (problem) {
        fail(problem);
        return;
      }
    }
    setBusy("test");
    try {
      const body: Record<string, unknown> = isLocal
        ? {
            action: "test",
            provider: "local",
            baseUrl: baseUrl.trim(),
            model: model.trim(),
            ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
          }
        : { action: "test", provider, model };
      const { httpOk, data } = await settingsAction(body);
      if (httpOk && data.ok) {
        setTestResult({ ok: true, latencyMs: data.latencyMs ?? 0, model: data.model ?? model });
      } else {
        setTestResult({ ok: false, error: data.error ?? "连接失败，请稍后再试，或换个模型试试。" });
        toast("连接测试没有通过，详情见下方。", "error");
      }
    } catch {
      const message = "网络不通，测试请求没有发出去。";
      setTestResult({ ok: false, error: message });
      toast(message, "error");
    } finally {
      setBusy(null);
    }
  }

  function requestClearBuiltinKey() {
    if (busy || reloading) return;
    const env = envNameFor(provider);
    if (!env) return;
    if (!window.ngd) {
      fail("当前环境读不到桌面桥接，无法清除本机 Key。");
      return;
    }
    setClearOpen(true);
  }

  async function clearBuiltinKey() {
    setClearOpen(false);
    if (busy || reloading) return;
    const env = envNameFor(provider);
    const bridge = window.ngd;
    if (!env || !bridge) {
      fail("当前环境读不到桌面桥接，无法清除本机 Key。");
      return;
    }
    setBusy("clear");
    setError(null);
    setTestResult(null);
    try {
      const result = await bridge.saveBuiltinKey(env, "");
      if (!result?.ok) {
        fail(result?.error ?? "清除本机 Key 失败，请稍后再试。");
        return;
      }
      await refreshShell();
      const fresh = await getSettingsSnapshot();
      if (fresh) {
        applySnapshot(fresh);
      } else {
        setSnap((prev) => ({ ...prev, hasKey: false, apiKeyMasked: null }));
      }
      setBuiltinKeyInput("");
      toast("本机 Key 已清除。", "info");
    } catch {
      fail("清除本机 Key 没有成功，请稍后再试。");
    } finally {
      setBusy(null);
    }
  }

  const actionsDisabled = busy !== null || reloading;

  return (
    <div className="ngd-set-pane ngd-set-model">
      <PaneHead
        kicker="THE VOICE"
        title="模型与渠道"
        lead="会长的嗓门由这里驱动。内置渠道的 Key 只写入本机 env.local；自定义 API 的 Key 存在本机数据库，永不回传明文。"
        right={
          <>
            <Badge
              tint={snap.hasKey ? "success" : "muted"}
              icon={snap.hasKey ? <Check size={10} strokeWidth={2.4} /> : undefined}
            >
              {snap.hasKey ? "Key 已配置" : "Key 未配置"}
            </Badge>
            <ReloadButton onClick={() => void reload()} loading={reloading} />
          </>
        }
      />

      <section className="ngd-panel ngd-set-card" aria-labelledby="ngd-set-model-title">
        <header className="ngd-set-cardhead">
          <div>
            <Kicker text="PROVIDER" />
            <h2 id="ngd-set-model-title" className="ngd-set-cardtitle">渠道与模型</h2>
          </div>
          <span className="ngd-set-meta">切换渠道即保存 · 当前 {providerLabel}</span>
        </header>

        <div className="ngd-set-providers" role="radiogroup" aria-label="模型渠道">
          {providers.map((p) => {
            const on = p.id === provider;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                className={cx("ngd-set-provider", on && "is-on")}
                onClick={() => void switchProvider(p.id)}
                disabled={actionsDisabled}
              >
                <span className="ngd-set-provradio" aria-hidden>
                  {on ? <Check size={10} strokeWidth={2.6} /> : null}
                </span>
                <span className="ngd-set-providertext">
                  <span className="ngd-set-providertitle">{p.label}</span>
                  <span className="ngd-set-providersub">{PROVIDER_HINTS[p.id] ?? "模型渠道"}</span>
                </span>
              </button>
            );
          })}
        </div>
        {busy === "provider" ? (
          <div className="ngd-set-inlinebusy"><Spinner size={13} label="正在切换渠道并写入默认模型……" /></div>
        ) : null}

        {provider === "opencode-go" ? (
          <Banner tone="info">
            当前走 OpenCode Go 套餐（端点 zen/go）。若不想在额度用满后回落到余额扣费，请到 console.opencode.ai 关掉「Use balance」。
          </Banner>
        ) : null}
        {provider === "local" ? (
          <Banner tone="info">
            自定义 API：填你自己的 OpenAI 兼容服务地址、模型名和 Key（本机服务 Key 可留空）。你启动了什么，这里就填什么。
          </Banner>
        ) : null}

        {isLocal ? (
          <div className="ngd-set-formstack">
            <div className="ngd-set-grid2">
              <TextInput
                label="接口地址"
                value={baseUrl}
                onChange={setBaseUrl}
                placeholder="http://127.0.0.1:12345/v1"
                hint="OpenAI 兼容端点，一般以 /v1 结尾。"
              />
              <TextInput
                label="模型名"
                value={model}
                onChange={setModel}
                placeholder="例如 llama-3.1-8b"
                hint="需与 /models 返回的名称一致；留空无法使用。"
              />
            </div>
            <TextInput
              label="API Key（可选）"
              value={apiKeyInput}
              onChange={setApiKeyInput}
              type="password"
              placeholder={snap.hasKey ? `已保存 · ${snap.apiKeyMasked ?? "已配置"}（留空不改动）` : "可留空；本机服务通常不校验"}
              hint="已保存的 Key 只显示掩码；留空不改动，重新填写才会覆盖。Key 存在本机数据库，永不回传明文。"
            />
          </div>
        ) : (
          <div className="ngd-set-formstack">
            <div className="ngd-set-grid2">
              <Field label="模型" hint="各渠道都用这里切换；换渠道会自动落到该渠道默认模型。">
                <select className="ngd-select" value={model} onChange={(e) => setModel(e.target.value)} aria-label="模型">
                  {models.length === 0 ? <option value={model}>{model || "该渠道暂无模型列表"}</option> : null}
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
              </Field>
              <Field label="复核判定模型（可选）" hint="用于结算复核，在当前渠道内选择；留空则跟随主模型。判定失败会自动维持原判。">
                <select
                  className="ngd-select"
                  value={judgeModel}
                  onChange={(e) => setJudgeModel(e.target.value)}
                  aria-label="复核判定模型"
                >
                  <option value="">跟随主模型{modelLabel ? `（${modelLabel}）` : ""}</option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="ngd-set-keyfield">
              <TextInput
                label="本机 API Key"
                value={builtinKeyInput}
                onChange={setBuiltinKeyInput}
                type="password"
                disabled={!hasBridge || busy !== null || reloading}
                placeholder={
                  !hasBridge
                    ? "请在桌面应用中填写"
                    : snap.hasKey
                      ? `${snap.apiKeyMasked ?? "已配置"} · 留空不改动`
                      : `粘贴 ${providerLabel} 的 Key`
                }
                hint={
                  hasBridge
                    ? `填好后直接点「保存并应用」：写入本机 env.local（${envName ?? "对应变量"}）并自动重启本地服务；Key 只留在这台电脑上。`
                    : "当前是网页预览，读不到桌面桥接，无法写入本机 env.local；Key 输入已禁用，请在桌面应用内填写。"
                }
              />
              {!hasBridge ? (
                <Banner tone="info">
                  网页预览模式：读不到桌面桥接，本机 Key 输入已禁用；请在桌面应用内填写并保存。其余模型设置仍可正常保存与测试。
                </Banner>
              ) : null}
              {hasBridge && snap.hasKey ? (
                <div className="ngd-set-keyactions">
                  <span className="ngd-set-note">本机 Key 已写入 env.local，受掩码保护。</span>
                  <button
                    type="button"
                    className="ngd-set-textbtn is-danger"
                    disabled={busy !== null || reloading}
                    onClick={requestClearBuiltinKey}
                  >
                    {busy === "clear" ? "正在清除…" : "清除本机 Key"}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        )}

        <div className="ngd-set-actions">
          <Btn
            tone="gold"
            icon={<Save size={13} strokeWidth={1.9} />}
            loading={busy === "save"}
            disabled={actionsDisabled}
            onClick={() => void saveModel()}
          >
            保存并应用
          </Btn>
          <Btn
            tone="quiet"
            icon={<PlugZap size={13} strokeWidth={1.9} />}
            loading={busy === "test"}
            disabled={actionsDisabled}
            onClick={() => void testModel()}
          >
            测试连接
          </Btn>
          {busy === "test" ? <Spinner size={13} label="正在叩门，最长会等两分钟……" /> : null}
          {busy === "save" ? <Spinner size={13} label="正在写入本机……" /> : null}
        </div>

        {testResult ? (
          testResult.ok ? (
            <Banner tone="success">
              通了。模型 <b className="ngd-set-mono">{testResult.model ?? model}</b> 应答正常，耗时 {testResult.latencyMs ?? 0}ms。
            </Banner>
          ) : (
            <Banner tone="error" onRetry={() => void testModel()}>
              没通：{testResult.error ?? "未知错误"}
            </Banner>
          )
        ) : null}
        {error ? <Banner tone="error">{error}</Banner> : null}
      </section>

      <section className="ngd-panel ngd-set-card ngd-set-keycard" aria-labelledby="ngd-set-key-title">
        <header className="ngd-set-cardhead">
          <div>
            <Kicker text="THE KEY" />
            <h2 id="ngd-set-key-title" className="ngd-set-cardtitle">当前 Key</h2>
          </div>
          <Badge
            tint={snap.hasKey ? "success" : isLocal ? "aqua" : "muted"}
            icon={<ShieldCheck size={10} strokeWidth={1.9} />}
          >
            {snap.hasKey ? "已配置" : isLocal ? "可留空" : "未配置"}
          </Badge>
        </header>
        <div className="ngd-set-keygrid">
          <div>
            <span className="ngd-set-keylabel">来源</span>
            <span className="ngd-set-keyvalue">
              {isLocal ? "本机数据库 · 自定义 API" : `本机 env.local · ${envName ?? "—"}`}
            </span>
          </div>
          <div>
            <span className="ngd-set-keylabel">掩码</span>
            <span className="ngd-set-keyvalue is-mono">{snap.apiKeyMasked ?? "（无）"}</span>
          </div>
        </div>
        <p className="ngd-set-note">
          {isLocal
            ? snap.hasKey
              ? "自定义 API 的 Key 由本机数据库保存，永不回传明文；上面只显示掩码。"
              : "自定义 API 的 Key 可留空（本机环回地址通常不校验）；若服务要求鉴权，请在上方填写并保存。"
            : snap.hasKey
              ? `Key 已写入本机 env.local（${envName ?? "对应环境变量"}），经掩码保护；应用不会上传它。`
              : `还没有可用的 Key。在上方粘贴后点「保存并应用」，或在本机 env.local 中写入 ${envName ?? "对应的环境变量"}。`}
        </p>
      </section>

      <ConfirmDialog
        open={clearOpen}
        kicker="THE KEY"
        title="清除本机 Key？"
        icon={<ShieldCheck size={18} strokeWidth={1.7} />}
        message={`将把 ${envName ?? "对应的环境变量"} 从本机 env.local 中清空，并重启本地服务。之后的对话需要重新配置 Key。`}
        confirmText="清除 Key"
        cancelText="保留"
        tone="danger"
        onCancel={() => setClearOpen(false)}
        onConfirm={() => void clearBuiltinKey()}
      />
    </div>
  );
}
