"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Archive,
  ArrowRight,
  BadgeCheck,
  ChevronDown,
  ChevronUp,
  Clock3,
  Flame,
  Inbox,
  Info,
  Map,
  Pin,
  RefreshCw,
  RotateCw,
  Search,
  Sparkles,
  Sunrise,
  TriangleAlert,
  X,
} from "lucide-react";
import { ATTR_LABEL } from "@/lib/labels";
import { useDesktop } from "./context";
import { Badge, Btn, EmptyState, IconBtn, PageShell, ProgressBar, Segmented, Spinner, cx } from "./ui";
import "./QuestsPage.css";

// MARK: - 数据契约（与 /api/quests 对齐，页面内自持类型）

type QuestType = "daily" | "weekly" | "once" | "mainline" | "mainline_milestone";
type GroupStatus = "proposed" | "active" | "overdue" | "completed";
type QuestTab = "board" | "archive";
type ArchiveFilter = "all" | QuestType;

interface Quest {
  id: string;
  checkin?: number | null;
  title: string;
  description: string | null;
  type: QuestType;
  primaryAttr: string;
  primaryWeight: number;
  secondaryAttr: string | null;
  secondaryWeight: number | null;
  attrReason?: string | null;
  difficulty: number;
  status: string;
  streak?: number | null;
  parentQuestId?: string | null;
  deadline?: number | null;
  createdAt?: number;
  completedAt?: number | null;
}

interface MainlineQuest extends Quest {
  milestones: Quest[];
}

interface BoardResponse {
  quests?: Quest[];
  mainlines?: MainlineQuest[];
  olderCompletedCount?: number;
  error?: string;
}

interface ArchiveResponse {
  quests?: Quest[];
  hasMore?: boolean;
  nextBefore?: number | null;
  error?: string;
}

interface BoardState {
  quests: Quest[];
  mainlines: MainlineQuest[];
  olderCompletedCount: number;
}

interface ArchiveState {
  quests: Quest[];
  hasMore: boolean;
  nextBefore: number | null;
}

// MARK: - 常量

/** 桌面两列网格下已完成默认展示两行（4 件），其余折叠为「显示全部」。 */
const COMPLETED_PREVIEW = 4;
const ARCHIVE_PAGE_SIZE = 30;
/** 与 HomePage 共用的对话模式偏好：从委托页回主厅时落在「任务对话」。 */
const MODE_KEY = "ngplus.chat.mode";

const GROUP_META: { status: GroupStatus; label: string; hint: string }[] = [
  { status: "proposed", label: "待接受", hint: "会长的提议，去对话里确认" },
  { status: "active", label: "进行中", hint: "" },
  { status: "overdue", label: "已逾期", hint: "连击衰减中" },
  { status: "completed", label: "已完成", hint: "" },
];

const TAB_OPTIONS: { key: QuestTab; label: ReactNode }[] = [
  {
    key: "board",
    label: (
      <span className="ngd-q-seglabel">
        <Pin size={12} strokeWidth={1.9} aria-hidden />
        告示板
      </span>
    ),
  },
  {
    key: "archive",
    label: (
      <span className="ngd-q-seglabel">
        <Archive size={12} strokeWidth={1.9} aria-hidden />
        档案室
      </span>
    ),
  },
];

const ARCHIVE_TYPE_OPTIONS: { key: ArchiveFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "daily", label: "日常" },
  { key: "weekly", label: "每周" },
  { key: "once", label: "一次性" },
  { key: "mainline", label: "主线" },
  { key: "mainline_milestone", label: "里程碑" },
];

type BadgeTint = "gold" | "aqua" | "violet" | "rose" | "muted" | "success" | "danger";

const TYPE_LABEL: Record<string, string> = {
  daily: "日常",
  weekly: "每周",
  once: "一次性",
  mainline: "主线",
  mainline_milestone: "里程碑",
};

const TYPE_TINT: Record<string, BadgeTint> = {
  daily: "aqua",
  weekly: "violet",
  once: "muted",
  mainline: "gold",
  mainline_milestone: "gold",
};

const ATTR_COLOR: Record<string, string> = {
  vitality: "var(--n-ember, #e2795e)",
  mind: "#7dacd6",
  willpower: "#b5a0ef",
  wealth: "#d9b061",
  social: "#df9bbd",
  creativity: "#6fdbd0",
};

const STATUS_TEXT: Record<string, string> = {
  abandoned: "已放弃",
  rejected: "已驳回",
};

// MARK: - 小工具

function formatShortDate(ts: number | null | undefined): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function formatFullDate(ts: number | null | undefined): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function monthKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}`;
}

function monthLabel(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

/**
 * 属性理由兜底：旧库里的兜底校正行带「[兜底修正]…原始理由：」技术前缀，
 * 这里剥掉前缀，只给用户看原始理由。
 */
function displayReason(reason: string | null | undefined): string | null {
  if (!reason) return null;
  const marker = "原始理由：";
  const i = reason.indexOf(marker);
  if (i >= 0) return reason.slice(i + marker.length);
  if (reason.startsWith("[兜底修正]")) return "协会按任务类别校正过属性归属。";
  return reason;
}

function attrName(key: string): string {
  return ATTR_LABEL[key] ?? key;
}

function difficultyLabel(difficulty: number): string {
  return Number.isFinite(difficulty) ? difficulty.toFixed(1) : "0.0";
}

// MARK: - 基础小组件

function DifficultyStars({ difficulty }: { difficulty: number }) {
  const value = Number.isFinite(difficulty) ? difficulty : 0;
  return (
    <span className="ngd-q-stars" role="img" aria-label={`难度 ${difficultyLabel(value)}`}>
      {[0, 1, 2].map((i) => {
        const filled = value >= i + 1;
        const half = !filled && value >= i + 0.5;
        return (
          <span key={i} className={cx("ngd-q-star", filled && "is-on", half && "is-half")} aria-hidden>
            ★
          </span>
        );
      })}
    </span>
  );
}

function Banner({
  tone,
  busy = false,
  children,
  action,
  onDismiss,
}: {
  tone: "error" | "gold" | "info";
  busy?: boolean;
  children: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
}) {
  return (
    <div className={cx("ngd-q-banner", `is-${tone}`)} role={tone === "error" ? "alert" : "status"}>
      <span className="ngd-q-bannericon" aria-hidden>
        {tone === "error" ? (
          <TriangleAlert size={13} strokeWidth={1.9} />
        ) : tone === "gold" ? (
          <Sparkles size={13} strokeWidth={1.9} />
        ) : busy ? (
          <Spinner size={12} />
        ) : (
          <Info size={13} strokeWidth={1.9} />
        )}
      </span>
      <span className="ngd-q-bannertext">{children}</span>
      {action}
      {onDismiss ? (
        <button type="button" className="ngd-q-bannerclose" aria-label="关闭提示" onClick={onDismiss}>
          <X size={12} strokeWidth={2} />
        </button>
      ) : null}
    </div>
  );
}

function StatCard({
  label,
  value,
  icon,
  tint,
}: {
  label: string;
  value: number;
  icon: ReactNode;
  tint: string;
}) {
  return (
    <div className="ngd-q-stat" style={{ ["--q-tint" as string]: tint }} role="group" aria-label={`${label} ${value} 件`}>
      <span className="ngd-q-staticon" aria-hidden>
        {icon}
      </span>
      <span className="ngd-q-stattext" aria-hidden>
        <b>{value}</b>
        <span>{label}</span>
      </span>
    </div>
  );
}

// MARK: - 任务卡（memo）

interface QuestCardProps {
  q: Quest;
  repeatBusyId: string | null;
  disputeBusyId: string | null;
  onRepeat: (q: Quest) => void;
  onDispute: (q: Quest) => void;
  onGoHome: () => void;
}

function QuestCardBase({ q, repeatBusyId, disputeBusyId, onRepeat, onDispute, onGoHome }: QuestCardProps) {
  const [detailOpen, setDetailOpen] = useState(false);

  const done = q.status === "completed";
  const locked = repeatBusyId !== null || disputeBusyId !== null;
  const repeatingThis = repeatBusyId === q.id;
  const disputingThis = disputeBusyId === q.id;
  const reason = displayReason(q.attrReason);
  const typeLabel = TYPE_LABEL[q.type] ?? "委托";
  const typeTint = TYPE_TINT[q.type] ?? "muted";
  const streak = q.streak ?? 0;
  const hasMeta = (q.type === "daily" && streak > 0) || Boolean(q.deadline) || (done && Boolean(q.completedAt));
  const goTone = q.status === "proposed" ? "proposed" : q.status === "active" ? "active" : q.status === "overdue" ? "overdue" : "proposed";
  const goLabel =
    q.status === "proposed"
      ? "去对话里接受"
      : q.status === "active"
        ? "去汇报战果"
        : q.status === "overdue"
          ? "去补上战果"
          : "回到主厅";

  return (
    <article className={cx("ngd-q-card", `is-${q.status}`, done && "is-done")}>
      {done ? (
        <span className="ngd-q-seal" aria-hidden>
          契
        </span>
      ) : null}

      <div className="ngd-q-cardbody">
        <div className="ngd-q-cardtop">
          <div className="ngd-q-tags">
            <Badge tint={typeTint}>{typeLabel}</Badge>
            {q.checkin ? (
              <Badge tint="gold" icon={<Sunrise size={10} strokeWidth={1.9} />}>
                签到
              </Badge>
            ) : null}
            {q.status === "proposed" ? <Badge tint="muted">待接受</Badge> : null}
            {q.status === "overdue" ? (
              <Badge tint="danger" icon={<TriangleAlert size={10} strokeWidth={1.9} />}>
                逾期
              </Badge>
            ) : null}
          </div>
          <h3 className="ngd-q-cardtitle">{q.title}</h3>
          {q.description ? <p className="ngd-q-desc">{q.description}</p> : null}
        </div>

        <div className="ngd-q-metrics">
          <div className="ngd-q-attrs">
            <span className="ngd-q-attr">
              <i style={{ backgroundColor: ATTR_COLOR[q.primaryAttr] ?? "var(--n-faint)" }} aria-hidden />
              <span>{attrName(q.primaryAttr)}</span>
              <em>×{q.primaryWeight.toFixed(1)}</em>
            </span>
            {q.secondaryAttr ? (
              <>
                <span className="ngd-q-attrsep" aria-hidden>
                  ·
                </span>
                <span className="ngd-q-attr is-sub">
                  <i style={{ backgroundColor: ATTR_COLOR[q.secondaryAttr] ?? "var(--n-faint)" }} aria-hidden />
                  <span>{attrName(q.secondaryAttr)}</span>
                  <em>×{(q.secondaryWeight ?? 0).toFixed(1)}</em>
                </span>
              </>
            ) : null}
          </div>
          <span className="ngd-q-diff">
            <DifficultyStars difficulty={q.difficulty} />
            <em>{difficultyLabel(q.difficulty)}</em>
          </span>
        </div>

        {hasMeta ? (
          <div className="ngd-q-meta">
            {q.type === "daily" && streak > 0 ? (
              <span className={cx("ngd-q-meta-item is-streak", streak >= 7 && "is-hot")}>
                <Flame size={11} strokeWidth={2} aria-hidden />
                连击 ×{streak}
              </span>
            ) : null}
            {q.deadline ? (
              <span className={cx("ngd-q-meta-item is-deadline", q.status === "overdue" && "is-overdue")}>
                <Clock3 size={11} strokeWidth={1.9} aria-hidden />
                截止 {formatShortDate(q.deadline)}
              </span>
            ) : null}
            {done && q.completedAt ? (
              <span className="ngd-q-meta-item is-doneat">
                <BadgeCheck size={11} strokeWidth={1.9} aria-hidden />
                完成于 {formatShortDate(q.completedAt)}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {done ? (
        <div className="ngd-q-donefoot">
          <div className="ngd-q-doneactions">
            <Btn
              tone="quiet"
              size="xs"
              className="ngd-q-repeatbtn"
              icon={<RotateCw size={11} strokeWidth={2} />}
              loading={repeatingThis}
              disabled={locked}
              onClick={() => onRepeat(q)}
              title="按同样的属性与难度重挂一件"
            >
              再来一次
            </Btn>
            <button
              type="button"
              className="ngd-q-detailtoggle"
              aria-expanded={detailOpen}
              onClick={() => setDetailOpen((v) => !v)}
            >
              <span>属性与异议</span>
              {detailOpen ? (
                <ChevronUp size={11} strokeWidth={2} aria-hidden />
              ) : (
                <ChevronDown size={11} strokeWidth={2} aria-hidden />
              )}
            </button>
          </div>
          {detailOpen ? (
            <div className="ngd-q-detail">
              {reason ? (
                <p className="ngd-q-reason">
                  <span>属性映射</span>
                  {reason}
                </p>
              ) : null}
              <div className="ngd-q-detailfoot">
                <span className="ngd-q-detailhint">结算的归属或判定有疑问，可以请会长当场复核。</span>
                <button
                  type="button"
                  className="ngd-q-disputebtn"
                  disabled={locked}
                  onClick={() => onDispute(q)}
                >
                  {disputingThis ? <Spinner size={11} /> : null}
                  {disputingThis ? "递交中……" : "对结算有异议？"}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="ngd-q-gofoot">
          <Btn
            tone="quiet"
            size="sm"
            full
            className={cx("ngd-q-go", `is-${goTone}`)}
            trailingIcon={<ArrowRight size={12} strokeWidth={2} aria-hidden />}
            disabled={locked}
            onClick={onGoHome}
          >
            {goLabel}
          </Btn>
        </div>
      )}
    </article>
  );
}

const QuestCard = memo(QuestCardBase);

// MARK: - 主线卡 & 里程碑行（memo）

interface MilestoneRowProps {
  q: Quest;
  locked: boolean;
  disputeBusyId: string | null;
  onDispute: (q: Quest) => void;
  onGoHome: () => void;
}

function MilestoneRowBase({ q, locked, disputeBusyId, onDispute, onGoHome }: MilestoneRowProps) {
  const disputingThis = disputeBusyId === q.id;
  const isCompleted = q.status === "completed";
  const actionLabel =
    q.status === "active"
      ? "去汇报"
      : q.status === "proposed"
        ? "去接受"
        : q.status === "overdue"
          ? "去补上"
          : "";
  const actionTone =
    q.status === "active" ? "active" : q.status === "proposed" ? "proposed" : q.status === "overdue" ? "overdue" : "";

  return (
    <div className={cx("ngd-q-mrow", `is-${q.status}`)}>
      <i className="ngd-q-mdot" aria-hidden />
      <span className="ngd-q-mtitle">{q.title}</span>
      <span className="ngd-q-mdiff">
        <DifficultyStars difficulty={q.difficulty} />
      </span>
      <span className="ngd-q-mend">
        {isCompleted ? (
          <>
            {q.completedAt ? <span className="ngd-q-mdate">{formatShortDate(q.completedAt)}</span> : null}
            <button
              type="button"
              className="ngd-q-mdispute"
              disabled={locked}
              onClick={() => onDispute(q)}
              title="对这笔里程碑的结算提出异议"
            >
              {disputingThis ? "递交中……" : "异议"}
            </button>
          </>
        ) : actionLabel ? (
          <Btn
            tone="ghost"
            size="xs"
            className={cx("ngd-q-msbtn", `is-${actionTone}`)}
            trailingIcon={<ArrowRight size={10} strokeWidth={2} aria-hidden />}
            disabled={locked}
            onClick={onGoHome}
          >
            {actionLabel}
          </Btn>
        ) : (
          <span className="ngd-q-mstate">{STATUS_TEXT[q.status] ?? "已归档"}</span>
        )}
      </span>
    </div>
  );
}

const MilestoneRow = memo(MilestoneRowBase);

interface MainlineCardProps {
  m: MainlineQuest;
  locked: boolean;
  disputeBusyId: string | null;
  onDispute: (q: Quest) => void;
  onGoHome: () => void;
}

function MainlineCardBase({ m, locked, disputeBusyId, onDispute, onGoHome }: MainlineCardProps) {
  const milestones = Array.isArray(m.milestones) ? m.milestones : [];
  const done = milestones.filter((x) => x.status === "completed").length;
  const total = milestones.length;
  const ratio = total > 0 ? done / total : 0;
  const donePct = Math.round(ratio * 100);
  const completed = m.status === "completed";

  return (
    <article className={cx("ngd-q-maincard", completed && "is-completed")}>
      <div className="ngd-q-mainhead">
        <div className="ngd-q-mainmain">
          <div className="ngd-q-tags">
            <Badge tint="gold" icon={<Map size={10} strokeWidth={1.9} />}>
              {completed ? "已达成" : "主线"}
            </Badge>
          </div>
          <h3 className="ngd-q-maintitle">{m.title}</h3>
          {m.description ? <p className="ngd-q-desc">{m.description}</p> : null}
        </div>
        <span className="ngd-q-maincount" aria-label={`${done}/${total} 里程碑`}>
          <b>{done}</b>
          <span>/{total}</span>
          <em>里程碑</em>
        </span>
      </div>

      <div className="ngd-q-maingauge">
        <ProgressBar value={ratio} tint="var(--n-gold)" height={4} />
        <span className="ngd-q-mainpct">{donePct}%</span>
      </div>

      {total > 0 ? (
        <div className="ngd-q-mslist">
          {milestones.map((q) => (
            <MilestoneRow
              key={q.id}
              q={q}
              locked={locked}
              disputeBusyId={disputeBusyId}
              onDispute={onDispute}
              onGoHome={onGoHome}
            />
          ))}
        </div>
      ) : null}

      {m.status === "proposed" ? (
        <div className="ngd-q-mainfoot">
          <Btn
            tone="gold"
            size="sm"
            trailingIcon={<ArrowRight size={12} strokeWidth={2} aria-hidden />}
            disabled={locked}
            onClick={onGoHome}
          >
            去对话里接受主线
          </Btn>
        </div>
      ) : null}
    </article>
  );
}

const MainlineCard = memo(MainlineCardBase);

// MARK: - 档案室行（memo）

interface ArchiveRowProps {
  q: Quest;
  locked: boolean;
  repeatBusyId: string | null;
  onRepeat: (q: Quest) => void;
}

function ArchiveRowBase({ q, locked, repeatBusyId, onRepeat }: ArchiveRowProps) {
  const ts = q.completedAt ?? 0;
  const canRepeat = q.type !== "mainline" && q.type !== "mainline_milestone";
  const repeatingThis = repeatBusyId === q.id;
  const typeLabel = TYPE_LABEL[q.type] ?? "委托";
  const typeTint = TYPE_TINT[q.type] ?? "muted";
  const reason = displayReason(q.attrReason);

  return (
    <article className="ngd-q-archrow">
      <span className="ngd-q-archseal" aria-hidden>
        契
      </span>
      <div className="ngd-q-archmain">
        <h3 className="ngd-q-archrowtitle">{q.title}</h3>
        <div className="ngd-q-archmeta">
          <Badge tint={typeTint}>{typeLabel}</Badge>
          <span>完成于 {formatFullDate(ts)}</span>
          <span className="ngd-q-archmetadot" aria-hidden>
            ·
          </span>
          <span className="ngd-q-archdiff">
            <DifficultyStars difficulty={q.difficulty} />
            <span>{difficultyLabel(q.difficulty)}</span>
          </span>
        </div>
        <div className="ngd-q-archdetails">
          <span className="ngd-q-archattrs">
            <span className="ngd-q-attr">
              <i style={{ backgroundColor: ATTR_COLOR[q.primaryAttr] ?? "var(--n-faint)" }} aria-hidden />
              <span>{attrName(q.primaryAttr)}</span>
              <em>×{q.primaryWeight.toFixed(1)}</em>
            </span>
            {q.secondaryAttr ? (
              <>
                <span className="ngd-q-attrsep" aria-hidden>
                  ·
                </span>
                <span className="ngd-q-attr is-sub">
                  <i style={{ backgroundColor: ATTR_COLOR[q.secondaryAttr] ?? "var(--n-faint)" }} aria-hidden />
                  <span>{attrName(q.secondaryAttr)}</span>
                  <em>×{(q.secondaryWeight ?? 0).toFixed(1)}</em>
                </span>
              </>
            ) : null}
          </span>
          {reason ? <span className="ngd-q-archreason">属性映射：{reason}</span> : null}
        </div>
      </div>
      <div className="ngd-q-archaction">
        {canRepeat ? (
          <Btn
            tone="quiet"
            size="xs"
            className="ngd-q-archrepeat"
            icon={<RotateCw size={11} strokeWidth={2} />}
            loading={repeatingThis}
            disabled={locked}
            onClick={() => onRepeat(q)}
            title="按同样的属性与难度重挂一件"
          >
            再来一次
          </Btn>
        ) : null}
      </div>
    </article>
  );
}

const ArchiveRow = memo(ArchiveRowBase);

// MARK: - 页面

export default function QuestsPage() {
  const { navigate, toast, confirm, prompt } = useDesktop();

  const [tab, setTab] = useState<QuestTab>("board");

  // --- 告示板 ---
  const [board, setBoard] = useState<BoardState | null>(null);
  const [boardLoading, setBoardLoading] = useState(true);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [showAllCompleted, setShowAllCompleted] = useState(false);
  const [repeatBusyId, setRepeatBusyId] = useState<string | null>(null);
  const [disputeBusyId, setDisputeBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const boardSeq = useRef(0);
  const actionLockRef = useRef(false);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  // --- 档案室 ---
  const [archive, setArchive] = useState<ArchiveState | null>(null);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveLoadingMore, setArchiveLoadingMore] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveInput, setArchiveInput] = useState("");
  const [archiveQuery, setArchiveQuery] = useState("");
  const [archiveType, setArchiveType] = useState<ArchiveFilter>("all");

  const archiveSeq = useRef(0);
  const archiveBootedRef = useRef(false);
  const archiveQueryRef = useRef("");

  // MARK: 数据加载

  const loadBoard = useCallback(async (): Promise<boolean> => {
    const seq = ++boardSeq.current;
    setBoardLoading(true);
    setBoardError(null);
    try {
      const res = await fetch("/api/quests", { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as BoardResponse | null;
      if (!res.ok) {
        throw new Error(
          data && typeof data.error === "string" && data.error ? data.error : "告示板没能翻出来，请稍后再试。",
        );
      }
      if (seq !== boardSeq.current) return false;
      setBoard({
        quests: Array.isArray(data?.quests) ? data.quests : [],
        mainlines: Array.isArray(data?.mainlines) ? data.mainlines : [],
        olderCompletedCount:
          typeof data?.olderCompletedCount === "number" && Number.isFinite(data.olderCompletedCount)
            ? data.olderCompletedCount
            : 0,
      });
      return true;
    } catch (e) {
      if (seq !== boardSeq.current) return false;
      setBoardError(e instanceof Error && e.message ? e.message : "告示板没能翻出来，请稍后再试。");
      return false;
    } finally {
      if (seq === boardSeq.current) setBoardLoading(false);
    }
  }, []);

  const loadArchivePage = useCallback(
    async (opts: { reset: boolean; before?: number | null; q: string }): Promise<boolean> => {
      const seq = ++archiveSeq.current;
      if (opts.reset) {
        setArchiveLoading(true);
        setArchiveError(null);
      } else {
        setArchiveLoadingMore(true);
        setArchiveError(null);
      }
      try {
        const params = new URLSearchParams({
          status: "completed",
          limit: String(ARCHIVE_PAGE_SIZE),
        });
        if (opts.q) params.set("q", opts.q);
        if (!opts.reset && opts.before) params.set("before", String(opts.before));
        const res = await fetch(`/api/quests?${params.toString()}`, { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as ArchiveResponse | null;
        if (!res.ok) {
          throw new Error(
            data && typeof data.error === "string" && data.error ? data.error : "档案室没能打开，请稍后再试。",
          );
        }
        if (seq !== archiveSeq.current) return false;
        const rows = Array.isArray(data?.quests) ? data.quests : [];
        if (opts.reset) {
          setArchive({
            quests: rows,
            hasMore: Boolean(data?.hasMore),
            nextBefore: data?.nextBefore ?? null,
          });
        } else {
          setArchive((prev) => {
            const base = prev?.quests ?? [];
            const seen = new Set(base.map((x) => x.id));
            const fresh = rows.filter((x) => !seen.has(x.id));
            return {
              quests: [...base, ...fresh],
              hasMore: Boolean(data?.hasMore),
              nextBefore: data?.nextBefore ?? null,
            };
          });
        }
        return true;
      } catch (e) {
        if (seq !== archiveSeq.current) return false;
        if (opts.reset) setArchive(null);
        setArchiveError(e instanceof Error && e.message ? e.message : "档案室没能打开，请稍后再试。");
        return false;
      } finally {
        if (seq === archiveSeq.current) {
          setArchiveLoading(false);
          setArchiveLoadingMore(false);
        }
      }
    },
    [],
  );

  // 首次进入 & 每次切回告示板时拉取（保留旧数据，不闪空）。
  useEffect(() => {
    if (tab !== "board") return;
    void loadBoard();
  }, [tab, loadBoard]);

  // 搜索 debounce 200ms：输入停顿后才请求档案室。
  useEffect(() => {
    if (!archiveBootedRef.current) return;
    const timer = window.setTimeout(() => {
      runArchiveSearch(archiveInput);
    }, 200);
    return () => window.clearTimeout(timer);
    // runArchiveSearch 为稳定 callback，见下方定义。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archiveInput]);

  // MARK: 导航 / 刷新

  /** 回主厅时把对话切到「任务对话」，与旧版 goHome 的 mode=quest 语义一致。 */
  const goHome = useCallback(() => {
    try {
      window.localStorage.setItem(MODE_KEY, "quest");
    } catch {
      /* 偏好写不进去也不影响回主厅 */
    }
    navigate("home");
  }, [navigate]);

  function changeTab(next: QuestTab) {
    if (next === tab) return;
    setActionError(null);
    setTab(next);
    if (next === "archive" && !archiveBootedRef.current) {
      archiveBootedRef.current = true;
      void loadArchivePage({ reset: true, q: "" });
    }
  }

  async function handleRefresh() {
    if (tab === "board") {
      if (boardLoading) return;
      const ok = await loadBoard();
      if (ok) toast("告示板已刷新。", "info");
      return;
    }
    if (archiveLoading || archiveLoadingMore) return;
    const next = archiveInput.trim();
    if (next !== archiveQueryRef.current) {
      archiveQueryRef.current = next;
      setArchiveQuery(next);
      setArchive(null);
    }
    const ok = await loadArchivePage({ reset: true, q: next });
    if (ok) toast("档案室已刷新。", "info");
  }

  // MARK: 档案室检索

  function runArchiveSearch(raw: string) {
    const next = raw.trim();
    if (next === archiveQueryRef.current) return;
    archiveQueryRef.current = next;
    setArchiveQuery(next);
    setArchive(null);
    void loadArchivePage({ reset: true, q: next });
  }

  function clearArchiveFilters() {
    setArchiveType("all");
    setArchiveInput("");
    runArchiveSearch("");
  }

  function retryArchive() {
    if (archive && archive.hasMore && archive.nextBefore != null) {
      void loadArchivePage({ reset: false, q: archiveQuery, before: archive.nextBefore });
    } else {
      void loadArchivePage({ reset: true, q: archiveQuery });
    }
  }

  function handleLoadMore() {
    if (!archive || !archive.hasMore || archive.nextBefore == null || archiveLoading || archiveLoadingMore) return;
    void loadArchivePage({ reset: false, q: archiveQuery, before: archive.nextBefore });
  }

  // MARK: 动作：重挂 / 异议

  const handleRepeat = useCallback(
    async (q: Quest) => {
      if (actionLockRef.current) return;
      actionLockRef.current = true;
      try {
        const ok = await confirm({
          title: `再来一次「${q.title}」？`,
          message: "按同样的属性与难度重挂一件，确认后直接进入「进行中」，不用再去对话里接受。",
          confirmText: "挂上",
          cancelText: "再想想",
          tone: "gold",
        });
        if (!ok) return;
        setActionError(null);
        setRepeatBusyId(q.id);
        try {
          const res = await fetch("/api/quests", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "repeat", questId: q.id }),
          });
          const data = (await res.json().catch(() => null)) as { error?: string; ok?: boolean } | null;
          if (!res.ok || (data && data.error)) {
            throw new Error(data?.error ?? "重挂没能办成，请稍后再试。");
          }
          toast(`「${q.title}」重新挂上了，直接进行中。`, "gold");
          // 完成后刷新告示板：新委托会出现在「进行中」。
          await loadBoard();
        } catch (e) {
          const msg = e instanceof Error && e.message ? e.message : "重挂没能办成，请稍后再试。";
          setActionError(msg);
          toast(msg, "error");
        }
      } finally {
        actionLockRef.current = false;
        setRepeatBusyId(null);
      }
    },
    [confirm, loadBoard, toast],
  );

  const handleDispute = useCallback(
    async (q: Quest) => {
      if (actionLockRef.current) return;
      actionLockRef.current = true;
      try {
        const text = await prompt({
          title: "对结算提出异议",
          label: `关于「${q.title}」`,
          initial: `我对「${q.title}」的结算有异议：属性归属好像不对，你复核一下。`,
          hint: "这句话会以你的名义递进主厅；会长会当场复核这笔结算，并回复你。",
          confirmText: "递交异议",
          multiline: true,
          maxLength: 300,
        });
        if (text === null) return;
        if (!aliveRef.current) return;
        const message = text.trim();
        if (!message) {
          toast("异议的话还没写呢。", "error");
          return;
        }
        setActionError(null);
        setDisputeBusyId(q.id);

        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message, mode: "quest" }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(data?.error ?? "异议没能递到会长手里，请稍后再试。");
        }
        if (!res.body) throw new Error("异议没能递到会长手里，请稍后再试。");

        // /api/chat 是 SSE 流：读到 done / error 为止，消息与复核结果都会落库，
        // 之后回主厅即可看到完整对话。
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let done = false;
        let failed: string | null = null;
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          let sep = buffer.indexOf("\n\n");
          while (sep >= 0) {
            const frame = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            sep = buffer.indexOf("\n\n");
            const line = frame.startsWith("data:") ? frame.slice(5).trim() : frame.trim();
            if (!line) continue;
            let evt: { type?: string; error?: string };
            try {
              evt = JSON.parse(line) as { type?: string; error?: string };
            } catch {
              continue;
            }
            if (evt.type === "error") failed = evt.error ?? "异议没能递到会长手里，请稍后再试。";
            else if (evt.type === "done") done = true;
          }
        }
        if (failed) throw new Error(failed);
        if (!done) throw new Error("连接中断了，异议没能递到会长手里，请再试一次。");
        // The user may have navigated away while the dispute stream was in flight.
        // Never yank them back to the hall from an unmounted page.
        if (!aliveRef.current) return;
        toast("异议已递到会长手里，会长正在复核。", "gold");
        goHome();
      } catch (e) {
        if (!aliveRef.current) return;
        const msg = e instanceof Error && e.message ? e.message : "异议没能递到会长手里，请稍后再试。";
        setActionError(msg);
        toast(msg, "error");
      } finally {
        actionLockRef.current = false;
        if (aliveRef.current) setDisputeBusyId(null);
      }
    },
    [prompt, toast, goHome],
  );

  // MARK: 派生数据

  const grouped = useMemo(() => {
    const buckets: Record<GroupStatus, Quest[]> = { proposed: [], active: [], overdue: [], completed: [] };
    for (const q of board?.quests ?? []) {
      if (q.status === "proposed" || q.status === "active" || q.status === "overdue" || q.status === "completed") {
        buckets[q.status].push(q);
      }
    }
    return buckets;
  }, [board]);

  const counts = useMemo(
    () => ({
      proposed: grouped.proposed.length,
      active: grouped.active.length,
      overdue: grouped.overdue.length,
      completed: grouped.completed.length,
    }),
    [grouped],
  );

  const archiveRows = useMemo(
    () => (archive?.quests ?? []).filter((q) => archiveType === "all" || q.type === archiveType),
    [archive, archiveType],
  );

  const archiveGroups = useMemo(() => {
    const out: { key: string; label: string; items: Quest[] }[] = [];
    for (const q of archiveRows) {
      const ts = q.completedAt ?? 0;
      const key = monthKey(ts);
      const last = out[out.length - 1];
      if (last && last.key === key) last.items.push(q);
      else out.push({ key, label: monthLabel(ts), items: [q] });
    }
    return out;
  }, [archiveRows]);

  const pageBusy = tab === "board" ? boardLoading : archiveLoading || archiveLoadingMore;
  const totalGrouped = counts.proposed + counts.active + counts.overdue + counts.completed;
  const archiveTypeLabel = ARCHIVE_TYPE_OPTIONS.find((o) => o.key === archiveType)?.label ?? "全部";
  const lockedActions = repeatBusyId !== null || disputeBusyId !== null;

  // MARK: 渲染

  return (
    <PageShell
      kicker="THE NOTICE BOARD · 委托"
      title="委托告示板"
      subtitle="数据来自协会账本，与结算记录一致。每一份承诺，都值得被认真记录。"
      pageClassName="ngd-quests"
      bodyClassName="ngd-q-body"
      actions={
        <>
          <Segmented<QuestTab> options={TAB_OPTIONS} value={tab} onChange={changeTab} />
          <IconBtn
            icon={
              <RefreshCw
                size={15}
                strokeWidth={1.9}
                className={pageBusy ? "ngd-spin" : undefined}
                aria-hidden
              />
            }
            label="刷新"
            onClick={() => {
              void handleRefresh();
            }}
            disabled={pageBusy}
            size={32}
          />
        </>
      }
    >
      {tab === "board" ? (
        <div className="ngd-q-board">
          {board !== null && boardError ? (
            <Banner
              tone="error"
              onDismiss={() => setBoardError(null)}
              action={
                <button
                  type="button"
                  className="ngd-q-banneraction"
                  onClick={() => {
                    void loadBoard();
                  }}
                >
                  重试
                </button>
              }
            >
              {boardError}
            </Banner>
          ) : null}
          {actionError ? (
            <Banner tone="error" onDismiss={() => setActionError(null)}>
              {actionError}
            </Banner>
          ) : null}
          {disputeBusyId ? (
            <Banner tone="gold" busy>
              正在把异议递给会长，等会长复核完就带你回主厅……
            </Banner>
          ) : null}

          {board === null ? (
            boardLoading ? (
              <div className="ngd-q-statepanel" role="status" aria-live="polite">
                <Spinner size={20} label="正在翻告示板……" />
              </div>
            ) : (
              <div className="ngd-q-statepanel ngd-q-errorpanel">
                <EmptyState
                  icon={<TriangleAlert size={22} strokeWidth={1.7} />}
                  title="告示板没能翻出来"
                  text={boardError ?? "协会账本暂时没有应答，稍后再试一次。"}
                  action={
                    <Btn
                      tone="gold"
                      size="sm"
                      icon={<RotateCw size={12} strokeWidth={1.9} />}
                      onClick={() => {
                        void loadBoard();
                      }}
                    >
                      重新加载
                    </Btn>
                  }
                />
              </div>
            )
          ) : (
            <>
              <div className="ngd-q-summary">
                <div className="ngd-q-stats">
                  <StatCard
                    label="待接受"
                    value={counts.proposed}
                    icon={<Inbox size={14} strokeWidth={1.8} />}
                    tint="var(--n-muted)"
                  />
                  <StatCard
                    label="进行中"
                    value={counts.active}
                    icon={<Flame size={14} strokeWidth={1.8} />}
                    tint="var(--n-aqua)"
                  />
                  <StatCard
                    label="已逾期"
                    value={counts.overdue}
                    icon={<TriangleAlert size={14} strokeWidth={1.8} />}
                    tint="var(--n-danger)"
                  />
                  <StatCard
                    label="本月完成"
                    value={counts.completed}
                    icon={<BadgeCheck size={14} strokeWidth={1.8} />}
                    tint="var(--n-gold)"
                  />
                </div>
                <p className="ngd-q-summary-note">主线的每个里程碑，也都是一份小委托。</p>
              </div>

              {board.mainlines.length > 0 ? (
                <section className="ngd-q-section is-mainline" aria-label="主线">
                  <div className="ngd-q-sechead">
                    <span className="ngd-q-sectitle">
                      <Map size={13} strokeWidth={1.9} aria-hidden />
                      <h2>主线</h2>
                    </span>
                    <span className="ngd-q-secmeta">
                      {board.mainlines.filter((m) => m.status !== "completed").length} 条推进中
                    </span>
                  </div>
                  <div className="ngd-q-mainlist">
                    {board.mainlines.map((m) => (
                      <MainlineCard
                        key={m.id}
                        m={m}
                        locked={lockedActions}
                        disputeBusyId={disputeBusyId}
                        onDispute={handleDispute}
                        onGoHome={goHome}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {GROUP_META.map((g) => {
                const all = grouped[g.status];
                if (all.length === 0) return null;
                const capped = g.status === "completed" && !showAllCompleted && all.length > COMPLETED_PREVIEW;
                const shown = capped ? all.slice(0, COMPLETED_PREVIEW) : all;
                return (
                  <section key={g.status} className={cx("ngd-q-section", `is-${g.status}`)} aria-label={g.label}>
                    <div className="ngd-q-sechead">
                      <span className="ngd-q-sectitle">
                        <i className="ngd-q-secdot" aria-hidden />
                        <h2>{g.label}</h2>
                      </span>
                      <span className="ngd-q-secmeta">
                        {all.length} 件
                        {g.hint ? <span className="ngd-q-sechint">· {g.hint}</span> : null}
                      </span>
                    </div>
                    <div className="ngd-q-grid">
                      {shown.map((q) => (
                        <QuestCard
                          key={q.id}
                          q={q}
                          repeatBusyId={repeatBusyId}
                          disputeBusyId={disputeBusyId}
                          onRepeat={handleRepeat}
                          onDispute={handleDispute}
                          onGoHome={goHome}
                        />
                      ))}
                    </div>
                    {g.status === "completed" ? (
                      <>
                        {capped ? (
                          <div className="ngd-q-fold">
                            <Btn
                              tone="quiet"
                              size="sm"
                              full
                              className="ngd-q-foldbtn"
                              icon={<ChevronDown size={13} strokeWidth={1.9} />}
                              onClick={() => setShowAllCompleted(true)}
                            >
                              显示全部 {all.length} 件已完成
                            </Btn>
                          </div>
                        ) : null}
                        {showAllCompleted && all.length > COMPLETED_PREVIEW ? (
                          <div className="ngd-q-fold is-collapse">
                            <Btn
                              tone="ghost"
                              size="xs"
                              className="ngd-q-collapsebtn"
                              icon={<ChevronUp size={12} strokeWidth={1.9} />}
                              onClick={() => setShowAllCompleted(false)}
                            >
                              收起已完成
                            </Btn>
                          </div>
                        ) : null}
                        {board.olderCompletedCount > 0 ? (
                          <p className="ngd-q-oldernote">
                            <Archive size={11} strokeWidth={1.8} aria-hidden />
                            更早的完成记录 <b>{board.olderCompletedCount}</b> 件收在档案室
                          </p>
                        ) : null}
                      </>
                    ) : null}
                  </section>
                );
              })}

              {totalGrouped === 0 && board.mainlines.length === 0 ? (
                <div className="ngd-q-emptypanel">
                  <EmptyState
                    icon={<Sparkles size={22} strokeWidth={1.7} />}
                    title={board.quests.length === 0 ? "告示板还空着" : "暂时没有需要处理的委托"}
                    text={
                      board.quests.length === 0
                        ? "去主厅和会长聊聊，把想做的事锻造成第一份委托。"
                        : "旧委托已经归档。去主厅和会长聊聊下一步，新的委托会挂到这里。"
                    }
                    action={
                      <Btn
                        tone="gold"
                        size="sm"
                        icon={<ArrowRight size={12} strokeWidth={1.9} />}
                        onClick={goHome}
                      >
                        回到主厅
                      </Btn>
                    }
                  />
                </div>
              ) : null}

              {grouped.completed.length === 0 && board.olderCompletedCount > 0 ? (
                <p className="ngd-q-oldernote">
                  <Archive size={11} strokeWidth={1.8} aria-hidden />
                  更早的完成记录 <b>{board.olderCompletedCount}</b> 件收在档案室
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : (
        <div className="ngd-q-archive">
          <div className="ngd-q-archhead">
            <div>
              <div className="ngd-q-archkicker">
                <Archive size={11} strokeWidth={1.9} aria-hidden />
                ARCHIVE · 已完成委托
              </div>
              <h2 className="ngd-q-archtitle">委托档案室</h2>
              <p className="ngd-q-archsub">按月归档的完成记录。搜标题、按类型筛选，找到想再做一次的那一件。</p>
            </div>
            <span className="ngd-q-archcount">
              {archive === null ? (
                archiveLoading ? (
                  <Spinner size={11} label="正在整理档案……" />
                ) : null
              ) : (
                <>
                  已载入 <b>{archive.quests.length}</b> 件{archive.hasMore ? " · 还有更早的" : ""}
                </>
              )}
            </span>
          </div>

          <div className="ngd-q-archtools">
            <form
              className="ngd-q-searchform"
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                runArchiveSearch(archiveInput);
              }}
            >
              <div className="ngd-q-search">
                <Search size={14} strokeWidth={1.9} className="ngd-q-searchicon" aria-hidden />
                <input
                  className="ngd-q-searchinput"
                  type="text"
                  value={archiveInput}
                  onChange={(e) => setArchiveInput(e.target.value)}
                  placeholder="搜索已完成的委托……"
                  aria-label="搜索已完成的委托"
                  autoComplete="off"
                  spellCheck={false}
                  enterKeyHint="search"
                />
                {archiveInput ? (
                  <button
                    type="button"
                    className="ngd-q-searchclear"
                    aria-label="清空搜索"
                    onClick={() => {
                      setArchiveInput("");
                      runArchiveSearch("");
                    }}
                  >
                    <X size={11} strokeWidth={2.2} />
                  </button>
                ) : null}
              </div>
              <Btn type="submit" tone="quiet" size="sm" className="ngd-q-searchbtn">
                搜索
              </Btn>
            </form>
          </div>

          <div className="ngd-q-filterrow">
            <span className="ngd-q-filterlabel">类型</span>
            <Segmented<ArchiveFilter>
              options={ARCHIVE_TYPE_OPTIONS}
              value={archiveType}
              onChange={setArchiveType}
            />
            {archive !== null && archive.quests.length > 0 && archiveType !== "all" ? (
              <span className="ngd-q-filtermeta">当前显示 {archiveRows.length} 件</span>
            ) : null}
          </div>

          {archive !== null && archiveError ? (
            <Banner
              tone="error"
              onDismiss={() => setArchiveError(null)}
              action={
                <button type="button" className="ngd-q-banneraction" onClick={retryArchive}>
                  重试
                </button>
              }
            >
              {archiveError}
            </Banner>
          ) : null}

          {archive === null ? (
            archiveLoading ? (
              <div className="ngd-q-statepanel" role="status" aria-live="polite">
                <Spinner size={20} label="正在翻档案室……" />
              </div>
            ) : archiveError ? (
              <div className="ngd-q-statepanel ngd-q-errorpanel">
                <EmptyState
                  icon={<TriangleAlert size={22} strokeWidth={1.7} />}
                  title="档案室没能打开"
                  text={archiveError}
                  action={
                    <Btn
                      tone="gold"
                      size="sm"
                      icon={<RotateCw size={12} strokeWidth={1.9} />}
                      onClick={retryArchive}
                    >
                      重新加载
                    </Btn>
                  }
                />
              </div>
            ) : null
          ) : archive.quests.length === 0 ? (
            <div className="ngd-q-emptypanel">
              {archiveQuery !== "" ? (
                <EmptyState
                  icon={<Search size={22} strokeWidth={1.7} />}
                  title="没有找到相符的委托"
                  text={`档案里没有标题含「${archiveQuery}」的完成记录，换个关键词再试试。`}
                  action={
                    <Btn
                      tone="quiet"
                      size="sm"
                      icon={<X size={12} strokeWidth={1.9} />}
                      onClick={clearArchiveFilters}
                    >
                      清除筛选
                    </Btn>
                  }
                />
              ) : (
                <EmptyState
                  icon={<Archive size={22} strokeWidth={1.7} />}
                  title="档案室还是空的"
                  text="完成第一个委托后，它会自动归档到这里。"
                  action={
                    <Btn
                      tone="quiet"
                      size="sm"
                      icon={<Pin size={12} strokeWidth={1.9} />}
                      onClick={() => changeTab("board")}
                    >
                      回告示板看看
                    </Btn>
                  }
                />
              )}
            </div>
          ) : archiveRows.length === 0 ? (
            archive.hasMore ? (
              <Banner tone="info">
                已载入的 {archive.quests.length} 件里没有「{archiveTypeLabel}」委托，可以继续加载更早的记录。
              </Banner>
            ) : (
              <div className="ngd-q-emptypanel">
                <EmptyState
                  icon={<Search size={22} strokeWidth={1.7} />}
                  title="没有找到相符的委托"
                  text={
                    archiveQuery !== ""
                      ? `档案里没有同时满足「${archiveQuery}」与「${archiveTypeLabel}」的完成记录。`
                      : `已载入的 ${archive.quests.length} 件档案里没有「${archiveTypeLabel}」委托。`
                  }
                  action={
                    <Btn
                      tone="quiet"
                      size="sm"
                      icon={<X size={12} strokeWidth={1.9} />}
                      onClick={clearArchiveFilters}
                    >
                      清除筛选
                    </Btn>
                  }
                />
              </div>
            )
          ) : (
            <>
              {archiveGroups.map((group) => (
                <section key={group.key} className="ngd-q-archivegroup" aria-label={group.label}>
                  <div className="ngd-q-month">
                    <span className="ngd-q-monthlabel">{group.label}</span>
                    <i className="ngd-q-monthline" aria-hidden />
                    <span className="ngd-q-monthcount">{group.items.length} 件</span>
                  </div>
                  <div className="ngd-q-archpanel">
                    {group.items.map((q) => (
                      <ArchiveRow
                        key={q.id}
                        q={q}
                        locked={lockedActions}
                        repeatBusyId={repeatBusyId}
                        onRepeat={handleRepeat}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </>
          )}

          {archive !== null && archive.quests.length > 0 ? (
            archive.hasMore ? (
              <div className="ngd-q-loadmore">
                <Btn
                  tone="quiet"
                  size="sm"
                  className="ngd-q-loadmorebtn"
                  icon={<ChevronDown size={13} strokeWidth={1.9} />}
                  loading={archiveLoadingMore}
                  disabled={archiveLoading}
                  onClick={handleLoadMore}
                >
                  加载更早的记录
                </Btn>
              </div>
            ) : archiveRows.length > 0 && !archiveLoading ? (
              <p className="ngd-q-end">到这里就是最早的记录了</p>
            ) : null
          ) : null}
        </div>
      )}
    </PageShell>
  );
}
