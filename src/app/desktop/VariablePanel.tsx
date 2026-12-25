"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Btn, Modal, Spinner } from "./ui";
import { MAX_VARIABLE_VALUE_LENGTH } from "@/lib/tavern/variables";

/**
 * P2-1 独立会话变量面板（未挂载：主模型之后在 HomePage / ReplyControls 接入）。
 * 纯 React 文本渲染（textarea 值由 React 转义，不使用 dangerouslySetInnerHTML）。
 */
export default function VariablePanel({
  sessionId,
  open,
  onClose,
}: {
  sessionId: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const [data, setData] = useState<VariablesPayload | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    if (!sessionId) return;
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/chat/variables?sessionId=${encodeURIComponent(sessionId)}`,
        { cache: "no-store" },
      );
      const body = (await res.json().catch(() => null)) as ApiBody | null;
      if (seq !== requestSeq.current) return;
      if (!res.ok || !body || body.ok !== true) {
        setError(body?.error || "读取会话变量失败，请稍后重试。");
        setData(null);
        return;
      }
      const payload = body as VariablesPayload;
      setData(payload);
      setDrafts({ ...payload.values });
    } catch {
      if (seq !== requestSeq.current) return;
      setError("无法读取会话变量，请检查网络后重试。");
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!open) return;
    if (!sessionId) {
      requestSeq.current += 1;
      setData(null);
      setDrafts({});
      setError(null);
      setNotice(null);
      setLoading(false);
      return;
    }
    setData(null);
    setDrafts({});
    setError(null);
    setNotice(null);
    void load();
    return () => {
      requestSeq.current += 1;
    };
  }, [open, sessionId, load]);

  function applyPayload(body: ApiBody) {
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        revision: typeof body.revision === "number" ? body.revision : prev.revision,
        fields: Array.isArray(body.fields) ? body.fields : prev.fields,
        values: body.values ?? prev.values,
        sources: body.sources ?? prev.sources,
      };
    });
    if (body.values) setDrafts({ ...body.values });
  }

  async function handleSave() {
    if (!sessionId || !data || saving || resetting) return;
    const patches = data.fields
      .filter((f) => (drafts[f.key] ?? "") !== (data.values[f.key] ?? ""))
      .map((f) => ({ key: f.key, value: drafts[f.key] ?? "" }));
    if (patches.length === 0) {
      setNotice("没有改动需要保存。");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/chat/variables", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId,
          expectedRevision: data.revision,
          patches,
        }),
      });
      const body = (await res.json().catch(() => null)) as ApiBody | null;
      if (res.status === 409) {
        await load();
        setError(body?.error || "变量已被更新，请刷新后重试");
        setNotice("已刷新为最新值，请重新编辑后再保存。");
        return;
      }
      if (!res.ok || !body || body.ok !== true) {
        setError(body?.error || "保存失败，请稍后重试。");
        return;
      }
      applyPayload(body);
      setNotice("已保存。");
    } catch {
      setError("保存失败，请检查网络后重试。");
    } finally {
      setSaving(false);
    }
  }

  async function handleResetAll() {
    if (!sessionId || !data || saving || resetting) return;
    setResetting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/chat/variables", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId,
          expectedRevision: data.revision,
          action: "resetAll",
        }),
      });
      const body = (await res.json().catch(() => null)) as ApiBody | null;
      if (res.status === 409) {
        await load();
        setError(body?.error || "变量已被更新，请刷新后重试");
        setNotice("已刷新为最新值，请重新编辑后再保存。");
        return;
      }
      if (!res.ok || !body || body.ok !== true) {
        setError(body?.error || "重置失败，请稍后重试。");
        return;
      }
      applyPayload(body);
      setNotice("已重置全部变量。");
    } catch {
      setError("重置失败，请检查网络后重试。");
    } finally {
      setResetting(false);
    }
  }

  if (!open) return null;
  const busy = saving || resetting;

  return (
    <Modal
      title="会话变量"
      kicker="STATUS / VARIABLES"
      onClose={onClose}
      width={720}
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
          <Btn
            tone="danger"
            size="sm"
            onClick={() => void handleResetAll()}
            disabled={!data || busy}
            loading={resetting}
          >
            重置全部
          </Btn>
          <span style={{ flex: 1 }} />
          <Btn tone="quiet" size="sm" onClick={onClose}>
            关闭
          </Btn>
          <Btn
            tone="gold"
            size="sm"
            onClick={() => void handleSave()}
            disabled={!data || busy}
            loading={saving}
          >
            保存改动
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

        {loading ? (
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
            <span>正在读取会话变量…</span>
          </div>
        ) : null}

        {!loading && !data ? (
          <div style={{ padding: "16px 0", opacity: 0.85 }}>
            <div>{!sessionId ? "尚未选择会话。" : (error ?? "暂无变量数据。")}</div>
            <div style={{ marginTop: 10 }}>
              <Btn tone="quiet" size="sm" onClick={() => void load()}>
                重试
              </Btn>
            </div>
          </div>
        ) : null}

        {!loading && data ? (
          data.fields.length === 0 ? (
            <div style={{ padding: "16px 0", opacity: 0.8 }}>
              这个会话还没有可用的变量字段。
            </div>
          ) : (
            <>
              <p style={{ margin: 0, fontSize: 12, opacity: 0.7, lineHeight: 1.6 }}>
                变量按会话保存，只影响当前对话。修改后点「保存改动」；重置会清空本会话的全部变量。
              </p>
              {data.fields.map((field) => {
                const valueSource = data.sources[field.key] ?? "default";
                const changed = (drafts[field.key] ?? "") !== (data.values[field.key] ?? "");
                return (
                  <div
                    key={field.key}
                    style={{
                      border: "1px solid rgba(255,255,255,0.12)",
                      borderRadius: 8,
                      padding: 10,
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <label
                        htmlFor={`variable-${field.key}`}
                        style={{ fontWeight: 600 }}
                      >
                        {field.label}
                      </label>
                      <code style={{ fontSize: 11, opacity: 0.65 }}>
                        {`{{${field.key}}}`}
                      </code>
                      <Badge tint={field.source === "builtin" ? "gold" : "aqua"}>
                        {field.source === "builtin" ? "状态栏" : "卡字段"}
                      </Badge>
                      {valueSource === "user" ? (
                        <Badge tint="violet">用户手动</Badge>
                      ) : null}
                      {changed ? <Badge tint="muted">未保存</Badge> : null}
                    </div>
                    <textarea
                      id={`variable-${field.key}`}
                      className="ngd-textarea"
                      aria-label={`${field.label}（${field.key}）`}
                      value={drafts[field.key] ?? ""}
                      rows={field.kind === "text" ? 2 : 4}
                      maxLength={MAX_VARIABLE_VALUE_LENGTH}
                      disabled={busy}
                      spellCheck={false}
                      onChange={(e) => {
                        const next = e.target.value;
                        setDrafts((prev) => ({ ...prev, [field.key]: next }));
                      }}
                      style={{ width: "100%" }}
                    />
                    <div style={{ fontSize: 11, opacity: 0.55 }}>
                      {field.kind === "html-list"
                        ? "HTML 列表片段（<li>…</li>）"
                        : field.kind === "html-block"
                          ? "HTML 块片段"
                          : "文本"}
                      {valueSource === "model"
                        ? " · 来自模型状态栏"
                        : valueSource === "snapshot"
                          ? " · 来自旧快照迁移"
                          : valueSource === "user"
                            ? " · 已手动修改"
                            : ""}
                    </div>
                  </div>
                );
              })}
            </>
          )
        ) : null}
      </div>
    </Modal>
  );
}

interface VariableFieldView {
  key: string;
  label: string;
  kind: "text" | "html-list" | "html-block";
  fallback: string;
  source: "builtin" | "card";
  builtin: boolean;
}

interface VariablesPayload {
  ok: true;
  sessionId: string;
  revision: number;
  fields: VariableFieldView[];
  values: Record<string, string>;
  sources: Record<string, string>;
}

interface ApiBody {
  ok?: boolean;
  error?: string;
  code?: string;
  revision?: number;
  fields?: VariableFieldView[];
  values?: Record<string, string>;
  sources?: Record<string, string>;
}
