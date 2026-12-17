"use client";

/**
 * 记忆书 · 会长记得的那些小事。
 *
 * 与旧 /memory 页保持同一套数据契约：
 *   GET  /api/memory?masterId=…              该会长的永久记忆 + 对话列表
 *        /api/memory?masterId=…&sessionId=…  某段对话的私有记忆
 *        /api/memory                         「全部会长」：全部条目，本页只保留会长级永久记忆
 *   POST /api/memory { action: add | update | toggle | delete | deleteMany, … }
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  BookOpen,
  Check,
  CircleAlert,
  Info,
  Layers,
  NotebookPen,
  Pencil,
  Plus,
  RotateCw,
  Search,
  Square,
  SquareCheck,
  SquareMinus,
  Trash2,
  X,
} from "lucide-react";
import { useDesktop } from "./context";
import {
  Avatar,
  Badge,
  Btn,
  EmptyState,
  IconBtn,
  Kicker,
  Modal,
  PageShell,
  Spinner,
  TextArea,
  Toggle,
  cx,
} from "./ui";
import "./MemoryPage.css";

interface MemoryItem {
  id: string;
  masterId: string | null;
  sessionId: string | null;
  category: string;
  content: string;
  enabled: boolean;
  createdAt: number;
}

interface CategoryOption {
  id: string;
  label: string;
}

interface SessionOption {
  id: string;
  title: string;
  messageCount: number;
}

interface MemoryListResponse {
  memories?: MemoryItem[];
  categories?: CategoryOption[];
  sessions?: SessionOption[];
  error?: string;
}

interface MemoryActionResult {
  ok?: boolean;
  error?: string;
  id?: string;
  deleted?: number;
}

interface PostResult {
  ok: boolean;
  data: MemoryActionResult;
}

const ALL_MASTERS = "__all__";

const DEFAULT_CATEGORIES: CategoryOption[] = [
  { id: "profile", label: "画像" },
  { id: "preference", label: "偏好" },
  { id: "event", label: "事件" },
  { id: "goal", label: "目标" },
  { id: "story", label: "剧情" },
  { id: "relationship", label: "关系" },
];

const DEFAULT_LABELS: Record<string, string> = {
  profile: "画像",
  preference: "偏好",
  event: "事件",
  goal: "目标",
  story: "剧情",
  relationship: "关系",
};

/** 分类颜色只引用夜航会馆的色板变量，卡片 chip 与左栏圆点共用。 */
const CATEGORY_COLOR: Record<string, string> = {
  profile: "var(--n-gold)",
  preference: "var(--n-rose)",
  event: "var(--n-aqua)",
  goal: "var(--n-violet)",
  story: "var(--n-success)",
  relationship: "var(--n-gold-hi)",
};

const UNKNOWN_OWNER = { name: "未归属", avatar: null as string | null };

function catColor(category: string): string {
  return CATEGORY_COLOR[category] ?? "var(--n-aqua)";
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function fmtMemoryDate(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
}

function fmtMemoryDateTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function CategoryChip({ category, label }: { category: string; label: string }) {
  return (
    <span className="ngd-mem-cat" style={{ ["--cat" as string]: catColor(category) }}>
      <i className="ngd-mem-catdot" aria-hidden />
      {label}
    </span>
  );
}

// MARK: - Card

interface MemoryCardProps {
  item: MemoryItem;
  label: string;
  selected: boolean;
  disabled: boolean;
  owner?: { name: string; avatar: string | null };
  onToggleSelect: (id: string) => void;
  onToggleEnabled: (item: MemoryItem) => void;
  onEdit: (item: MemoryItem) => void;
  onDelete: (item: MemoryItem) => void;
}

const MemoryCard = memo(function MemoryCard({
  item,
  label,
  selected,
  disabled,
  owner,
  onToggleSelect,
  onToggleEnabled,
  onEdit,
  onDelete,
}: MemoryCardProps) {
  return (
    <article
      className={cx("ngd-mem-card", selected && "is-selected", !item.enabled && "is-off")}
      data-memory-id={item.id}
      aria-label={`${label} · ${fmtMemoryDate(item.createdAt)}`}
    >
      <header className="ngd-mem-cardtop">
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={selected ? "取消选择这条记忆" : "选择这条记忆"}
          className={cx("ngd-mem-check", selected && "is-on")}
          onClick={() => onToggleSelect(item.id)}
        >
          {selected ? (
            <SquareCheck size={15} strokeWidth={1.8} aria-hidden />
          ) : (
            <Square size={15} strokeWidth={1.7} aria-hidden />
          )}
        </button>
        <CategoryChip category={item.category} label={label} />
        {owner ? (
          <span className="ngd-mem-owner" title={`会长 · ${owner.name}`}>
            <Avatar name={owner.name} url={owner.avatar} size={16} />
            <span>{owner.name}</span>
          </span>
        ) : null}
        {!item.enabled ? <span className="ngd-mem-offtag">已停用</span> : null}
        <time
          className="ngd-mem-date"
          dateTime={new Date(item.createdAt).toISOString()}
          title={`${fmtMemoryDateTime(item.createdAt)} 记下`}
        >
          {fmtMemoryDate(item.createdAt)}
        </time>
      </header>

      <p className="ngd-mem-content">{item.content}</p>

      <footer className="ngd-mem-cardfoot">
        <div className="ngd-mem-enable">
          <Toggle
            checked={item.enabled}
            onChange={() => onToggleEnabled(item)}
            label="启用"
            tint="var(--n-aqua)"
            disabled={disabled}
          />
        </div>
        <span className="ngd-mem-cardacts">
          <button
            type="button"
            className="ngd-mem-textbtn is-edit"
            onClick={() => onEdit(item)}
            disabled={disabled}
            title="编辑这条记忆"
          >
            <Pencil size={11} strokeWidth={1.8} aria-hidden />
            编辑
          </button>
          <button
            type="button"
            className="ngd-mem-textbtn is-danger"
            onClick={() => onDelete(item)}
            disabled={disabled}
            title="删除这条记忆"
          >
            <Trash2 size={11} strokeWidth={1.8} aria-hidden />
            删除
          </button>
        </span>
      </footer>
    </article>
  );
});

// MARK: - Page

export default function MemoryPage() {
  const { masters, activeMasterId, refreshShell, toast, confirm, navigate } = useDesktop();

  const [masterId, setMasterId] = useState("");
  const [scope, setScope] = useState("");
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>(DEFAULT_CATEGORIES);
  const [sessions, setSessions] = useState<SessionOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [newMasterId, setNewMasterId] = useState("");
  const [newCategory, setNewCategory] = useState("story");
  const [newContent, setNewContent] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  const [editing, setEditing] = useState<MemoryItem | null>(null);
  const [editText, setEditText] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);

  const busyRef = useRef<string | null>(null);
  const reqRef = useRef(0);
  const keyRef = useRef("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const addInputRef = useRef<HTMLInputElement>(null);
  const editBodyRef = useRef<HTMLDivElement>(null);

  const markBusy = useCallback((value: string | null) => {
    busyRef.current = value;
    setBusy(value);
  }, []);

  const allMode = masterId === ALL_MASTERS;
  const isPermanent = scope === "";
  const currentMaster = useMemo(() => masters.find((m) => m.id === masterId), [masters, masterId]);
  const currentSession = useMemo(() => sessions.find((s) => s.id === scope), [sessions, scope]);
  const masterName = currentMaster?.name ?? "会长";

  const labelMap = useMemo(() => new Map(categories.map((c) => [c.id, c.label])), [categories]);
  const labelOf = useCallback(
    (id: string) => labelMap.get(id) ?? DEFAULT_LABELS[id] ?? id,
    [labelMap],
  );

  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const it of items) map.set(it.category, (map.get(it.category) ?? 0) + 1);
    return map;
  }, [items]);

  const ownerMap = useMemo(() => {
    const map = new Map<string, { name: string; avatar: string | null }>();
    for (const m of masters) map.set(m.id, { name: m.name, avatar: m.avatar ?? null });
    return map;
  }, [masters]);

  const ownerOf = useCallback(
    (item: MemoryItem) => ownerMap.get(item.masterId ?? "") ?? UNKNOWN_OWNER,
    [ownerMap],
  );

  const visibleItems = useMemo(() => {
    const q = debouncedQuery.toLowerCase();
    return items.filter(
      (it) =>
        (categoryFilter === "all" || it.category === categoryFilter) &&
        (!q || it.content.toLowerCase().includes(q)),
    );
  }, [items, categoryFilter, debouncedQuery]);

  const selectedVisible = useMemo(
    () => visibleItems.filter((it) => selected.has(it.id)),
    [visibleItems, selected],
  );
  const selectedCount = selectedVisible.length;
  const allSelected = visibleItems.length > 0 && selectedCount === visibleItems.length;
  const someSelected = selectedCount > 0 && !allSelected;

  const addTargetMaster = allMode ? newMasterId : masterId;
  const addPlaceholder = isPermanent ? "手动加一条永久记忆……" : "手动加一条对话记忆……";
  const scopeTitle = allMode ? "全部会长" : masterName;
  const scopeSuffix = isPermanent ? "永久记忆" : `对话「${currentSession?.title ?? "这段夜谈"}」`;

  const emptyText = allMode
    ? "还没有任何会长的永久记忆。挑一位会长，在下面记下第一件小事。"
    : isPermanent
      ? `${masterName} 的永久记忆还是空的。多聊聊，或先在下面手动添一条。`
      : "这段对话还没有自己的记忆。多聊几轮，或先在下面手动添一条。";

  const filterBits: string[] = [];
  if (categoryFilter !== "all") filterBits.push(`分类「${labelOf(categoryFilter)}」`);
  if (debouncedQuery) filterBits.push(`关键词「${debouncedQuery}」`);
  const filterEmptyText = filterBits.length
    ? `当前${filterBits.join("、")}下没有记忆。换个筛选，或者清除后再翻翻。`
    : "这一页暂时没有可看的记忆。";

  // MARK: data

  const loadMemories = useCallback(
    async (mid: string, sid: string, keepSelection = false): Promise<boolean> => {
      const seq = ++reqRef.current;
      const key = `${mid}|${sid}`;
      if (keyRef.current !== key) {
        const prevMid = keyRef.current.split("|")[0];
        keyRef.current = key;
        setItems([]);
        setSelected(new Set());
        setError(null);
        if (prevMid !== mid) setSessions([]);
      }
      setLoading(true);
      try {
        const params = new URLSearchParams();
        if (mid !== ALL_MASTERS) params.set("masterId", mid);
        if (sid && mid !== ALL_MASTERS) params.set("sessionId", sid);
        const qs = params.toString();
        const res = await fetch(`/api/memory${qs ? `?${qs}` : ""}`, { cache: "no-store" });
        let data: MemoryListResponse | null = null;
        try {
          data = (await res.json()) as MemoryListResponse;
        } catch {
          data = null;
        }
        if (!res.ok || !data) throw new Error(data?.error || "记忆书没有应答。");
        if (seq !== reqRef.current) return false;

        let next = Array.isArray(data.memories) ? data.memories : [];
        if (mid === ALL_MASTERS) next = next.filter((m) => !m.sessionId);
        setItems(next);

        if (mid === ALL_MASTERS) {
          setSessions([]);
        } else if (Array.isArray(data.sessions)) {
          setSessions(data.sessions);
        }

        if (Array.isArray(data.categories) && data.categories.length > 0) {
          const cats = data.categories;
          setCategories(cats);
          setNewCategory((c) => (cats.some((x) => x.id === c) ? c : cats[0].id));
        }

        setSelected((prev) => {
          if (!keepSelection) return new Set<string>();
          if (prev.size === 0) return prev;
          const alive = new Set(next.map((m) => m.id));
          const kept = new Set<string>();
          prev.forEach((id) => {
            if (alive.has(id)) kept.add(id);
          });
          return kept;
        });
        setError(null);
        return true;
      } catch (e) {
        if (seq !== reqRef.current) return false;
        const raw = e instanceof Error ? e.message : "";
        const friendly =
          raw && raw !== "Failed to fetch" && raw !== "Load failed" && !raw.includes("NetworkError")
            ? raw
            : "网络似乎不通，没能翻开记忆书。";
        setError(friendly);
        return false;
      } finally {
        if (seq === reqRef.current) setLoading(false);
      }
    },
    [],
  );

  const postMemory = useCallback(async (body: Record<string, unknown>): Promise<PostResult> => {
    try {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      let data: MemoryActionResult = {};
      try {
        data = (await res.json()) as MemoryActionResult;
      } catch {
        data = {};
      }
      if (!res.ok || data.error) {
        return { ok: false, data: data.error ? data : { ...data, error: "操作没有成功。" } };
      }
      return { ok: true, data };
    } catch {
      return { ok: false, data: { error: "网络不通，操作失败。" } };
    }
  }, []);

  // MARK: effects

  // 第一次拿到会长列表时，默认翻开当前会长的永久记忆。
  useEffect(() => {
    if (masterId !== "" || masters.length === 0) return;
    const preferred =
      activeMasterId && masters.some((m) => m.id === activeMasterId)
        ? activeMasterId
        : masters[0].id;
    setMasterId(preferred);
  }, [activeMasterId, masterId, masters]);

  // 会长被删掉 / 重载后不在了：退回到当前会长或第一位。
  useEffect(() => {
    if (masterId === "" || masterId === ALL_MASTERS || masters.length === 0) return;
    if (masters.some((m) => m.id === masterId)) return;
    const preferred =
      activeMasterId && masters.some((m) => m.id === activeMasterId)
        ? activeMasterId
        : masters[0].id;
    setScope("");
    setMasterId(preferred);
  }, [activeMasterId, masterId, masters]);

  useEffect(() => {
    if (!masterId) return;
    void loadMemories(masterId, scope);
  }, [loadMemories, masterId, scope]);

  // 换会长 / 换范围：收起旧筛选和弹窗，让新的一页从头翻开。
  useEffect(() => {
    setCategoryFilter("all");
    setQuery("");
    setDebouncedQuery("");
    setEditing(null);
    setEditError(null);
    setBatchOpen(false);
  }, [masterId, scope]);

  // 新增栏的「记给」跟随左栏会长；「全部会长」下可自由挑选。
  useEffect(() => {
    if (masterId === "" || masterId === ALL_MASTERS) return;
    setNewMasterId(masterId);
  }, [masterId]);

  useEffect(() => {
    if (newMasterId && !masters.some((m) => m.id === newMasterId)) setNewMasterId("");
  }, [masters, newMasterId]);

  // 搜索 debounce 200ms。
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  // 筛选一变，旧的选择就不再成立，顺手收起批量确认。
  useEffect(() => {
    setSelected(new Set());
    setBatchOpen(false);
  }, [categoryFilter, debouncedQuery]);

  // 编辑弹窗打开后把光标送到正文末尾。
  useEffect(() => {
    if (!editing) return;
    const timer = window.setTimeout(() => {
      const el = editBodyRef.current?.querySelector<HTMLTextAreaElement>("textarea");
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [editing]);

  // MARK: selection & filters

  const chooseMaster = useCallback(
    (id: string) => {
      // Switching while a write/reload is in flight lets the old response clobber the new selection.
      if (busyRef.current !== null) return;
      if (id === masterId) {
        if (scope !== "") setScope("");
        return;
      }
      setMasterId(id);
      setScope("");
      setEditing(null);
      setEditError(null);
    },
    [masterId, scope],
  );

  const chooseScope = useCallback(
    (id: string) => {
      if (busyRef.current !== null) return;
      if (id === scope) return;
      setScope(id);
      setEditing(null);
      setEditError(null);
    },
    [scope],
  );

  const clearSearch = useCallback(() => {
    setQuery("");
    setDebouncedQuery("");
  }, []);

  const clearFilters = useCallback(() => {
    setCategoryFilter("all");
    setQuery("");
    setDebouncedQuery("");
  }, []);

  const focusAdd = useCallback(() => {
    addInputRef.current?.focus();
  }, []);

  const handleToggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      const all = visibleItems.length > 0 && visibleItems.every((it) => prev.has(it.id));
      if (all) return new Set<string>();
      const next = new Set(prev);
      for (const it of visibleItems) next.add(it.id);
      return next;
    });
  }, [visibleItems]);

  // MARK: actions

  const handleToggleEnabled = useCallback(
    async (item: MemoryItem) => {
      if (busyRef.current !== null) return;
      const next = !item.enabled;
      markBusy(`toggle:${item.id}`);
      const res = await postMemory({ action: "toggle", id: item.id, enabled: next });
      if (!res.ok) {
        markBusy(null);
        toast(res.data.error ?? "没能改动这条记忆。", "error");
        return;
      }
      await loadMemories(masterId, scope, true);
      markBusy(null);
      toast(next ? "已让会长重新记得这条。" : "已把这条记忆暂时收起。", "success");
    },
    [loadMemories, markBusy, masterId, postMemory, scope, toast],
  );

  const handleEdit = useCallback((item: MemoryItem) => {
    if (busyRef.current !== null) return;
    setEditing(item);
    setEditText(item.content);
    setEditError(null);
  }, []);

  const closeEdit = useCallback(() => {
    if (busyRef.current === "update") return;
    setEditing(null);
    setEditError(null);
  }, []);

  const saveEdit = useCallback(async () => {
    if (!editing || busyRef.current !== null) return;
    const content = editText.trim();
    if (!content) {
      setEditError("记忆的内容不能为空。");
      return;
    }
    if (content === editing.content) {
      setEditing(null);
      return;
    }
    markBusy("update");
    setEditError(null);
    const res = await postMemory({ action: "update", id: editing.id, content });
    if (!res.ok) {
      markBusy(null);
      const msg = res.data.error ?? "没能保存这条记忆。";
      setEditError(msg);
      toast(msg, "error");
      return;
    }
    setEditing(null);
    await loadMemories(masterId, scope, true);
    markBusy(null);
    toast("已改写这条记忆。", "success");
  }, [editText, editing, loadMemories, markBusy, masterId, postMemory, scope, toast]);

  const handleDelete = useCallback(
    async (item: MemoryItem) => {
      if (busyRef.current !== null) return;
      const approved = await confirm({
        title: "删除这条记忆？",
        message: "删掉之后就再也找不回来了，会长也会忘了这件小事。",
        confirmText: "删除",
        cancelText: "再想想",
        tone: "danger",
      });
      if (!approved) return;
      markBusy(`delete:${item.id}`);
      const res = await postMemory({ action: "delete", id: item.id });
      if (!res.ok) {
        markBusy(null);
        toast(res.data.error ?? "删除失败。", "error");
        return;
      }
      await loadMemories(masterId, scope, true);
      markBusy(null);
      toast("这条记忆已经翻篇了。", "success");
    },
    [confirm, loadMemories, markBusy, masterId, postMemory, scope, toast],
  );

  const deleteSelected = useCallback(async () => {
    if (busyRef.current !== null || selectedVisible.length === 0) return;
    const ids = selectedVisible.map((it) => it.id);
    markBusy("deleteMany");
    const res = await postMemory({ action: "deleteMany", ids });
    if (!res.ok) {
      markBusy(null);
      toast(res.data.error ?? "批量删除失败。", "error");
      return;
    }
    const deleted = typeof res.data.deleted === "number" ? res.data.deleted : ids.length;
    setSelected(new Set());
    setBatchOpen(false);
    await loadMemories(masterId, scope);
    markBusy(null);
    toast(`已删除 ${deleted} 条记忆。`, "success");
  }, [loadMemories, markBusy, masterId, postMemory, scope, selectedVisible, toast]);

  const addEntry = useCallback(async () => {
    if (busyRef.current !== null) return;
    const content = newContent.trim();
    if (!content) {
      setAddError("先写下想让会长记住的事。");
      return;
    }
    const targetMaster = allMode ? newMasterId : masterId;
    if (!targetMaster) {
      setAddError("先选择一位会长，再记下这条记忆。");
      return;
    }
    if (!categories.some((c) => c.id === newCategory)) {
      setAddError("先选择一个记忆分类。");
      return;
    }
    markBusy("add");
    setAddError(null);
    // 严格沿用旧 memory.tsx：永久记忆的 sessionId 传 null，对话记忆传 scope。
    const res = await postMemory({
      action: "add",
      masterId: targetMaster,
      sessionId: scope || null,
      category: newCategory,
      content,
    });
    if (!res.ok) {
      markBusy(null);
      const msg = res.data.error ?? "这条记忆没能记下。";
      setAddError(msg);
      toast(msg, "error");
      return;
    }
    setNewContent("");
    const q = debouncedQuery.toLowerCase();
    const hiddenByCategory = categoryFilter !== "all" && categoryFilter !== newCategory;
    const hiddenBySearch = q !== "" && !content.toLowerCase().includes(q);
    if (hiddenByCategory || hiddenBySearch) {
      setCategoryFilter("all");
      setQuery("");
      setDebouncedQuery("");
    }
    await loadMemories(masterId, scope, true);
    markBusy(null);
    const targetName = masters.find((m) => m.id === targetMaster)?.name;
    toast(allMode && targetName ? `记下了，${targetName}会记得。` : "记下了，会长会记得。", "success");
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    addInputRef.current?.focus();
  }, [
    allMode,
    categories,
    categoryFilter,
    debouncedQuery,
    loadMemories,
    markBusy,
    masterId,
    masters,
    newCategory,
    newContent,
    newMasterId,
    postMemory,
    scope,
    toast,
  ]);

  const reloadAll = useCallback(async () => {
    if (reloading || busyRef.current !== null) return;
    setReloading(true);
    try {
      await refreshShell();
      if (masterId) {
        const ok = await loadMemories(masterId, scope, true);
        if (ok) toast("记忆书已经重新翻开。", "success");
      } else {
        toast("协会状态已经重新读取。", "success");
      }
    } finally {
      setReloading(false);
    }
  }, [loadMemories, masterId, refreshShell, reloading, scope, toast]);

  const retryLoad = useCallback(() => {
    if (!masterId) return;
    void loadMemories(masterId, scope, true);
  }, [loadMemories, masterId, scope]);

  // MARK: render

  const scopeBadge = allMode ? (
    <Badge
      className="ngd-mem-scopebadge"
      tint="gold"
      icon={<Layers size={10} strokeWidth={1.9} aria-hidden />}
    >
      <span className="ngd-mem-badgetext">全部会长 · 永久记忆</span>
    </Badge>
  ) : isPermanent ? (
    <Badge
      className="ngd-mem-scopebadge"
      tint="gold"
      icon={<BookMarked size={10} strokeWidth={1.9} aria-hidden />}
    >
      <span className="ngd-mem-badgetext">永久记忆 · {masterName}</span>
    </Badge>
  ) : (
    <Badge
      className="ngd-mem-scopebadge"
      tint="aqua"
      icon={<BookOpen size={10} strokeWidth={1.9} aria-hidden />}
    >
      <span className="ngd-mem-badgetext">对话 · {currentSession?.title ?? "这段夜谈"}</span>
    </Badge>
  );

  return (
    <PageShell
      kicker="THE RECOLLECTION · 记忆书"
      title="会长记得的那些小事"
      subtitle="会长与冒险者长期记住的事 · AI 自动整理、可改。永久记忆随会长，对话记忆随那段夜谈。"
      actions={
        <>
          {scopeBadge}
          <Btn
            tone="quiet"
            size="sm"
            icon={<RotateCw size={13} strokeWidth={1.9} aria-hidden />}
            loading={reloading}
            disabled={busy !== null}
            onClick={() => void reloadAll()}
            title="重载记忆书"
          >
            重新翻开
          </Btn>
        </>
      }
      bodyClassName="ngd-mem-body"
    >
      {masters.length === 0 ? (
        <div className="ngd-mem-nomaster">
          <EmptyState
            icon={<Layers size={22} strokeWidth={1.7} />}
            title="还没有一位会长"
            text="记忆书要有会长才能翻开。先去认识一位会长，再回来看看他记得什么。"
            action={
              <Btn tone="gold" size="sm" onClick={() => navigate("masters")}>
                去认识会长
              </Btn>
            }
          />
        </div>
      ) : (
        <>
          <aside className="ngd-panel ngd-scroll ngd-mem-rail" aria-label="会长、查看范围与分类">
            <div className="ngd-mem-railhead">
              <Kicker text="WHO REMEMBERS" />
              <span className="ngd-mem-railcount">
                {loading && items.length === 0 ? "读取中" : `共 ${items.length} 条`}
              </span>
            </div>

            <section className="ngd-mem-section" aria-label="选择会长">
              <div className="ngd-mem-seclabel">会长</div>
              <div className="ngd-mem-masters">
                <button
                  type="button"
                  className={cx("ngd-mem-master", allMode && "is-on")}
                  aria-pressed={allMode}
                  disabled={busy !== null}
                  onClick={() => chooseMaster(ALL_MASTERS)}
                >
                  <Avatar name="全" size={26} className="ngd-mem-allavatar" />
                  <span className="ngd-mem-mastername">全部会长</span>
                  {allMode ? <span className="ngd-mem-mastermark" aria-hidden /> : null}
                </button>
                {masters.map((m) => {
                  const on = masterId === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className={cx("ngd-mem-master", on && "is-on")}
                      aria-pressed={on}
                      disabled={busy !== null}
                      onClick={() => chooseMaster(m.id)}
                    >
                      <Avatar name={m.name} url={m.avatar ?? null} size={26} />
                      <span className="ngd-mem-mastername">{m.name}</span>
                      {on ? <span className="ngd-mem-mastermark" aria-hidden /> : null}
                    </button>
                  );
                })}
              </div>
            </section>

            <hr className="ngd-mem-rule" />

            <section className="ngd-mem-section" aria-label="查看范围">
              <div className="ngd-mem-seclabel">查看范围</div>
              <div className="ngd-mem-scopes">
                <button
                  type="button"
                  className={cx("ngd-mem-scope", isPermanent && "is-on")}
                  style={{ ["--sc" as string]: "var(--n-gold)" }}
                  aria-pressed={isPermanent}
                  disabled={busy !== null}
                  onClick={() => chooseScope("")}
                >
                  <span className="ngd-mem-scopeicon">
                    <BookMarked size={12} strokeWidth={1.8} aria-hidden />
                  </span>
                  <span className="ngd-mem-scopetext">
                    <span className="ngd-mem-scopetitle">永久记忆</span>
                    <span className="ngd-mem-scopesub">
                      {allMode ? "全部会长 · 汇总查看" : "会长级 · 处处携带"}
                    </span>
                  </span>
                </button>
                {allMode ? (
                  <p className="ngd-mem-railnote is-inset">
                    选择某一位会长，就能查看 TA 的酒馆对话记忆。
                  </p>
                ) : sessions.length === 0 ? (
                  <p className="ngd-mem-railnote is-inset">
                    还没有酒馆对话。每段对话都会有自己的一本记忆。
                  </p>
                ) : (
                  sessions.map((s) => {
                    const on = scope === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        className={cx("ngd-mem-scope", on && "is-on")}
                        style={{ ["--sc" as string]: "var(--n-aqua)" }}
                        aria-pressed={on}
                        disabled={busy !== null}
                        title={`对话「${s.title}」`}
                        onClick={() => chooseScope(s.id)}
                      >
                        <span className="ngd-mem-scopeicon">
                          <BookOpen size={12} strokeWidth={1.8} aria-hidden />
                        </span>
                        <span className="ngd-mem-scopetext">
                          <span className="ngd-mem-scopetitle">{s.title}</span>
                          <span className="ngd-mem-scopesub">
                            {s.messageCount} 条消息 · 对话记忆
                          </span>
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </section>

            <hr className="ngd-mem-rule" />

            <section className="ngd-mem-section" aria-label="按分类筛选">
              <div className="ngd-mem-seclabel">
                <span>按分类</span>
                <span>{categoryFilter === "all" ? "全部" : "筛选中"}</span>
              </div>
              <div className="ngd-mem-cats">
                <button
                  type="button"
                  className={cx("ngd-mem-catrow is-allrow", categoryFilter === "all" && "is-on")}
                  style={{ ["--cat" as string]: "var(--n-gold)" }}
                  aria-pressed={categoryFilter === "all"}
                  onClick={() => setCategoryFilter("all")}
                >
                  <Layers size={11} strokeWidth={1.8} className="ngd-mem-catallicon" aria-hidden />
                  <span className="ngd-mem-catlabel">全部分类</span>
                  <span className="ngd-mem-catcount">{items.length}</span>
                </button>
                {categories.map((c) => {
                  const on = categoryFilter === c.id;
                  const count = categoryCounts.get(c.id) ?? 0;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={cx(
                        "ngd-mem-catrow",
                        on && "is-on",
                        count === 0 && "is-zero",
                      )}
                      style={{ ["--cat" as string]: catColor(c.id) }}
                      aria-pressed={on}
                      onClick={() => setCategoryFilter(c.id)}
                    >
                      <span className="ngd-mem-catdot" aria-hidden />
                      <span className="ngd-mem-catlabel">{c.label}</span>
                      <span className="ngd-mem-catcount">{count}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <div className="ngd-mem-railnote">
              <Info size={11} strokeWidth={1.8} aria-hidden />
              <span>
                {isPermanent
                  ? allMode
                    ? "这里汇总所有会长的永久记忆；任务与酒馆里，各自会带上自己会长的那一本。"
                    : "永久记忆在任务与酒馆里都会带上。"
                  : "每段酒馆对话的记忆互相独立；删除这段对话时，它的记忆会一起消失。聊天时会同时带上这位会长的永久记忆。"}
              </span>
            </div>
          </aside>

          <div className="ngd-mem-main">
            <div className="ngd-mem-toolbar" role="toolbar" aria-label="记忆书工具条">
              <button
                type="button"
                role="checkbox"
                aria-checked={allSelected ? true : someSelected ? "mixed" : false}
                className={cx("ngd-mem-selectall", allSelected && "is-all")}
                disabled={visibleItems.length === 0 || loading}
                onClick={toggleSelectAll}
                title={allSelected ? "取消选择当前筛选下的全部记忆" : "选择当前筛选下的全部记忆"}
              >
                {allSelected ? (
                  <SquareCheck size={15} strokeWidth={1.8} aria-hidden />
                ) : someSelected ? (
                  <SquareMinus size={15} strokeWidth={1.8} aria-hidden />
                ) : (
                  <Square size={15} strokeWidth={1.7} aria-hidden />
                )}
                <span>{allSelected ? "取消全选" : "全选"}</span>
              </button>
              <span className="ngd-mem-vline" aria-hidden />
              <div className="ngd-mem-filterinfo">
                <span className="ngd-mem-filtermain" title={`${scopeTitle} · ${scopeSuffix}`}>
                  {scopeTitle} · {scopeSuffix}
                </span>
                <span className="ngd-mem-filtercount">
                  {loading && items.length === 0 ? "读取中" : `${visibleItems.length} 条`}
                </span>
                {loading && items.length > 0 ? <Spinner size={11} /> : null}
                {categoryFilter !== "all" ? (
                  <button
                    type="button"
                    className="ngd-mem-fchip"
                    onClick={() => setCategoryFilter("all")}
                    aria-label={`清除分类筛选：${labelOf(categoryFilter)}`}
                  >
                    分类 · {labelOf(categoryFilter)}
                    <X size={10} strokeWidth={2} aria-hidden />
                  </button>
                ) : null}
                {debouncedQuery ? (
                  <button
                    type="button"
                    className="ngd-mem-fchip is-search"
                    onClick={clearSearch}
                    aria-label={`清除搜索：${debouncedQuery}`}
                  >
                    <Search size={9} strokeWidth={2} aria-hidden />
                    {debouncedQuery}
                    <X size={10} strokeWidth={2} aria-hidden />
                  </button>
                ) : null}
              </div>

              <div className="ngd-mem-search">
                <Search size={13} strokeWidth={1.8} aria-hidden />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="翻找关键词…"
                  aria-label="按内容搜索记忆"
                  maxLength={60}
                  autoComplete="off"
                />
                {query ? (
                  <IconBtn
                    icon={<X size={11} strokeWidth={2} />}
                    label="清空搜索"
                    size={22}
                    onClick={clearSearch}
                  />
                ) : null}
              </div>

              <div className="ngd-mem-toolright">
                <span
                  className={cx("ngd-mem-selcount", selectedCount > 0 && "is-active")}
                  aria-live="polite"
                >
                  已选 {selectedCount} 条
                </span>
                <Btn
                  tone="quiet"
                  size="sm"
                  className={cx("ngd-mem-bulkbtn", selectedCount > 0 && "is-ready")}
                  icon={<Trash2 size={12} strokeWidth={1.8} aria-hidden />}
                  disabled={selectedCount === 0 || busy !== null}
                  loading={busy === "deleteMany"}
                  onClick={() => setBatchOpen(true)}
                  title={
                    selectedCount === 0 ? "先选择要删除的记忆" : `批量删除选中的 ${selectedCount} 条记忆`
                  }
                >
                  删除所选
                </Btn>
              </div>
            </div>

            {error && items.length > 0 ? (
              <div className="ngd-mem-banner" role="alert">
                <CircleAlert size={14} strokeWidth={1.9} aria-hidden />
                <span>{error} 现在看到的是上一次翻到的内容。</span>
                <Btn
                  tone="ghost"
                  size="xs"
                  icon={<RotateCw size={10} strokeWidth={1.9} aria-hidden />}
                  loading={loading}
                  onClick={retryLoad}
                >
                  重试
                </Btn>
              </div>
            ) : null}

            <div
              className="ngd-mem-scroll ngd-scroll"
              ref={scrollRef}
              aria-busy={loading}
              aria-label="记忆列表"
            >
              {loading && items.length === 0 ? (
                <div className="ngd-mem-state">
                  <Spinner size={18} label="正在翻记忆书……" />
                </div>
              ) : error && items.length === 0 ? (
                <div className="ngd-mem-state">
                  <EmptyState
                    icon={<CircleAlert size={22} strokeWidth={1.7} />}
                    title="记忆书没能翻开"
                    text={error}
                    action={
                      <Btn
                        tone="gold"
                        size="sm"
                        icon={<RotateCw size={12} strokeWidth={1.9} aria-hidden />}
                        loading={loading}
                        onClick={retryLoad}
                      >
                        再翻一次
                      </Btn>
                    }
                  />
                </div>
              ) : items.length === 0 ? (
                <div className="ngd-mem-state">
                  <EmptyState
                    icon={<NotebookPen size={22} strokeWidth={1.7} />}
                    title="这一页还空着"
                    text={emptyText}
                    action={
                      <Btn
                        tone="quiet"
                        size="sm"
                        icon={<Plus size={12} strokeWidth={2} aria-hidden />}
                        onClick={focusAdd}
                      >
                        手动记一条
                      </Btn>
                    }
                  />
                </div>
              ) : visibleItems.length === 0 ? (
                <div className="ngd-mem-state">
                  <EmptyState
                    icon={<Search size={22} strokeWidth={1.7} />}
                    title="没翻到符合条件的记忆"
                    text={filterEmptyText}
                    action={
                      <Btn
                        tone="quiet"
                        size="sm"
                        icon={<X size={12} strokeWidth={2} aria-hidden />}
                        onClick={clearFilters}
                      >
                        清除筛选
                      </Btn>
                    }
                  />
                </div>
              ) : (
                <>
                  <div className="ngd-mem-grid">
                    {visibleItems.map((item) => (
                      <MemoryCard
                        key={item.id}
                        item={item}
                        label={labelOf(item.category)}
                        selected={selected.has(item.id)}
                        disabled={busy !== null}
                        owner={allMode ? ownerOf(item) : undefined}
                        onToggleSelect={handleToggleSelect}
                        onToggleEnabled={handleToggleEnabled}
                        onEdit={handleEdit}
                        onDelete={handleDelete}
                      />
                    ))}
                  </div>
                  <p className="ngd-mem-end">
                    — 共 {visibleItems.length} 条 · 已翻到书页末 —
                  </p>
                </>
              )}
            </div>

            <form
              className="ngd-mem-add"
              onSubmit={(e) => {
                e.preventDefault();
                void addEntry();
              }}
            >
              <div className="ngd-mem-addrow">
                <label className="ngd-mem-addfield">
                  <span className="ngd-mem-addlabel">记给</span>
                  <select
                    className="ngd-select ngd-mem-select ngd-mem-select-master"
                    value={allMode ? newMasterId : masterId}
                    onChange={(e) => {
                      setNewMasterId(e.target.value);
                      if (addError) setAddError(null);
                    }}
                    disabled={!allMode || busy !== null}
                    aria-label="这条记忆记给哪位会长"
                  >
                    {allMode ? <option value="">选择会长…</option> : null}
                    {masters.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ngd-mem-addfield">
                  <span className="ngd-mem-addlabel">分类</span>
                  <select
                    className="ngd-select ngd-mem-select ngd-mem-select-cat"
                    value={newCategory}
                    onChange={(e) => {
                      setNewCategory(e.target.value);
                      if (addError) setAddError(null);
                    }}
                    disabled={busy !== null}
                    aria-label="这条记忆的分类"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="ngd-mem-addinput">
                  <NotebookPen size={13} strokeWidth={1.8} aria-hidden />
                  <input
                    ref={addInputRef}
                    type="text"
                    value={newContent}
                    onChange={(e) => {
                      setNewContent(e.target.value);
                      if (addError) setAddError(null);
                    }}
                    placeholder={addPlaceholder}
                    maxLength={160}
                    disabled={busy === "add"}
                    aria-label="新记忆的内容"
                    autoComplete="off"
                  />
                  <span className={cx("ngd-mem-addcount", newContent.length >= 150 && "is-near")}>
                    {newContent.length}/160
                  </span>
                </div>
                <Btn
                  type="submit"
                  tone="aqua"
                  size="md"
                  icon={<Plus size={14} strokeWidth={2.1} aria-hidden />}
                  loading={busy === "add"}
                  disabled={busy !== null || !newContent.trim() || !addTargetMaster}
                  title="记下这条记忆"
                >
                  记下
                </Btn>
              </div>
              {addError ? (
                <p className="ngd-mem-adderror" role="alert">
                  <CircleAlert size={11} strokeWidth={1.9} aria-hidden />
                  <span>{addError}</span>
                </p>
              ) : (
                <p className="ngd-mem-addhint">
                  {!addTargetMaster
                    ? "先选择一位会长，再记下这段记忆。"
                    : "AI 会在对局里自动整理；这里也可以亲手补一条，最多 160 字。按 Enter 记下。"}
                </p>
              )}
            </form>
          </div>

          {editing ? (
            <Modal
              title="改写这段记忆"
              kicker="EDIT THE MEMORY"
              icon={<Pencil size={17} strokeWidth={1.8} />}
              width={560}
              onClose={closeEdit}
              footer={
                <>
                  <Btn
                    tone="ghost"
                    size="sm"
                    onClick={closeEdit}
                    disabled={busy === "update"}
                  >
                    取消
                  </Btn>
                  <Btn
                    tone="gold"
                    size="sm"
                    icon={<Check size={13} strokeWidth={2.1} aria-hidden />}
                    loading={busy === "update"}
                    disabled={!editText.trim() || editText.trim() === editing.content}
                    onClick={() => void saveEdit()}
                  >
                    记下
                  </Btn>
                </>
              }
            >
              <div className="ngd-mem-editbody" ref={editBodyRef}>
                <div className="ngd-mem-editmeta">
                  <CategoryChip
                    category={editing.category}
                    label={labelOf(editing.category)}
                  />
                  {allMode ? (
                    <span className="ngd-mem-editowner">
                      会长 · {ownerMap.get(editing.masterId ?? "")?.name ?? "未归属"}
                    </span>
                  ) : null}
                  <span className="ngd-mem-editdate">
                    {fmtMemoryDate(editing.createdAt)} 记下
                  </span>
                </div>
                <TextArea
                  label="记忆的内容"
                  hint="改过之后，AI 之后记得的就是这一句。"
                  value={editText}
                  onChange={(v) => {
                    setEditText(v);
                    if (editError) setEditError(null);
                  }}
                  placeholder="写下你想让会长记住的事……"
                  rows={4}
                  maxLength={160}
                  disabled={busy === "update"}
                />
                <div className="ngd-mem-editfoot">
                  <span className={cx("ngd-mem-editcount", editText.length >= 150 && "is-near")}>
                    {editText.length} / 160
                  </span>
                  {editError ? (
                    <span className="ngd-field-error" role="alert">
                      {editError}
                    </span>
                  ) : null}
                </div>
              </div>
            </Modal>
          ) : null}

          {batchOpen && selectedCount > 0 ? (
            <Modal
              title={`删除选中的 ${selectedCount} 条记忆？`}
              kicker="BATCH DELETE"
              icon={<Trash2 size={18} strokeWidth={1.8} />}
              width={480}
              onClose={() => {
                if (busy === "deleteMany") return;
                setBatchOpen(false);
              }}
              footer={
                <>
                  <Btn
                    tone="ghost"
                    size="sm"
                    onClick={() => setBatchOpen(false)}
                    disabled={busy === "deleteMany"}
                  >
                    再想想
                  </Btn>
                  <Btn
                    tone="danger"
                    size="sm"
                    icon={<Trash2 size={12} strokeWidth={1.8} aria-hidden />}
                    loading={busy === "deleteMany"}
                    onClick={() => void deleteSelected()}
                  >
                    删除这 {selectedCount} 条
                  </Btn>
                </>
              }
            >
              <div className="ngd-mem-confirm">
                <p className="ngd-mem-confirmlead">
                  这 {selectedCount} 条记忆会从「{scopeTitle} · {scopeSuffix}」里彻底抹去，删掉后无法恢复。
                </p>
                <ul className="ngd-mem-confirmlist">
                  {selectedVisible.slice(0, 4).map((it) => (
                    <li key={it.id}>
                      <CategoryChip category={it.category} label={labelOf(it.category)} />
                      <span className="ngd-mem-confirmtext">{it.content}</span>
                    </li>
                  ))}
                </ul>
                {selectedCount > 4 ? (
                  <p className="ngd-mem-confirmmore">……以及另外 {selectedCount - 4} 条</p>
                ) : null}
              </div>
            </Modal>
          ) : null}
        </>
      )}
    </PageShell>
  );
}
