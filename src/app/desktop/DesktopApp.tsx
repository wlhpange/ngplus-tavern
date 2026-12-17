"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./desktop.css";
import "./DesktopOverlays.css";
import { useDesktop, DesktopContext, type DesktopContextValue } from "./context";
import type {
  CeremonyEvent,
  CharacterData,
  ConfirmOptions,
  MasterItem,
  OnboardingState,
  PageKey,
  PromptOptions,
  SettingsState,
  SettingsTab,
  ToastItem,
  ToastKind,
} from "./types";
import { BrandMark, Btn } from "./ui";
import Sidebar, { NAV_GROUPS } from "./Sidebar";
import GateScreen from "./GateScreen";
import { CeremonyLayer, CommandPalette, ConfirmHost, LightboxOverlay, PromptHost, ToastStack, type ConfirmRequest, type PromptRequest } from "./DesktopOverlays";
import HomePage from "./HomePage";
import QuestsPage from "./QuestsPage";
import CharacterPage from "./CharacterPage";
import ShopPage from "./ShopPage";
import SkillsPage from "./SkillsPage";
import WorldbookPage from "./WorldbookPage";
import MemoryPage from "./MemoryPage";
import RecordsPage from "./RecordsPage";
import MastersPage from "./MastersPage";
import SettingsPage from "./SettingsPage";

const DEFAULT_SCALE = 1.18;
const MIN_SCALE = 1.0;
const MAX_SCALE = 1.4;
const SCALE_KEY = "ngplus.desktop.textScale";
const PAGES: PageKey[] = ["home", "quests", "character", "shop", "skills", "worldbook", "memory", "records", "masters", "settings"];
const TABS: SettingsTab[] = ["general", "model", "image", "data"];

function clampScale(v: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(v * 100) / 100));
}

function parseRoute(): { page: PageKey; tab: SettingsTab } {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const [p, t] = raw.split("/");
  const q = new URLSearchParams(window.location.search);
  const pageParam = q.get("page") ?? p;
  const tabParam = q.get("tab") ?? t;
  const page = PAGES.includes(pageParam as PageKey) ? (pageParam as PageKey) : "home";
  const tab = TABS.includes(tabParam as SettingsTab) ? (tabParam as SettingsTab) : "general";
  return { page, tab };
}

function buildHash(page: PageKey, tab: SettingsTab): string {
  return page === "settings" ? `#/settings/${tab}` : `#/${page}`;
}

function gcPage(page: PageKey, tab: SettingsTab) {
  switch (page) {
    case "home": return <HomePage />;
    case "quests": return <QuestsPage />;
    case "character": return <CharacterPage />;
    case "shop": return <ShopPage />;
    case "skills": return <SkillsPage />;
    case "worldbook": return <WorldbookPage />;
    case "memory": return <MemoryPage />;
    case "records": return <RecordsPage />;
    case "masters": return <MastersPage />;
    case "settings": return <SettingsPage key={tab} />;
  }
}

interface Star {
  left: number;
  top: number;
  size: number;
  warm: boolean;
  bright: boolean;
  delay: number;
  duration: number;
}

function makeStars(): Star[] {
  const out: Star[] = [];
  let s = 20261217;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < 76; i++) {
    out.push({
      left: rnd() * 100,
      top: rnd() * 100,
      size: 1 + rnd() * 1.5,
      warm: rnd() > 0.72,
      bright: i % 11 === 0,
      delay: rnd() * 6,
      duration: 3.6 + rnd() * 3.8,
    });
  }
  return out;
}

function Backdrop() {
  const stars = useMemo(makeStars, []);
  return (
    <div className="ngd-bg" aria-hidden>
      {stars.map((st, i) => (
        <span
          key={i}
          className={`ngd-star ${st.warm ? "is-warm" : ""} ${st.bright ? "is-bright" : ""}`}
          style={{
            left: `${st.left}%`,
            top: `${st.top}%`,
            width: st.size,
            height: st.size,
            animationDelay: `${st.delay}s`,
            ["--tw-d" as string]: `${st.duration}s`,
            ["--tw-delay" as string]: `${st.delay}s`,
          }}
        />
      ))}
      <span className="ngd-meteor" />
    </div>
  );
}

export default function DesktopApp() {
  const [mounted, setMounted] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null);
  const [gatePassed, setGatePassed] = useState(false);

  const [masters, setMasters] = useState<MasterItem[]>([]);
  const [activeMasterId, setActiveMasterId] = useState<string | null>(null);
  const [intimacyLabel, setIntimacyLabel] = useState("初识");
  const [settings, setSettings] = useState<SettingsState | null>(null);
  const [character, setCharacter] = useState<CharacterData | null>(null);

  const [page, setPage] = useState<PageKey>("home");
  const [settingsTab, setSettingsTabState] = useState<SettingsTab>("general");

  const [uiScale, setUiScaleState] = useState(DEFAULT_SCALE);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [promptReq, setPromptReq] = useState<PromptRequest | null>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [ceremony, setCeremony] = useState<CeremonyEvent | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const toastSeq = useRef(0);
  const toastTimers = useRef<number[]>([]);

  const toast = useCallback((text: string, kind: ToastKind = "info") => {
    const id = ++toastSeq.current;
    setToasts((t) => [...t.filter((x) => x.text !== text).slice(-2), { id, text, kind }]);
    const timer = window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200);
    toastTimers.current.push(timer);
  }, []);

  useEffect(() => {
    return () => {
      toastTimers.current.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  const loadShell = useCallback(async () => {
    const [onRes, mRes, sRes, cRes] = await Promise.all([
      fetch("/api/onboarding/state", { cache: "no-store" }),
      fetch("/api/masters", { cache: "no-store" }),
      fetch("/api/settings", { cache: "no-store" }),
      fetch("/api/character", { cache: "no-store" }),
    ]);
    if (!onRes.ok || !mRes.ok) throw new Error("内置服务没有应答。");
    const on = (await onRes.json()) as OnboardingState;
    const m = (await mRes.json()) as { masters: MasterItem[]; activeMasterId: string | null; intimacyLabel?: string };
    const s = (await sRes.json()) as SettingsState;
    const c = cRes.ok ? ((await cRes.json()) as CharacterData) : null;
    setOnboarding(on);
    setMasters(m.masters ?? []);
    setActiveMasterId(m.activeMasterId ?? null);
    setIntimacyLabel(m.intimacyLabel ?? "初识");
    setSettings(s);
    setCharacter(c);
  }, []);

  const refreshShell = useCallback(async () => {
    try {
      await loadShell();
    } catch {
      toast("设置已保存，但刷新协会状态时出了点状况。", "error");
    }
  }, [loadShell, toast]);

  const navigate = useCallback((target: PageKey) => {
    setPage(target);
    setPaletteOpen(false);
    const hash = buildHash(target, settingsTab);
    if (window.location.hash !== hash) window.history.pushState(null, "", hash);
  }, [settingsTab]);

  const openSettings = useCallback((tab: SettingsTab = "general") => {
    setSettingsTabState(tab);
    setPage("settings");
    setPaletteOpen(false);
    const hash = buildHash("settings", tab);
    if (window.location.hash !== hash) window.history.pushState(null, "", hash);
  }, []);

  const setSettingsTab = useCallback((tab: SettingsTab) => {
    setSettingsTabState(tab);
    const hash = buildHash("settings", tab);
    if (window.location.hash !== hash) window.history.replaceState(null, "", hash);
  }, []);

  const setUiScale = useCallback((value: number) => {
    const clamped = clampScale(value);
    setUiScaleState(clamped);
    window.localStorage.setItem(SCALE_KEY, String(clamped));
  }, []);

  const nudgeScale = useCallback((delta: number) => {
    setUiScaleState((prev) => {
      const next = clampScale(prev + delta);
      window.localStorage.setItem(SCALE_KEY, String(next));
      toast(`界面字号 ${Math.round(next * 100)}%`, "gold");
      return next;
    });
  }, [toast]);

  const resetScale = useCallback(() => {
    setUiScaleState(DEFAULT_SCALE);
    window.localStorage.setItem(SCALE_KEY, String(DEFAULT_SCALE));
    toast("界面字号恢复到 118%", "gold");
  }, [toast]);

  const confirm = useCallback((opts: ConfirmOptions) => new Promise<boolean>((resolve) => {
    setConfirmReq({ ...opts, resolve: (value: boolean) => { setConfirmReq(null); resolve(value); } });
  }), []);

  const prompt = useCallback((opts: PromptOptions) => new Promise<string | null>((resolve) => {
    setPromptReq({ ...opts, resolve: (value: string | null) => { setPromptReq(null); resolve(value); } });
  }), []);

  const openLightbox = useCallback((url: string) => setLightbox(url), []);

  const completeOnboarding = useCallback(async () => {
    try {
      await fetch("/api/onboarding/complete", { method: "POST" });
    } catch {
      /* 即使这一步失败，后续仍可继续使用 */
    }
    await loadShell();
    navigate("home");
  }, [loadShell, navigate]);

  // Boot: parse hash, read local preferences, load shell.
  useEffect(() => {
    setMounted(true);
    if (typeof window === "undefined") return;
    const route = parseRoute();
    setPage(route.page);
    setSettingsTabState(route.tab);
    const q = new URLSearchParams(window.location.search);
    const qScale = Number(q.get("scale"));
    const saved = Number(window.localStorage.getItem(SCALE_KEY));
    if (Number.isFinite(qScale) && qScale > 0) setUiScaleState(clampScale(qScale));
    else if (Number.isFinite(saved) && saved > 0) setUiScaleState(clampScale(saved));

    void (async () => {
      try {
        await loadShell();
        setReady(true);
      } catch (e) {
        setError(e instanceof Error ? e.message : "协会没能开门。");
      }
    })();

    const syncRoute = () => {
      const r = parseRoute();
      setPage(r.page);
      setSettingsTabState(r.tab);
    };
    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("popstate", syncRoute);
    return () => {
      window.removeEventListener("hashchange", syncRoute);
      window.removeEventListener("popstate", syncRoute);
    };
  }, [loadShell]);

  // Keyboard shortcuts: ⌘1..9, ⌘,, ⌘K, ⌘= / ⌘- / ⌘0.
  useEffect(() => {
    if (!ready || !onboarding?.onboarded) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.altKey) return;
      // Do not navigate/scale the page behind an open dialog, lightbox or palette.
      if (document.querySelector(".ngd-modal, .ngd-lightbox")) return;
      const key = e.key;
      if (key === ",") {
        e.preventDefault();
        openSettings("general");
        return;
      }
      if (key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (document.querySelector(".ngd-palette")) return;
      if (key === "=" || key === "+") {
        e.preventDefault();
        nudgeScale(0.05);
        return;
      }
      if (key === "-") {
        e.preventDefault();
        nudgeScale(-0.05);
        return;
      }
      if (key === "0") {
        e.preventDefault();
        resetScale();
        return;
      }
      if (/^[1-9]$/.test(key)) {
        e.preventDefault();
        const item = NAV_GROUPS.flatMap((g) => g.items).find((it) => it.shortcut === key);
        if (item) navigate(item.page);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, onboarding?.onboarded, navigate, openSettings, nudgeScale, resetScale]);

  useEffect(() => {
    if (!paletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPaletteOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paletteOpen]);

  // Native menu commands (⌘1…9, ⌘,, ⌘=/−/0) arrive through the preload bridge.
  useEffect(() => {
    const bridge = window.ngd;
    if (!bridge?.onCommand) return;
    return bridge.onCommand((cmd) => {
      if (cmd !== "backend-restarted" && document.querySelector(".ngd-modal, .ngd-lightbox, .ngd-palette")) return;
      if (cmd.startsWith("nav:")) {
        const target = cmd.slice(4) as PageKey;
        if (PAGES.includes(target)) navigate(target);
      } else if (cmd === "settings") {
        openSettings("general");
      } else if (cmd === "scale-up") {
        nudgeScale(0.05);
      } else if (cmd === "scale-down") {
        nudgeScale(-0.05);
      } else if (cmd === "scale-reset") {
        resetScale();
      } else if (cmd === "backend-restarted") {
        toast("本地服务已自动重新连上。", "info");
      }
    });
  }, [navigate, openSettings, nudgeScale, resetScale, toast]);

  const activeMaster = useMemo(
    () => masters.find((m) => m.id === activeMasterId) ?? masters.find((m) => m.isOfficial) ?? masters[0],
    [masters, activeMasterId],
  );

  const ctx = useMemo<DesktopContextValue>(() => ({
    page,
    navigate,
    openSettings,
    settingsTab,
    setSettingsTab,
    masters,
    activeMasterId,
    activeMaster,
    intimacyLabel,
    settings,
    character,
    refreshShell,
    toast,
    openPalette: () => setPaletteOpen(true),
    confirm,
    prompt,
    openLightbox,
    showCeremony: setCeremony,
    uiScale,
    setUiScale,
    rpEnabled: settings?.rp?.enabled === true,
    onboarding: onboarding ? !onboarding.onboarded : false,
    completeOnboarding,
  }), [page, navigate, openSettings, settingsTab, setSettingsTab, masters, activeMasterId, activeMaster, intimacyLabel, settings, character, refreshShell, toast, confirm, prompt, openLightbox, uiScale, setUiScale, onboarding, completeOnboarding]);

  const rootStyle = { ["--ui-scale" as string]: String(uiScale) };

  if (!mounted) {
    return (
      <div className="ngd" style={rootStyle}>
        <Backdrop />
      </div>
    );
  }

  if (error) {
    return (
      <div className="ngd" style={rootStyle}>
        <Backdrop />
        <div className="ngd-boot">
          <BrandMark size={52} />
          <p className="ngd-boot-text">协会的门卡住了</p>
          <p style={{ maxWidth: 420, textAlign: "center", fontSize: "calc(11.5px * var(--ui-scale))", color: "var(--n-faint)" }}>{error}</p>
          <Btn tone="quiet" size="sm" onClick={() => window.location.reload()}>再试一次</Btn>
        </div>
      </div>
    );
  }

  if (!ready || !onboarding) {
    return (
      <div className="ngd" style={rootStyle}>
        <Backdrop />
        <div className="ngd-boot">
          <BrandMark size={48} />
          <p className="ngd-boot-text">正在点亮协会的灯……</p>
        </div>
      </div>
    );
  }

  const needsGate = !onboarding.onboarded;
  return (
    <DesktopContext.Provider value={ctx}>
      <div className="ngd" style={rootStyle} data-page={page}>
        <Backdrop />
        <div className="ngd-dragbar" />
        {needsGate ? (
          gatePassed ? (
            <div className="ngd-onboarding-main ngd-scroll">
              <MastersPage />
            </div>
          ) : (
            <GateScreen onPassed={() => setGatePassed(true)} />
          )
        ) : (
          <div className="ngd-shell">
            <Sidebar />
            <main className="ngd-main" key={page}>{gcPage(page, settingsTab)}</main>
          </div>
        )}

        {paletteOpen && onboarding.onboarded ? (
          <CommandPalette
            onClose={() => setPaletteOpen(false)}
            onNavigate={navigate}
            extraActions={[
              { label: "界面字号 · 放大", hint: "⌘=", run: () => nudgeScale(0.05) },
              { label: "界面字号 · 缩小", hint: "⌘−", run: () => nudgeScale(-0.05) },
              { label: "界面字号 · 恢复 118%", hint: "⌘0", run: resetScale },
              { label: "打开设置 · 模型与渠道", run: () => openSettings("model") },
              { label: "打开设置 · 数据与备份", run: () => openSettings("data") },
            ]}
          />
        ) : null}

        {confirmReq ? (
          <ConfirmHost
            request={confirmReq}
            key={String(confirmReq.title)}
          />
        ) : null}

        {promptReq ? <PromptHost request={promptReq} key={String(promptReq.title)} /> : null}
        {lightbox ? <LightboxOverlay url={lightbox} onClose={() => setLightbox(null)} /> : null}
        {ceremony ? <CeremonyLayer event={ceremony} onDone={() => setCeremony(null)} /> : null}
        <ToastStack toasts={toasts} />
      </div>
    </DesktopContext.Provider>
  );
}

export function useDesktopContext(): DesktopContextValue {
  return useDesktop();
}
