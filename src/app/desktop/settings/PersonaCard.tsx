"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { useDesktop } from "../context";
import type { UserPersona } from "../types";
import { Badge, Btn, Kicker, Spinner, TextArea, TextInput } from "../ui";
import { Banner } from "./shared";

const EMPTY: UserPersona = { name: "", brief: "", description: "" };

function normalize(raw: Partial<UserPersona> | null | undefined): UserPersona {
  return { name: raw?.name ?? "", brief: raw?.brief ?? "", description: raw?.description ?? "" };
}

export default function PersonaCard() {
  const { toast } = useDesktop();
  const [saved, setSaved] = useState<UserPersona>(EMPTY);
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/user-persona", { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as { persona?: Partial<UserPersona>; error?: string };
      if (seq !== seqRef.current) return;
      if (!res.ok) throw new Error(data.error ?? "没能读到冒险者卡。");
      const p = normalize(data.persona);
      setSaved(p);
      setName(p.name);
      setBrief(p.brief);
      setDescription(p.description);
      setSaveError(null);
    } catch (e) {
      if (seq !== seqRef.current) return;
      const message = e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message : "没能读到冒险者卡，请稍后再试。";
      setLoadError(message);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (busy || loading || !!loadError) return;
    setSaveError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/user-persona", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), brief: brief.trim(), description: description.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; persona?: Partial<UserPersona> };
      if (!res.ok || data.error) {
        const message = data.error ?? "冒险者卡没有保存成功，请稍后再试。";
        setSaveError(message);
        toast(message, "error");
        return;
      }
      const next = normalize(data.persona ?? { name: name.trim(), brief: brief.trim(), description: description.trim() });
      setSaved(next);
      setName(next.name);
      setBrief(next.brief);
      setDescription(next.description);
      toast("冒险者卡已记下。", "success");
    } catch {
      const message = "网络不通，冒险者卡没有保存成功。";
      setSaveError(message);
      toast(message, "error");
    } finally {
      setBusy(false);
    }
  }

  const dirty = name !== saved.name || brief !== saved.brief || description !== saved.description;

  return (
    <section className="ngd-panel ngd-set-card ngd-set-persona" aria-labelledby="ngd-set-persona-title">
      <header className="ngd-set-personahead">
        <Kicker text="THE ADVENTURER" tint="var(--n-aqua)" />
        <div className="ngd-set-personatitle-row">
          <h2 id="ngd-set-persona-title" className="ngd-set-cardtitle">冒险者卡</h2>
          {dirty && !loading && !loadError ? <Badge tint="gold">未保存</Badge> : null}
        </div>
        <p className="ngd-set-lead">关于「你」自己的设定。会长在任务与聊天两个模式里都会知道这些。</p>
      </header>
      {loading ? (
        <div className="ngd-set-personaloading"><Spinner size={16} label="正在翻找冒险者卡……" /></div>
      ) : loadError ? (
        <Banner onRetry={() => void load()}>{loadError}</Banner>
      ) : (
        <>
          <TextInput label="称呼" value={name} onChange={setName} placeholder="会长怎么称呼你" maxLength={40} />
          <TextInput
            label="一句话"
            value={brief}
            onChange={setBrief}
            placeholder="例如：一个想重新开始的夜班程序员"
            maxLength={120}
          />
          <TextArea
            label="背景"
            value={description}
            onChange={setDescription}
            placeholder="想告诉会长的关于你自己的事"
            rows={4}
            maxLength={1000}
            hint="最多 1000 字；留空也可以，会长会照常与你相处。"
          />
          {saveError ? <Banner onRetry={() => void save()} retryLabel="重试保存">{saveError}</Banner> : null}
          <div className="ngd-set-personafoot">
            <Btn
              tone="gold"
              icon={<Check size={13} strokeWidth={2.1} />}
              loading={busy}
              disabled={!dirty}
              onClick={() => void save()}
              full
            >
              保存冒险者卡
            </Btn>
            <p className="ngd-set-note">任务与聊天两模式共用；卡片只保存在本机。</p>
          </div>
        </>
      )}
    </section>
  );
}
