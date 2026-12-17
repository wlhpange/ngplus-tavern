"use client";

import { useEffect, useState } from "react";
import {
  BookOpen,
  Brain,
  ChevronRight,
  History,
  Image as ImageIcon,
  Info,
  LockKeyhole,
  MoonStar,
  Users,
  type LucideIcon,
} from "lucide-react";
import { playCue, setSoundEnabled, soundEnabled } from "@/lib/audio";
import { useDesktop } from "../context";
import type { PageKey, SettingsState } from "../types";
import { Badge, Kicker, Spinner, Toggle } from "../ui";
import AppearanceCard from "./AppearanceCard";
import PersonaCard from "./PersonaCard";
import { Banner, ConfirmDialog, settingsAction } from "./shared";

const PATH_ROWS: { page: PageKey; title: string; hint: string; icon: LucideIcon }[] = [
  { page: "masters", title: "更换会长", hint: "各自好感 · 各自记忆书", icon: Users },
  { page: "worldbook", title: "世界书", hint: "角色设定 · 会长专属", icon: BookOpen },
  { page: "memory", title: "记忆书", hint: "长期记忆 · 永久 / 每段对话", icon: Brain },
  { page: "records", title: "聊天记录", hint: "协会旧档案 · 可搜索", icon: History },
];

export default function GeneralPane({ initial }: { initial: SettingsState }) {
  const { navigate, toast, refreshShell, masters, activeMasterId, activeMaster, rpEnabled } = useDesktop();
  const [sound, setSound] = useState(true);
  const [chatMasterId, setChatMasterId] = useState(initial.chatMasterId ?? "");
  const [effectiveChatId, setEffectiveChatId] = useState<string | null>(
    initial.chatMasterEffectiveId ?? initial.activeMasterId ?? null,
  );
  const [chatBusy, setChatBusy] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [rpOn, setRpOn] = useState(initial.rp?.enabled === true);
  const [rpBusy, setRpBusy] = useState(false);
  const [rpError, setRpError] = useState<string | null>(null);
  const [rpConfirmOpen, setRpConfirmOpen] = useState(false);

  useEffect(() => {
    setSound(soundEnabled());
  }, []);

  function toggleSound(next: boolean) {
    setSound(next);
    setSoundEnabled(next);
    if (next) playCue("button");
    toast(next ? "音效已开启。" : "音效已关闭。", next ? "success" : "info");
  }

  const masterBriefs = initial.masters && initial.masters.length > 0
    ? initial.masters
    : masters.map((m) => ({ id: m.id, name: m.name }));
  const taskMaster =
    masters.find((m) => m.id === initial.activeMasterId) ??
    (activeMasterId ? masters.find((m) => m.id === activeMasterId) : undefined) ??
    activeMaster;
  const taskMasterName = taskMaster?.name ?? "当前任务会长";
  const effectiveName =
    masterBriefs.find((m) => m.id === effectiveChatId)?.name ??
    masters.find((m) => m.id === effectiveChatId)?.name ??
    taskMasterName;

  async function changeChatMaster(nextValue: string) {
    if (chatBusy || nextValue === chatMasterId) return;
    const prev = chatMasterId;
    setChatMasterId(nextValue);
    setChatBusy(true);
    setChatError(null);
    try {
      const { httpOk, data } = await settingsAction({ action: "saveChatMaster", chatMasterId: nextValue || null });
      if (!httpOk || data.error) {
        setChatMasterId(prev);
        const message = data.error ?? "聊天模式会长没有保存成功，请稍后再试。";
        setChatError(message);
        toast(message, "error");
        return;
      }
      setChatMasterId(data.chatMasterId ?? nextValue);
      setEffectiveChatId(data.chatMasterEffectiveId ?? (nextValue || initial.activeMasterId || null));
      await refreshShell();
      toast("聊天模式会长已更新。", "success");
    } catch {
      setChatMasterId(prev);
      const message = "网络不通，聊天模式会长没有保存成功。";
      setChatError(message);
      toast(message, "error");
    } finally {
      setChatBusy(false);
    }
  }

  async function applyRp(next: boolean) {
    setRpBusy(true);
    setRpError(null);
    try {
      const { httpOk, data } = await settingsAction({ action: "saveRp", rpEnabled: next });
      if (!httpOk || data.error) {
        const message = data.error ?? "R18 设置没有保存成功，请稍后再试。";
        setRpError(message);
        toast(message, "error");
        return;
      }
      const saved = data.rp?.enabled === true;
      setRpOn(saved);
      await refreshShell();
      toast(
        saved ? "R18 内容已开启；暗面肖像已可在主厅与会长卡显示。" : "R18 内容已关闭；已切回常服肖像。",
        saved ? "gold" : "info",
      );
    } catch {
      const message = "网络不通，R18 设置没有保存成功。";
      setRpError(message);
      toast(message, "error");
    } finally {
      setRpBusy(false);
    }
  }

  async function toggleRp(next: boolean) {
    if (rpBusy) return;
    if (!next) {
      await applyRp(false);
      return;
    }
    setRpConfirmOpen(true);
  }

  return (
    <div className="ngd-set-pane ngd-set-general">
      <AppearanceCard />
      <div className="ngd-set-cols">
        <div className="ngd-set-col">
          <section className="ngd-panel ngd-set-card" aria-labelledby="ngd-set-guild-title">
            <header className="ngd-set-cardhead">
              <div>
                <Kicker text="THE GUILD" />
                <h2 id="ngd-set-guild-title" className="ngd-set-cardtitle">协会的路径</h2>
              </div>
            </header>
            <div className="ngd-set-navlist">
              {PATH_ROWS.map((row) => {
                const Icon = row.icon;
                return (
                  <button
                    key={row.page}
                    type="button"
                    className="ngd-set-navrow"
                    onClick={() => navigate(row.page)}
                  >
                    <span className="ngd-set-navicon" aria-hidden><Icon size={14} strokeWidth={1.7} /></span>
                    <span className="ngd-set-navtitle">{row.title}</span>
                    <span className="ngd-set-navhint">{row.hint}</span>
                    <ChevronRight size={13} strokeWidth={1.8} className="ngd-set-navarrow" aria-hidden />
                  </button>
                );
              })}
            </div>
            <hr className="ngd-set-hr" />
            <div className="ngd-set-master">
              <div className="ngd-set-mastertext">
                <label className="ngd-set-masterlabel" htmlFor="ngd-set-chat-master">
                  <MoonStar size={12} strokeWidth={1.7} aria-hidden />
                  <span>聊天模式会长</span>
                </label>
                <p className="ngd-set-note">
                  酒馆（聊天）模式用哪位会长。任务模式与历史归属不受影响；两者相同时共享同一本记忆书。
                </p>
              </div>
              <select
                id="ngd-set-chat-master"
                className="ngd-select ngd-set-masterselect"
                value={chatMasterId}
                disabled={chatBusy}
                onChange={(e) => void changeChatMaster(e.target.value)}
                aria-label="聊天模式会长"
              >
                <option value="">跟随任务会长</option>
                {masterBriefs.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
            </div>
            {chatError ? <Banner>{chatError}</Banner> : null}
            <div className="ngd-set-effective">
              <Badge tint="aqua" icon={<MoonStar size={10} strokeWidth={1.9} />}>当前生效 · {effectiveName}</Badge>
              {chatBusy ? (
                <Spinner size={12} label="正在记下……" />
              ) : (
                <span className="ngd-set-effective-note">{chatMasterId ? "聊天模式专用" : "跟随任务会长"}</span>
              )}
            </div>
          </section>

          <section className="ngd-panel ngd-set-card" aria-labelledby="ngd-set-prefs-title">
            <header>
              <Kicker text="PREFERENCES" tint="var(--n-aqua)" />
              <h2 id="ngd-set-prefs-title" className="ngd-set-cardtitle">偏好</h2>
            </header>
            <Toggle
              checked={sound}
              onChange={toggleSound}
              label="音效"
              hint="木叩、铜币与蜡封的轻响。关掉后，协会安静如夜。"
              tint="var(--n-gold)"
            />
            <hr className="ngd-set-hr" />
            <div className="ngd-set-inforow">
              <span className="ngd-set-inforow-icon" aria-hidden><ImageIcon size={14} strokeWidth={1.7} /></span>
              <div className="ngd-set-inforow-text">
                <span className="ngd-set-inforow-title">夜航肖像</span>
                <span className="ngd-set-note">
                  主厅与会长卡使用大幅立绘。暗面肖像只在 R18 开启时显示，可在「会长们 → 肖像」上传或更换。
                </span>
              </div>
              <Badge tint={rpEnabled ? "rose" : "muted"}>{rpEnabled ? "暗面可见" : "仅常服"}</Badge>
            </div>
          </section>

          <section className="ngd-panel ngd-set-card ngd-set-rp" aria-labelledby="ngd-set-rp-title">
            <header className="ngd-set-cardhead">
              <div>
                <Kicker text="THE HIDDEN DOOR" tint="var(--n-danger)" />
                <h2 id="ngd-set-rp-title" className="ngd-set-cardtitle">暗门 · R18 内容</h2>
              </div>
              <Badge tint={rpOn ? "danger" : "muted"} icon={<LockKeyhole size={10} strokeWidth={1.9} />}>
                {rpOn ? "已开启" : "未开启"}
              </Badge>
            </header>
            <Toggle
              checked={rpOn}
              onChange={(next) => void toggleRp(next)}
              label="R18 内容与暗面肖像"
              hint="开启前会再确认一次。关闭后，主厅与会长卡立即切回常服肖像。"
              tint="var(--n-danger)"
              disabled={rpBusy}
            />
            {rpError ? <Banner>{rpError}</Banner> : null}
            <p className="ngd-set-note">
              开启后，酒馆模式会注入更直白的成人向准则，配图提炼也会如实定格；主厅与会长卡使用的「暗面肖像」只在这时显示。请确认你已成年，并愿意把这些内容保存在本机。
            </p>
          </section>

          <div className="ngd-set-footnote">
            <Info size={11} strokeWidth={1.8} aria-hidden />
            <span>协会的规矩只在本机保存；模型 Key 不会上传，也不会写进聊天记录。</span>
          </div>
        </div>

        <div className="ngd-set-col ngd-set-persona-col">
          <PersonaCard />
        </div>
      </div>

      <ConfirmDialog
        open={rpConfirmOpen}
        kicker="THE HIDDEN DOOR"
        title="开启 R18 内容？"
        icon={<LockKeyhole size={18} strokeWidth={1.7} />}
        message="开启后，酒馆（聊天）模式会使用更直白的成人向描写准则，情景配图也不再审查；主厅与会长卡的「暗面肖像」只在这时显示。请确认你已成年，并愿意把这些内容保存在本机。"
        confirmText="确认开启"
        cancelText="暂不开启"
        tone="danger"
        onCancel={() => setRpConfirmOpen(false)}
        onConfirm={() => {
          setRpConfirmOpen(false);
          void applyRp(true);
        }}
      />
    </div>
  );
}
