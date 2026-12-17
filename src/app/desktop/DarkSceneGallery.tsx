"use client";

import { useState } from "react";
import { ArrowLeft, Images } from "lucide-react";
import { Btn, Kicker, Modal } from "./ui";
import type { DarkSceneImage } from "./types";

function fmtWhen(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 暗面时刻相册：该会长跨会话积累的所有暗面场景图。
 * 每张都保留当时的严格场景描述；点击可看大图 + 描述。
 */
export function DarkSceneGalleryModal({
  masterName,
  images,
  initialId,
  onClose,
}: {
  masterName: string;
  images: DarkSceneImage[];
  initialId?: string | null;
  onClose: () => void;
}) {
  const [activeId, setActiveId] = useState<string | null>(initialId ?? null);
  const active = activeId ? images.find((x) => x.id === activeId) ?? null : null;

  return (
    <Modal
      title={`${masterName} · 暗面时刻`}
      kicker="SIDE B ARCHIVE"
      icon={<Images size={18} strokeWidth={1.7} />}
      width={840}
      onClose={onClose}
      footer={<Btn tone="quiet" size="sm" onClick={onClose}>收起相册</Btn>}
    >
      {active ? (
        <div className="ngd-darkgallery-view">
          <button type="button" className="ngd-textbtn ngd-darkgallery-back" onClick={() => setActiveId(null)}>
            <ArrowLeft size={12} /> 回到全部 {images.length} 张
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="ngd-darkgallery-big" src={active.url} alt="暗面场景图" draggable={false} />
          <div className="ngd-darkgallery-meta">
            <Kicker text="当前这一幕的暗面" tint="var(--n-rose)" />
            <span>{fmtWhen(active.createdAt)}</span>
          </div>
          <p className="ngd-darkgallery-prompt">{active.prompt}</p>
        </div>
      ) : images.length === 0 ? (
        <div className="ngd-darkgallery-empty">
          <p>相册还空着。切到暗面，回到聊天右栏点一次「生成当前暗面场景」——每一张都会留在这里。</p>
        </div>
      ) : (
        <>
          <p className="ngd-darkgallery-note">
            共 {images.length} 张 · 每一张都是当时那幕的定格；点一张可以看大图和那一幕的描述。
          </p>
          <div className="ngd-darkgallery-grid">
            {images.map((img, i) => (
              <button
                key={img.id}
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
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}
