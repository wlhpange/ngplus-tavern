"use client";

/**
 * 聊天记录 · 协会的旧档案
 * 归档时间线：搜索（200ms 防抖）/ 类型筛选 / 回到某天 / 加载更早；
 * 右侧为档案概览与日期索引。数据沿用 /api/records?limit=&kind=&q=&before=
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  CalendarDays,
  ChevronDown,
  Coins,
  RotateCw,
  ScrollText,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import ChatText from "@/components/ChatText";
import { ATTR_LABEL, KIND_LABEL, itemDisplay } from "@/lib/labels";
import { useDesktop } from "./context";
import {
  Avatar,
  Badge,
  Btn,
  EmptyState,
  IconBtn,
  PageShell,
  ProgressBar,
  Segmented,
  Spinner,
  cx,
  fmtTime,
} from "./ui";
import "./RecordsPage.css";

/* ------------------------------------------------------------------ types */

interface ApiMessage {
  id: string;
  role: "user" | "master";
  content: string;
  sender: string;
  createdAt: number;
  image?: string | null;
}

interface SettlementData {
  id: string;
  kind: string;
  questTitle: string | null;
  completionRatio: number | null;
  confidence: number | null;
  xpAwarded: number;
  goldAwarded: number;
  attrSplit: Record<string, number>;
  adjustments: Record<string, unknown> | null;
  createdAt: number;
}

type RecordItem =
  | { type: "message"; message: ApiMessage }
  | { type: "settlement"; settlement: SettlementData };

type Kind = "all" | "chat" | "settlement";
type Tint = "gold" | "aqua" | "violet" | "rose" | "muted" | "success" | "danger";

type ApiRecord =
  | ({ type: "message" } & ApiMessage)
  | { type: "settlement"; settlement: SettlementData };

interface RecordsResponse {
  items?: ApiRecord[];
  hasMore?: boolean;
  nextBefore?: number | null;
}

interface DayGroup {
  key: string;
  day: number;
  year: number;
  month: number;
  weekday: string;
  monthLabel: string;
  count: number;
  items: RecordItem[];
}

interface MonthGroup {
  key: string;
  label: string;
  en: string;
  days: DayGroup[];
}

interface Archive {
  months: MonthGroup[];
  days: DayGroup[];
}

/* ------------------------------------------------------------------ constants & helpers */

const PAGE_SIZE = 40;
const SEARCH_DEBOUNCE_MS = 200;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const MONTH_EN = [
  "JANUARY",
  "FEBRUARY",
  "MARCH",
  "APRIL",
  "MAY",
  "JUNE",
  "JULY",
  "AUGUST",
  "SEPTEMBER",
  "OCTOBER",
  "NOVEMBER",
  "DECEMBER",
];
const NUMBER_FMT = new Intl.NumberFormat("zh-CN");

const KIND_OPTIONS: { key: Kind; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "chat", label: "对话" },
  { key: "settlement", label: "结算" },
];

const ATTR_COLOR: Record<string, string> = {
  vitality: "#e2795e",
  mind: "#7dacd6",
  willpower: "#b5a0ef",
  will: "#b5a0ef",
  wealth: "#d9b061",
  social: "#df9bbd",
  creativity: "#6fdbd0",
  create: "#6fdbd0",
};

const SETTLE_SEAL: Record<string, string> = {
  quest_complete: "契",
  mainline_complete: "契",
  review_adjustment: "核",
  purchase: "购",
  gift: "礼",
  skill_purchase: "星",
  title_grant: "冕",
  level_up: "升",
  bonus: "赏",
  achievement: "勋",
  weekly_boss: "伐",
  difficulty_calibration: "校",
};

const KIND_TINT: Record<string, Tint> = {
  quest_complete: "gold",
  mainline_complete: "gold",
  review_adjustment: "aqua",
  purchase: "violet",
  gift: "rose",
  skill_purchase: "violet",
  title_grant: "gold",
  level_up: "gold",
  bonus: "success",
  achievement: "gold",
  weekly_boss: "rose",
  difficulty_calibration: "muted",
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function todayInputValue(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 已应用的「截至」日期（before 为所选日期次日 0 点，含当天） */
function dateLabelFromBefore(before: number): string {
  const d = new Date(before - 1);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function itemTime(it: RecordItem): number {
  return it.type === "message" ? it.message.createdAt : it.settlement.createdAt;
}

function dateKeyOf(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function signed(n: number): string {
  return `${n > 0 ? "+" : ""}${NUMBER_FMT.format(n)}`;
}

function normalizeItems(raw: ApiRecord[] | undefined): RecordItem[] {
  return (raw ?? []).map((it) =>
    it.type === "message"
      ? { type: "message", message: it }
      : { type: "settlement", settlement: it.settlement },
  );
}

/** 倒序列表 → 按月 / 按日分组（Map 保持插入顺序：新 → 旧） */
function buildArchive(items: RecordItem[]): Archive {
  const byDay = new Map<string, DayGroup>();
  const days: DayGroup[] = [];
  for (const it of items) {
    const ts = itemTime(it);
    const d = new Date(ts);
    const key = dateKeyOf(ts);
    let g = byDay.get(key);
    if (!g) {
      g = {
        key,
        day: d.getDate(),
        year: d.getFullYear(),
        month: d.getMonth() + 1,
        weekday: WEEKDAYS[d.getDay()],
        monthLabel: `${d.getFullYear()}年${d.getMonth() + 1}月`,
        count: 0,
        items: [],
      };
      byDay.set(key, g);
      days.push(g);
    }
    g.items.push(it);
    g.count += 1;
  }

  const months: MonthGroup[] = [];
  for (const g of days) {
    const mk = `${g.year}-${g.month}`;
    let m = months[months.length - 1];
    if (!m || m.key !== mk) {
      m = { key: mk, label: g.monthLabel, en: `${MONTH_EN[g.month - 1]} · ${g.year}`, days: [] };
      months.push(m);
    }
    m.days.push(g);
  }
  return { months, days };
}

/* ------------------------------------------------------------------ message row */

const MessageRow = memo(function MessageRow({
  message,
  avatarURL,
  scopeId,
  onOpenImage,
}: {
  message: ApiMessage;
  avatarURL: string | null;
  scopeId?: string;
  onOpenImage: (url: string) => void;
}) {
  const mine = message.role === "user";
  const sender = message.sender || (mine ? "你" : "会长");
  const image = message.image ?? null;
  return (
    <div className={cx("ngd-rec-msg", mine ? "is-user" : "is-master")}>
      {mine ? null : <Avatar name={sender} url={avatarURL} size={28} className="ngd-rec-msgavatar" />}
      <div className="ngd-rec-msgmain">
        <div className="ngd-rec-msgmeta">
          <span className="ngd-rec-msgsender">{sender}</span>
          <span className="ngd-rec-msgtime">{fmtTime(message.createdAt)}</span>
        </div>
        <div
          className="ngd-rec-bubble"
          onClick={(e) => {
            const target = e.target as HTMLElement;
            if (target.tagName === "IMG") {
              const img = target as HTMLImageElement;
              const src = img.currentSrc || img.src;
              if (src) {
                e.preventDefault();
                onOpenImage(src);
              }
            }
          }}
        >
          <ChatText text={message.content} scopeId={scopeId} />
        </div>
        {image ? (
          <button
            type="button"
            className="ngd-rec-msgimage"
            onClick={() => onOpenImage(image)}
            title="查看大图"
            aria-label="查看大图"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={image} alt="对话配图" loading="lazy" />
          </button>
        ) : null}
      </div>
    </div>
  );
});

/* ------------------------------------------------------------------ settlement card */

const SettlementRow = memo(function SettlementRow({ settlement: s }: { settlement: SettlementData }) {
  const [open, setOpen] = useState(false);
  const kindLabel = KIND_LABEL[s.kind] ?? s.kind;
  const title = s.questTitle ?? kindLabel;
  const kicker = s.questTitle ? kindLabel : "结算回执";
  const tint: Tint = KIND_TINT[s.kind] ?? "muted";
  const seal = SETTLE_SEAL[s.kind] ?? "账";
  const ratio = s.completionRatio;
  const partial = ratio != null && ratio < 1;
  const pct = ratio != null ? Math.round(ratio * 100) : null;
  const overdue = s.adjustments?.was_overdue === true;
  const rarity =
    s.adjustments?.rarity === "legendary"
      ? "传说"
      : s.adjustments?.rarity === "rare"
        ? "稀有"
        : null;
  const itemKey = typeof s.adjustments?.item_key === "string" ? s.adjustments.item_key : null;
  const reason = typeof s.adjustments?.reason === "string" ? s.adjustments.reason : null;
  const attrs = Object.entries(s.attrSplit).filter(([, v]) => v !== 0);
  const hasExtra = ratio != null || s.confidence != null || Boolean(rarity) || Boolean(itemKey) || Boolean(reason);

  return (
    <article className="ngd-rec-settle" data-kind={s.kind}>
      <div className="ngd-rec-settle-head">
        <span className="ngd-rec-settle-seal" aria-hidden>
          {seal}
        </span>
        <div className="ngd-rec-settle-main">
          <div className="ngd-rec-settle-kicker">
            <Badge tint={tint}>{kicker}</Badge>
            <span className="ngd-rec-settle-time">{fmtTime(s.createdAt)}</span>
            {partial ? <Badge tint="gold">部分完成 {pct}%</Badge> : null}
            {overdue ? <Badge tint="danger">逾期补结算</Badge> : null}
          </div>
          <p className="ngd-rec-settle-title">{title}</p>
        </div>
        <div className="ngd-rec-settle-nums">
          {s.xpAwarded !== 0 ? (
            <span className={cx("ngd-rec-num is-xp", s.xpAwarded < 0 && "is-down")}>
              <Sparkles size={11} strokeWidth={1.8} aria-hidden />
              <b>{signed(s.xpAwarded)}</b>
              <em>XP</em>
            </span>
          ) : null}
          {s.goldAwarded !== 0 ? (
            <span className={cx("ngd-rec-num is-gold", s.goldAwarded < 0 && "is-down")}>
              <Coins size={11} strokeWidth={1.8} aria-hidden />
              <b>{signed(s.goldAwarded)}</b>
              <em>金币</em>
            </span>
          ) : null}
          {s.xpAwarded === 0 && s.goldAwarded === 0 ? (
            <span className="ngd-rec-num is-quiet">无数值变动</span>
          ) : null}
        </div>
      </div>

      {attrs.length > 0 || hasExtra ? (
        <div className="ngd-rec-settle-foot">
          {attrs.length > 0 ? (
            <div className="ngd-rec-settle-attrs" aria-label="属性收益">
              {attrs.map(([k, v]) => (
                <span
                  key={k}
                  className="ngd-rec-attr"
                  style={{ ["--attr" as string]: ATTR_COLOR[k] ?? "var(--n-text)" }}
                >
                  {ATTR_LABEL[k] ?? k}
                  <b>
                    {v > 0 ? "+" : ""}
                    {v}
                  </b>
                </span>
              ))}
            </div>
          ) : null}
          {hasExtra ? (
            <button
              type="button"
              className="ngd-rec-settle-toggle"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
            >
              {open ? "收起详情" : "展开详情"}
              <ChevronDown size={12} strokeWidth={1.8} className={open ? "is-open" : ""} aria-hidden />
            </button>
          ) : null}
        </div>
      ) : null}

      {hasExtra && open ? (
        <div className="ngd-rec-settle-detail">
          {ratio != null ? (
            <div className="ngd-rec-ratio">
              <div className="ngd-rec-ratio-line">
                <span>完成度</span>
                <b>{pct}%</b>
              </div>
              <ProgressBar value={ratio} tint={partial ? "var(--n-gold)" : "var(--n-aqua)"} height={4} />
            </div>
          ) : null}
          <div className="ngd-rec-settle-facts">
            {s.confidence != null ? (
              <span className="ngd-chip">判定置信 {Math.round(s.confidence * 100)}%</span>
            ) : null}
            {rarity ? <span className="ngd-chip">{rarity}品质</span> : null}
            {itemKey ? (
              <span className="ngd-chip">
                {s.kind === "purchase" ? "购入" : "送出"} · {itemDisplay(itemKey)}
              </span>
            ) : null}
            {overdue ? <span className="ngd-chip">逾期补结算</span> : null}
          </div>
          {reason ? (
            <p className="ngd-rec-settle-reason">
              <span>{s.kind === "review_adjustment" ? "复核理由" : "备注"}</span>
              {reason}
            </p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
});

/* ------------------------------------------------------------------ page */

export default function RecordsPage() {
  const { navigate, openLightbox, toast, masters } = useDesktop();
  const rootRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);

  const [items, setItems] = useState<RecordItem[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  const [kind, setKind] = useState<Kind>("all");
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [dateValue, setDateValue] = useState("");
  const [dateBefore, setDateBefore] = useState<number | null>(null);
  const [activeDay, setActiveDay] = useState<string | null>(null);

  const todayValue = useMemo(todayInputValue, []);
  const archive = useMemo(() => buildArchive(items), [items]);
  const days = archive.days;

  const avatarByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of masters) {
      if (m.avatar && !map.has(m.name)) map.set(m.name, m.avatar);
    }
    return map;
  }, [masters]);

  // 记录页的消息只有 sender 名称：能按现有会长表映射到 id 就用 master:<id>，
  // 否则退回按 sender 的稳定种子；都没有时交给 MarkdownBody 的默认内容哈希。
  const scopeByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of masters) {
      if (m.name && !map.has(m.name)) map.set(m.name, "master:" + m.id);
    }
    return map;
  }, [masters]);

  const stats = useMemo(() => {
    let messages = 0;
    let settlements = 0;
    let xp = 0;
    let gold = 0;
    for (const it of items) {
      if (it.type === "message") {
        messages += 1;
      } else {
        settlements += 1;
        xp += it.settlement.xpAwarded;
        gold += it.settlement.goldAwarded;
      }
    }
    return { count: items.length, messages, settlements, xp, gold };
  }, [items]);

  const hasFilters = query !== "" || kind !== "all" || dateBefore != null;
  const searchPending = searchInput.trim() !== query;

  /* ---- fetching ---- */

  const loadFirst = useCallback(async () => {
    const seq = ++requestSeq.current;
    setPhase("loading");
    setError(null);
    setItems([]);
    setHasMore(false);
    setNextBefore(null);
    setMoreError(null);
    setLoadingMore(false);
    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), kind });
      if (query) params.set("q", query);
      if (dateBefore != null) params.set("before", String(dateBefore));
      const res = await fetch(`/api/records?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`records ${res.status}`);
      const data = (await res.json()) as RecordsResponse;
      if (seq !== requestSeq.current) return;
      setItems(normalizeItems(data.items));
      setHasMore(Boolean(data.hasMore));
      setNextBefore(data.nextBefore ?? null);
      setPhase("ready");
    } catch {
      if (seq !== requestSeq.current) return;
      setItems([]);
      setHasMore(false);
      setNextBefore(null);
      setPhase("error");
      setError("记录没能取出来，稍后再试。");
    }
  }, [kind, query, dateBefore]);

  const loadMore = useCallback(async () => {
    if (loadingMore || phase !== "ready" || !hasMore || nextBefore == null) return;
    const seq = requestSeq.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        kind,
        before: String(nextBefore),
      });
      if (query) params.set("q", query);
      const res = await fetch(`/api/records?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`records ${res.status}`);
      const data = (await res.json()) as RecordsResponse;
      if (seq !== requestSeq.current) return;
      const batch = normalizeItems(data.items);
      setItems((prev) => [...prev, ...batch]);
      setHasMore(Boolean(data.hasMore));
      setNextBefore(data.nextBefore ?? null);
    } catch {
      if (seq !== requestSeq.current) return;
      setMoreError("更早的记录没能接上，再试一次。");
    } finally {
      if (seq === requestSeq.current) setLoadingMore(false);
    }
  }, [kind, query, loadingMore, phase, hasMore, nextBefore]);

  /* ---- effects ---- */

  // 首次加载 & 筛选 / 搜索 / 日期变化时重新读取
  useEffect(() => {
    void loadFirst();
  }, [loadFirst]);

  // 重置条件后回到卷首
  useEffect(() => {
    const scroller = rootRef.current?.closest<HTMLElement>(".ngd-pagebody");
    if (scroller) scroller.scrollTop = 0;
    setActiveDay(null);
  }, [kind, query, dateBefore]);

  // 搜索防抖 200ms
  useEffect(() => {
    const next = searchInput.trim();
    if (next === query) return;
    const timer = window.setTimeout(() => {
      setQuery((prev) => (prev === next ? prev : next));
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, query]);

  // 滚动时点亮右侧日期索引（事件驱动，无 rAF 循环）
  useEffect(() => {
    if (phase !== "ready" || days.length === 0) {
      setActiveDay(null);
      return;
    }
    const scroller = rootRef.current?.closest<HTMLElement>(".ngd-pagebody");
    if (!scroller) return;
    const measure = () => {
      const anchor = scroller.getBoundingClientRect().top + 86;
      let current = days[0].key;
      for (const g of days) {
        const el = document.getElementById(`ngd-rec-day-${g.key}`);
        if (el && el.getBoundingClientRect().top <= anchor) current = g.key;
      }
      setActiveDay((prev) => (prev === current ? prev : current));
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    return () => scroller.removeEventListener("scroll", measure);
  }, [phase, days]);

  /* ---- handlers ---- */

  const flushSearch = useCallback(() => {
    const next = searchInput.trim();
    setQuery((prev) => (prev === next ? prev : next));
  }, [searchInput]);

  function clearSearch() {
    setSearchInput("");
    setQuery("");
  }

  function changeKind(next: Kind) {
    if (next === kind) return;
    setKind(next);
    flushSearch();
  }

  function applyDateJump() {
    const value = dateValue;
    if (!value) {
      toast("先选一个日期，再跳过去。", "error");
      return;
    }
    const [y, m, d] = value.split("-").map(Number);
    if (!y || !m || !d) {
      toast("日期格式不对，换一天试试。", "error");
      return;
    }
    const dayStart = new Date(y, m - 1, d);
    if (Number.isNaN(dayStart.getTime())) {
      toast("日期格式不对，换一天试试。", "error");
      return;
    }
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    if (dayStart.getTime() > endOfToday.getTime()) {
      toast("还没到的日子，翻不到档案。", "error");
      return;
    }
    // before 为次日 0 点：包含所选那一天，从该日往回看
    const before = new Date(y, m - 1, d + 1).getTime();
    flushSearch();
    setDateBefore(before);
  }

  function clearDate() {
    flushSearch();
    setDateValue("");
    setDateBefore(null);
  }

  function clearAllFilters() {
    setSearchInput("");
    setQuery("");
    setKind("all");
    setDateValue("");
    setDateBefore(null);
  }

  function jumpToDay(key: string) {
    const el = document.getElementById(`ngd-rec-day-${key}`);
    if (!el) return;
    el.scrollIntoView({ block: "start" });
    setActiveDay(key);
  }

  function scrollToTop() {
    const scroller = rootRef.current?.closest<HTMLElement>(".ngd-pagebody");
    if (scroller) scroller.scrollTop = 0;
    setActiveDay(null);
  }

  /* ---- derived copy ---- */

  const loading = phase === "loading";
  const statsDash = loading || phase === "error";
  const emptyTitle = hasFilters ? "没有找到匹配的记录" : "档案室还是空的";
  const emptyText = hasFilters
    ? query
      ? `没有找到含「${query}」的记录，换个关键词或筛选试试。`
      : dateBefore != null && kind === "all"
        ? `${dateLabelFromBefore(dateBefore)}及之前没有留下记录，换个日期或回最新看看。`
        : "换个关键词、类型或日期再试试。"
    : "去和会长说点什么吧，等旧日积成册，这里就会亮起灯。";

  return (
    <PageShell
      kicker="THE CHRONICLE · 聊天记录"
      title="协会的旧档案"
      subtitle="三天之前的对话都在这里，按月归档。可以搜索、筛选，也可以回到某一天。"
      pageClassName="ngd-rec-page"
      bodyClassName="ngd-rec-body"
      actions={
        <Btn
          tone="quiet"
          size="sm"
          icon={<ArrowLeft size={14} strokeWidth={1.8} />}
          onClick={() => navigate("home")}
        >
          回到主厅
        </Btn>
      }
    >
      <div className="ngd-rec" ref={rootRef}>
        <section className="ngd-rec-filter" aria-label="筛选与检索">
          <div className="ngd-rec-controls">
            <form
              className="ngd-rec-search"
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                flushSearch();
              }}
            >
              <Search size={14} strokeWidth={1.8} aria-hidden />
              <input
                className="ngd-rec-searchinput"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && searchInput) {
                    e.preventDefault();
                    clearSearch();
                  }
                }}
                placeholder="输入即搜：委托名、会长说过的话……"
                aria-label="搜索聊天记录"
                autoComplete="off"
                spellCheck={false}
              />
              {searchPending ? <span className="ngd-rec-searchwait" aria-hidden /> : null}
              {searchInput ? (
                <IconBtn
                  icon={<X size={12} strokeWidth={2} />}
                  label="清除搜索"
                  size={24}
                  onClick={clearSearch}
                  className="ngd-rec-searchclear"
                />
              ) : null}
            </form>

            <Segmented options={KIND_OPTIONS} value={kind} onChange={changeKind} size="sm" />

            <div className="ngd-rec-datejump">
              <CalendarDays size={13} strokeWidth={1.8} aria-hidden />
              <span className="ngd-rec-datecap">回到某天</span>
              <input
                className="ngd-rec-dateinput"
                type="date"
                value={dateValue}
                max={todayValue}
                aria-label="选择要回到的日期"
                onChange={(e) => setDateValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyDateJump();
                  }
                }}
              />
              <Btn
                tone={dateValue ? "gold" : "quiet"}
                size="xs"
                onClick={applyDateJump}
                disabled={!dateValue}
                title="翻到所选日期（含当天），从那天往回看"
              >
                跳到
              </Btn>
              {dateBefore != null ? (
                <button type="button" className="ngd-rec-cleardate" onClick={clearDate}>
                  回最新
                </button>
              ) : null}
            </div>
          </div>

          <div className="ngd-rec-filtermeta">
            <span className="ngd-rec-metacount">
              <i aria-hidden />
              {phase === "error" ? "读取失败" : `已加载 ${loading ? "…" : NUMBER_FMT.format(stats.count)} 条`} · 每页 {PAGE_SIZE} 条
            </span>
            {kind !== "all" ? (
              <span className="ngd-rec-metachip is-gold">
                仅看{kind === "chat" ? "对话" : "结算"}
                <button type="button" aria-label="恢复全部类型" onClick={() => changeKind("all")}>
                  <X size={10} strokeWidth={2} />
                </button>
              </span>
            ) : null}
            {query ? (
              <span className="ngd-rec-metachip is-aqua">
                搜索「{query}」
                <button type="button" aria-label="清除搜索" onClick={clearSearch}>
                  <X size={10} strokeWidth={2} />
                </button>
              </span>
            ) : null}
            {dateBefore != null ? (
              <span className="ngd-rec-metachip is-gold">
                截至 {dateLabelFromBefore(dateBefore)}
                <button type="button" aria-label="回到最新" onClick={clearDate}>
                  <X size={10} strokeWidth={2} />
                </button>
              </span>
            ) : null}
            {searchPending && !loading ? (
              <span className="ngd-rec-metawait">眨眼间就搜……</span>
            ) : null}
            {loading ? (
              <span className="ngd-rec-metaloading" role="status">
                <Spinner size={11} label="正在翻档案……" />
              </span>
            ) : hasFilters ? (
              <button type="button" className="ngd-rec-metaclear" onClick={clearAllFilters}>
                清除筛选
              </button>
            ) : null}
          </div>
        </section>

        <div className="ngd-rec-layout">
          <section className="ngd-rec-timeline" aria-label="记录时间线">
            <div className="ngd-rec-tlhead">
              <span className="ngd-rec-tltitle">
                <ScrollText size={12} strokeWidth={1.8} aria-hidden />
                卷宗摘录
              </span>
              <span className="ngd-rec-tlorder">倒序 · 新 → 旧</span>
            </div>

            {phase === "loading" ? (
              <div className="ngd-rec-loading" role="status" aria-live="polite">
                <div className="ngd-rec-skeleton" aria-hidden>
                  <span className="is-master" />
                  <span className="is-user" />
                  <span className="is-master" />
                  <span className="is-settle" />
                </div>
                <Spinner size={15} label="正在翻档案室……" />
              </div>
            ) : phase === "error" ? (
              <div className="ngd-rec-state">
                <EmptyState
                  icon={<AlertTriangle size={22} strokeWidth={1.7} />}
                  title="档案没能翻出来"
                  text={error ?? "记录没能取出来，稍后再试。"}
                  action={
                    <Btn
                      tone="gold"
                      size="sm"
                      icon={<RotateCw size={12} strokeWidth={1.9} />}
                      onClick={() => void loadFirst()}
                    >
                      重新读取
                    </Btn>
                  }
                />
              </div>
            ) : items.length === 0 ? (
              <div className="ngd-rec-state">
                <EmptyState
                  icon={<Archive size={22} strokeWidth={1.6} />}
                  title={emptyTitle}
                  text={emptyText}
                  action={
                    hasFilters ? (
                      <Btn
                        tone="quiet"
                        size="sm"
                        icon={<RotateCw size={12} strokeWidth={1.9} />}
                        onClick={clearAllFilters}
                      >
                        清除全部筛选
                      </Btn>
                    ) : (
                      <Btn
                        tone="quiet"
                        size="sm"
                        icon={<RotateCw size={12} strokeWidth={1.9} />}
                        onClick={() => void loadFirst()}
                      >
                        重新读取
                      </Btn>
                    )
                  }
                />
              </div>
            ) : (
              <>
                {archive.months.map((month) => (
                  <div key={month.key} className="ngd-rec-monthblock">
                    <div className="ngd-rec-month">
                      <h2 className="ngd-rec-monthname">{month.label}</h2>
                      <span className="ngd-rec-monthen">{month.en}</span>
                      <span className="ngd-rec-monthline" aria-hidden />
                    </div>
                    {month.days.map((day) => (
                      <section
                        key={day.key}
                        id={`ngd-rec-day-${day.key}`}
                        className="ngd-rec-daygroup"
                        aria-label={`${day.month}月${day.day}日 ${day.weekday}`}
                      >
                        <div className="ngd-rec-dayhead">
                          <span className="ngd-rec-daydot" aria-hidden />
                          <span className="ngd-rec-dayname">
                            {day.month}月{day.day}日
                          </span>
                          <span className="ngd-rec-dayweek">{day.weekday}</span>
                          <span className="ngd-rec-dayrule" aria-hidden />
                          <span className="ngd-rec-daycount">{day.count} 条</span>
                        </div>
                        <div className="ngd-rec-rows">
                          {day.items.map((it) =>
                            it.type === "message" ? (
                              <MessageRow
                                key={`m-${it.message.id}`}
                                message={it.message}
                                avatarURL={avatarByName.get(it.message.sender) ?? null}
                                scopeId={
                                  scopeByName.get(it.message.sender) ??
                                  (it.message.sender ? "records:" + it.message.sender : undefined)
                                }
                                onOpenImage={openLightbox}
                              />
                            ) : (
                              <SettlementRow key={`s-${it.settlement.id}`} settlement={it.settlement} />
                            ),
                          )}
                        </div>
                      </section>
                    ))}
                  </div>
                ))}

                <div className="ngd-rec-more">
                  {hasMore ? (
                    <Btn
                      tone="quiet"
                      size="sm"
                      icon={<ChevronDown size={13} strokeWidth={1.9} />}
                      loading={loadingMore}
                      onClick={() => void loadMore()}
                    >
                      {moreError ? "重试加载更早" : "加载更早"}
                    </Btn>
                  ) : (
                    <span className="ngd-rec-end">
                      <i aria-hidden />到这里就是协会最早的记录了<i aria-hidden />
                    </span>
                  )}
                </div>
                {moreError ? (
                  <p className="ngd-rec-moreerror" role="alert">{moreError}</p>
                ) : null}
              </>
            )}
          </section>

          <aside className="ngd-rec-rail ngd-scroll" aria-label="档案概览与日期索引">
            <section className="ngd-rec-railcard">
              <div className="ngd-rec-railhead">
                <span className="ngd-rec-railtitle">
                  <Archive size={12} strokeWidth={1.8} aria-hidden /> 档案概览
                </span>
                <span className="ngd-rec-railkicker">OVERVIEW</span>
              </div>
              <div className="ngd-rec-statgrid">
                <div className="ngd-rec-stat is-main">
                  <span>已载入</span>
                  <strong>{statsDash ? "—" : NUMBER_FMT.format(stats.count)}</strong>
                  <em>条</em>
                </div>
                <div className="ngd-rec-stat">
                  <span>对话</span>
                  <strong>{statsDash ? "—" : NUMBER_FMT.format(stats.messages)}</strong>
                  <em>条</em>
                </div>
                <div className="ngd-rec-stat">
                  <span>结算</span>
                  <strong>{statsDash ? "—" : NUMBER_FMT.format(stats.settlements)}</strong>
                  <em>条</em>
                </div>
                <div className="ngd-rec-stat">
                  <span>覆盖</span>
                  <strong>{statsDash ? "—" : NUMBER_FMT.format(days.length)}</strong>
                  <em>天</em>
                </div>
              </div>
              <div className="ngd-rec-statline">
                <span>结算合计</span>
                <b className={cx("is-xp", stats.xp < 0 && "is-down")}>
                  {statsDash ? "—" : `${signed(stats.xp)} XP`}
                </b>
                <b className={cx("is-gold", stats.gold < 0 && "is-down")}>
                  {statsDash ? "—" : `${signed(stats.gold)} 金币`}
                </b>
              </div>
            </section>

            <section className="ngd-rec-railcard ngd-rec-indexcard">
              <div className="ngd-rec-railhead">
                <span className="ngd-rec-railtitle">
                  <CalendarDays size={12} strokeWidth={1.8} aria-hidden /> 日期索引
                </span>
                <span className="ngd-rec-railkicker">
                  {days.length > 0 ? `${days.length} DAYS` : "INDEX"}
                </span>
              </div>
              {days.length > 0 ? (
                <div className="ngd-rec-daylist ngd-scroll">
                  {days.map((g) => (
                    <button
                      key={g.key}
                      type="button"
                      className={cx("ngd-rec-dayitem", activeDay === g.key && "is-active")}
                      onClick={() => jumpToDay(g.key)}
                      title={`跳到 ${g.year}年${g.month}月${g.day}日 ${g.weekday}`}
                    >
                      <span className="ngd-rec-daynum">{pad2(g.day)}</span>
                      <span className="ngd-rec-daytext">
                        <span className="ngd-rec-daytext-l">
                          {g.month}月 · {g.weekday}
                        </span>
                        <span className="ngd-rec-daytext-s">{g.count} 条记录</span>
                      </span>
                      <span className="ngd-rec-dayind" aria-hidden />
                    </button>
                  ))}
                </div>
              ) : (
                <p className="ngd-rec-railnote">
                  {loading
                    ? "正在整理日期……"
                    : phase === "error"
                      ? "档案未载入，暂无日期索引。"
                      : "筛选结果为空，暂无可跳转的日期。"}
                </p>
              )}
              {days.length > 0 ? (
                <button type="button" className="ngd-rec-totop" onClick={scrollToTop}>
                  回到卷首 <span aria-hidden>↑</span>
                </button>
              ) : null}
            </section>

          </aside>
        </div>
      </div>
    </PageShell>
  );
}
