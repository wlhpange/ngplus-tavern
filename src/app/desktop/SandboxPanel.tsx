"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Btn, Modal, Spinner } from "./ui";
import {
  buildSandboxInput,
  type SandboxInputSource,
  type SandboxResult,
} from "@/lib/tavern/scriptSandbox";
import { runSandboxScript } from "@/lib/tavern/scriptSandboxRunner";

/**
 * P2-2 桌面端卡脚本面板（挂在聊天页 HomePage）。
 * - 纯 React 文本渲染脚本名/来源/字符数/hash/预览与结果（不使用 dangerouslySetInnerHTML）；
 * - 每个脚本的权限来自 DB（默认关）；开/关即时 POST 持久化；关闭后不执行；
 * - 运行前重新 GET 最新上下文/权限与 revision，经 buildSandboxInput 收窄后交给隔离 runner；
 * - 脚本成功且返回 patches 才 POST applyPatches；409 仅刷新并提示，不自动覆盖；
 * - 超时/沙箱错误/服务端拒绝都明确展示，且不宣称写入成功。
 */

interface ScriptView {
  id: string;
  name: string;
  sourcePath: string;
  chars: number;
  hash: string;
  preview: string;
  content: string;
  enabled: boolean;
}

interface FieldView {
  key: string;
  label: string;
  kind: string;
  fallback: string;
  source?: string;
  builtin?: boolean;
}

interface ContextView extends SandboxInputSource {
  charName: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  variables: Record<string, string>;
  fields: FieldView[];
  revision: number;
}

interface SandboxPayload {
  ok: true;
  masterId: string;
  masterName?: string;
  scripts: ScriptView[];
  sessionId?: string;
  revision?: number;
  fields?: FieldView[];
  values?: Record<string, string>;
  sources?: Record<string, string>;
  context?: ContextView;
}

interface ApplyResponseBody {
  ok?: boolean;
  error?: string;
  code?: string;
  revision?: number;
  values?: Record<string, string>;
  sources?: Record<string, string>;
  fields?: FieldView[];
  skipped?: string[];
}

interface ApplyInfo {
  status: "applied" | "not_needed" | "conflict" | "rejected";
  message: string;
  applied: number;
  skipped: string[];
}

interface RunOutcome {
  transportOk: boolean;
  elapsedMs?: number;
  result?: SandboxResult;
  error?: string;
  apply?: ApplyInfo;
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function errorText(body: Record<string, unknown> | null, fallback: string): string {
  return body && typeof body.error === "string" && body.error.length > 0
    ? body.error
    : fallback;
}

export default function SandboxPanel({
  masterId,
  sessionId,
  open,
  onClose,
}: {
  masterId: string | null;
  sessionId: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const [data, setData] = useState<SandboxPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, RunOutcome>>({});
  const requestSeq = useRef(0);
  const runEpochRef = useRef(0);

  const fetchSandbox = useCallback(
    async (mid: string, sid: string | null): Promise<SandboxPayload> => {
      let url = "/api/chat/sandbox?masterId=" + encodeURIComponent(mid);
      if (sid) url += "&sessionId=" + encodeURIComponent(sid);
      const res = await fetch(url, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok || !body || body.ok !== true) {
        throw new Error(errorText(body, "读取脚本清单失败，请稍后重试。"));
      }
      return body as unknown as SandboxPayload;
    },
    [],
  );

  const load = useCallback(
    async (preserveError = false) => {
      if (!masterId) return;
      const seq = requestSeq.current + 1;
      requestSeq.current = seq;
      setLoading(true);
      if (!preserveError) setError(null);
      try {
        const payload = await fetchSandbox(masterId, sessionId);
        if (seq !== requestSeq.current) return;
        setData(payload);
      } catch (e) {
        if (seq !== requestSeq.current) return;
        setData(null);
        setError(e instanceof Error ? e.message : "读取脚本清单失败，请稍后重试。");
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [fetchSandbox, masterId, sessionId],
  );

  useEffect(() => {
    runEpochRef.current += 1;
    if (!open) return;
    requestSeq.current += 1;
    setData(null);
    setOutcomes({});
    setError(null);
    setNotice(null);
    setSavingId(null);
    setRunningId(null);
    setLoading(false);
    if (!masterId) return;
    void load();
    return () => {
      requestSeq.current += 1;
    };
  }, [open, masterId, sessionId, load]);

  async function handleToggle(script: ScriptView, enabled: boolean) {
    if (!masterId || savingId !== null || runningId !== null) return;
    const epoch = runEpochRef.current;
    setSavingId(script.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/chat/sandbox", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "setEnabled",
          masterId,
          scriptId: script.id,
          enabled,
        }),
      });
      const body = await readJson(res);
      if (epoch !== runEpochRef.current) return;
      if (!res.ok || !body || body.ok !== true || !Array.isArray(body.scripts)) {
        setError(errorText(body, "保存脚本开关失败，请稍后重试。"));
        return;
      }
      const scripts = body.scripts as ScriptView[];
      setData((prev) => (prev ? { ...prev, scripts } : prev));
      setNotice(
        enabled
          ? "已启用该脚本。运行前请确认你信任它的来源与内容。"
          : "已关闭该脚本；关闭后不会再执行。",
      );
    } catch {
      if (epoch === runEpochRef.current) setError("保存脚本开关失败，请检查网络后重试。");
    } finally {
      if (epoch === runEpochRef.current) setSavingId(null);
    }
  }

  async function handleRun(script: ScriptView) {
    if (!masterId || !sessionId || !data || runningId !== null || savingId !== null) return;
    if (!script.enabled) {
      setError("脚本未启用，不会执行。");
      return;
    }
    const epoch = runEpochRef.current;
    const scriptId = script.id;
    setRunningId(scriptId);
    setError(null);
    setNotice(null);
    const record = (value: RunOutcome): void => {
      if (epoch !== runEpochRef.current) return;
      setOutcomes((prev) => ({ ...prev, [scriptId]: value }));
    };
    try {
      // 运行前取最新上下文/权限/revision；服务端返回的 enabled 仍是 false 则完全不执行。
      let fresh: SandboxPayload;
      try {
        fresh = await fetchSandbox(masterId, sessionId);
      } catch (e) {
        if (epoch === runEpochRef.current) {
          setError(e instanceof Error ? e.message : "读取运行上下文失败，未执行脚本。");
        }
        return;
      }
      if (epoch !== runEpochRef.current) return;
      setData(fresh);
      const freshScript = fresh.scripts.find((item) => item.id === scriptId);
      if (!freshScript || !freshScript.enabled) {
        setError("脚本未启用或已变更，已取消运行。");
        return;
      }
      if (!fresh.context || typeof fresh.revision !== "number") {
        setError("当前会话没有可用的脚本输入上下文，未执行脚本。");
        return;
      }
      const input = buildSandboxInput(fresh.context);
      const transport = await runSandboxScript({
        scriptSource: freshScript.content,
        input,
      });
      if (epoch !== runEpochRef.current) return;
      if (!transport.ok) {
        record({ transportOk: false, error: transport.error });
        return;
      }
      const elapsedMs = transport.elapsedMs;
      const result = transport.result;
      if (!result.ok) {
        record({ transportOk: true, elapsedMs, result, error: result.error });
        return;
      }
      if (result.patches.length === 0) {
        record({
          transportOk: true,
          elapsedMs,
          result,
          apply: {
            status: "not_needed",
            message: "脚本没有修改变量（仅显示文本/日志），未调用写入接口。",
            applied: 0,
            skipped: [],
          },
        });
        return;
      }

      let res: Response;
      try {
        res = await fetch("/api/chat/sandbox", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "applyPatches",
            masterId,
            sessionId,
            scriptId,
            expectedRevision: fresh.revision,
            patches: result.patches,
          }),
        });
      } catch {
        if (epoch === runEpochRef.current) {
          const message = "沙箱结果未能提交（网络错误），变量未被修改。";
          record({
            transportOk: true,
            elapsedMs,
            result,
            apply: { status: "rejected", message, applied: 0, skipped: [] },
          });
          setError(message);
        }
        return;
      }
      const body = (await readJson(res)) as ApplyResponseBody | null;
      if (epoch !== runEpochRef.current) return;

      if (res.status === 409) {
        const message =
          (body && typeof body.error === "string" && body.error) ||
          "变量已被更新，请刷新后重试";
        record({
          transportOk: true,
          elapsedMs,
          result,
          apply: { status: "conflict", message, applied: 0, skipped: [] },
        });
        setError("变量已被其他操作更新，本次沙箱结果没有写入；已刷新为最新状态，请重新运行。");
        await load(true);
        if (epoch === runEpochRef.current) {
          setError("变量已被其他操作更新，本次沙箱结果没有写入；已刷新为最新状态，请重新运行。");
        }
        return;
      }

      if (!res.ok || !body || body.ok !== true) {
        const message = errorText(
          body as Record<string, unknown> | null,
          "服务端拒绝了本次变量写入，变量未被修改。",
        );
        record({
          transportOk: true,
          elapsedMs,
          result,
          apply: { status: "rejected", message, applied: 0, skipped: [] },
        });
        setError(message);
        if (res.status === 403) void load(true);
        return;
      }

      const skipped = Array.isArray(body.skipped)
        ? body.skipped.filter((key): key is string => typeof key === "string")
        : [];
      const applied = Math.max(0, result.patches.length - skipped.length);
      const nextValues = body.values ?? {};
      const nextSources = body.sources ?? {};
      const nextFields = Array.isArray(body.fields) ? body.fields : fresh.fields ?? fresh.context.fields;
      const nextRevision =
        typeof body.revision === "number" ? body.revision : fresh.context.revision;
      setData((prev) => {
        if (!prev) return prev;
        const baseCtx = prev.context ?? fresh.context;
        if (!baseCtx) {
          return {
            ...prev,
            revision: nextRevision,
            values: nextValues,
            sources: nextSources,
            fields: nextFields,
          };
        }
        return {
          ...prev,
          revision: nextRevision,
          values: nextValues,
          sources: nextSources,
          fields: nextFields,
          context: {
            ...baseCtx,
            variables: nextValues,
            fields: nextFields.map((f) => ({
              key: f.key,
              label: f.label,
              kind: f.kind,
              fallback: f.fallback,
              source: f.source,
            })),
            revision: nextRevision,
          },
        };
      });
      const skippedText =
        skipped.length > 0
          ? "；已跳过受保护的用户手动值：" + skipped.join("、")
          : "";
      record({
        transportOk: true,
        elapsedMs,
        result,
        apply: {
          status: "applied",
          message: "已写入 " + applied + " 项变量" + skippedText + "，下一轮聊天/变量面板生效。",
          applied,
          skipped,
        },
      });
      setNotice("已写入 " + applied + " 项变量" + skippedText + "，下一轮生效。");
    } finally {
      if (epoch === runEpochRef.current) setRunningId(null);
    }
  }

  if (!open) return null;
  const busy = loading || savingId !== null || runningId !== null;

  return (
    <Modal
      title="卡内脚本（沙箱）"
      kicker="SCRIPTS / SANDBOX"
      onClose={onClose}
      width={760}
      footer={
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            width: "100%",
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontSize: 11, opacity: 0.6 }}>
            默认关闭 · 仅本机隔离执行 · 写入经服务端二次校验
          </span>
          <span style={{ flex: 1 }} />
          <Btn
            tone="quiet"
            size="sm"
            onClick={() => void load()}
            disabled={!masterId || busy}
          >
            刷新
          </Btn>
          <Btn tone="quiet" size="sm" onClick={onClose}>
            关闭
          </Btn>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {error ? (
          <div role="alert" style={{ color: "#ffb4a8", fontSize: 13 }}>
            {error}
          </div>
        ) : null}
        {notice ? (
          <div role="status" style={{ color: "var(--n-aqua, #7dd3c7)", fontSize: 13 }}>
            {notice}
          </div>
        ) : null}

        {!masterId ? (
          <div style={{ padding: "16px 0", opacity: 0.85 }}>尚未选择角色卡。</div>
        ) : loading ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "24px 0",
              opacity: 0.8,
            }}
          >
            <Spinner size={16} label="读取中" />
            <span>正在读取角色卡脚本与权限…</span>
          </div>
        ) : !data ? (
          <div style={{ padding: "16px 0", opacity: 0.85 }}>
            <div>{error ?? "暂无脚本数据。"}</div>
            <div style={{ marginTop: 10 }}>
              <Btn tone="quiet" size="sm" onClick={() => void load()}>
                重试
              </Btn>
            </div>
          </div>
        ) : (
          <>
            <div
              style={{
                border: "1px solid rgba(255,255,255,0.12)",
                borderRadius: 8,
                padding: 10,
                fontSize: 12,
                lineHeight: 1.7,
                opacity: 0.88,
              }}
            >
              <strong style={{ opacity: 0.95 }}>安全边界</strong>
              <div>
                脚本来自角色卡扩展声明，由第三方作者编写；默认不启用、不执行。启用后只在隐藏
                iframe（仅 allow-scripts，无同源权限）内的 Web Worker 中运行：无网络、无宿主
                DOM、无存储；超时（默认 2 秒）自动终止；唯一能力是提交已注册变量，由服务端再次
                校验后写入当前会话。请只启用你信任的脚本。
             </div>
              <div style={{ marginTop: 6, opacity: 0.8 }}>
                脚本接口：TavernSandbox.input（只读快照）、setVariable / setVariables、display、log；
                仅同步执行（不等待 Promise）；单次最多 16 项变量、每值最多 8000 字符。
              </div>
              {!sessionId ? (
                <div style={{ marginTop: 6, opacity: 0.8 }}>
                  当前没有会话：可以查看并管理开关，进入一段对话后才能运行脚本。
                </div>
              ) : null}
            </div>

            {data.scripts.length === 0 ? (
              <div style={{ padding: "12px 0", opacity: 0.85, fontSize: 13, lineHeight: 1.7 }}>
                这张角色卡没有声明受支持的扩展脚本。只有扩展字段里显式声明的脚本
                （TavernHelper / MVU 等）会出现在这里；普通文本、世界书或正则里的
                script 标签与 JS 片段不会被提取或执行。
              </div>
            ) : (
              data.scripts.map((script) => {
                const outcome = outcomes[script.id];
                const isRunning = runningId === script.id;
                const isSaving = savingId === script.id;
                const previewTruncated = script.chars > script.preview.length;
                return (
                  <div
                    key={script.id}
                    style={{
                      border: "1px solid rgba(255,255,255,0.12)",
                      borderRadius: 8,
                      padding: 10,
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 14 }}>{script.name}</strong>
                      <Badge tint={script.enabled ? "success" : "muted"}>
                        {script.enabled ? "已启用 · 沙箱" : "未启用"}
                      </Badge>
                      <Badge tint="gold">{script.chars} 字符</Badge>
                      <Badge tint="violet">hash {script.hash}</Badge>
                    </div>
                    <div style={{ fontSize: 11, opacity: 0.65 }}>
                      来源：<code style={{ wordBreak: "break-all" }}>{script.sourcePath}</code>
                      <span> · id：</span>
                      <code style={{ wordBreak: "break-all" }}>{script.id}</code>
                    </div>
                    <pre
                      aria-label={"脚本预览（纯文本）：" + script.name}
                      style={{
                        margin: 0,
                        padding: 8,
                        borderRadius: 6,
                        background: "rgba(0,0,0,0.25)",
                        border: "1px solid rgba(255,255,255,0.08)",
                        fontSize: 11,
                        lineHeight: 1.55,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        maxHeight: 140,
                        overflow: "auto",
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                      }}
                    >
                      {script.preview || "（空白）"}
                      {previewTruncated ? "\n…（预览已截断，共 " + script.chars + " 字符）" : ""}
                    </pre>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <label
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          fontSize: 12,
                          opacity: busy && !isSaving ? 0.7 : 1,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={script.enabled}
                          disabled={savingId !== null || runningId !== null || loading}
                          onChange={(e) => void handleToggle(script, e.target.checked)}
                          aria-label={"启用脚本（沙箱）：" + script.name}
                        />
                        启用脚本（沙箱）
                        {isSaving ? <span style={{ opacity: 0.7 }}>保存中…</span> : null}
                      </label>
                      <Btn
                        tone="gold"
                        size="sm"
                        onClick={() => void handleRun(script)}
                        disabled={
                          !script.enabled ||
                          !sessionId ||
                          loading ||
                          runningId !== null ||
                          savingId !== null
                        }
                        loading={isRunning}
                      >
                        运行
                      </Btn>
                      {isRunning ? (
                        <span style={{ fontSize: 11, opacity: 0.7 }}>
                          正在隔离沙箱中运行（超时自动终止）…
                        </span>
                      ) : null}
                      {!sessionId && script.enabled ? (
                        <span style={{ fontSize: 11, opacity: 0.6 }}>
                          需要先进入一段会话才能运行
                        </span>
                      ) : null}
                    </div>

                    {outcome ? (
                      <div
                        style={{
                          borderTop: "1px dashed rgba(255,255,255,0.12)",
                          paddingTop: 8,
                          display: "flex",
                          flexDirection: "column",
                          gap: 6,
                          fontSize: 12,
                        }}
                      >
                        {!outcome.transportOk ? (
                          <div role="alert" style={{ color: "#ffb4a8" }}>
                            运行未完成：{outcome.error || "沙箱未返回结果"}
                          </div>
                        ) : outcome.result && outcome.result.ok ? (
                          <>
                            <div style={{ opacity: 0.7 }}>
                              沙箱已返回（耗时 {outcome.elapsedMs ?? 0} ms）
                            </div>
                            <div>
                              变量更新（{outcome.result.patches.length}）：
                              {outcome.result.patches.length === 0 ? (
                                <span style={{ opacity: 0.7 }}> 无</span>
                              ) : null}
                            </div>
                            {outcome.result.patches.map((patch, index) => (
                              <pre
                                key={patch.key + ":" + index}
                                style={{
                                  margin: 0,
                                  padding: "4px 8px",
                                  borderRadius: 6,
                                  background: "rgba(0,0,0,0.22)",
                                  whiteSpace: "pre-wrap",
                                  wordBreak: "break-word",
                                  fontSize: 12,
                                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                                }}
                              >
                                {patch.key} = {patch.value.length > 200 ? patch.value.slice(0, 200) + "…（截断显示）" : patch.value}
                              </pre>
                            ))}
                            {outcome.result.display.length > 0 ? (
                              <>
                                <div style={{ opacity: 0.7 }}>显示文本</div>
                                <pre
                                  style={{
                                    margin: 0,
                                    padding: "6px 8px",
                                    borderRadius: 6,
                                    background: "rgba(0,0,0,0.22)",
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-word",
                                    maxHeight: 160,
                                    overflow: "auto",
                                    fontFamily: "inherit",
                                  }}
                                >
                                  {outcome.result.display}
                                </pre>
                              </>
                            ) : null}
                            {outcome.result.logs.length > 0 ? (
                              <>
                                <div style={{ opacity: 0.7 }}>
                                  日志（{outcome.result.logs.length} 行）
                                </div>
                                <pre
                                  style={{
                                    margin: 0,
                                    padding: "6px 8px",
                                    borderRadius: 6,
                                    background: "rgba(0,0,0,0.22)",
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-word",
                                    maxHeight: 140,
                                    overflow: "auto",
                                    fontSize: 11,
                                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                                  }}
                                >
                                  {outcome.result.logs.join("\n")}
                                </pre>
                              </>
                            ) : null}
                            {outcome.apply ? (
                              <div
                                role="status"
                                style={{
                                  color:
                                    outcome.apply.status === "applied"
                                      ? "var(--n-aqua, #7dd3c7)"
                                      : outcome.apply.status === "conflict" ||
                                          outcome.apply.status === "rejected"
                                        ? "#ffd38a"
                                        : "rgba(255,255,255,0.7)",
                                  lineHeight: 1.6,
                                }}
                              >
                                {outcome.apply.message}
                              </div>
                            ) : null}
                          </>
                        ) : (
                          <div role="alert" style={{ color: "#ffb4a8", lineHeight: 1.6 }}>
                            脚本执行失败（未写入任何变量）
                            {outcome.elapsedMs !== undefined ? " · 耗时 " + outcome.elapsedMs + " ms" : ""}
                            <div style={{ marginTop: 2, wordBreak: "break-word" }}>
                              {outcome.error || (outcome.result && !outcome.result.ok ? outcome.result.error : "未知错误")}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
