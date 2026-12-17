"use client";

import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Loader2, Plus, Trash2, Wand2, X } from "lucide-react";
import { ATTR_LABEL, KIND_LABEL, itemDisplay } from "@/lib/labels";
import ChatText from "@/components/ChatText";
import { Avatar, Btn, Modal, Spinner, cx, fmtTime } from "./ui";
import type { ApiMessage, Mode, SettlementCardData } from "./types";

const ATTR_COLOR: Record<string, string> = {
  vitality: "var(--n-ember, #e2795e)",
  mind: "#7dacd6",
  willpower: "#b5a0ef",
  will: "#b5a0ef",
  wealth: "#d9b061",
  social: "#df9bbd",
  creativity: "#6fdbd0",
  create: "#6fdbd0",
};

function prettyKind(kind: string): string {
  return KIND_LABEL[kind] ?? kind;
}

// MARK: - Day divider

export function DayDivider({ ts }: { ts: number }) {
  return (
    <div className="ngd-daydiv">
      <span />
      <em>{dayText(ts)}</em>
      <span />
    </div>
  );
}

function dayText(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const same = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, now)) return "今天";
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (same(d, y)) return "昨天";
  if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + "月" + d.getDate() + "日";
  return d.getFullYear() + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日";
}

// MARK: - Message row

export interface MessageRowProps {
  message: ApiMessage;
  avatarURL: string | null;
  masterName: string;
  sceneBusy: boolean;
  canImage: boolean;
  onDelete: (id: string) => void;
  onGenerateScene: (id: string) => void;
  onOpenImage: (url: string) => void;
}

export const MessageRow = memo(function MessageRow({
  message,
  avatarURL,
  masterName,
  sceneBusy,
  canImage,
  onDelete,
  onGenerateScene,
  onOpenImage,
}: MessageRowProps) {
  const mine = message.role === "user";
  const sender = message.sender || (mine ? "你" : masterName);
  const busy = sceneBusy || Boolean(message.generating);
  const showImageAction = canImage && !mine && !message.image;
  return (
    <div className={cx("ngd-msgrow", mine ? "is-user" : "is-master")}>
      {mine ? null : <Avatar name={sender} url={avatarURL} size={28} className="ngd-msgavatar" />}
      <div className="ngd-msgmain">
        <div className="ngd-msgmeta">
          <span className="ngd-msgsender">{sender}</span>
          <span className="ngd-msgtime">{fmtTime(message.createdAt)}</span>
          {!mine && message.generating ? <span className="ngd-msg-generating">在灯下作画</span> : null}
          <button
            type="button"
            className="ngd-msgdele"
            title="删除这条消息"
            aria-label="删除这条消息"
            onClick={() => onDelete(message.id)}
          >
            <Trash2 size={11} strokeWidth={1.7} />
          </button>
        </div>
        <div className="ngd-bubble">
          <ChatText text={message.content} />
        </div>
        {message.image ? (
          <button
            type="button"
            className="ngd-msg-image"
            onClick={() => onOpenImage(message.image as string)}
            title="查看大图"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={message.image} alt="此景配图" loading="lazy" />
          </button>
        ) : null}
        {showImageAction ? (
          <div className={cx("ngd-msg-tools", busy && "is-busy")}>
            {busy ? (
              <span className="ngd-msg-generating"><Loader2 size={11} className="ngd-spin" /> 正在为这一幕作画…</span>
            ) : (
              <button type="button" className="ngd-msg-toolbtn" onClick={() => onGenerateScene(message.id)}>
                <Wand2 size={11} strokeWidth={1.7} /> 为这一幕配图
              </button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
});

// MARK: - Settlement card

const SEAL: Record<string, string> = {
  quest_complete: "契",
  mainline_complete: "契",
  review_adjustment: "核",
  purchase: "购",
  gift: "礼",
  skill_purchase: "星",
  title_grant: "冕",
};

const SettlementRow = memo(function SettlementRow({
  settlement: s,
  fresh,
}: {
  settlement: SettlementCardData;
  fresh?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const kindLabel = prettyKind(s.kind);
  const title = s.questTitle ?? kindLabel;
  const gain = s.xpAwarded >= 0 && s.kind !== "purchase" && s.kind !== "gift" && s.kind !== "skill_purchase";
  const partial = s.completionRatio != null && s.completionRatio < 1;
  const overdue = s.adjustments?.was_overdue === true;
  const rarity = s.adjustments?.rarity === "legendary" ? "传说" : s.adjustments?.rarity === "rare" ? "稀有" : null;
  const itemKey = typeof s.adjustments?.item_key === "string" ? s.adjustments.item_key : null;
  const reason = typeof s.adjustments?.reason === "string" ? s.adjustments.reason : null;
  const attrs = Object.entries(s.attrSplit).filter(([, v]) => v !== 0);
  const hasDetails = attrs.length > 0 || Boolean(rarity) || Boolean(itemKey) || Boolean(reason);
  return (
    <div className={cx("ngd-settle", fresh && "is-fresh")}>
      <div className="ngd-settle-main">
        <div className="ngd-settle-seal">{SEAL[s.kind] ?? "账"}</div>
        <div className="ngd-settle-titlewrap">
          <div className="ngd-settle-title">{title}</div>
          <div className="ngd-settle-meta">
            <span>{kindLabel}</span>
            <span>·</span>
            <span>{fmtTime(s.createdAt)}</span>
            {partial ? <span className="ngd-settle-note">部分完成 {Math.round((s.completionRatio ?? 0) * 100)}%</span> : null}
            {overdue ? <span className="ngd-settle-note is-danger">逾期补结算</span> : null}
          </div>
        </div>
        <div className="ngd-settle-nums">
          {s.xpAwarded !== 0 ? <span className={cx("ngd-num-xp", !gain && "is-down")}>{s.xpAwarded > 0 ? "+" : ""}{s.xpAwarded} XP</span> : null}
          {s.goldAwarded !== 0 ? <span className={cx("ngd-num-gold", s.goldAwarded < 0 && "is-down")}>{s.goldAwarded > 0 ? "+" : ""}{s.goldAwarded} 金币</span> : null}
        </div>
      </div>
      {hasDetails ? (
        <>
          <button type="button" className="ngd-settle-toggle" onClick={() => setOpen((v) => !v)}>
            {open ? "收起明细" : "查看明细"}
            <span className={open ? "is-open" : ""}>⌄</span>
          </button>
          {open ? (
            <div className="ngd-settle-detail">
              {attrs.map(([k, v]) => (
                <span key={k} className="ngd-settle-attr" style={{ color: ATTR_COLOR[k] ?? "var(--n-text)" }}>
                  {ATTR_LABEL[k] ?? k} {v > 0 ? "+" : ""}{v}
                </span>
              ))}
              {rarity ? <span className="ngd-chip">{rarity}品质</span> : null}
              {itemKey ? <span className="ngd-chip">赠礼 · {itemDisplay(itemKey)}</span> : null}
              {reason ? <span className="ngd-chip">备注 · {reason}</span> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
});

export function SettlementRowWrap({ settlement, fresh }: { settlement: SettlementCardData; fresh?: boolean }) {
  return <SettlementRow settlement={settlement} fresh={fresh} />;
}

// MARK: - Composer

export interface ComposerProps {
  mode: Mode;
  busy: boolean;
  onSend: (text: string) => Promise<boolean>;
}

export function Composer({ mode, busy, onSend }: ComposerProps) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 132) + "px";
  }, [text]);

  async function submit() {
    const value = text.trim();
    if (!value || busy || sending) return;
    setSending(true);
    // Clear the box the moment the message is handed off. Waiting for onSend()
    // would keep the sent text sitting in the composer for the whole stream.
    setText("");
    const ok = await onSend(value);
    setSending(false);
    // If the send failed and the user has not started a new draft, give the
    // text back so it is not lost. New drafts typed during the stream win.
    if (!ok) setText((prev) => (prev ? prev : value));
    ref.current?.focus();
  }

  const disabled = busy || sending;
  return (
    <div className="ngd-composer">
      <textarea
        ref={ref}
        className="ngd-composer-input"
        value={text}
        rows={1}
        placeholder={mode === "chat" ? "和会长随便聊聊……" : "和会长说说今天……"}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <button
        type="button"
        className={cx("ngd-sendbtn", disabled && "is-disabled")}
        disabled={disabled || !text.trim()}
        onClick={() => void submit()}
        aria-label="发送"
        title="发送（Enter）"
      >
        {disabled ? <Loader2 size={16} className="ngd-spin" /> : <ArrowUp size={18} strokeWidth={2.1} />}
      </button>
    </div>
  );
}

// MARK: - Greeting editor

export interface GreetingEditorProps {
  masterId: string;
  masterName: string;
  onClose: () => void;
  onSaved: () => void;
}

export function GreetingEditorModal({ masterId, masterName, onClose, onSaved }: GreetingEditorProps) {
  const [first, setFirst] = useState("");
  const [alts, setAlts] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/masters/card?masterId=" + encodeURIComponent(masterId))
      .then((r) => r.json())
      .then((d: { card?: { first_mes?: string; alternate_greetings?: string[] }; error?: string }) => {
        if (cancelled) return;
        if (d.error) { setError(d.error); return; }
        setFirst(d.card?.first_mes ?? "");
        setAlts(d.card?.alternate_greetings ?? []);
      })
      .catch(() => { if (!cancelled) setError("读不到这位会长的卡。"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [masterId]);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/masters/card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ masterId, patch: { first_mes: first, alternate_greetings: alts } }),
      });
      const d = await res.json();
      if (!res.ok || d.error) { setError(d.error ?? "保存失败。"); return; }
      onSaved();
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
      kicker="FIRST WORDS"
      onClose={onClose}
      width={560}
      footer={
        <>
          <Btn tone="ghost" size="sm" onClick={onClose}>取消</Btn>
          <Btn tone="gold" size="sm" loading={saving} onClick={() => void save()}>保存开场白</Btn>
        </>
      }
    >
      <p className="ngd-greeting-note">「{masterName}」见你时说的第一句话。首条是默认；备选会在聊天页「换一条开场白」时轮流使用。</p>
      {loading ? (
        <div style={{ padding: "24px 0" }}><Spinner label="读取中……" /></div>
      ) : (
        <div className="ngd-greeting-form">
          <div>
            <span className="ngd-label">首条开场白</span>
            <textarea className="ngd-textarea" rows={3} value={first} onChange={(e) => setFirst(e.target.value)} placeholder="ta 见到你说的第一句话" />
          </div>
          <span className="ngd-label">备选开场白</span>
          {alts.map((g, i) => (
            <div key={i} className="ngd-greeting-alt">
              <textarea className="ngd-textarea" rows={2} value={g} onChange={(e) => setAlts((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))} placeholder={"备选 " + (i + 1)} />
              <button type="button" className="ngd-msg-toolbtn" title="删掉这条" onClick={() => setAlts((prev) => prev.filter((_, j) => j !== i))}>
                <X size={12} />
              </button>
            </div>
          ))}
          {alts.length < 8 ? (
            <button type="button" className="ngd-greeting-add" onClick={() => setAlts((prev) => [...prev, ""])}>
              <Plus size={12} /> 加一条备选
            </button>
          ) : null}
          {error ? <div className="ngd-inline-error">{error}</div> : null}
        </div>
      )}
    </Modal>
  );
}

export function InlineError({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return (
    <div className="ngd-inline-error">
      <span>{children}</span>
      {onRetry ? <button type="button" onClick={onRetry}>重试</button> : null}
    </div>
  );
}
