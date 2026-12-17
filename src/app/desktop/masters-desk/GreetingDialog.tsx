"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, Quote, Trash2 } from "lucide-react";
import type { MasterItem } from "../types";
import { Btn, IconBtn, Modal, Spinner, TextArea } from "../ui";
import { Notice, errorText, readJson } from "./shared";

interface CardPayload {
  first_mes?: string;
  alternate_greetings?: string[];
}

/** 开场白编辑：读 /api/masters/card，保存 first_mes + alternate_greetings。 */
export function GreetingDialog({
  master,
  onClose,
  onSaved,
}: {
  master: MasterItem;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const [first, setFirst] = useState("");
  const [alts, setAlts] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/masters/card?masterId=" + encodeURIComponent(master.id));
      const data = await readJson(res);
      const msg = errorText(data, "");
      if (!res.ok || msg) throw new Error(msg || "读不到这位会长的卡。");
      const card = (data as { card?: CardPayload } | null)?.card;
      setFirst(card?.first_mes ?? "");
      setAlts(Array.isArray(card?.alternate_greetings) ? card.alternate_greetings.slice(0, 8) : []);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "读不到这位会长的卡。");
    } finally {
      setLoading(false);
    }
  }, [master.id]);

  useEffect(() => {
    void load();
  }, [load]);

  function handleClose() {
    if (saving) return;
    onClose();
  }

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/masters/card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          masterId: master.id,
          patch: { first_mes: first, alternate_greetings: alts },
        }),
      });
      const data = await readJson(res);
      const msg = errorText(data, "");
      if (!res.ok || msg) {
        setError(msg || "保存失败。");
        return;
      }
      try {
        await onSaved();
      } catch {
        /* 已经保存成功；刷新名册交给上级处理。 */
      }
      onClose();
    } catch {
      setError("网络不通，保存失败。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="编辑开场白"
      kicker="FIRST WORDS · 会长的第一句话"
      icon={<Quote size={18} strokeWidth={1.7} />}
      onClose={handleClose}
      width={600}
      className="ngd-mst-greet"
      footer={
        <>
          <Btn tone="ghost" size="sm" disabled={saving} onClick={handleClose}>
            取消
          </Btn>
          <Btn
            tone="gold"
            size="sm"
            loading={saving}
            disabled={loading || Boolean(loadError)}
            onClick={() => void save()}
          >
            保存开场白
          </Btn>
        </>
      }
    >
      <p className="ngd-mst-greetnote">
        「{master.name}」见你时说的第一句话。首条是默认；备选会在聊天页「换一条开场白」时轮流使用。
      </p>

      {loading ? (
        <div className="ngd-mst-greetloading">
          <Spinner label="正在翻开这位会长的卡……" />
        </div>
      ) : loadError ? (
        <Notice
          tone="danger"
          action={
            <Btn tone="quiet" size="xs" onClick={() => void load()}>
              重新读取
            </Btn>
          }
        >
          {loadError}
        </Notice>
      ) : (
        <div className="ngd-mst-greetform">
          <TextArea
            label="首条开场白"
            hint="留空则保存为空；聊天时会回到会长卡自带的默认开场白。"
            value={first}
            onChange={(v) => setFirst(v)}
            rows={3}
            maxLength={800}
            placeholder="TA 见到你说的第一句话"
            disabled={saving}
          />

          <div className="ngd-mst-greetalts">
            <div className="ngd-mst-greetalhead">
              <span className="ngd-label">备选开场白</span>
              <span className="ngd-mst-greetalcount">{alts.length} / 8</span>
            </div>
            {alts.length === 0 ? (
              <p className="ngd-mst-greetalempty">
                还没有备选。加一条，聊天页「换一条开场白」时就能轮到它。
              </p>
            ) : null}
            {alts.map((g, i) => (
              <div className="ngd-mst-greetalrow" key={i}>
                <TextArea
                  value={g}
                  onChange={(v) =>
                    setAlts((prev) => prev.map((x, j) => (j === i ? v : x)))
                  }
                  placeholder={"备选开场白 " + (i + 1)}
                  rows={2}
                  maxLength={800}
                  disabled={saving}
                />
                <IconBtn
                  icon={<Trash2 size={13} strokeWidth={1.8} />}
                  label={"删除备选 " + (i + 1)}
                  size={32}
                  disabled={saving}
                  onClick={() => setAlts((prev) => prev.filter((_, j) => j !== i))}
                />
              </div>
            ))}
            {alts.length < 8 ? (
              <button
                type="button"
                className="ngd-mst-addalt"
                disabled={saving}
                onClick={() => setAlts((prev) => [...prev, ""])}
              >
                <Plus size={12} strokeWidth={1.9} />
                加一条备选
              </button>
            ) : null}
            <p className="ngd-hint">最多 8 条备选。保存后，下次换会长或重开会话时生效。</p>
          </div>

          {error ? (
            <Notice tone="danger" onDismiss={() => setError(null)}>
              {error}
            </Notice>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
