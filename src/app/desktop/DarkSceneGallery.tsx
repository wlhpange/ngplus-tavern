"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Images, Trash2 } from "lucide-react";
import { Btn, Kicker, Modal, cx } from "./ui";
import { useDesktop } from "./context";
import type { DarkSceneImage } from "./types";

function fmtWhen(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 暗面时刻相册：该会长跨会话积累的暗面场景图。
 * 图库归属是「会长」而不是某段对话——删除会话不会动这里的图。
 * 支持单张删除、勾选多张删除、全选删除；删除前二次确认。
 */
export function DarkSceneGalleryModal({
  masterId,
  masterName,
  images,
  initialId,
  onClose,
  onDeleted,
}: {
  masterId: string;
  masterName: string;
  images: DarkSceneImage[];
  initialId?: string | null;
  onClose: () => void;
  onDeleted: (ids: string[]) => void;
}) {
  const { confirm, toast } = useDesktop();
  const [activeId, setActiveId] = useState<string | null>(initialId ?? null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = activeId ? images.find((x) => x.id === activeId) ?? null : null;
  const allSelected = images.length > 0 && images.every((x) => selected.has(x.id));
  const selectedCount = selected.size;

  // 图库在外部被刷新/删除后，清掉已不存在的选中项。
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const live = new Set(images.map((img) => img.id));
      const next = new Set(Array.from(prev).filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [images]);

  const toggleSelected = (id: string) => {
    if (busy) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (busy || images.length === 0) return;
    setSelected(allSelected ? new Set() : new Set(images.map((img) => img.id)));
  };

  async function deleteIds(ids: string[]) {
    if (busy) return;
    const list = Array.from(new Set(ids)).filter((id) => images.some((img) => img.id === id));
    if (list.length === 0) return;
    const one = list.length === 1;
    const ok = await confirm({
      title: one ? "删除这张暗面时刻？" : `删除选中的 ${list.length} 张暗面时刻？`,
      message: one
        ? "删除后这张图与它的场景描述都会从暗面时刻图库消失，无法找回。"
        : `删除后这 ${list.length} 张图与它们的场景描述都会从暗面时刻图库消失，无法找回。`,
      confirmText: one ? "删除这张" : `删除 ${list.length} 张`,
      cancelText: "留着",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/chat/dark-scenes", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ masterId, ids: list }),
      });
      const d = (await res.json().catch(() => null)) as {
        ok?: boolean;
        deletedIds?: string[];
        error?: string;
      } | null;
      if (!res.ok || !d?.ok) throw new Error(d?.error ?? "暗面时刻没有删掉，请再试一次。");
      const deleted = Array.isArray(d.deletedIds) ? d.deletedIds : list;
      setSelected((prev) => {
        const next = new Set(prev);
        deleted.forEach((id) => next.delete(id));
        return next;
      });
      if (activeId && deleted.includes(activeId)) setActiveId(null);
      onDeleted(deleted);
      toast(deleted.length > 0 ? `已删除 ${deleted.length} 张暗面时刻。` : "这些图片已经不在图库里了。", deleted.length > 0 ? "success" : "info");
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "暗面时刻没有删掉，请再试一次。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`${masterName} · 暗面时刻`}
      kicker="SIDE B ARCHIVE"
      icon={<Images size={18} strokeWidth={1.7} />}
      width={840}
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          {active ? (
            <Btn
              tone="danger"
              size="sm"
              icon={<Trash2 size={11} strokeWidth={1.8} />}
              disabled={busy}
              onClick={() => void deleteIds([active.id])}
            >
              删除这张
            </Btn>
          ) : null}
          <Btn tone="quiet" size="sm" disabled={busy} onClick={onClose}>收起相册</Btn>
        </>
      }
    >
      {error ? <div className="ngd-darkgallery-error" role="alert">{error}</div> : null}
      {active ? (
        <div className="ngd-darkgallery-view">
          <button type="button" className="ngd-textbtn ngd-darkgallery-back" onClick={() => setActiveId(null)} disabled={busy}>
            <ArrowLeft size={12} /> 回到全部 {images.length} 张
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="ngd-darkgallery-big" src={active.url} alt="暗面场景图" draggable={false} />
          <div className="ngd-darkgallery-meta">
            <Kicker text="暗面时刻" tint="var(--n-rose)" />
            <span>{fmtWhen(active.createdAt)}</span>
          </div>
          <p className="ngd-darkgallery-prompt">{active.prompt}</p>
        </div>
      ) : images.length === 0 ? (
        <div className="ngd-darkgallery-empty">
          <p>这个会长的暗面库还空着。切到暗面，回到聊天右栏点一次「生成当前暗面场景」——每一张都会留在这里，按会长归档，不跟某段对话绑定。</p>
        </div>
      ) : (
        <>
          <p className="ngd-darkgallery-note">
            共 {images.length} 张 · 暗面时刻按会长归档，不属于某一段对话；点一张看大图和当时的描述，勾选可批量删除。
          </p>
          <div className="ngd-darkgallery-toolbar">
            <span className="ngd-darkgallery-selcount" aria-live="polite">
              {selectedCount > 0 ? `已选 ${selectedCount} 张` : "勾选图片后可批量删除"}
            </span>
            <div className="ngd-darkgallery-toolbar-actions">
              <Btn
                tone="ghost"
                size="xs"
                onClick={toggleAll}
                disabled={busy || images.length === 0}
                aria-pressed={allSelected}
              >
                {allSelected ? "取消全选" : "全选"}
              </Btn>
              <Btn
                tone="danger"
                size="xs"
                icon={<Trash2 size={11} strokeWidth={1.8} />}
                disabled={busy || selectedCount === 0}
                loading={busy}
                onClick={() => void deleteIds(Array.from(selected))}
              >
                {selectedCount > 0 ? `删除选中 (${selectedCount})` : "删除选中"}
              </Btn>
            </div>
          </div>
          <div className="ngd-darkgallery-grid">
            {images.map((img, i) => {
              const checked = selected.has(img.id);
              return (
                <div key={img.id} className={cx("ngd-darkgallery-item", checked && "is-selected")}>
                  <button
                    type="button"
                    className="ngd-darkgallery-card"
                    onClick={() => setActiveId(img.id)}
                    title="点击看大图与场景描述"
                  >
                    <span className="ngd-darkgallery-img">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img.url} alt={`${masterName} 的暗面场景图 ${images.length - i}`} loading="lazy" draggable={false} />
                    </span>
                    <span className="ngd-darkgallery-cardmeta">
                      <span>第 {images.length - i} 次</span>
                      <span>{fmtWhen(img.createdAt)}</span>
                    </span>
                    <span className="ngd-darkgallery-cardprompt">{img.prompt}</span>
                  </button>
                  <label className="ngd-darkgallery-check" title="选择这张">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={() => toggleSelected(img.id)}
                      aria-label={`选择第 ${images.length - i} 张暗面时刻`}
                    />
                    <span>选择</span>
                  </label>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Modal>
  );
}
