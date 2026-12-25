"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  Clock,
  Images,
  MessageCircle,
  Moon,
  Pencil,
  Plus,
  ScrollText,
  Sparkles,
  Sun,
  Trash2,
  Users,
  X,
} from "lucide-react";
import "./HomePage.css";
import { useDesktop } from "./context";
import type {
  ChatResponse,
  ChatSessionSummary,
  DarkSceneImage,
  DarkSceneJob,
  HistoryResponse,
  ImageRequestDraft,
  ImageRequestEdits,
  Mode,
  ReplyOption,
  ReplyOptionsResponse,
  TimelineItem,
} from "./types";
import type { ChatSessionParticipantSummary } from "@/components/chat/types";
import { dayKey, itemKey, itemTime, mergeItems } from "@/components/chat/timeline";
import { ATTR_LABEL } from "@/lib/labels";
import { DEFAULT_REPLY_LENGTH_TIER, type ReplyLengthTier } from "@/lib/chatReplyLength";
import {
  Avatar,
  Badge,
  Btn,
  IconBtn,
  Kicker,
  MasterPortrait,
  ProgressBar,
  Spinner,
  cx,
  fmtDate,
} from "./ui";
import {
  Composer,
  DayDivider,
  GreetingEditorModal,
  InlineError,
  MessageRow,
  SettlementRowWrap,
} from "./HomeMessageParts";
import { DarkSceneGalleryModal } from "./DarkSceneGallery";
import { ImageRequestModal } from "./ImageRequestModal";
import { ReplyLengthControl, ReplyOptionsPanel } from "./ReplyControls";
import VariablePanel from "./VariablePanel";
import SandboxPanel from "./SandboxPanel";
import GroupChatDialog from "./GroupChatDialog";

const MODE_KEY = "ngplus.chat.mode";
const PORTRAIT_SIDE_KEY = "ngplus.portrait.side";
const RENDER_PAGE = 60;
const NOTICE_TTL = 30_000;
const EMPTY_PARTICIPANTS: ChatSessionParticipantSummary[] = [];

interface QuestBrief {
  id: string;
  title: string;
  type: string;
  status: string;
  difficulty: number;
  primaryAttr: string;
  primaryWeight: number;
  secondaryAttr?: string | null;
  secondaryWeight?: number | null;
  streak?: number;
}

const QUEST_TYPE: Record<string, string> = { daily: "日常", weekly: "每周", once: "一次性", mainline: "主线", mainline_milestone: "里程碑" };

function initialMode(): Mode {
  if (typeof window === "undefined") return "quest";
  const q = new URLSearchParams(window.location.search).get("mode");
  if (q === "chat" || q === "quest") return q;
  try {
    const saved = window.localStorage.getItem(MODE_KEY);
    if (saved === "chat" || saved === "quest") return saved;
  } catch { /* ignore */ }
  return "quest";
}

function initialPortraitSide(): "normal" | "alt" {
  if (typeof window === "undefined") return "normal";
  try {
    return window.localStorage.getItem(PORTRAIT_SIDE_KEY) === "alt" ? "alt" : "normal";
  } catch { return "normal"; }
}

export default function HomePage() {
  const ctx = useDesktop();
  const { navigate, toast, confirm, prompt, openLightbox, refreshShell, rpEnabled } = ctx;

  const [mode, setMode] = useState<Mode>(initialMode);
  const [items, setItems] = useState<TimelineItem[] | null>(null);
  const [streamingReply, setStreamingReply] = useState("");
  const [sending, setSending] = useState(false);
  const [sendingCtx, setSendingCtx] = useState<{ mode: Mode; sessionId: string | null } | null>(null);
  const [serverPending, setServerPending] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [greeting, setGreeting] = useState<{ greetings: string[]; currentIndex: number } | null>(null);
  const [replyLengthTier, setReplyLengthTier] = useState<ReplyLengthTier>(DEFAULT_REPLY_LENGTH_TIER);
  const [variablesOpen, setVariablesOpen] = useState(false);
  const [scriptsOpen, setScriptsOpen] = useState(false);
  const [replyOptions, setReplyOptions] = useState<{ forMessageId: string; options: ReplyOption[] } | null>(null);
  const [replyOptionsLoading, setReplyOptionsLoading] = useState(false);
  const [replyOptionsError, setReplyOptionsError] = useState<string | null>(null);
  const [replyOptionsCollapsed, setReplyOptionsCollapsed] = useState(false);
  const [activeChatMasterId, setActiveChatMasterId] = useState<string | null>(null);
  const [userSpoke, setUserSpoke] = useState(false);
  const [masterName, setMasterName] = useState("会长");
  const [masterAvatar, setMasterAvatar] = useState<string | null>(null);
  const [background, setBackground] = useState<string | null>(null);
  const [chatNextBefore, setChatNextBefore] = useState<number | null>(null);
  const [chatLoadingEarlier, setChatLoadingEarlier] = useState(false);
  const [visibleCount, setVisibleCount] = useState(RENDER_PAGE);
  const [showJump, setShowJump] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notices, setNotices] = useState<{ id: number; text: string }[]>([]);
  const [greetingEditorOpen, setGreetingEditorOpen] = useState(false);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [groupSpeakerId, setGroupSpeakerId] = useState<string | null>(null);
  const [bgBusy, setBgBusy] = useState(false);
  const [quests, setQuests] = useState<QuestBrief[]>([]);
  const [today] = useState(() => new Date());
  const [portraitSide, setPortraitSide] = useState<"normal" | "alt">(initialPortraitSide);
  const [darkImages, setDarkImages] = useState<DarkSceneImage[]>([]);
  const [darkJob, setDarkJob] = useState<DarkSceneJob | null>(null);
  const [darkGalleryOpen, setDarkGalleryOpen] = useState(false);
  const [darkGalleryFocus, setDarkGalleryFocus] = useState<string | null>(null);
  const [darkLoading, setDarkLoading] = useState(false);
  const [darkStarting, setDarkStarting] = useState(false);
  const [darkError, setDarkError] = useState<string | null>(null);
  const [requestDraft, setRequestDraft] = useState<ImageRequestDraft | null>(null);
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bgInputRef = useRef<HTMLInputElement>(null);
  const nearBottom = useRef(true);
  const positioned = useRef(false);
  const expandAnchor = useRef<number | null>(null);
  const modeRef = useRef(mode);
  const sessionRef = useRef(sessionId);
  const itemsRef = useRef(items);
  const masterNameRef = useRef(masterName);
  const noticeSeq = useRef(0);
  const noticeTimers = useRef<number[]>([]);
  const showJumpRef = useRef(false);
  const timelineSeqRef = useRef(0);
  const sendingRef = useRef(false);
  const sendTargetRef = useRef<{ mode: Mode; sessionId: string | null } | null>(null);
  const replyOptionsRef = useRef<{ forMessageId: string; options: ReplyOption[] } | null>(null);
  const replySeqRef = useRef(0);
  const replyAbortRef = useRef<AbortController | null>(null);
  const replyInFlightForRef = useRef<string | null>(null);
  const replyLastForceRef = useRef(false);
  const replyLengthTierRef = useRef<ReplyLengthTier>(replyLengthTier);
  const tierSavingRef = useRef(false);
  const tierPendingSaveRef = useRef<{ sid: string; tier: ReplyLengthTier } | null>(null);
  modeRef.current = mode;
  sessionRef.current = sessionId;
  itemsRef.current = items;
  masterNameRef.current = masterName;
  showJumpRef.current = showJump;
  sendingRef.current = sending;
  replyLengthTierRef.current = replyLengthTier;

  const sendingHere = sending && sendingCtx?.mode === mode && sendingCtx?.sessionId === sessionId;
  const busy = sending || serverPending;

  // P2-5 群聊：当前会话的参与者来自会话列表（完整 loadTimeline 返回 sessions）。
  const currentSessionSummary = useMemo(
    () => (mode === "chat" && sessionId ? sessions.find((s) => s.id === sessionId) ?? null : null),
    [mode, sessionId, sessions],
  );
  const isGroupChat = Boolean(currentSessionSummary?.isGroup);
  const groupParticipants = isGroupChat
    ? currentSessionSummary?.participants ?? EMPTY_PARTICIPANTS
    : EMPTY_PARTICIPANTS;
  // 群聊的发起者必须是当前聊天会长；以服务端返回的 activeMasterId 为准。
  const groupHost = useMemo(() => {
    if (mode !== "chat") return null;
    const id = activeChatMasterId ?? ctx.settings?.chatMasterEffectiveId ?? null;
    if (!id) return null;
    const matched = ctx.masters.find((m) => m.id === id);
    return { id, name: matched?.name ?? masterName };
  }, [mode, activeChatMasterId, ctx.settings?.chatMasterEffectiveId, ctx.masters, masterName]);

  // 会话切换 / 切回非群聊 → 回到自动轮换；被移除的角色不能继续当发言人。
  useEffect(() => {
    setGroupSpeakerId(null);
  }, [sessionId, mode]);
  useEffect(() => {
    if (groupSpeakerId === null) return;
    if (!isGroupChat || !groupParticipants.some((p) => p.masterId === groupSpeakerId)) {
      setGroupSpeakerId(null);
    }
  }, [groupSpeakerId, isGroupChat, groupParticipants]);

  // 群聊暂不支持脚本沙箱：切到群聊时收起可能在单聊开着的脚本面板。
  useEffect(() => {
    if (isGroupChat) setScriptsOpen(false);
  }, [isGroupChat]);

  // Derived master / portrait for the right rail.
  const displayMaster = useMemo(() => {
    if (mode === "chat") {
      const id = activeChatMasterId ?? ctx.settings?.chatMasterEffectiveId;
      return ctx.masters.find((m) => m.id === id) ?? ctx.activeMaster;
    }
    return ctx.activeMaster;
  }, [mode, activeChatMasterId, ctx.settings?.chatMasterEffectiveId, ctx.masters, ctx.activeMaster]);
  const altURL = displayMaster?.avatarAlt ?? null;
  const canUseAlt = Boolean(rpEnabled && altURL);
  const useAlt = canUseAlt && portraitSide === "alt";
  const normalURL = displayMaster?.avatar ?? masterAvatar ?? null;
  const portraitURL = useAlt ? altURL : normalURL;
  const darkMasterId = displayMaster?.id ?? null;
  const darkGenerating = darkJob?.status === "queued" || darkJob?.status === "running";
  const imageBackend = ctx.settings?.image?.backend ?? "mflux";
  const affinity = ctx.intimacyLabel || "初识";
  const heroTags = (displayMaster?.tags ?? []).filter((t) => t !== "会长" && t !== "官方").slice(0, 3);
  const heroIntro = displayMaster?.selfIntro ?? "";
  const greetingMasterId = activeChatMasterId ?? ctx.settings?.chatMasterEffectiveId ?? ctx.activeMasterId ?? null;
  const greetingMasterName = displayMaster?.name ?? masterName;
  const bgURL = mode === "chat" && background ? background : null;

  const addNotices = useCallback((texts: string[]) => {
    const now = Date.now();
    const next = texts.map((text) => ({ id: ++noticeSeq.current, text, at: now }));
    setNotices((prev) => [...prev.slice(-2), ...next.map((n) => ({ id: n.id, text: n.text }))]);
    for (const n of next) {
      const timer = window.setTimeout(() => {
        setNotices((prev) => prev.filter((x) => x.id !== n.id));
      }, NOTICE_TTL);
      noticeTimers.current.push(timer);
    }
  }, []);

  useEffect(() => {
    return () => {
      noticeTimers.current.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  // MARK: timeline loading

  const loadTimeline = useCallback((m: Mode, sess?: string | null, opts?: { quiet?: boolean }) => {
    const quiet = Boolean(opts?.quiet);
    // A quiet poll/visibility refresh during a send can mark pending=true or
    // re-deliver the user row under its real id while the SSE is still open.
    if (quiet && (sendingRef.current || itemsRef.current === null)) return;
    const seq = ++timelineSeqRef.current;
    if (!quiet) {
      setItems(null);
      setChatNextBefore(null);
      positioned.current = false;
      nearBottom.current = true;
      setVisibleCount(RENDER_PAGE);
      setShowJump(false);
      setError(null);
    }
    const q = new URLSearchParams({ mode: m });
    if (m === "chat" && sess) q.set("sessionId", sess);
    const canIncremental =
      Boolean(opts?.quiet) &&
      modeRef.current === m &&
      (sess ?? null) === sessionRef.current &&
      (itemsRef.current?.length ?? 0) > 0;
    let since: number | null = null;
    if (canIncremental) {
      since = Math.max(...(itemsRef.current ?? []).map(itemTime));
      q.set("since", String(since));
    }
    fetch("/api/chat?" + q.toString())
      .then((r) => r.json())
      .then((d: HistoryResponse) => {
        // Ignore out-of-order responses from an older mode/session request.
        if (seq !== timelineSeqRef.current) return;
        if (quiet && sendingRef.current) return;
        if (d.masterName) setMasterName(d.masterName);
        if (d.masterAvatar !== undefined) setMasterAvatar(d.masterAvatar ?? null);
        if (d.background !== undefined) setBackground(d.background ?? null);
        const msgs: TimelineItem[] = (d.messages ?? []).map((message) => ({ type: "message", message }));
        const sets: TimelineItem[] = (d.settlements ?? []).map((settlement) => ({ type: "settlement", settlement }));
        const add = mergeItems(msgs, sets);
        setItems((prev) => (quiet ? mergeItems(prev ?? [], add) : add));
        if (!quiet) setChatNextBefore(d.nextBefore ?? null);
        if (d.greeting !== undefined) setGreeting(d.greeting ?? null);
        if (d.activeMasterId !== undefined) setActiveChatMasterId(d.activeMasterId ?? null);
        if (!since) setUserSpoke((d.messages ?? []).some((m2) => m2.role === "user"));
        if (d.sessionId !== undefined) setSessionId(d.sessionId ?? null);
        if (d.sessions) setSessions(d.sessions);
        if (!d.incremental && d.replyLengthTier !== undefined) setReplyLengthTier(d.replyLengthTier);
        setServerPending(Boolean(d.pending));
      })
      .catch(() => {
        if (seq !== timelineSeqRef.current) return;
        if (quiet) return;
        setItems([]);
        setError("没能翻开协会的登记簿，刷新一下再试。");
      });
  }, []);

  useEffect(() => () => { timelineSeqRef.current++; }, []);

  // First load.
  const didInit = useRef(false);
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    loadTimeline(mode, null);
  }, [loadTimeline, mode]);

  // Load quests for the rail.
  useEffect(() => {
    fetch("/api/quests")
      .then((r) => r.json())
      .then((d: { quests?: QuestBrief[] }) => setQuests(d.quests ?? []))
      .catch(() => { /* rail is optional */ });
  }, []);

  // Refresh while a server-side reply is pending (e.g. navigated away and back).
  useEffect(() => {
    if (!serverPending || sendingHere) return;
    const timer = window.setInterval(() => {
      loadTimeline(modeRef.current, modeRef.current === "chat" ? sessionRef.current : null, { quiet: true });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [serverPending, sendingHere, loadTimeline]);

  // Refresh on window focus / visibility return.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        loadTimeline(modeRef.current, modeRef.current === "chat" ? sessionRef.current : null, { quiet: true });
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [loadTimeline]);

  // MARK: mode & sessions

  const switchMode = useCallback((next: Mode) => {
    if (next === modeRef.current) return;
    try { window.localStorage.setItem(MODE_KEY, next); } catch { /* ignore */ }
    setMode(next);
    setItems(null);
    setStreamingReply("");
    setNotices([]);
    setError(null);
    setSessions([]);
    setSessionId(null);
    setGreeting(null);
    setUserSpoke(false);
    setServerPending(false);
    setGroupDialogOpen(false);
    loadTimeline(next, null);
  }, [loadTimeline]);

  const selectSession = useCallback((id: string) => {
    if (id === sessionRef.current) return;
    nearBottom.current = true;
    positioned.current = false;
    // Mark the target immediately; the composer is disabled while items are
    // null, so an in-flight click cannot send into the previously active session.
    setSessionId(id);
    loadTimeline("chat", id);
  }, [loadTimeline]);

  const createSession = useCallback(async () => {
    try {
      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", title: "新的对话" }),
      });
      const d = (await res.json()) as { ok?: boolean; sessionId?: string; error?: string };
      if (!res.ok || d.error) { toast(d.error ?? "新建对话失败。", "error"); return; }
      if (d.sessionId) selectSession(d.sessionId);
    } catch { toast("网络不通，新建对话失败。", "error"); }
  }, [selectSession, toast]);

  const renameSession = useCallback(async (s: ChatSessionSummary) => {
    const title = await prompt({ title: "给这段对话起个名字", label: "对话标题", initial: s.title, placeholder: "这段对话的名字", maxLength: 40, confirmText: "改名" });
    if (!title || title === s.title) return;
    try {
      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rename", sessionId: s.id, title }),
      });
      const d = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || d.error) { toast(d.error ?? "改名失败。", "error"); return; }
      setSessions((prev) => prev.map((x) => (x.id === s.id ? { ...x, title } : x)));
      toast("这段对话已经换了名字。", "success");
    } catch { toast("网络不通，改名失败。", "error"); }
  }, [prompt, toast]);

  const deleteSession = useCallback(async (s: ChatSessionSummary) => {
    const ok = await confirm({ title: "删掉这段对话？", message: "「" + s.title + "」里的消息会一起离开协会，无法找回。", confirmText: "删除", tone: "danger" });
    if (!ok) return;
    try {
      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", sessionId: s.id }),
      });
      const d = (await res.json()) as { ok?: boolean; nextSessionId?: string | null; error?: string };
      if (!res.ok || d.error) { toast(d.error ?? "删除失败。", "error"); return; }
      toast("这段对话已经收进碎纸机。", "info");
      if (s.id === sessionRef.current) {
        loadTimeline("chat", d.nextSessionId ?? null);
      } else {
        // Deleting a side conversation should not jump the reader away from the one they are reading.
        setSessions((prev) => prev.filter((x) => x.id !== s.id));
        loadTimeline("chat", sessionRef.current, { quiet: true });
      }
    } catch { toast("网络不通，删除失败。", "error"); }
  }, [confirm, loadTimeline, toast]);

  const cycleGreeting = useCallback(async () => {
    if (!sessionId) return;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "chat", action: "cycleGreeting", sessionId }),
      });
      const d = (await res.json()) as { error?: string };
      if (!res.ok || d.error) { setError(d.error ?? "换不了开场白。"); return; }
      loadTimeline("chat", sessionId);
    } catch { setError("网络不通，换不了开场白。"); }
  }, [loadTimeline, sessionId]);

  // MARK: background

  const setBackgroundFile = useCallback(async (file: File | null) => {
    if (!sessionId || bgBusy) return;
    setBgBusy(true);
    try {
      let scene: string | null = null;
      if (file) {
        const form = new FormData();
        form.append("file", file);
        const up = await fetch("/api/assets/upload?kind=background", { method: "POST", body: form });
        const ud = (await up.json()) as { file?: string; error?: string };
        if (!up.ok || ud.error) { toast(ud.error ?? "背景上传失败。", "error"); return; }
        scene = ud.file ?? null;
      }
      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "setBackground", sessionId, scene }),
      });
      const d = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || d.error) { toast(d.error ?? "背景设置失败。", "error"); return; }
      toast(file ? "这一间的背景已经换好。" : "已清除这段对话的背景。", "success");
      loadTimeline("chat", sessionId, { quiet: true });
    } catch { toast("网络不通，背景没换成。", "error"); }
    finally { setBgBusy(false); }
  }, [bgBusy, loadTimeline, sessionId, toast]);

  // MARK: portrait side & 暗面场景图

  useEffect(() => {
    try { window.localStorage.setItem(PORTRAIT_SIDE_KEY, portraitSide); } catch { /* ignore */ }
  }, [portraitSide]);

  // 暗面时加载该会长的暗面图库 + 最近任务（刷新后可接着轮询）。
  useEffect(() => {
    if (!useAlt || mode !== "chat" || !darkMasterId) {
      setDarkImages([]);
      setDarkJob(null);
      setDarkError(null);
      setDarkLoading(false);
      return;
    }
    let cancelled = false;
    setDarkImages([]);
    setDarkJob(null);
    setDarkError(null);
    setDarkLoading(true);
    fetch(`/api/chat/dark-scenes?masterId=${encodeURIComponent(darkMasterId)}`)
      .then(async (res) => {
        const d = (await res.json().catch(() => null)) as {
          ok?: boolean;
          images?: DarkSceneImage[];
          job?: DarkSceneJob | null;
          error?: string;
        } | null;
        if (!res.ok || !d?.ok) throw new Error(d?.error ?? "暗面图库没能翻开。");
        return d;
      })
      .then((d) => {
        if (cancelled) return;
        setDarkImages(d.images ?? []);
        setDarkJob(d.job ?? null);
        setDarkError(d.job?.status === "error" ? d.job.error ?? "上一张暗面场景图没有画成。" : null);
      })
      .catch((e) => {
        if (!cancelled) setDarkError(e instanceof Error ? e.message : "暗面图库没能翻开。");
      })
      .finally(() => { if (!cancelled) setDarkLoading(false); });
    return () => { cancelled = true; };
  }, [useAlt, mode, darkMasterId]);

  // 轮询在途任务：queued/running → done/error。
  useEffect(() => {
    if (!useAlt || mode !== "chat" || !darkMasterId) return;
    if (!darkJob || (darkJob.status !== "queued" && darkJob.status !== "running")) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(`/api/chat/dark-scenes?masterId=${encodeURIComponent(darkMasterId)}`);
        const d = (await res.json().catch(() => null)) as {
          ok?: boolean;
          images?: DarkSceneImage[];
          job?: DarkSceneJob | null;
        } | null;
        if (cancelled || !res.ok || !d || !d.ok) return;
        setDarkImages(d.images ?? []);
        setDarkJob(d.job ?? null);
        if (d.job?.status === "error") {
          setDarkError(d.job.error ?? "暗面场景图没有画成，请再试一次。");
          toast(d.job.error ?? "暗面场景图没有画成。", "error");
        } else if (d.job?.status === "done") {
          setDarkError(null);
          toast("这一张暗面时刻已经收进相册。", "success");
        }
      } catch { /* keep polling */ }
    };
    const timer = window.setInterval(() => void poll(), 2000);
    void poll();
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [useAlt, mode, darkMasterId, darkJob?.id, darkJob?.status, toast]);

  useEffect(() => {
    setDarkGalleryOpen(false);
    setDarkGalleryFocus(null);
  }, [darkMasterId]);

  // 切换会话 / 会长 / 模式时，关掉还没确认的请求预览（避免旧草稿发到新场景）。
  useEffect(() => {
    setRequestDraft(null);
    setRequestError(null);
  }, [mode, sessionId, darkMasterId]);

  const startDarkScene = useCallback(async () => {
    if (!darkMasterId || darkGenerating || darkStarting || requestDraft) return;
    if (sending || serverPending) {
      toast("等这一轮回复落定再生成——暗面场景要严格按当前这一幕来写。", "info");
      return;
    }
    if (!sessionId) {
      toast("先和会长聊两句，再生成暗面场景。", "info");
      return;
    }
    setDarkStarting(true);
    setDarkError(null);
    try {
      if (imageBackend === "mflux") {
        // 本地后端：保持旧行为，直接开始本地 mflux 生成（不弹预览框）。
        const res = await fetch("/api/chat/dark-scenes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ masterId: darkMasterId, sessionId }),
        });
        const d = (await res.json().catch(() => null)) as {
          ok?: boolean;
          job?: DarkSceneJob;
          error?: string;
        } | null;
        if (!res.ok || !d || d.error) throw new Error(d?.error ?? "暗面场景图没有开始。");
        setDarkJob(d.job ?? null);
        if (d.job?.status === "error") setDarkError(d.job.error ?? "暗面场景图没有画成。");
        else toast("正在为当前这一幕描一张暗面。", "info");
        return;
      }
      // API 模式：只准备可编辑请求草稿；用户确认后才会真正发送。
      const res = await fetch("/api/chat/dark-scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preview", masterId: darkMasterId, sessionId }),
      });
      const d = (await res.json().catch(() => null)) as {
        ok?: boolean;
        draft?: ImageRequestDraft;
        error?: string;
      } | null;
      if (!res.ok || !d || !d.ok || !d.draft) throw new Error(d?.error ?? "没能准备暗面生图请求。");
      setRequestError(null);
      setRequestDraft(d.draft);
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : "暗面场景图没有开始。";
      setDarkError(message);
      toast(message, "error");
    } finally {
      setDarkStarting(false);
    }
  }, [darkMasterId, darkGenerating, darkStarting, sending, serverPending, sessionId, toast, imageBackend, requestDraft]);

  // MARK: scroll behaviour


  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || items === null || positioned.current) return;
    el.scrollTop = el.scrollHeight;
    positioned.current = true;
    const raf = requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
    return () => cancelAnimationFrame(raf);
  }, [items]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !positioned.current || !nearBottom.current) return;
    el.scrollTop = el.scrollHeight;
  }, [items, sending, streamingReply]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const before = expandAnchor.current;
    if (!el || before == null) return;
    expandAnchor.current = null;
    el.scrollTop += el.scrollHeight - before;
  }, [visibleCount]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    nearBottom.current = gap < 80;
    const wantJump = gap > 240;
    if (wantJump !== showJumpRef.current) {
      showJumpRef.current = wantJump;
      setShowJump(wantJump);
    }
  }

  function jumpToLatest() {
    const el = scrollRef.current;
    if (!el) return;
    nearBottom.current = true;
    setShowJump(false);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }

  function expandEarlier() {
    const el = scrollRef.current;
    expandAnchor.current = el?.scrollHeight ?? null;
    setVisibleCount((c) => c + RENDER_PAGE);
    nearBottom.current = false;
  }

  const loadEarlierChat = useCallback(async () => {
    if (!sessionId || chatNextBefore == null || chatLoadingEarlier) return;
    const el = scrollRef.current;
    const beforeHeight = el?.scrollHeight ?? 0;
    const beforeTop = el?.scrollTop ?? 0;
    setChatLoadingEarlier(true);
    try {
      const q = new URLSearchParams({ mode: "chat", sessionId, before: String(chatNextBefore) });
      const r = await fetch("/api/chat?" + q.toString());
      const d = (await r.json()) as HistoryResponse;
      const older: TimelineItem[] = (d.messages ?? []).map((msg) => ({ type: "message", message: msg }));
      setItems((prev) => mergeItems(older, prev ?? []));
      setChatNextBefore(d.nextBefore ?? null);
      setVisibleCount((c) => c + older.length);
      requestAnimationFrame(() => {
        if (el) el.scrollTop = beforeTop + (el.scrollHeight - beforeHeight);
      });
    } catch { setError("网络不通，没能翻到更早的记录。"); }
    finally { setChatLoadingEarlier(false); }
  }, [chatLoadingEarlier, chatNextBefore, sessionId]);

  // MARK: message deletion

  const handleDeleteMessage = useCallback(async (id: string) => {
    if (id.startsWith("local_")) {
      toast("这条消息还在发送，等它落地后再删。", "info");
      return;
    }
    const ok = await confirm({ title: "删除这条消息？", message: "这条消息会离开登记簿，无法找回。", confirmText: "删除", tone: "danger" });
    if (!ok) return;
    try {
      const res = await fetch("/api/chat/messages?id=" + encodeURIComponent(id), { method: "DELETE" });
      const d = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !d.ok) { toast(d.error ?? "删除失败。", "error"); return; }
      setItems((prev) => (prev ?? []).filter((it) => itemKey(it) !== id));
    } catch { toast("网络不通，删除失败。", "error"); }
  }, [confirm, toast]);

  const submitImageRequest = useCallback(async (edits: ImageRequestEdits) => {
    const draft = requestDraft;
    if (!draft || requestBusy) return;
    setRequestBusy(true);
    setRequestError(null);
    try {
      if (draft.kind !== "dark") throw new Error("只有暗面时刻支持可编辑请求预览。");
      const masterId = draft.masterId ?? darkMasterId;
      if (!masterId) throw new Error("缺少会长信息，请关闭后重试。");
      const res = await fetch("/api/chat/dark-scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "confirm",
          masterId,
          sessionId: draft.sessionId ?? sessionId,
          request: edits,
        }),
      });
      const d = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        job?: DarkSceneJob;
        error?: string;
      };
      if (!res.ok || !d.ok || d.error) throw new Error(d.error ?? "暗面场景图没有开始。");
      setRequestDraft(null);
      setDarkJob(d.job ?? null);
      if (d.job?.status === "error") setDarkError(d.job.error ?? "暗面场景图没有画成。");
      else toast(
        edits.backend === "mflux"
          ? "改用本地模型：正在描摹当前这一幕，约 2–5 分钟。"
          : "正在为当前这一幕描一张暗面。",
        "info",
      );
    } catch (e) {
      setRequestError(e instanceof Error && e.message ? e.message : "生图请求没有发出去。");
    } finally {
      setRequestBusy(false);
    }
  }, [requestDraft, requestBusy, darkMasterId, sessionId, toast]);

  // MARK: sending

  const send = useCallback(async (text: string): Promise<boolean> => {
    const value = text.trim();
    if (!value || sendingRef.current || sending || serverPending || itemsRef.current === null) return false;
    // 发送即刻收起上一轮回复选项；新会长回复落定后会自动生成新一批。
    replySeqRef.current += 1;
    replyAbortRef.current?.abort();
    replyAbortRef.current = null;
    replyInFlightForRef.current = null;
    replyOptionsRef.current = null;
    setReplyOptions(null);
    setReplyOptionsLoading(false);
    setReplyOptionsError(null);
    const m = mode;
    const sess = sessionId;
    const speakerForSend =
      isGroupChat && groupSpeakerId && groupParticipants.some((p) => p.masterId === groupSpeakerId)
        ? groupSpeakerId
        : null;
    sendingRef.current = true;
    sendTargetRef.current = { mode: m, sessionId: sess };
    const localId = "local_u_" + Date.now();
    const optimistic: TimelineItem = {
      type: "message",
      message: { id: localId, role: "user", content: value, sender: "", createdAt: Date.now() },
    };
    setItems((prev) => mergeItems(prev ?? [], [optimistic]));
    setError(null);
    setSending(true);
    setStreamingReply("");
    setSendingCtx({ mode: m, sessionId: sess });
    nearBottom.current = true;
    setShowJump(false);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: value,
          mode: m,
          sessionId: sess,
          replyLengthTier,
          ...(m === "chat" && speakerForSend ? { speakerId: speakerForSend } : {}),
        }),
      });
      if (!res.ok || !res.body) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error ?? "会长那边出了点状况，请稍后再试。");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let doneEvent: ChatResponse | null = null;
      let failed: string | null = null;
      for (;;) {
        const { value: chunk, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(chunk, { stream: true });
        let sep = buffer.indexOf("\n\n");
        while (sep >= 0) {
          const frame = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          sep = buffer.indexOf("\n\n");
          const line = frame.startsWith("data:") ? frame.slice(5).trim() : frame.trim();
          if (!line) continue;
          let evt: { type?: string; text?: string } & Partial<ChatResponse>;
          try { evt = JSON.parse(line) as { type?: string; text?: string } & Partial<ChatResponse>; } catch { continue; }
          const target = sendTargetRef.current;
          const currentTarget = Boolean(target)
            && target!.mode === modeRef.current
            && (target!.mode === "quest" || target!.sessionId === sessionRef.current);
          if (evt.type === "delta" && typeof evt.text === "string") {
            if (currentTarget) setStreamingReply((s) => s + evt.text);
          } else if (evt.type === "reset") {
            if (currentTarget) setStreamingReply("");
          }
          else if (evt.type === "done") doneEvent = evt as ChatResponse;
          else if (evt.type === "error") failed = evt.error ?? "会长那边出了点状况，请稍后再试。";
        }
      }
      if (failed) throw new Error(failed);
      if (!doneEvent) throw new Error("连接中断了，请再试一次。");
      const data = doneEvent;
      const now = Date.now();
      const additions: TimelineItem[] = [];
      for (const s of data.settlements ?? []) additions.push({ type: "settlement", settlement: s, fresh: true });
      if (data.reply) {
        additions.push({
          type: "message",
          message: {
            id: data.masterMessageId ?? "local_m_" + now,
            role: "master",
            content: data.reply,
            sender: data.speakerName ?? masterNameRef.current,
            createdAt: now,
          },
        });
      }
      if (modeRef.current === m && sessionRef.current === sess) {
        setItems((prev) => {
          const base = (prev ?? []).map((it) =>
            data.userMessageId && it.type === "message" && it.message.id === localId
              ? { ...it, message: { ...it.message, id: data.userMessageId } }
              : it,
          );
          return mergeItems(base, additions);
        });
        setUserSpoke(true);
        // 「本轮发言」只作用于这一轮：落定后回到自动轮换。
        if (isGroupChat && speakerForSend) setGroupSpeakerId(null);
        const reminders = Array.from(new Set([...(data.reminderNotices ?? []), ...(data.settlementNotices ?? [])]));
        if (reminders.length) addNotices(reminders);
        if (data.ceremony) ctx.showCeremony(data.ceremony);
      }
      return true;
    } catch (e) {
      setItems((prev) => (prev ?? []).filter((it) => itemKey(it) !== localId));
      setError(e instanceof Error && e.message ? e.message : "网络不通，消息没能送到协会。");
      return false;
    } finally {
      sendingRef.current = false;
      sendTargetRef.current = null;
      setSending(false);
      setSendingCtx(null);
      setStreamingReply("");
    }
  }, [sending, serverPending, mode, sessionId, replyLengthTier, addNotices, ctx, isGroupChat, groupSpeakerId, groupParticipants]);

  // P2-3：沙箱 iframe 交互控件经 postMessage + host 校验后派发的 send 动作；只交给当前聊天发送流程。
  useEffect(() => {
    const onFrameAction = (ev: Event) => {
      const detail = (ev as CustomEvent<{ kind?: unknown; text?: unknown }>).detail;
      if (!detail || detail.kind !== "send" || typeof detail.text !== "string") return;
      if (modeRef.current !== "chat") return;
      void send(detail.text);
    };
    window.addEventListener("ngplus:tavern-frame-action", onFrameAction);
    return () => window.removeEventListener("ngplus:tavern-frame-action", onFrameAction);
  }, [send]);

  // MARK: derived render data

  const allItems = items ?? [];
  const hiddenCount = Math.max(0, allItems.length - visibleCount);
  const shownItems = hiddenCount > 0 ? allItems.slice(hiddenCount) : allItems;
  const activeQuests = quests.filter((q) => q.status === "active" || q.status === "proposed" || q.status === "overdue").slice(0, 3);

  const showTyping = sendingHere || (serverPending && !sendingHere);
  const activeGroupSpeaker = groupParticipants.find((p) => p.masterId === groupSpeakerId) ?? null;
  const typingSpeakerName = isGroupChat ? activeGroupSpeaker?.name ?? "下一位成员" : masterName;
  const lastChatMessage = useMemo(() => {
    if (mode !== "chat" || !items) return null;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.type === "message") return it.message;
    }
    return null;
  }, [items, mode]);
  const lastChatMessageSig = lastChatMessage ? lastChatMessage.id + "|" + lastChatMessage.role : "";
  const replyOptionsForCurrent = replyOptions && lastChatMessage && replyOptions.forMessageId === lastChatMessage.id ? replyOptions : null;
  // 不再自动生成：只要最新一条是会长回复、且当前没有对应选项/加载/错误，就显示小按钮；
  // 每次都必须由用户点「生成回复选项」后才按当前上下文生成。
  const lastMessageIsMaster =
    mode === "chat" &&
    items !== null &&
    Boolean(lastChatMessage && lastChatMessage.role === "master" && !lastChatMessage.id.startsWith("local_"));
  const replyOptionsButtonVisible =
    lastMessageIsMaster &&
    !replyOptionsForCurrent &&
    !replyOptionsLoading &&
    !replyOptionsError;

  const handleReplyLengthTierChange = useCallback((next: ReplyLengthTier) => {
    if (next === replyLengthTierRef.current) return;
    replyLengthTierRef.current = next;
    setReplyLengthTier(next);
    const sid = sessionRef.current;
    if (!sid) return;
    tierPendingSaveRef.current = { sid, tier: next };
    if (tierSavingRef.current) return;
    tierSavingRef.current = true;
    void (async () => {
      try {
        while (tierPendingSaveRef.current) {
          const job = tierPendingSaveRef.current;
          tierPendingSaveRef.current = null;
          try {
            const res = await fetch("/api/chat/sessions", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "setLengthTier", sessionId: job.sid, replyLengthTier: job.tier }),
            });
            if (!res.ok) {
              const d = (await res.json().catch(() => null)) as { error?: string } | null;
              throw new Error(d?.error ?? "字数档位没有保存。");
            }
          } catch (e) {
            if (!tierPendingSaveRef.current) {
              console.warn("[reply-length] 保存档位失败", e);
              toast("字数档位没有保存成功；本次发送仍按所选档位生效（刷新后可能还原）。", "error");
            }
          }
        }
      } finally {
        tierSavingRef.current = false;
      }
    })();
  }, [toast]);

  const applyReplyOptions = useCallback((next: { forMessageId: string; options: ReplyOption[] } | null) => {
    replyOptionsRef.current = next;
    setReplyOptions(next);
  }, []);

  const fetchReplyOptions = useCallback(async (forMessageId: string, force: boolean) => {
    const sid = sessionRef.current;
    if (!sid) return;
    replyLastForceRef.current = force;
    const seq = ++replySeqRef.current;
    replyAbortRef.current?.abort();
    const ac = new AbortController();
    replyAbortRef.current = ac;
    replyInFlightForRef.current = forMessageId;
    setReplyOptionsLoading(true);
    setReplyOptionsError(null);
    if (force) applyReplyOptions(null);
    try {
      const res = await fetch("/api/chat/reply-options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: sid, force }),
        signal: ac.signal,
      });
      const d = (await res.json().catch(() => null)) as ReplyOptionsResponse | null;
      if (seq !== replySeqRef.current) return;
      if (!res.ok || !d?.ok || !Array.isArray(d.options) || d.options.length === 0) {
        throw new Error(d?.error ?? "回复选项没写成，换一批试试。");
      }
      if (d.forMessageId && d.forMessageId !== forMessageId) {
        replyInFlightForRef.current = null;
        return;
      }
      applyReplyOptions({ forMessageId: d.forMessageId ?? forMessageId, options: d.options });
      replyInFlightForRef.current = null;
    } catch (e) {
      if (seq !== replySeqRef.current) return;
      if ((e as { name?: string } | null)?.name === "AbortError") return;
      replyInFlightForRef.current = null;
      replyOptionsRef.current = null;
      setReplyOptions(null);
      setReplyOptionsError(e instanceof Error && e.message ? e.message : "回复选项没写成，换一批试试。");
    } finally {
      if (seq === replySeqRef.current) setReplyOptionsLoading(false);
    }
  }, [applyReplyOptions]);

  // 不自动生成回复选项：切换会话/模式、最新消息变化（新回复、用户发言、删消息、换开场白）
  // 时清掉上一批并中止请求；之后一律等用户点「生成回复选项」按钮再生成。
  useEffect(() => {
    replySeqRef.current += 1;
    replyAbortRef.current?.abort();
    replyAbortRef.current = null;
    replyInFlightForRef.current = null;
    replyOptionsRef.current = null;
    setReplyOptions(null);
    setReplyOptionsLoading(false);
    setReplyOptionsError(null);
  }, [mode, sessionId, lastChatMessageSig, items === null]);

  // 切会话 / 切模式后默认展开选项；用户收起状态只在当前会话内保留。
  useEffect(() => {
    setReplyOptionsCollapsed(false);
  }, [sessionId, mode]);

  useEffect(() => () => {
    replySeqRef.current += 1;
    replyAbortRef.current?.abort();
    replyAbortRef.current = null;
    replyInFlightForRef.current = null;
  }, []);

  // 选项面板出现/变高/换一批时，若原本就在底部，保持最新消息可见（面板会占脚区高度）。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !positioned.current || !nearBottom.current) return;
    el.scrollTop = el.scrollHeight;
  }, [replyOptionsForCurrent, replyOptionsLoading, replyOptionsError, replyOptionsCollapsed, replyOptionsButtonVisible]);

  let lastDay = "";
  const listNodes: React.ReactNode[] = [];
  shownItems.forEach((it, index) => {
    const ts = itemTime(it);
    const dk = dayKey(ts);
    if (dk !== lastDay) {
      lastDay = dk;
      listNodes.push(<DayDivider key={"day-" + dk} ts={ts} />);
    }
    if (it.type === "message") {
      const message = it.message;
      const messageScopeId = displayMaster?.id
        ? "master:" + displayMaster.id + ":" + (message.sender || (message.role === "user" ? "user" : masterName))
        : undefined;
      listNodes.push(
        <MessageRow
          key={itemKey(it)}
          message={message}
          avatarURL={normalURL}
          masterName={masterName}
          scopeId={messageScopeId}
          onDelete={handleDeleteMessage}
        />,
      );
    } else {
      listNodes.push(<SettlementRowWrap key={itemKey(it)} settlement={it.settlement} fresh={it.fresh} />);
    }
    if (index === shownItems.length - 1 && (showTyping || streamingReply)) {
      // handled below after list
    }
  });

  const chatPanelStyle = bgURL
    ? { backgroundImage: "linear-gradient(180deg, rgba(6,10,20,0.74), rgba(5,8,16,0.86)), url(" + bgURL + ")" }
    : undefined;

  return (
    <section className="ngd-page ngd-home">
      <header className="ngd-homehead">
        <div className="ngd-homehead-text">
          <Kicker text="THE SALON · 主厅" />
          <h1 className="ngd-title">
            夜深了，旅行者
            <span className="ngd-home-modebadge">
              {mode === "chat" ? <><MessageCircle size={12} /> 酒馆</> : <><ScrollText size={12} /> 任务</>}
            </span>
          </h1>
          <p className="ngd-sub">{masterName}在灯下等你。把想做的事说出口，或者只是坐一会儿。</p>
        </div>
        <div className="ngd-homehead-right">
          <div className="ngd-home-date">
            {today.getMonth() + 1}月{today.getDate()}日 · {["周日", "周一", "周二", "周三", "周四", "周五", "周六"][today.getDay()]} · 协会灯亮着
          </div>
          <div className="ngd-home-controls">
            <div className="ngd-modeswitch">
              <button type="button" className={cx("ngd-modeswitch-item", mode === "quest" && "is-on")} onClick={() => switchMode("quest")}>
                <ScrollText size={13} strokeWidth={1.8} /> 任务
              </button>
              <button type="button" className={cx("ngd-modeswitch-item", mode === "chat" && "is-on")} onClick={() => switchMode("chat")}>
                <MessageCircle size={13} strokeWidth={1.8} /> 酒馆
              </button>
            </div>
            <IconBtn icon={<Clock size={15} strokeWidth={1.8} />} label="聊天记录" size={34} onClick={() => navigate("records")} className="ngd-home-clock" />
          </div>
        </div>
      </header>

      <div className="ngd-homecols">
        <div className="ngd-chatpanel" style={chatPanelStyle}>
          {bgURL ? <div className="ngd-chat-bg" style={{ backgroundImage: "url(" + bgURL + ")" }} /> : null}
          <div className="ngd-chatmast">
            <Avatar name={masterName} url={normalURL} size={38} />
            <div className="ngd-chatmast-text">
              <div className="ngd-chatmast-name">
                {masterName}
                <i className={cx("ngd-statusdot", serverPending ? "is-busy" : "")} />
                <span>{serverPending ? "正在想" : "在灯下"}</span>
              </div>
              <div className="ngd-chatmast-sub">
                {mode === "chat"
                  ? isGroupChat
                    ? `群聊 · ${groupParticipants.map((p) => p.name).join(" / ")}`
                    : "酒馆 · 在这里不必成为谁"
                  : "任务 · 把想做的事锻造成委托"}
              </div>
            </div>
            <div className="ngd-chatmast-right">
              {showTyping ? (
                <span className="ngd-typing-status"><i /><i /><i /> {typingSpeakerName} 正在回复</span>
              ) : null}
            </div>
          </div>

          {mode === "chat" ? (
            <div className="ngd-chatsub">
              <span className="ngd-chatsub-title">
                <span>{sessions.find((s) => s.id === sessionId)?.title ?? "新的对话"}</span>
                <em>{isGroupChat ? "群聊 · " : ""}{sessions.length} 段</em>
              </span>
              <span className="ngd-chatsub-actions">
                {!isGroupChat && greeting && greeting.greetings.length > 1 && !userSpoke ? (
                  <button type="button" className="ngd-textbtn gold" onClick={() => void cycleGreeting()}>换一条开场白</button>
                ) : null}
                <button
                  type="button"
                  className="ngd-textbtn gold"
                  onClick={() => setGroupDialogOpen(true)}
                  disabled={!sessionId || items === null}
                  title="发起群聊或管理当前群聊（2–4 人）"
                >
                  <Users size={11} /> 群聊
                </button>
                {bgURL ? (
                  <button type="button" className="ngd-textbtn" onClick={() => void setBackgroundFile(null)} disabled={bgBusy}>清除背景</button>
                ) : null}
              </span>
            </div>
          ) : null}

          <div className="ngd-msgzone">
            <div className="ngd-messagearea ngd-scroll" ref={scrollRef} onScroll={onScroll}>
              {items === null ? (
                <div className="ngd-chat-loading"><Spinner label="正在翻开登记簿……" /></div>
              ) : allItems.length === 0 && !showTyping ? (
                <div className="ngd-chat-empty">
                  <div className="ngd-chat-empty-star"><Sparkles size={28} strokeWidth={1.2} /></div>
                  <h2>协会的门虚掩着，灯火还亮着。</h2>
                  <p>把想做的事说出口，会长会替你把它锻造成第一份委托。</p>
                  <div className="ngd-chat-suggestions">
                    {["我想开始做一件一直拖着的事", "帮我拆解一下今天最想完成的目标", "汇报一下今天的进展"].map((s) => (
                      <button key={s} type="button" className="ngd-suggestion" disabled={busy} onClick={() => void send(s)}>
                        <span>{s}</span>
                        <ArrowRight size={12} />
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {mode === "chat" && chatNextBefore != null ? (
                    <div className="ngd-loadrow">
                      <button type="button" className="ngd-textbtn" onClick={() => void loadEarlierChat()} disabled={chatLoadingEarlier}>
                        {chatLoadingEarlier ? "正在翻旧账……" : "加载更早的对话"}
                      </button>
                    </div>
                  ) : null}
                  {hiddenCount > 0 ? (
                    <div className="ngd-loadrow">
                      <button type="button" className="ngd-textbtn" onClick={expandEarlier}>展开更早的 {hiddenCount} 条</button>
                    </div>
                  ) : null}
                  {listNodes}
                  {showTyping ? (
                    <div className="ngd-msgrow is-master ngd-streamrow">
                      <Avatar name={typingSpeakerName} url={normalURL} size={28} className="ngd-msgavatar" />
                      <div className="ngd-msgmain">
                        <div className="ngd-msgmeta"><span className="ngd-msgsender">{typingSpeakerName}</span><span className="ngd-msgtime">此刻</span></div>
                        <div className="ngd-bubble is-streaming">
                          {streamingReply ? <span className="ngd-streamtext">{streamingReply}</span> : (
                            <span className="ngd-typingdots"><i /><i /><i /></span>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </div>
            {showJump ? (
              <button type="button" className="ngd-jump" onClick={jumpToLatest}>
                回到最新 <ArrowDown size={13} />
              </button>
            ) : null}
          </div>

          <div className="ngd-chat-footzone">
            {notices.length > 0 ? (
              <div className="ngd-chat-notices">
                {notices.map((n) => (
                  <div key={n.id} className="ngd-chat-notice">
                    <span>{n.text}</span>
                    <button type="button" aria-label="关闭提示" onClick={() => setNotices((prev) => prev.filter((x) => x.id !== n.id))}><X size={11} /></button>
                  </div>
                ))}
              </div>
            ) : null}
            {replyOptionsButtonVisible ? (
              <div className="ngd-replyopts-start">
                <button
                  type="button"
                  className="ngd-replyopts-startbtn"
                  disabled={busy || items === null}
                  onClick={() => {
                    if (!lastChatMessage || lastChatMessage.role !== "master") return;
                    setReplyOptionsCollapsed(false);
                    void fetchReplyOptions(lastChatMessage.id, false);
                  }}
                >
                  <Sparkles size={12} strokeWidth={1.8} />
                  生成回复选项
                </button>
                <span className="ngd-replyopts-starthint">不自动生成 · 点一下按上文 + 世界书来写</span>
              </div>
            ) : null}
            {mode === "chat" && (replyOptionsLoading || replyOptionsError || replyOptionsForCurrent) ? (
              <ReplyOptionsPanel
                options={replyOptionsForCurrent?.options ?? []}
                loading={replyOptionsLoading}
                error={replyOptionsError}
                disabled={busy || items === null}
                collapsed={replyOptionsCollapsed}
                onToggleCollapse={() => setReplyOptionsCollapsed((v) => !v)}
                onPick={(text) => { void send(text); }}
                onRefresh={() => {
                  if (lastChatMessage && lastChatMessage.role === "master") void fetchReplyOptions(lastChatMessage.id, true);
                }}
                onRetry={() => {
                  if (lastChatMessage && lastChatMessage.role === "master") void fetchReplyOptions(lastChatMessage.id, replyLastForceRef.current);
                }}
              />
            ) : null}
            {error ? <InlineError onRetry={() => loadTimeline(modeRef.current, modeRef.current === "chat" ? sessionRef.current : null)}>{error}</InlineError> : null}
            {isGroupChat ? (
              <div className="ngd-groupspeaker" role="group" aria-label="本轮发言">
                <span className="ngd-groupspeaker-label">本轮发言</span>
                <button
                  type="button"
                  className={cx("ngd-groupspeaker-btn", groupSpeakerId === null && "is-on")}
                  aria-pressed={groupSpeakerId === null}
                  disabled={busy || items === null}
                  onClick={() => setGroupSpeakerId(null)}
                  title="由服务端按参与者顺序自动轮换下一位"
                >
                  自动轮换
                </button>
                {groupParticipants.map((p) => (
                  <button
                    key={p.masterId}
                    type="button"
                    className={cx("ngd-groupspeaker-btn", groupSpeakerId === p.masterId && "is-on")}
                    aria-pressed={groupSpeakerId === p.masterId}
                    disabled={busy || items === null}
                    onClick={() => setGroupSpeakerId(p.masterId)}
                    title={p.isHost ? "由发起者主持本轮回复" : "指定本轮发言人"}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            ) : null}
            <Composer mode={mode} busy={busy || items === null} onSend={send} />
            <div className="ngd-composer-hint">
              <span>
                {mode === "chat"
                  ? "Enter 发送 · Shift+Enter 换行 · 点回复选项直接发送"
                  : "所有数值都由协会账本结算"}
              </span>
              {mode === "chat" ? (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    className="ngd-lengthpill"
                    onClick={() => setVariablesOpen(true)}
                    disabled={!sessionId || busy || items === null}
                    aria-haspopup="dialog"
                    title="查看或编辑本会话变量（只影响这段对话）"
                  >
                    变量
                  </button>
                  <button
                    type="button"
                    className="ngd-lengthpill"
                    onClick={() => setScriptsOpen(true)}
                    disabled={!sessionId || !displayMaster?.id || busy || items === null || isGroupChat}
                    aria-haspopup="dialog"
                    title={isGroupChat ? "群聊暂不支持脚本沙箱（后续支持）；脚本仅单聊可用" : "查看本卡声明的脚本，显式启用后在隔离沙箱中运行（仅影响当前会话变量）"}
                  >
                    脚本
                  </button>
                  <ReplyLengthControl
                    key={sessionId ?? "chat"}
                    tier={replyLengthTier}
                    onChange={handleReplyLengthTierChange}
                    disabled={busy || items === null}
                  />
                </span>
              ) : (
                <span>Enter 发送 · Shift+Enter 换行 · 会长由 AI 扮演</span>
              )}
            </div>
          </div>

          <input
            ref={bgInputRef}
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              e.target.value = "";
              if (f) void setBackgroundFile(f);
            }}
          />
        </div>

        <aside className="ngd-homerail ngd-scroll">
          <div className="ngd-presence">
            <div
              className={cx("ngd-hero", portraitURL ? "is-clickable" : "")}
              onClick={() => { if (portraitURL) openLightbox(portraitURL); }}
              role={portraitURL ? "button" : undefined}
              title={portraitURL ? "点击查看完整肖像" : undefined}
            >
              <MasterPortrait masterId={displayMaster?.id ?? "master"} name={masterName} imageURL={portraitURL} alt={useAlt} height={252} />
              <div className="ngd-hero-top">
                {useAlt ? <span className="ngd-hero-chip is-rose">R18 · 暗面</span> : null}
                <span className="ngd-hero-chip">会长</span>
              </div>
              <div className="ngd-hero-info">
                <div className="ngd-hero-name">{masterName}</div>
                <div className="ngd-hero-subline">
                  <span className="ngd-hero-affinity">{affinity}</span>
                  {heroTags.map((t) => <span key={t} className="ngd-hero-tag">{t}</span>)}
                </div>
              </div>
            </div>
            <div className="ngd-portraitswitch" role="group" aria-label="切换会长肖像（明面 / 暗面）">
              <button
                type="button"
                className={cx("ngd-portraitswitch-btn", !useAlt && "is-on")}
                aria-pressed={!useAlt}
                onClick={() => setPortraitSide("normal")}
              >
                <Sun size={12} strokeWidth={1.8} /> 明面
              </button>
              <button
                type="button"
                className={cx("ngd-portraitswitch-btn is-dark", useAlt && "is-on")}
                aria-pressed={useAlt}
                disabled={!canUseAlt}
                title={canUseAlt ? "切换到暗面肖像" : !altURL ? "这位会长还没有暗面肖像——可在「会长 → 肖像工作室」上传" : "先在「设置 → 内容/R18」开启 R18 内容"}
                onClick={() => { if (canUseAlt) setPortraitSide("alt"); }}
              >
                <Moon size={12} strokeWidth={1.8} /> 暗面 <i className="ngd-portraitswitch-r18">R18</i>
              </button>
              {!canUseAlt ? (
                <span className="ngd-portraitswitch-note">{!altURL ? "未设暗面" : "R18 未开启"}</span>
              ) : null}
            </div>
            {heroIntro ? <p className="ngd-presence-intro">{heroIntro}</p> : null}
            <div className="ngd-presence-actions">
              <Btn tone="quiet" size="xs" full icon={<ArrowRight size={11} />} onClick={() => navigate("masters")}>更换会长</Btn>
              <Btn tone="ghost" size="xs" full onClick={() => { if (greetingMasterId) setGreetingEditorOpen(true); else toast("还没有可以编辑的会长卡。", "error"); }}>开场白</Btn>
            </div>
          </div>

          {useAlt && mode === "chat" ? (
            <section className="ngd-railcard ngd-darkscenes" aria-label="暗面场景图">
              <div className="ngd-railcard-head">
                <Kicker text="暗面时刻 · SIDE B" tint="var(--n-rose)" />
                <span className="ngd-darkcount">{darkImages.length} 张</span>
              </div>
              <p className="ngd-darkscenes-lead">
                以明面肖像为参考，严格按当前这一幕描摹；每次点一下，就多留一张。
              </p>
              <div className="ngd-darkscenes-actions">
                <Btn
                  tone="rose"
                  size="sm"
                  full
                  icon={<Sparkles size={12} strokeWidth={1.9} />}
                  loading={darkGenerating || darkStarting}
                  disabled={darkGenerating || darkStarting || darkLoading || !sessionId}
                  onClick={() => void startDarkScene()}
                  title={!sessionId ? "先和会长聊两句，再生成暗面场景" : undefined}
                >
                  {darkStarting
                    ? "正在准备可编辑请求…"
                    : darkGenerating
                      ? (imageBackend === "mflux" ? "正在描摹当前这一幕…" : "正在通过 API 描摹…")
                      : "生成当前暗面场景"}
                </Btn>
              </div>
              {darkGenerating ? (
                <p className="ngd-darkscenes-hint">
                  {imageBackend === "mflux"
                    ? "本地生成较慢（约 2–5 分钟，视内存而定）；完成后这张会收进下面的相册。"
                    : "正在通过云端 API 描摹当前这一幕；完成后这张会收进下面的相册。"}
                </p>
              ) : null}
              {darkStarting ? (
                <p className="ngd-darkscenes-hint">正在根据当前一幕整理可编辑的 API 请求……</p>
              ) : null}
              {darkError ? (
                <div className="ngd-darkscenes-error" role="alert">{darkError}</div>
              ) : null}
              {darkLoading && darkImages.length === 0 ? (
                <div className="ngd-darkscenes-loading"><Spinner size={13} label="正在翻开暗面相册……" /></div>
              ) : darkImages.length > 0 ? (
                <>
                  <div className="ngd-darkgrid">
                    {darkImages.slice(0, 4).map((img) => (
                      <button
                        key={img.id}
                        type="button"
                        className="ngd-darkthumb"
                        title={img.prompt}
                        onClick={() => { setDarkGalleryFocus(img.id); setDarkGalleryOpen(true); }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={img.url} alt={`暗面场景图 · ${fmtDate(img.createdAt)}`} loading="lazy" draggable={false} />
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="ngd-textbtn gold ngd-darkopen"
                    onClick={() => { setDarkGalleryFocus(null); setDarkGalleryOpen(true); }}
                  >
                    <Images size={11} /> 查看全部 {darkImages.length} 张 →
                  </button>
                </>
              ) : !darkLoading ? (
                <p className="ngd-railcard-empty">还没有暗面时刻。点上面的按钮，把当前这一幕留成第一张。</p>
              ) : null}
            </section>
          ) : null}

          <button type="button" className="ngd-stats" onClick={() => navigate("character")}>
            <div className="ngd-stats-head"><Kicker text="冒险者档案" tint="var(--n-aqua)" /><ArrowRight size={11} /></div>
            {ctx.character ? (
              <>
                <div className="ngd-stats-main">
                  <span className="ngd-rank">{ctx.character.rank}</span>
                  <div className="ngd-stats-lv">
                    <div className="ngd-stats-lvline">
                      <strong>Lv.{ctx.character.totalLevel}</strong>
                      <span>{ctx.character.rank} 级冒险者</span>
                    </div>
                    <ProgressBar value={1 - ctx.character.xpToNextLevel / Math.max(ctx.character.nextLevelXpRequired, 1)} tint="var(--n-aqua)" height={3} />
                    <span className="ngd-stats-xp">距下一级 {ctx.character.xpToNextLevel} XP</span>
                  </div>
                  <div className="ngd-stats-gold"><strong>{ctx.character.gold}</strong><span>金币</span></div>
                </div>
                <div className="ngd-stats-rule" />
                <div className="ngd-stats-week">
                  <div><span>{ctx.character.weeklyBoss.name.replace("本周讨伐：", "本周 · ")}</span><em>{ctx.character.weeklyBoss.progress}/{ctx.character.weeklyBoss.target}</em></div>
                  <ProgressBar value={ctx.character.weeklyBoss.progress / Math.max(ctx.character.weeklyBoss.target, 1)} tint="var(--n-gold)" height={3} />
                </div>
              </>
            ) : (
              <div className="ngd-stats-loading"><Spinner label="读取档案中……" /></div>
            )}
          </button>

          {mode === "chat" ? (
            <div className="ngd-railcard">
              <div className="ngd-railcard-head">
                <Kicker text="对话卷宗" tint="var(--n-aqua)" />
                <button type="button" className="ngd-textbtn gold" onClick={() => void createSession()}><Plus size={11} /> 新对话</button>
              </div>
              {sessions.length === 0 ? (
                <p className="ngd-railcard-empty">这段对话还没有被命名。说第一句话，卷宗就会开始生长。</p>
              ) : (
                <div className="ngd-sessionlist">
                  {sessions.slice(0, 5).map((s) => (
                    <div key={s.id} className={cx("ngd-sessionrow", s.id === sessionId && "is-on")}>
                      <button type="button" className="ngd-session-main" onClick={() => selectSession(s.id)} title={s.title}>
                        <span className="ngd-session-title">
                          {s.isGroup ? <Badge tint="aqua" className="ngd-session-groupbadge">群聊</Badge> : null}
                          <span className="ngd-session-titletext">{s.title}</span>
                        </span>
                        {s.isGroup ? (
                          <span className="ngd-session-groupnames">
                            {(s.participants ?? []).map((p) => p.name).join(" / ")}
                          </span>
                        ) : null}
                        <span className="ngd-session-meta">{s.messageCount} 条 · {fmtDate(s.updatedAt)}</span>
                      </button>
                      <span className="ngd-session-actions">
                        <button type="button" title="改名" aria-label="改名" onClick={() => void renameSession(s)}><Pencil size={11} /></button>
                        <button type="button" title="删除" aria-label="删除对话" onClick={() => void deleteSession(s)}><Trash2 size={11} /></button>
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="ngd-session-bg">
                <button type="button" className="ngd-textbtn" disabled={bgBusy} onClick={() => bgInputRef.current?.click()}>
                  {bgBusy ? "上传中……" : bgURL ? "更换此间背景" : "为这段对话选一张背景"}
                </button>
                {bgURL ? (
                  <button type="button" className="ngd-textbtn is-dim" disabled={bgBusy} onClick={() => void setBackgroundFile(null)}>清除</button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="ngd-railcard">
              <div className="ngd-railcard-head">
                <Kicker text="最近委托" tint="var(--n-gold)" />
                <button type="button" className="ngd-textbtn aqua" onClick={() => navigate("quests")}>告示板 →</button>
              </div>
              {activeQuests.length === 0 ? (
                <p className="ngd-railcard-empty">还没有挂起的委托。
去主厅和会长聊聊，让第一件事成形。</p>
              ) : (
                <div className="ngd-questlist">
                  {activeQuests.map((q) => (
                    <button key={q.id} type="button" className="ngd-questrow" onClick={() => navigate("quests")}>
                      <span className="ngd-questdot" />
                      <span className="ngd-questrow-main">
                        <span className="ngd-questrow-title">{q.title}</span>
                        <span className="ngd-questrow-meta">{QUEST_TYPE[q.type] ?? q.type} · {ATTR_LABEL[q.primaryAttr] ?? q.primaryAttr} ×{q.primaryWeight}</span>
                      </span>
                      <span className="ngd-queststars">{"★".repeat(Math.max(1, Math.round(q.difficulty)))}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="ngd-rail-foot">— NG+ GUILD · 仅属于你的协会 —</div>
        </aside>
      </div>

      {greetingEditorOpen && greetingMasterId ? (
        <GreetingEditorModal
          masterId={greetingMasterId}
          masterName={greetingMasterName}
          onClose={() => setGreetingEditorOpen(false)}
          onSaved={() => {
            toast("开场白已经写好。", "success");
            // Incremental responses omit greeting/sessions — reload fully so the
            // new first greeting + alternate list take effect immediately.
            if (modeRef.current === "chat") loadTimeline("chat", sessionRef.current);
            void refreshShell();
          }}
        />
      ) : null}

      {requestDraft ? (
        <ImageRequestModal
          draft={requestDraft}
          busy={requestBusy}
          error={requestError}
          onCancel={() => { if (!requestBusy) { setRequestDraft(null); setRequestError(null); } }}
          onSubmit={(edits) => void submitImageRequest(edits)}
        />
      ) : null}

      <VariablePanel
        sessionId={sessionId}
        open={variablesOpen}
        onClose={() => setVariablesOpen(false)}
        participants={isGroupChat ? groupParticipants : undefined}
        initialSpeakerId={isGroupChat ? groupSpeakerId : null}
      />

      <GroupChatDialog
        open={groupDialogOpen}
        onClose={() => setGroupDialogOpen(false)}
        currentMaster={groupHost}
        sessionId={sessionId}
        onCreated={(newId) => { selectSession(newId); }}
        onChanged={() => {
          void refreshShell();
          loadTimeline("chat", sessionRef.current);
        }}
        onDeleted={() => {
          void refreshShell();
          const fallback = sessions.find((s) => s.id !== sessionId && !s.isGroup)?.id ?? null;
          loadTimeline("chat", fallback);
        }}
      />

      <SandboxPanel
        masterId={displayMaster?.id ?? activeChatMasterId ?? null}
        sessionId={sessionId}
        open={scriptsOpen}
        onClose={() => setScriptsOpen(false)}
      />

      {darkGalleryOpen && useAlt && darkMasterId ? (
        <DarkSceneGalleryModal
          masterId={darkMasterId}
          masterName={displayMaster?.name ?? masterName}
          images={darkImages}
          initialId={darkGalleryFocus}
          onClose={() => { setDarkGalleryOpen(false); setDarkGalleryFocus(null); }}
          onDeleted={(ids) => {
            setDarkImages((prev) => prev.filter((img) => !ids.includes(img.id)));
            setDarkGalleryFocus(null);
          }}
        />
      ) : null}
    </section>
  );
}
