"use client";

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  AlertCircle,
  BookDashed,
  BookOpen,
  Check,
  Copy,
  Feather,
  FileJson,
  FolderOpen,
  KeyRound,
  LoaderCircle,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { useDesktop } from "./context";
import {
  Avatar,
  Badge,
  Btn,
  EmptyState,
  Field,
  IconBtn,
  Kicker,
  Modal,
  PageShell,
  Spinner,
  TextArea,
  TextInput,
  Toggle,
  cx,
} from "./ui";
import "./WorldbookPage.css";

// MARK: - Types (kept local on purpose; server modules must not be imported here)

interface BookConfig {
  scanDepth: number | null;
  tokenBudget: number | null;
  recursiveScanning: boolean | null;
}

interface Book {
  id: string;
  name: string;
  entryCount: number;
  config?: Partial<BookConfig> | null;
}

type EntryPosition = "before" | "after" | "at_depth";
type EntryRole = "system" | "user" | "assistant";

interface Entry {
  id: string;
  keys: string[];
  secondaryKeys: string[];
  content: string;
  enabled: boolean;
  constant: boolean;
  selective: boolean;
  insertionOrder: number;
  position: EntryPosition;
  depth: number;
  role: EntryRole;
  priority?: number | null;
  caseSensitive?: boolean;
  useRegex?: boolean;
  scanDepth?: number | null;
  extensions?: Record<string, unknown>;
}

interface Stats {
  constantTokens: number;
  totalTokens: number;
  count: number;
}

interface UsedBy {
  id: string;
  name: string;
}

interface DetailState {
  bookId: string;
  entries: Entry[];
  usedBy: UsedBy[];
  stats: Stats;
  config: BookConfig;
}

interface Draft {
  id?: string;
  keys: string;
  secondaryKeys: string;
  content: string;
  enabled: boolean;
  constant: boolean;
  selective: boolean;
  insertionOrder: string;
  position: EntryPosition;
  depth: string;
  role: EntryRole;
  original?: Entry;
}

interface BookListPayload {
  books?: Book[];
}

interface DetailPayload {
  entries?: Entry[];
  usedBy?: UsedBy[];
  stats?: Partial<Stats> | null;
  config?: Partial<BookConfig> | null;
}

interface MutationPayload {
  ok?: boolean;
  id?: string;
  imported?: number;
  copied?: number;
  config?: Partial<BookConfig> | null;
}

type BookAction = "create" | "rename" | "delete" | null;

const POSITION_LABEL: Record<EntryPosition, string> = {
  before: "正文前",
  after: "正文后",
  at_depth: "按深度",
};

const ROLE_LABEL: Record<EntryRole, string> = {
  system: "系统",
  user: "用户",
  assistant: "会长",
};

const EMPTY_DRAFT: Draft = {
  keys: "",
  secondaryKeys: "",
  content: "",
  enabled: true,
  constant: false,
  selective: false,
  insertionOrder: "100",
  position: "before",
  depth: "4",
  role: "system",
};

type RecursiveDraft = "default" | "on" | "off";

interface BookConfigDraft {
  scanDepth: string;
  tokenBudget: string;
  recursiveScanning: RecursiveDraft;
}

const EMPTY_CONFIG_DRAFT: BookConfigDraft = {
  scanDepth: "",
  tokenBudget: "",
  recursiveScanning: "default",
};

// MARK: - API helpers

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error("连不上本地服务，请确认它还在运行。");
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  const error =
    data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string"
      ? (data as { error: string }).error
      : null;
  if (!res.ok || error) throw new Error(error ?? `服务没有应答（${res.status}）。`);
  if (!data || typeof data !== "object") throw new Error("服务返回了看不懂的内容。");
  return data as T;
}

function postWorldbook(body: Record<string, unknown>): Promise<MutationPayload> {
  return requestJson<MutationPayload>("/api/worldbook", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function getBooks(): Promise<BookListPayload> {
  return requestJson<BookListPayload>("/api/worldbook", { cache: "no-store" });
}

function getDetail(bookId: string): Promise<DetailPayload> {
  return requestJson<DetailPayload>(`/api/worldbook?bookId=${encodeURIComponent(bookId)}`, { cache: "no-store" });
}

// MARK: - Small pure helpers

function errorText(err: unknown, fallback = "操作失败，请稍后再试。"): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

/** The detail payload may omit config (or send null); fall back to the three defaults. */
function normalizeBookConfig(raw: unknown): BookConfig {
  const source =
    raw && typeof raw === "object" ? (raw as Partial<Record<keyof BookConfig, unknown>>) : {};
  return {
    scanDepth:
      typeof source.scanDepth === "number" && Number.isFinite(source.scanDepth)
        ? source.scanDepth
        : null,
    tokenBudget:
      typeof source.tokenBudget === "number" && Number.isFinite(source.tokenBudget)
        ? source.tokenBudget
        : null,
    recursiveScanning: typeof source.recursiveScanning === "boolean" ? source.recursiveScanning : null,
  };
}

function configToDraft(config: BookConfig): BookConfigDraft {
  return {
    scanDepth: typeof config.scanDepth === "number" ? String(config.scanDepth) : "",
    tokenBudget: typeof config.tokenBudget === "number" ? String(config.tokenBudget) : "",
    recursiveScanning:
      config.recursiveScanning === true ? "on" : config.recursiveScanning === false ? "off" : "default",
  };
}

function configUsesDefaults(config: BookConfig): boolean {
  return config.scanDepth === null && config.tokenBudget === null && config.recursiveScanning === null;
}

/** Blank means null (follow the server default); otherwise require an integer in range. */
function parseConfigNumber(
  raw: string,
  label: string,
  min: number,
  max: number,
): { value: number | null; error: string | null } {
  const text = raw.trim();
  if (text === "") return { value: null, error: null };
  if (!/^[+-]?\d+$/.test(text)) {
    return { value: null, error: `${label}需要是整数；留空表示使用默认。` };
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { value: null, error: `${label}需在 ${min}–${max} 之间的整数；留空表示使用默认。` };
  }
  return { value, error: null };
}

function splitKeys(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function normalizeEntry(raw: Entry): Entry {
  return {
    ...raw,
    keys: Array.isArray(raw.keys) ? raw.keys : [],
    secondaryKeys: Array.isArray(raw.secondaryKeys) ? raw.secondaryKeys : [],
    content: typeof raw.content === "string" ? raw.content : "",
    enabled: raw.enabled !== false,
    constant: Boolean(raw.constant),
    selective: Boolean(raw.selective),
    insertionOrder: typeof raw.insertionOrder === "number" ? raw.insertionOrder : 100,
    depth: typeof raw.depth === "number" ? raw.depth : 4,
    position: raw.position === "after" || raw.position === "at_depth" ? raw.position : "before",
    role: raw.role === "user" || raw.role === "assistant" ? raw.role : "system",
  };
}

function draftFromEntry(entry: Entry): Draft {
  return {
    id: entry.id,
    keys: entry.keys.join("，"),
    secondaryKeys: entry.secondaryKeys.join("，"),
    content: entry.content,
    enabled: entry.enabled,
    constant: entry.constant,
    selective: entry.selective,
    insertionOrder: String(entry.insertionOrder),
    position: entry.position,
    depth: String(entry.depth),
    role: entry.role,
    original: entry,
  };
}

/** Full payload so editing or toggling never wipes advanced fields the form does not show. */
function entryPayload(entry: Entry, overrides?: Partial<Entry>): Record<string, unknown> {
  const merged = { ...entry, ...overrides };
  return {
    id: merged.id,
    keys: merged.keys,
    secondaryKeys: merged.secondaryKeys,
    content: merged.content,
    enabled: merged.enabled,
    constant: merged.constant,
    selective: merged.selective,
    insertionOrder: merged.insertionOrder,
    position: merged.position,
    depth: merged.depth,
    role: merged.role,
    priority: merged.priority ?? null,
    caseSensitive: merged.caseSensitive ?? false,
    useRegex: merged.useRegex ?? false,
    scanDepth: merged.scanDepth ?? null,
    extensions: merged.extensions ?? {},
  };
}

function entryMatches(entry: Entry, query: string): boolean {
  const haystack = [
    entry.keys.join(" "),
    entry.secondaryKeys.join(" "),
    entry.content,
    POSITION_LABEL[entry.position],
    ROLE_LABEL[entry.role],
    `#${entry.insertionOrder}`,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

// MARK: - Small shared surfaces

function ErrorNote({
  message,
  hint,
  onRetry,
  retrying = false,
}: {
  message: string;
  hint?: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  return (
    <div className="ngd-wb-error" role="alert">
      <AlertCircle size={14} strokeWidth={1.9} aria-hidden />
      <div className="ngd-wb-error-body">
        <span className="ngd-wb-error-text">{message}</span>
        {hint ? <span className="ngd-wb-error-hint">{hint}</span> : null}
        {onRetry ? (
          <button type="button" className="ngd-wb-retry" onClick={onRetry} disabled={retrying}>
            {retrying ? <LoaderCircle className="ngd-spin" size={11} aria-hidden /> : <RefreshCw size={11} aria-hidden />}
            <span>{retrying ? "正在重试…" : "重新读取"}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

// MARK: - Bookshelf row

const BookRow = memo(function BookRow({
  book,
  active,
  disabled,
  onSelect,
}: {
  book: Book;
  active: boolean;
  disabled?: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      className={cx("ngd-wb-bookrow", active && "is-on")}
      aria-current={active ? "true" : undefined}
      disabled={disabled}
      onClick={() => onSelect(book.id)}
    >
      <span className="ngd-wb-bookicon" aria-hidden>
        <BookOpen size={14} strokeWidth={1.75} />
      </span>
      <span className="ngd-wb-bookrow-name">{book.name}</span>
      <span className="ngd-wb-bookrow-count">{book.entryCount} 条</span>
    </button>
  );
});

// MARK: - Entry row

const EntryRow = memo(function EntryRow({
  entry,
  busy,
  locked,
  onEdit,
  onDelete,
  onToggle,
}: {
  entry: Entry;
  busy: boolean;
  locked: boolean;
  onEdit: (entry: Entry) => void;
  onDelete: (entry: Entry) => void;
  onToggle: (entry: Entry) => void;
}) {
  const shownKeys = entry.keys.slice(0, 4);
  const hiddenKeys = entry.keys.length - shownKeys.length;
  const secondary = entry.selective ? entry.secondaryKeys : [];
  const shownSecondary = secondary.slice(0, 3);
  const noKeys = entry.keys.length === 0;

  return (
    <article
      className={cx("ngd-wb-entry", !entry.enabled && "is-off", busy && "is-busy")}
      aria-busy={busy || undefined}
    >
      <div className="ngd-wb-entry-head">
        <div className="ngd-wb-entry-tags">
          <Badge tint={entry.constant ? "gold" : "aqua"}>{entry.constant ? "常驻" : "关键词"}</Badge>
          {entry.selective ? <Badge tint="violet">需两把钥匙</Badge> : null}
          <span className="ngd-wb-entry-meta">
            <MapPin size={10} strokeWidth={1.8} aria-hidden />
            <span>{POSITION_LABEL[entry.position]}</span>
            {entry.position === "at_depth" ? <span className="ngd-wb-entry-depth">深度 {entry.depth}</span> : null}
            <span className="ngd-wb-dot" aria-hidden>·</span>
            <span className="ngd-wb-entry-order">#{entry.insertionOrder}</span>
            <span className="ngd-wb-dot" aria-hidden>·</span>
            <span>{ROLE_LABEL[entry.role]}</span>
          </span>
        </div>
        <div className="ngd-wb-entry-tools">
          <button
            type="button"
            role="switch"
            aria-checked={entry.enabled}
            aria-label={entry.enabled ? "停用条目" : "启用条目"}
            title={entry.enabled ? "停用这条条目" : "启用这条条目"}
            className={cx("ngd-wb-switchbtn", entry.enabled && "is-on")}
            disabled={locked}
            onClick={() => onToggle(entry)}
          >
            <span className="ngd-wb-switchtext">{entry.enabled ? "启用中" : "已停用"}</span>
            <span className="ngd-wb-switch" aria-hidden>
              <i />
            </span>
          </button>
          <span className="ngd-wb-entry-rule" aria-hidden />
          <Btn
            tone="ghost"
            size="xs"
            icon={<Pencil size={11} strokeWidth={1.8} />}
            disabled={locked}
            onClick={() => onEdit(entry)}
            className="ngd-wb-entry-act"
          >
            编辑
          </Btn>
          <Btn
            tone="ghost"
            size="xs"
            icon={<Trash2 size={11} strokeWidth={1.8} />}
            disabled={locked}
            onClick={() => onDelete(entry)}
            className="ngd-wb-entry-act ngd-wb-entry-del"
          >
            删除
          </Btn>
        </div>
      </div>
      <div className="ngd-wb-entry-keys">
        <KeyRound size={10} strokeWidth={1.8} aria-hidden />
        {noKeys ? (
          <span className={cx("ngd-wb-keynone", !entry.constant && "is-warn")}>
            {entry.constant ? "无关键词 · 每回合固定注入" : "无关键词 · 这条不会触发"}
          </span>
        ) : (
          <>
            {shownKeys.map((key, index) => (
              <span className="ngd-wb-key" key={`${key}-${index}`}>
                {key}
              </span>
            ))}
            {hiddenKeys > 0 ? <span className="ngd-wb-keymore">+{hiddenKeys}</span> : null}
            {secondary.length > 0 ? (
              <>
                <span className="ngd-wb-keyand">且</span>
                {shownSecondary.map((key, index) => (
                  <span className="ngd-wb-key is-sec" key={`${key}-${index}`}>
                    {key}
                  </span>
                ))}
                {secondary.length > shownSecondary.length ? (
                  <span className="ngd-wb-keymore">+{secondary.length - shownSecondary.length}</span>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </div>
      <p className="ngd-wb-entry-content">{entry.content}</p>
    </article>
  );
});

// MARK: - Entry editor modal

function EntryEditor({
  initial,
  bookName,
  onClose,
  onSave,
}: {
  initial: Draft;
  bookName: string;
  onClose: () => void;
  onSave: (draft: Draft) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState<Draft>(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const isNew = !initial.id;

  function patch(next: Partial<Draft>) {
    setDraft((prev) => ({ ...prev, ...next }));
  }

  async function submit() {
    if (saving) return;
    if (!draft.content.trim()) {
      setError("内容不能为空。写下一段设定，再把它收进设定册。");
      return;
    }
    const order = draft.insertionOrder.trim() === "" ? 100 : Number(draft.insertionOrder);
    if (!Number.isFinite(order)) {
      setError("顺序需要一个数字（数字越小越靠前）。");
      return;
    }
    const depth = draft.depth.trim() === "" ? 4 : Number(draft.depth);
    if (draft.position === "at_depth" && !Number.isFinite(depth)) {
      setError("深度需要一个数字。");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const message = await onSave(draft);
      if (message) setError(message);
    } finally {
      setSaving(false);
    }
  }

  function close() {
    if (!saving) onClose();
  }

  const keyHint =
    draft.constant || draft.keys.trim()
      ? "用逗号或换行分隔；命中任意一个关键词时注入。"
      : "留空且未常驻时，这条不会触发；可以勾选「常驻」让它每回合都在。";

  return (
    <Modal
      title={isNew ? "新增条目" : "编辑条目"}
      kicker="AN ENTRY IN THE LORE"
      icon={<Feather size={18} strokeWidth={1.7} />}
      width={640}
      onClose={close}
      footer={
        <>
          <span className="ngd-wb-modalnote">收进《{bookName || "未命名书册"}》</span>
          <Btn tone="ghost" size="sm" onClick={close} disabled={saving}>
            取消
          </Btn>
          <Btn
            tone="gold"
            size="sm"
            icon={<Check size={13} strokeWidth={2.1} />}
            loading={saving}
            onClick={() => void submit()}
          >
            保存条目
          </Btn>
        </>
      }
    >
      <div className="ngd-wb-form">
        {error ? <ErrorNote message={error} /> : null}
        <TextInput
          label="触发关键词"
          value={draft.keys}
          onChange={(value) => patch({ keys: value })}
          placeholder="例如：协会，会长，徽章"
          hint={keyHint}
        />
        <TextArea
          label="内容"
          value={draft.content}
          onChange={(value) => patch({ content: value })}
          placeholder="这段设定会如何进入会长的记忆……"
          rows={7}
          hint={`${draft.content.length} 字 · 关键词命中（或常驻）时，这段话会注入对话。`}
        />
        <div className="ngd-wb-togglegrid">
          <div className="ngd-wb-togglecell">
            <Toggle
              checked={draft.constant}
              onChange={(value) => patch({ constant: value })}
              label="常驻"
              hint="每回合固定注入"
              tint="var(--n-gold)"
            />
          </div>
          <div className="ngd-wb-togglecell">
            <Toggle
              checked={draft.enabled}
              onChange={(value) => patch({ enabled: value })}
              label="启用"
              hint="停用后不参与注入"
              tint="var(--n-aqua)"
            />
          </div>
          <div className="ngd-wb-togglecell">
            <Toggle
              checked={draft.selective}
              onChange={(value) => patch({ selective: value })}
              label="需两把钥匙"
              hint="主副关键词同时命中"
              tint="var(--n-violet)"
            />
          </div>
        </div>
        {draft.selective ? (
          <TextInput
            label="次级关键词"
            value={draft.secondaryKeys}
            onChange={(value) => patch({ secondaryKeys: value })}
            placeholder="例如：会长，徽章"
            hint="需要与主关键词同时命中，条目才会触发。"
          />
        ) : null}
        <div className="ngd-wb-formrow">
          <Field label="插入位置">
            <select
              className="ngd-select"
              value={draft.position}
              onChange={(event) => patch({ position: event.target.value as EntryPosition })}
            >
              <option value="before">正文前</option>
              <option value="after">正文后</option>
              <option value="at_depth">按深度</option>
            </select>
          </Field>
          <Field label="插入角色">
            <select
              className="ngd-select"
              value={draft.role}
              onChange={(event) => patch({ role: event.target.value as EntryRole })}
            >
              <option value="system">系统</option>
              <option value="user">用户</option>
              <option value="assistant">会长</option>
            </select>
          </Field>
          <Field label="顺序">
            <input
              className="ngd-input ngd-wb-numinput"
              inputMode="numeric"
              value={draft.insertionOrder}
              placeholder="100"
              aria-label="顺序"
              onChange={(event) => patch({ insertionOrder: event.target.value })}
            />
          </Field>
          {draft.position === "at_depth" ? (
            <Field label="深度">
              <input
                className="ngd-input ngd-wb-numinput"
                inputMode="numeric"
                value={draft.depth}
                placeholder="4"
                aria-label="深度"
                onChange={(event) => patch({ depth: event.target.value })}
              />
            </Field>
          ) : null}
        </div>
        <p className="ngd-wb-formhint">
          {draft.position === "at_depth"
            ? "顺序数字越小越靠前；按深度插入时，同深度、同角色的条目会合并注入。"
            : "顺序数字越小越靠前；「正文前 / 正文后」决定这段设定落在对话的哪一侧。"}
        </p>
      </div>
    </Modal>
  );
}

// MARK: - Import modal

function ImportModal({
  bookId,
  bookName,
  onClose,
  onImported,
}: {
  bookId: string;
  bookName: string;
  onClose: () => void;
  onImported: (count: number) => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  function close() {
    if (!busy) onClose();
  }

  function clear() {
    setText("");
    setFileName(null);
    setError(null);
  }

  async function pickFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setError("这个文件太大了（最多 4 MB），请确认选的是世界书 JSON。");
      return;
    }
    try {
      const content = await file.text();
      setText(content);
      setFileName(file.name);
      setError(null);
    } catch {
      setError("没能读取这个文件，请确认它是文本格式的 JSON。");
    }
  }

  async function submit() {
    if (busy || !text.trim()) return;
    try {
      JSON.parse(text);
    } catch {
      setError("这不是合法的 JSON，请检查括号、引号与逗号。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await postWorldbook({ action: "import", bookId, json: text });
      onImported(typeof result.imported === "number" ? result.imported : 0);
    } catch (err) {
      setError(errorText(err, "导入失败，请稍后再试。"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="追加导入世界书"
      kicker="APPEND A LOREBOOK"
      icon={<FileJson size={18} strokeWidth={1.7} />}
      width={660}
      onClose={close}
      footer={
        <>
          <span className="ngd-wb-modalnote">只追加，不覆盖已有条目</span>
          <Btn tone="ghost" size="sm" onClick={close} disabled={busy}>
            取消
          </Btn>
          <Btn
            tone="gold"
            size="sm"
            icon={<Upload size={13} strokeWidth={1.9} />}
            loading={busy}
            disabled={!text.trim()}
            onClick={() => void submit()}
          >
            追加导入
          </Btn>
        </>
      }
    >
      <div className="ngd-wb-import">
        <p className="ngd-wb-import-lead">
          把一段世界书 JSON 追加到《{bookName}》。支持单条、数组，以及 SillyTavern 的 entries 与
          lorebook_v3 结构。
        </p>
        <div className="ngd-wb-import-bar">
          <Btn
            tone="quiet"
            size="xs"
            icon={<FolderOpen size={12} strokeWidth={1.8} />}
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            从文件读取
          </Btn>
          {fileName ? (
            <span className="ngd-wb-import-file" title={fileName}>
              <FileJson size={11} strokeWidth={1.8} aria-hidden />
              <span>{fileName}</span>
            </span>
          ) : null}
          <span className="ngd-wb-import-count">{text.length} 字符</span>
          <IconBtn
            icon={<X size={13} strokeWidth={1.8} />}
            label="清空内容"
            size={26}
            disabled={busy || !text}
            onClick={clear}
          />
        </div>
        <textarea
          className="ngd-textarea ngd-wb-importarea ngd-scroll"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (error) setError(null);
          }}
          placeholder={'{\n  "entries": [\n    { "keys": ["钟楼"], "content": "……" }\n  ]\n}'}
          aria-label="世界书 JSON"
          spellCheck={false}
          disabled={busy}
          autoFocus
        />
        <input
          ref={fileRef}
          type="file"
          className="ngd-wb-fileinput"
          accept=".json,application/json,text/plain"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => void pickFile(event)}
        />
        {error ? <ErrorNote message={error} /> : null}
        <p className="ngd-wb-import-hint">
          导入的条目会保留关键词、常驻、位置与顺序；只会追加，不会覆盖这本书里已有的条目。
        </p>
      </div>
    </Modal>
  );
}

// MARK: - Page

export default function WorldbookPage() {
  const { navigate, toast, confirm, prompt, masters, activeMaster } = useDesktop();

  const [books, setBooks] = useState<Book[] | null>(null);
  const [booksError, setBooksError] = useState<string | null>(null);
  const [booksReloading, setBooksReloading] = useState(false);
  const [activeBookId, setActiveBookId] = useState<string | null>(null);

  const [detail, setDetail] = useState<DetailState | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [configDraft, setConfigDraft] = useState<BookConfigDraft>(EMPTY_CONFIG_DRAFT);
  const [configSaving, setConfigSaving] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);

  const [actionBusy, setActionBusy] = useState<BookAction>(null);
  const [assignBusyId, setAssignBusyId] = useState<string | null>(null);
  const [entryBusyId, setEntryBusyId] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ draft: Draft; key: number; bookId: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [cloneFrom, setCloneFrom] = useState("");
  const [cloneTo, setCloneTo] = useState("");
  const [cloneBusy, setCloneBusy] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);

  const booksSeq = useRef(0);
  const detailSeq = useRef(0);
  const actionBusyRef = useRef<BookAction>(null);
  const entryBusyRef = useRef<string | null>(null);
  const editorSeq = useRef(0);
  const actionLockRef = useRef(false);

  // ---- loaders ----

  const loadBooks = useCallback(async (select?: { id?: string | null }): Promise<Book[] | null> => {
    const seq = ++booksSeq.current;
    try {
      const data = await getBooks();
      const list = Array.isArray(data.books) ? data.books : [];
      if (seq !== booksSeq.current) return list;
      setBooks(list);
      setBooksError(null);
      setActiveBookId((prev) => {
        if (select && "id" in select) {
          const target = select.id ?? null;
          if (target && list.some((book) => book.id === target)) return target;
          return list[0]?.id ?? null;
        }
        return prev && list.some((book) => book.id === prev) ? prev : (list[0]?.id ?? null);
      });
      return list;
    } catch (err) {
      if (seq === booksSeq.current) setBooksError(errorText(err, "书架没能打开。"));
      return null;
    }
  }, []);

  const loadDetail = useCallback(async (bookId: string, keep = false): Promise<boolean> => {
    const seq = ++detailSeq.current;
    if (!keep) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(true);
      setConfigDraft(EMPTY_CONFIG_DRAFT);
      setConfigError(null);
    }
    try {
      const data = await getDetail(bookId);
      if (seq !== detailSeq.current) return false;
      const entries = (Array.isArray(data.entries) ? data.entries : []).map(normalizeEntry);
      const usedBy = (Array.isArray(data.usedBy) ? data.usedBy : []).filter(
        (item): item is UsedBy => Boolean(item) && typeof item.id === "string" && typeof item.name === "string",
      );
      const config = normalizeBookConfig(data.config);
      setDetail({
        bookId,
        entries,
        usedBy,
        stats: {
          count: typeof data.stats?.count === "number" ? data.stats.count : entries.length,
          constantTokens: typeof data.stats?.constantTokens === "number" ? data.stats.constantTokens : 0,
          totalTokens: typeof data.stats?.totalTokens === "number" ? data.stats.totalTokens : 0,
        },
        config,
      });
      if (!keep) setConfigDraft(configToDraft(config));
      setDetailError(null);
      return true;
    } catch (err) {
      if (seq === detailSeq.current) {
        setDetailError(errorText(err, "设定册没能翻开。"));
      }
      return false;
    } finally {
      if (seq === detailSeq.current) setDetailLoading(false);
    }
  }, []);

  // ---- initial load + detail follow selection ----

  useEffect(() => {
    void loadBooks();
  }, [loadBooks]);

  useEffect(() => {
    if (!activeBookId) {
      detailSeq.current += 1;
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    void loadDetail(activeBookId);
  }, [activeBookId, loadDetail]);

  useEffect(() => {
    setQuery("");
    setDebouncedQuery("");
  }, [activeBookId]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim().toLowerCase()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  // ---- derived ----

  const activeBook = useMemo(
    () => (activeBookId ? (books?.find((book) => book.id === activeBookId) ?? null) : null),
    [books, activeBookId],
  );
  const shownDetail = detail && detail.bookId === activeBookId ? detail : null;
  const detailConfigBookId = shownDetail?.bookId ?? null;
  const detailConfigScan = shownDetail?.config.scanDepth ?? null;
  const detailConfigBudget = shownDetail?.config.tokenBudget ?? null;
  const detailConfigRecursive = shownDetail?.config.recursiveScanning ?? null;

  // Keep the editor in sync when the previewed book or its persisted config changes,
  // without discarding a draft just because an unrelated detail refresh came back.
  useEffect(() => {
    if (!detailConfigBookId) return;
    setConfigDraft({
      scanDepth: detailConfigScan === null ? "" : String(detailConfigScan),
      tokenBudget: detailConfigBudget === null ? "" : String(detailConfigBudget),
      recursiveScanning:
        detailConfigRecursive === null ? "default" : detailConfigRecursive ? "on" : "off",
    });
    setConfigError(null);
  }, [detailConfigBookId, detailConfigScan, detailConfigBudget, detailConfigRecursive]);

  const activeIndex = activeBook && books ? books.findIndex((book) => book.id === activeBook.id) : -1;
  const sortedEntries = useMemo(() => {
    if (!shownDetail) return [];
    return [...shownDetail.entries].sort(
      (a, b) => a.insertionOrder - b.insertionOrder || a.id.localeCompare(b.id),
    );
  }, [shownDetail]);
  const visibleEntries = useMemo(
    () => (debouncedQuery ? sortedEntries.filter((entry) => entryMatches(entry, debouncedQuery)) : sortedEntries),
    [sortedEntries, debouncedQuery],
  );
  const enabledCount = shownDetail ? shownDetail.entries.filter((entry) => entry.enabled).length : 0;
  const constantCount = shownDetail
    ? shownDetail.entries.filter((entry) => entry.enabled && entry.constant).length
    : 0;
  const sameClone = Boolean(cloneFrom && cloneTo && cloneFrom === cloneTo);
  const canClone = Boolean(cloneFrom && cloneTo && !sameClone) && !cloneBusy && masters.length > 0;

  // ---- callbacks ----

  // Any in-flight write refreshes the book it started on; block switching books
  // meanwhile so an old book's refresh cannot capture a newly selected book.
  actionLockRef.current =
    actionBusy !== null || assignBusyId !== null || entryBusyId !== null || cloneBusy || configSaving;

  const selectBook = useCallback((id: string) => {
    if (actionLockRef.current) return;
    setActiveBookId((prev) => (prev === id ? prev : id));
  }, []);

  const retryBooks = useCallback(async () => {
    setBooksReloading(true);
    try {
      await loadBooks();
    } finally {
      setBooksReloading(false);
    }
  }, [loadBooks]);

  const retryDetail = useCallback(() => {
    if (activeBookId) void loadDetail(activeBookId);
  }, [activeBookId, loadDetail]);

  async function saveBookConfig() {
    if (!shownDetail || configSaving) return;
    const scan = parseConfigNumber(configDraft.scanDepth, "扫描深度", 0, 100);
    const budget = parseConfigNumber(configDraft.tokenBudget, "Token 预算", 0, 8192);
    const validation = [scan.error, budget.error].filter(Boolean).join(" ");
    if (validation) {
      setConfigError(validation);
      return;
    }
    const nextConfig: BookConfig = {
      scanDepth: scan.value,
      tokenBudget: budget.value,
      recursiveScanning:
        configDraft.recursiveScanning === "default" ? null : configDraft.recursiveScanning === "on",
    };
    const bookId = shownDetail.bookId;
    setConfigSaving(true);
    setConfigError(null);
    try {
      const result = await postWorldbook({ action: "updateBookConfig", bookId, config: nextConfig });
      const saved = normalizeBookConfig(result.config ?? nextConfig);
      setDetail((prev) => (prev && prev.bookId === bookId ? { ...prev, config: saved } : prev));
      setBooks((prev) =>
        prev ? prev.map((book) => (book.id === bookId ? { ...book, config: saved } : book)) : prev,
      );
      setConfigDraft(configToDraft(saved));
      toast("书级配置已保存。", "success");
    } catch (err) {
      const message = errorText(err, "书级配置没能保存。");
      setConfigError(message);
      toast(`保存配置失败：${message}`, "error");
    } finally {
      setConfigSaving(false);
    }
  }

  const handleNewBook = useCallback(async () => {
    if (actionBusyRef.current) return;
    const name = await prompt({
      title: "新建世界书",
      label: "给这本书起个名字。它会成为一本可挂给多位会长的设定册。",
      placeholder: "例如：协会通史",
      confirmText: "新建书册",
      maxLength: 40,
    });
    if (!name) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    actionBusyRef.current = "create";
    setActionBusy("create");
    try {
      const result = await postWorldbook({ action: "createBook", name: trimmed });
      const id = typeof result.id === "string" ? result.id : null;
      if (!id) throw new Error("服务没有返回新书册的编号。");
      setBooks((prev) => {
        const list = prev ?? [];
        if (list.some((book) => book.id === id)) return list;
        return [...list, { id, name: trimmed, entryCount: 0 }];
      });
      setBooksError(null);
      setActiveBookId(id);
      toast("新书册已经放进书架。", "success");
      void loadBooks();
    } catch (err) {
      toast(`新建失败：${errorText(err)}`, "error");
    } finally {
      actionBusyRef.current = null;
      setActionBusy(null);
    }
  }, [prompt, toast, loadBooks]);

  const handleRename = useCallback(async () => {
    if (!activeBookId || actionBusyRef.current) return;
    const current = books?.find((book) => book.id === activeBookId);
    if (!current) return;
    const name = await prompt({
      title: "世界书改名",
      label: "给这本设定册换一个新名字。",
      initial: current.name,
      placeholder: "书册名",
      confirmText: "改名",
      maxLength: 40,
    });
    if (!name) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === current.name) return;
    actionBusyRef.current = "rename";
    setActionBusy("rename");
    try {
      await postWorldbook({ action: "renameBook", bookId: current.id, name: trimmed });
      setBooks((prev) =>
        prev ? prev.map((book) => (book.id === current.id ? { ...book, name: trimmed } : book)) : prev,
      );
      toast("已改名。", "success");
      void loadBooks();
    } catch (err) {
      toast(`改名失败：${errorText(err)}`, "error");
    } finally {
      actionBusyRef.current = null;
      setActionBusy(null);
    }
  }, [activeBookId, books, prompt, toast, loadBooks]);

  const handleDelete = useCallback(async () => {
    if (!activeBookId || actionBusyRef.current) return;
    const current = books?.find((book) => book.id === activeBookId);
    if (!current) return;
    const ok = await confirm({
      title: "删除世界书？",
      message: `「${current.name}」的 ${current.entryCount} 条设定，以及它和会长之间的挂载关系，都会一并删除，无法恢复。`,
      confirmText: "删除书册",
      tone: "danger",
    });
    if (!ok) return;
    actionBusyRef.current = "delete";
    setActionBusy("delete");
    try {
      await postWorldbook({ action: "deleteBook", bookId: current.id });
      const all = books ?? [];
      const index = all.findIndex((book) => book.id === current.id);
      const remaining = all.filter((book) => book.id !== current.id);
      const next = remaining[Math.min(Math.max(index, 0), Math.max(remaining.length - 1, 0))] ?? null;
      setBooks(remaining);
      setDetail((prev) => (prev && prev.bookId === current.id ? null : prev));
      setDetailError(null);
      setActiveBookId(next?.id ?? null);
      setQuery("");
      setDebouncedQuery("");
      const list = await loadBooks();
      toast(
        list ? "书册已经离开书架。" : "已删除，但书架刷新失败，请重新读取。",
        list ? "success" : "info",
      );
    } catch (err) {
      toast(`删除失败：${errorText(err)}`, "error");
    } finally {
      actionBusyRef.current = null;
      setActionBusy(null);
    }
  }, [activeBookId, books, confirm, toast, loadBooks]);

  async function toggleAssign(masterId: string) {
    if (!activeBookId || assignBusyId) return;
    const d = detail && detail.bookId === activeBookId ? detail : null;
    if (!d) return;
    const master = masters.find((item) => item.id === masterId);
    const assigned = d.usedBy.some((item) => item.id === masterId);
    setAssignBusyId(masterId);
    setDetailError(null);
    try {
      await postWorldbook({ action: assigned ? "unassign" : "assign", masterId, bookId: activeBookId });
      const ok = await loadDetail(activeBookId, true);
      if (ok) {
        toast(
          assigned
            ? `已取消挂载${master ? `「${master.name}」` : ""}。`
            : `已挂载给${master ? `「${master.name}」` : "会长"}。`,
          "success",
        );
      } else {
        toast("挂载已保存，但详情刷新失败，请重新读取。", "info");
      }
    } catch (err) {
      const message = errorText(err, "挂载状态没能更新。");
      setDetailError(message);
      toast(`挂载失败：${message}`, "error");
    } finally {
      setAssignBusyId(null);
    }
  }

  const openNewEntry = useCallback(() => {
    if (!activeBookId) return;
    editorSeq.current += 1;
    setEditor({ draft: { ...EMPTY_DRAFT }, key: editorSeq.current, bookId: activeBookId });
  }, [activeBookId]);

  const openEditEntry = useCallback(
    (entry: Entry) => {
      if (!activeBookId) return;
      editorSeq.current += 1;
      setEditor({ draft: draftFromEntry(entry), key: editorSeq.current, bookId: activeBookId });
    },
    [activeBookId],
  );

  const saveEntry = useCallback(
    async (bookId: string, draft: Draft): Promise<string | null> => {
      if (!draft.content.trim()) return "内容不能为空。写下一段设定，再把它收进设定册。";
      const order = draft.insertionOrder.trim() === "" ? 100 : Number(draft.insertionOrder);
      const depth = draft.depth.trim() === "" ? 4 : Number(draft.depth);
      if (!Number.isFinite(order) || !Number.isFinite(depth)) return "顺序与深度需要是数字。";
      const entry: Record<string, unknown> = {
        keys: splitKeys(draft.keys),
        secondaryKeys: draft.selective ? splitKeys(draft.secondaryKeys) : [],
        content: draft.content,
        enabled: draft.enabled,
        constant: draft.constant,
        selective: draft.selective,
        insertionOrder: Math.trunc(order),
        position: draft.position,
        depth: Math.max(0, Math.trunc(depth)),
        role: draft.role,
      };
      if (draft.id) {
        entry.id = draft.id;
        entry.priority = draft.original?.priority ?? null;
        entry.caseSensitive = draft.original?.caseSensitive ?? false;
        entry.useRegex = draft.original?.useRegex ?? false;
        entry.scanDepth = draft.original?.scanDepth ?? null;
        entry.extensions = draft.original?.extensions ?? {};
      }
      try {
        await postWorldbook({ action: "upsertEntry", bookId, entry });
      } catch (err) {
        return errorText(err, "保存失败，请稍后再试。");
      }
      setEditor(null);
      toast(draft.id ? "条目已保存。" : "新条目已收进设定册。", "success");
      const [detailOk, list] = await Promise.all([loadDetail(bookId, true), loadBooks()]);
      if (!detailOk || !list) toast("已保存，但刷新没有完全成功，请重新读取。", "info");
      return null;
    },
    [toast, loadDetail, loadBooks],
  );

  const toggleEntry = useCallback(
    async (entry: Entry) => {
      if (!activeBookId || entryBusyRef.current) return;
      entryBusyRef.current = entry.id;
      setEntryBusyId(entry.id);
      try {
        await postWorldbook({
          action: "upsertEntry",
          bookId: activeBookId,
          entry: entryPayload(entry, { enabled: !entry.enabled }),
        });
        toast(entry.enabled ? "已停用这条条目。" : "已启用这条条目。", "success");
        const ok = await loadDetail(activeBookId, true);
        if (!ok) toast("状态已保存，但列表刷新失败，请重新读取。", "info");
      } catch (err) {
        const message = errorText(err, "没能更新条目状态。");
        setDetailError(message);
        toast(`状态没有保存：${message}`, "error");
      } finally {
        entryBusyRef.current = null;
        setEntryBusyId(null);
      }
    },
    [activeBookId, toast, loadDetail],
  );

  const askDeleteEntry = useCallback(
    async (entry: Entry) => {
      if (!activeBookId || entryBusyRef.current) return;
      const book = books?.find((item) => item.id === activeBookId);
      const rawLabel =
        entry.keys.length > 0
          ? entry.keys.slice(0, 3).join(" / ")
          : entry.content.replace(/\s+/g, " ").slice(0, 24);
      const label = rawLabel + (rawLabel.length >= 24 && entry.keys.length === 0 ? "…" : "");
      const ok = await confirm({
        title: "删除这条世界书条目？",
        message: `「${label}」将从《${book?.name ?? "这本设定册"}》中移除，删除后无法恢复。`,
        confirmText: "删除条目",
        tone: "danger",
      });
      if (!ok || entryBusyRef.current) return;
      entryBusyRef.current = entry.id;
      setEntryBusyId(entry.id);
      try {
        await postWorldbook({ action: "deleteEntry", id: entry.id });
        toast("条目已删除。", "info");
        const [detailOk, list] = await Promise.all([loadDetail(activeBookId, true), loadBooks()]);
        if (!detailOk || !list) toast("条目已删除，但刷新没有完全成功，请重新读取。", "info");
      } catch (err) {
        const message = errorText(err, "没能删除这条条目。");
        setDetailError(message);
        toast(`删除失败：${message}`, "error");
      } finally {
        entryBusyRef.current = null;
        setEntryBusyId(null);
      }
    },
    [activeBookId, books, confirm, toast, loadDetail, loadBooks],
  );

  const handleImported = useCallback(
    (bookId: string, count: number) => {
      setImportOpen(false);
      toast(count > 0 ? `已追加导入 ${count} 条世界书。` : "已追加导入世界书。", "success");
      void Promise.all([loadDetail(bookId, true), loadBooks()]);
    },
    [toast, loadDetail, loadBooks],
  );

  async function handleClone() {
    if (!cloneFrom || !cloneTo || cloneFrom === cloneTo || cloneBusy) return;
    const from = masters.find((master) => master.id === cloneFrom);
    const to = masters.find((master) => master.id === cloneTo);
    setCloneBusy(true);
    setCloneError(null);
    try {
      const result = await postWorldbook({
        action: "cloneFromMaster",
        masterId: cloneTo,
        fromMasterId: cloneFrom,
      });
      const copied = typeof result.copied === "number" ? result.copied : 0;
      const list = await loadBooks();
      setCloneFrom("");
      setCloneTo("");
      if (list) {
        toast(
          copied > 0
            ? `已把 ${copied} 本世界书复制给${to ? `「${to.name}」` : "目标会长"}。`
            : `${from?.name ?? "来源会长"}的世界书已复制给${to?.name ?? "目标会长"}。`,
          "success",
        );
      } else {
        toast("已复制整本世界书，但书架刷新失败，请重新读取。", "info");
      }
    } catch (err) {
      setCloneError(errorText(err, "复制失败，请稍后再试。"));
    } finally {
      setCloneBusy(false);
    }
  }

  // ---- detail pane ----

  function renderDetailPane() {
    if (books === null) {
      if (booksError) {
        return (
          <div className="ngd-wb-state">
            <EmptyState
              icon={<AlertCircle size={22} strokeWidth={1.7} />}
              title="书架没能打开"
              text={booksError}
              action={
                <Btn
                  tone="gold"
                  icon={<RefreshCw size={12} strokeWidth={1.9} />}
                  loading={booksReloading}
                  onClick={() => void retryBooks()}
                >
                  再读一次
                </Btn>
              }
            />
          </div>
        );
      }
      return (
        <div className="ngd-wb-state">
          <Spinner size={18} label="正在整理书架……" />
        </div>
      );
    }

    if (!activeBook) {
      if (books.length === 0) {
        return (
          <div className="ngd-wb-state">
            <EmptyState
              icon={<BookOpen size={24} strokeWidth={1.6} />}
              title="还没有打开的世界书"
              text="从右上角新建一本，或者带一张自带世界书的角色卡回来。书册会出现在左侧书架上。"
              action={
                <Btn
                  tone="gold"
                  icon={<Plus size={13} strokeWidth={2.1} />}
                  loading={actionBusy === "create"}
                  onClick={() => void handleNewBook()}
                >
                  新建书册
                </Btn>
              }
            />
          </div>
        );
      }
      return (
        <div className="ngd-wb-state">
          <Spinner size={16} label="从左侧选一本设定册……" />
        </div>
      );
    }

    if (!shownDetail) {
      if (detailError) {
        return (
          <div className="ngd-wb-state">
            <EmptyState
              icon={<AlertCircle size={22} strokeWidth={1.7} />}
              title="设定册没能翻开"
              text={detailError}
              action={
                <Btn
                  tone="gold"
                  icon={<RefreshCw size={12} strokeWidth={1.9} />}
                  loading={detailLoading}
                  onClick={retryDetail}
                >
                  重新翻开
                </Btn>
              }
            />
          </div>
        );
      }
      return (
        <div className="ngd-wb-state">
          <Spinner size={18} label={`正在翻开《${activeBook.name}》……`} />
        </div>
      );
    }

    const detailData = shownDetail;
    const usedCount = detailData.usedBy.length;

    return (
      <div className="ngd-wb-detail-inner ngd-scroll">
        {detailError ? (
          <div className="ngd-wb-inlineerror">
            <ErrorNote message={detailError} onRetry={retryDetail} retrying={detailLoading} />
          </div>
        ) : null}

        <header className="ngd-wb-bookhead">
          <div className="ngd-wb-bookhead-main">
            <Kicker
              text={`VOLUME ${String(Math.max(activeIndex, 0) + 1).padStart(2, "0")} / ${String(books.length).padStart(2, "0")}`}
            />
            <h2 className="ngd-wb-booktitle">{activeBook.name}</h2>
            <p className="ngd-wb-bookdesc">
              条目可以常驻，也可以靠关键词触发；一本书可以同时挂给多位会长。
            </p>
          </div>
          <div className="ngd-wb-bookhead-actions">
            <Btn
              tone="quiet"
              size="xs"
              icon={<Pencil size={11} strokeWidth={1.8} />}
              loading={actionBusy === "rename"}
              disabled={actionBusy !== null || configSaving}
              onClick={() => void handleRename()}
            >
              改名
            </Btn>
            <Btn
              tone="ghost"
              size="xs"
              icon={<Trash2 size={12} strokeWidth={1.8} />}
              loading={actionBusy === "delete"}
              disabled={actionBusy !== null || configSaving}
              onClick={() => void handleDelete()}
              className="ngd-wb-dangerbtn"
            >
              删除
            </Btn>
          </div>
        </header>

        <div className="ngd-wb-statgrid" role="group" aria-label="本书统计">
          <div className="ngd-wb-stat">
            <span className="ngd-wb-stat-label">条目</span>
            <strong className="ngd-wb-stat-value">{detailData.stats.count}</strong>
            <span className="ngd-wb-stat-sub">启用 {enabledCount} 条</span>
          </div>
          <div className="ngd-wb-stat is-gold">
            <span className="ngd-wb-stat-label">常驻 token</span>
            <strong className="ngd-wb-stat-value">{detailData.stats.constantTokens}</strong>
            <span className="ngd-wb-stat-sub">{constantCount} 条每回合固定注入</span>
          </div>
          <div className="ngd-wb-stat is-aqua">
            <span className="ngd-wb-stat-label">全部 token</span>
            <strong className="ngd-wb-stat-value">{detailData.stats.totalTokens}</strong>
            <span className="ngd-wb-stat-sub">启用条目命中时注入</span>
          </div>
        </div>
        <p className="ngd-wb-statnote">按字数估算，仅作预算参考；超出预算时会自动截断，停用的条目不参与注入。</p>

        <section className="ngd-wb-config" aria-label="书级配置">
          <div className="ngd-wb-config-head">
            <div className="ngd-wb-config-title">
              <SlidersHorizontal size={13} strokeWidth={1.8} aria-hidden />
              <span>书级配置</span>
              {configUsesDefaults(detailData.config) ? (
                <span className="ngd-wb-config-default">当前使用默认值</span>
              ) : null}
            </div>
            <span className="ngd-wb-config-sub">留空跟随默认</span>
          </div>
          <div className="ngd-wb-config-grid">
            <label className="ngd-wb-config-field">
              <span className="ngd-wb-config-label">
                <span>扫描深度</span>
                <span className="ngd-wb-config-key">scan_depth</span>
              </span>
              <input
                className="ngd-input ngd-wb-numinput ngd-wb-config-input"
                type="number"
                min={0}
                max={100}
                step={1}
                inputMode="numeric"
                placeholder="默认 2"
                aria-label="扫描深度（0–100）"
                value={configDraft.scanDepth}
                disabled={configSaving}
                onChange={(event) => {
                  setConfigDraft((prev) => ({ ...prev, scanDepth: event.target.value }));
                  if (configError) setConfigError(null);
                }}
              />
            </label>
            <label className="ngd-wb-config-field">
              <span className="ngd-wb-config-label">
                <span>Token 预算</span>
                <span className="ngd-wb-config-key">token_budget</span>
              </span>
              <input
                className="ngd-input ngd-wb-numinput ngd-wb-config-input"
                type="number"
                min={0}
                max={8192}
                step={1}
                inputMode="numeric"
                placeholder="默认 1500"
                aria-label="Token 预算（0–8192）"
                value={configDraft.tokenBudget}
                disabled={configSaving}
                onChange={(event) => {
                  setConfigDraft((prev) => ({ ...prev, tokenBudget: event.target.value }));
                  if (configError) setConfigError(null);
                }}
              />
              <span className="ngd-wb-config-hint">影响本书每回合注入的世界书内容上限。</span>
            </label>
            <label className="ngd-wb-config-field">
              <span className="ngd-wb-config-label">
                <span>递归扫描</span>
                <span className="ngd-wb-config-key">recursive_scanning</span>
              </span>
              <select
                className="ngd-select ngd-wb-config-select"
                aria-label="递归扫描"
                value={configDraft.recursiveScanning}
                disabled={configSaving}
                onChange={(event) => {
                  setConfigDraft((prev) => ({
                    ...prev,
                    recursiveScanning: event.target.value as RecursiveDraft,
                  }));
                  if (configError) setConfigError(null);
                }}
              >
                <option value="default">默认（开）</option>
                <option value="on">开启</option>
                <option value="off">关闭</option>
              </select>
              <span className="ngd-wb-config-hint">命中后继续沿关联条目递归触发。</span>
            </label>
          </div>
          <div className="ngd-wb-config-foot">
            <span className="ngd-wb-config-hint">
              留空即使用默认值：扫描深度 2 · Token 预算 1500 · 递归扫描开启。
            </span>
            <Btn
              tone="gold"
              size="xs"
              icon={<Check size={12} strokeWidth={2.2} />}
              loading={configSaving}
              disabled={configSaving}
              onClick={() => void saveBookConfig()}
            >
              保存配置
            </Btn>
          </div>
          {configError ? (
            <div className="ngd-wb-config-error">
              <ErrorNote message={configError} />
            </div>
          ) : null}
        </section>

        <section className="ngd-wb-assign" aria-label="挂载会长">
          <div className="ngd-wb-assign-head">
            <div className="ngd-wb-assign-title">
              <Users size={13} strokeWidth={1.8} aria-hidden />
              <span>挂载会长</span>
            </div>
            <span className="ngd-wb-assign-count">
              {usedCount > 0 ? `${usedCount} / ${masters.length} 位会长` : "尚未挂载"}
            </span>
          </div>
          <p className="ngd-wb-assign-desc">
            勾选后，这本书的设定会随对应会长进入对话；可以同时挂给多位会长。
          </p>
          <div className="ngd-wb-chips">
            {masters.map((master) => {
              const assigned = detailData.usedBy.some((item) => item.id === master.id);
              const loadingThis = assignBusyId === master.id;
              return (
                <button
                  key={master.id}
                  type="button"
                  className={cx("ngd-wb-chip", assigned && "is-on")}
                  aria-pressed={assigned}
                  aria-label={assigned ? `取消挂载：${master.name}` : `挂载给：${master.name}`}
                  title={assigned ? `取消挂载：${master.name}` : `挂载给：${master.name}`}
                  disabled={assignBusyId !== null}
                  onClick={() => void toggleAssign(master.id)}
                >
                  <Avatar name={master.name} url={master.avatar} size={20} />
                  <span className="ngd-wb-chip-name">{master.name}</span>
                  {activeMaster?.id === master.id ? <span className="ngd-wb-chip-cur">当前</span> : null}
                  {loadingThis ? (
                    <LoaderCircle className="ngd-spin" size={11} aria-hidden />
                  ) : assigned ? (
                    <Check size={11} strokeWidth={2.2} aria-hidden />
                  ) : (
                    <Plus size={10} strokeWidth={2} aria-hidden />
                  )}
                </button>
              );
            })}
            {masters.length === 0 ? (
              <span className="ngd-wb-chips-none">还没有会长可挂载，先去「导入角色卡」。</span>
            ) : null}
          </div>
        </section>

        <section className="ngd-wb-entries" aria-label="条目列表">
          <div className="ngd-wb-entries-head">
            <div className="ngd-wb-entries-lead">
              <Kicker text="ENTRIES" />
              <span className="ngd-wb-entries-count">{sortedEntries.length} 条</span>
            </div>
            <div className="ngd-wb-entries-actions">
              <Btn
                tone="quiet"
                size="xs"
                icon={<Upload size={12} strokeWidth={1.9} />}
                onClick={() => setImportOpen(true)}
              >
                追加导入
              </Btn>
              <Btn
                tone="gold"
                size="xs"
                icon={<Plus size={13} strokeWidth={2.1} />}
                onClick={openNewEntry}
              >
                新增条目
              </Btn>
            </div>
          </div>

          {sortedEntries.length > 0 ? (
            <div className="ngd-wb-filter">
              <Search size={13} strokeWidth={1.8} aria-hidden />
              <input
                className="ngd-wb-filter-input"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="筛选条目：关键词、内容或位置…"
                aria-label="筛选条目"
                spellCheck={false}
              />
              {query ? (
                <IconBtn
                  icon={<X size={12} strokeWidth={1.8} />}
                  label="清除筛选"
                  size={24}
                  onClick={() => setQuery("")}
                />
              ) : null}
              {debouncedQuery ? (
                <span className="ngd-wb-filter-count">
                  {visibleEntries.length} / {sortedEntries.length}
                </span>
              ) : null}
            </div>
          ) : null}

          {sortedEntries.length === 0 ? (
            <div className="ngd-wb-entries-empty">
              <EmptyState
                icon={<Feather size={22} strokeWidth={1.5} />}
                title="这本还是空的"
                text="加一条关键词或常驻条目，让设定开始有重量。"
                action={
                  <Btn
                    tone="gold"
                    size="sm"
                    icon={<Plus size={13} strokeWidth={2.1} />}
                    onClick={openNewEntry}
                  >
                    写下第一条
                  </Btn>
                }
              />
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="ngd-wb-entries-empty">
              <EmptyState
                icon={<Search size={22} strokeWidth={1.6} />}
                title="没有匹配的条目"
                text={`没有找到包含「${debouncedQuery}」的条目，换个关键词试试。`}
                action={
                  <Btn tone="quiet" size="sm" onClick={() => setQuery("")}>
                    清除筛选
                  </Btn>
                }
              />
            </div>
          ) : (
            <div className="ngd-wb-entrylist">
              {visibleEntries.map((entry) => (
                <EntryRow
                  key={entry.id}
                  entry={entry}
                  busy={entryBusyId === entry.id}
                  locked={entryBusyId !== null}
                  onEdit={openEditEntry}
                  onDelete={askDeleteEntry}
                  onToggle={toggleEntry}
                />
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  const editorBook = editor ? books?.find((book) => book.id === editor.bookId) : null;

  // ---- render ----

  return (
    <>
      <PageShell
        kicker="THE LORE · 世界书"
        title="为故事写下的设定册"
        subtitle="贴在角色卡上的设定册 · 一本可以挂给多位会长，也可以从别处整本复制。"
        actions={
          <>
            <Btn
              tone="gold"
              icon={<Plus size={13} strokeWidth={2.1} />}
              loading={actionBusy === "create"}
              onClick={() => void handleNewBook()}
            >
              新建书册
            </Btn>
            <Btn
              tone="quiet"
              icon={<Upload size={13} strokeWidth={1.8} />}
              onClick={() => navigate("masters")}
            >
              导入角色卡
            </Btn>
          </>
        }
        bodyClassName="ngd-wb-body"
      >
        <aside className="ngd-panel ngd-wb-rail" aria-label="书架">
          <div className="ngd-wb-rail-inner ngd-scroll">
            <div className="ngd-wb-rail-head">
              <Kicker text="BOOKSHELF" />
              <span className="ngd-wb-rail-count">{books ? `${books.length} 本` : "—"}</span>
            </div>

            {books === null && !booksError ? (
              <div className="ngd-wb-rail-state">
                <Spinner size={15} label="正在整理书架……" />
              </div>
            ) : null}

            {booksError ? (
              <div className="ngd-wb-rail-error">
                <ErrorNote message={booksError} onRetry={() => void retryBooks()} retrying={booksReloading} />
              </div>
            ) : null}

            {books !== null && books.length > 0 ? (
              <div className="ngd-wb-shelf">
                {books.map((book) => (
                  <BookRow
                    key={book.id}
                    book={book}
                    active={book.id === activeBookId}
                    disabled={
                      actionBusy !== null ||
                      assignBusyId !== null ||
                      entryBusyId !== null ||
                      cloneBusy ||
                      configSaving
                    }
                    onSelect={selectBook}
                  />
                ))}
              </div>
            ) : null}

            {books !== null && books.length === 0 ? (
              <div className="ngd-wb-shelfmpty">
                <EmptyState
                  icon={<BookDashed size={22} strokeWidth={1.5} />}
                  title="书架还空着"
                  text="用右上角的「新建书册」，写下第一本设定册。"
                />
              </div>
            ) : null}

            <div className="ngd-wb-rail-rule" aria-hidden />

            <section className="ngd-wb-clone" aria-label="整本复制">
              <div className="ngd-wb-clone-head">
                <Copy size={13} strokeWidth={1.8} aria-hidden />
                <span>整本复制</span>
              </div>
              <p className="ngd-wb-clone-desc">
                把「来源会长」挂载的所有世界书，整本复制给「目标会长」。原书不动。
              </p>
              <div className="ngd-wb-clone-fields">
                <label className="ngd-wb-selectfield">
                  <span className="ngd-wb-minilabel">来源会长</span>
                  <select
                    className="ngd-select"
                    value={cloneFrom}
                    disabled={cloneBusy || masters.length === 0}
                    onChange={(event) => {
                      setCloneFrom(event.target.value);
                      if (cloneError) setCloneError(null);
                    }}
                  >
                    <option value="">选择来源会长…</option>
                    {masters.map((master) => (
                      <option key={master.id} value={master.id}>
                        {master.name}{master.id === activeMaster?.id ? "（当前）" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ngd-wb-selectfield">
                  <span className="ngd-wb-minilabel">目标会长</span>
                  <select
                    className="ngd-select"
                    value={cloneTo}
                    disabled={cloneBusy || masters.length === 0}
                    onChange={(event) => {
                      setCloneTo(event.target.value);
                      if (cloneError) setCloneError(null);
                    }}
                  >
                    <option value="">选择目标会长…</option>
                    {masters.map((master) => (
                      <option key={master.id} value={master.id}>
                        {master.name}{master.id === activeMaster?.id ? "（当前）" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {sameClone ? (
                <p className="ngd-wb-clone-warn" role="alert">来源与目标不能是同一位会长。</p>
              ) : null}
              {masters.length === 0 ? (
                <p className="ngd-wb-clone-warn">还没有会长可挂载。先去「导入角色卡」认识一位会长。</p>
              ) : null}
              <Btn
                tone="aqua"
                size="sm"
                full
                icon={<Copy size={12} strokeWidth={1.9} />}
                loading={cloneBusy}
                disabled={!canClone}
                onClick={() => void handleClone()}
                className="ngd-wb-clone-btn"
              >
                复制整本书
              </Btn>
              {cloneError ? (
                <div className="ngd-wb-clone-error">
                  <ErrorNote message={cloneError} />
                </div>
              ) : null}
            </section>
          </div>
        </aside>

        <section className="ngd-panel ngd-wb-detail" aria-label="世界书详情">
          {renderDetailPane()}
        </section>
      </PageShell>

      {editor ? (
        <EntryEditor
          key={editor.key}
          initial={editor.draft}
          bookName={editorBook?.name ?? ""}
          onClose={() => setEditor(null)}
          onSave={(draft) => saveEntry(editor.bookId, draft)}
        />
      ) : null}

      {importOpen && activeBook ? (
        <ImportModal
          bookId={activeBook.id}
          bookName={activeBook.name}
          onClose={() => setImportOpen(false)}
          onImported={(count) => handleImported(activeBook.id, count)}
        />
      ) : null}
    </>
  );
}
