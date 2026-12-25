/**
 * 世界书：解析与激活（与数据库无关的纯逻辑）。
 *
 * 从 worldbook.ts 拆出：关键词匹配/装饰器/预算递归是纯函数，便于单测；
 * 增删改查放在 store.ts。
 */


/**
 * P2 世界书（Lorebook）引擎。
 *
 * 对齐 Character Card V2/V3 的 Lorebook 子集，已实现：
 * 常驻(constant) / 关键词 / selective+secondary_keys / scan_depth /
 * insertion_order / 位置(before·after·at_depth) / token 预算 /
 * 递归扫描 / 装饰器（@@depth @@position @@role @@scan_depth @@activate 等）。
 * 书级 scan_depth / token_budget / recursive_scanning（character_book 顶层或
 * extensions 提取）随条目传入并参与激活。
 *
 * P1-2 动态语义（从 extensions 读取并归一，非法值忽略不抛）：
 * probability / group / sticky / cooldown / delay / selectiveLogic / priority。
 * 会话级状态（lastTriggerTurn / stickyUntilTurn / cooldownUntilTurn）由调用方
 * 以 turn（本轮生成前该会话 role='user' 消息数，0-based）传入并持久化。
 *
 * 仍未实现：outlet / 向量化 / automationId 等。
 */

export type WorldBookPosition = "before" | "after" | "at_depth";
export type WorldBookRole = "system" | "user" | "assistant";

/** 书级世界书配置；null = 使用默认值 */
export interface WorldBookConfig {
  scanDepth: number | null;
  tokenBudget: number | null;
  recursiveScanning: boolean | null;
}

export interface WorldBookEntry {
  id: string;
  /** 0 = 角色书（优先），1 = 全局书 */
  scope: 0 | 1;
  keys: string[];
  secondaryKeys: string[];
  content: string;
  enabled: boolean;
  constant: boolean;
  selective: boolean;
  insertionOrder: number;
  position: WorldBookPosition;
  depth: number;
  role: WorldBookRole;
  priority: number | null;
  caseSensitive: boolean;
  useRegex: boolean;
  scanDepth: number | null;
  extensions: Record<string, unknown>;
  /** 所属书册 id（缺省视为 "__default__" 桶） */
  bookId?: string;
  /** 书级 scan_depth（entry.scanDepth > 本字段 > DEFAULT_SCAN_DEPTH） */
  bookScanDepth?: number | null;
  /** 书级 token 预算 */
  bookTokenBudget?: number | null;
  /** 书级递归扫描开关（false 时该书条目不参与递归触发） */
  bookRecursiveScanning?: boolean | null;
}

export const DEFAULT_SCAN_DEPTH = 2;
export const DEFAULT_DEPTH = 4;
export const DEFAULT_BUDGET_TOKENS = 1500;
export const MAX_SCAN_DEPTH = 100;
export const MAX_TOKEN_BUDGET = 8192;
export const MAX_TOTAL_BUDGET = 8192;
export const MAX_RECURSION_STEPS = 3;
export const DEFAULT_WORLD_BOOK_PROBABILITY = 100;
export const MAX_WORLD_BOOK_DURATION = 1000;

/** 会话级条目状态（绝对回合号；turn = 本轮生成前该会话 role='user' 消息数） */
export interface WorldBookEntryState {
  /** 最近一次普通触发的回合（sticky 自动激活不刷新它） */
  lastTriggerTurn: number;
  /** sticky 持续到的回合（含）：stickyUntilTurn >= turn 时直接激活 */
  stickyUntilTurn: number;
  /** cooldown 结束到的回合（含）：sticky 结束后到该回合前不能再次触发 */
  cooldownUntilTurn: number;
}

/** 从 extensions 归一化后的条目级动态配置 */
export interface WorldBookEntryDynamics {
  probability: number;
  group: string | null;
  sticky: number;
  cooldown: number;
  delay: number;
  selectiveLogic: 0 | 1 | 2 | 3;
  /** 仅用于「分组选择」排序；不影响全局 insertion_order 顺序 */
  priority: number;
}

/** probability：有限 number clamp 0..100；缺失/非 number/NaN/±Infinity → 默认 100 */
export function normalizeWorldBookProbability(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_WORLD_BOOK_PROBABILITY;
  }
  return Math.min(100, Math.max(0, value));
}

/** sticky / cooldown / delay：非负整数 floor 后 clamp 0..1000；非法/缺失 → 0 */
export function normalizeWorldBookDuration(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(MAX_WORLD_BOOK_DURATION, Math.floor(value));
}

/** selectiveLogic：整数 0..3；其他 → 0（= ANY，与旧行为一致） */
export function normalizeWorldBookSelectiveLogic(value: unknown): 0 | 1 | 2 | 3 {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 3) return 0;
  return value as 0 | 1 | 2 | 3;
}

/** group：非空 string（trim）；否则不使用分组 */
export function normalizeWorldBookGroup(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const group = value.trim();
  return group ? group : null;
}

/** priority：entry.priority 优先，其次 extensions.priority；有限 number 才用，否则 0 */
export function normalizeWorldBookPriority(
  entry: Pick<WorldBookEntry, "priority" | "extensions">,
): number {
  if (typeof entry.priority === "number" && Number.isFinite(entry.priority)) return entry.priority;
  const ext = entry.extensions?.priority;
  if (typeof ext === "number" && Number.isFinite(ext)) return ext;
  return 0;
}

/** 读取并归一化条目的动态配置（非法值用默认，不抛） */
export function readWorldBookDynamics(
  entry: Pick<WorldBookEntry, "priority" | "extensions">,
): WorldBookEntryDynamics {
  const ext = entry.extensions ?? {};
  return {
    probability: normalizeWorldBookProbability(ext.probability),
    group: normalizeWorldBookGroup(ext.group),
    sticky: normalizeWorldBookDuration(ext.sticky),
    cooldown: normalizeWorldBookDuration(ext.cooldown),
    delay: normalizeWorldBookDuration(ext.delay),
    selectiveLogic: normalizeWorldBookSelectiveLogic(ext.selectiveLogic),
    priority: normalizeWorldBookPriority(entry),
  };
}

/** scan_depth 夹取到 0..MAX_SCAN_DEPTH；非有限数回退默认值 */
export function clampScanDepth(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_SCAN_DEPTH;
  return Math.min(MAX_SCAN_DEPTH, Math.max(0, Math.floor(n)));
}

/** token 预算夹取到 0..MAX_TOKEN_BUDGET；非有限数回退默认值 */
export function clampTokenBudget(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_BUDGET_TOKENS;
  return Math.min(MAX_TOKEN_BUDGET, Math.max(0, Math.floor(n)));
}

/** 粗略 token 估算（中英混排）：仅用于预算截断，单调即可 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 2);
}

const KNOWN_DECORATORS = new Set([
  "depth",
  "position",
  "role",
  "scan_depth",
  "activate",
  "dont_activate",
  "additional_keys",
  "exclude_keys",
]);

/**
 * 解析条目正文顶部的装饰器（@@name value；@@@ 为 fallback）。
 * 已知装饰器优先；未知装饰器看下一条 @@@ fallback。返回正文（已剥离装饰器）。
 */
export function parseDecorators(raw: string): {
  decorators: Record<string, string>;
  content: string;
} {
  const decorators: Record<string, string> = {};
  if (!raw.startsWith("@@")) return { decorators, content: raw };

  const lines = raw.split("\n");
  let i = 0;
  let accepted = true;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith("@@")) break;
    const isFallback = line.startsWith("@@@");
    const body = isFallback ? line.slice(1) : line;
    const rest = body.slice(2);
    const name = rest.split(/\s/, 1)[0] ?? "";
    const value = rest.slice(name.length).trim();
    if (isFallback) {
      if (!accepted && name) {
        decorators[name] = value;
        accepted = true;
      }
    } else if (KNOWN_DECORATORS.has(name)) {
      decorators[name] = value;
      accepted = true;
    } else {
      accepted = false;
    }
  }
  return { decorators, content: lines.slice(i).join("\n") };
}

interface MatchOpts {
  caseSensitive?: boolean;
  useRegex?: boolean;
}

/** 关键词匹配（支持正则与大小写） */
export function matchKeys(haystack: string, keys: string[], opts: MatchOpts = {}): boolean {
  if (keys.length === 0) return false;
  const hay = opts.caseSensitive ? haystack : haystack.toLowerCase();
  return keys.some((raw) => {
    const k = raw?.trim();
    if (!k) return false;
    if (opts.useRegex) {
      try {
        return new RegExp(k, opts.caseSensitive ? "" : "i").test(haystack);
      } catch {
        return false;
      }
    }
    const needle = opts.caseSensitive ? k : k.toLowerCase();
    return hay.includes(needle);
  });
}

/** 取最近 depth 条消息拼成扫描缓冲 */
function buildHaystack(messages: { role: string; content: string }[], depth: number): string {
  const n = Math.max(0, depth);
  const recent = n === 0 ? [] : messages.slice(Math.max(0, messages.length - n));
  return recent.map((m) => m.content).join("\n");
}

export interface ActivateOptions {
  /** 最近消息（时间正序，最后一条最新） */
  messages: { role: string; content: string }[];
  budgetTokens?: number;
  /** 递归扫描开关（默认开，B 标准档） */
  recursive?: boolean;
  /** 当前回合（0-based：本轮生成前该会话 role='user' 消息数）；缺省 0 */
  turn?: number;
  /** 会话级条目状态（只读，不修改传入对象）；缺省 {} */
  state?: Record<string, WorldBookEntryState>;
  /** 概率判定随机源（测试注入）；缺省 Math.random。probability=100 不调用 */
  random?: () => number;
}

export interface ActivatedWorldBook {
  before: string;
  after: string;
  depth: { depth: number; role: WorldBookRole; content: string }[];
  /** 本回合激活的条目 id（调试/测试/事件用） */
  activated: string[];
  /** 本轮结束后的条目状态（新触发 + 保留的输入状态）；调用方负责持久化/裁剪 */
  state: Record<string, WorldBookEntryState>;
}

/**
 * 激活世界书：扫描 → 命中 → 动态判定 → 预算截断 → 递归 → 按位置组装。
 * 纯函数（不碰 DB），可单测。
 *
 * P1-2 动态语义（state 由调用方按 turn 传入）：
 * - delay：从未触发过（无 state）且 turn < delay → 不参与激活；
 * - sticky：state.stickyUntilTurn >= turn → 直接激活（不需要 key、不掷概率、不改写 state）；
 * - cooldown：sticky 结束后 turn <= cooldownUntilTurn → 不能再次触发；
 * - 普通触发：lastTriggerTurn=turn，stickyUntilTurn=turn+sticky，
 *   cooldownUntilTurn=turn+sticky+cooldown；probability 仅在此时掷一次；
 * - group：同组候选每回合至多激活一个，priority 降序 → insertionOrder 升序 → id 升序，
 *   组内首选超预算则尝试下一候选；priority 只用于组内选择，不改变全局排序；
 * - 所有激活（含 sticky）都受原有桶预算/全局预算/ignore_budget 约束。
 */
export function activateWorldBook(
  entries: WorldBookEntry[],
  opts: ActivateOptions,
): ActivatedWorldBook {
  const recursive = opts.recursive !== false;
  const turn =
    typeof opts.turn === "number" && Number.isFinite(opts.turn) ? Math.floor(opts.turn) : 0;
  const random = opts.random ?? Math.random;

  // 复制输入状态（不修改调用方对象）；返回的 state 是完整的新映射。
  const nextState: Record<string, WorldBookEntryState> = {};
  for (const [id, s] of Object.entries(opts.state ?? {})) {
    if (!s) continue;
    nextState[id] = {
      lastTriggerTurn: s.lastTriggerTurn,
      stickyUntilTurn: s.stickyUntilTurn,
      cooldownUntilTurn: s.cooldownUntilTurn,
    };
  }

  const dynamics = new Map<string, WorldBookEntryDynamics>();
  for (const entry of entries) dynamics.set(entry.id, readWorldBookDynamics(entry));

  // 每本书一个预算桶（不按 bookId 时退回单一默认桶），预算默认 1500。
  const bucketBudgets = new Map<string, number>();
  for (const entry of entries) {
    const key = entry.bookId ?? "__default__";
    if (!bucketBudgets.has(key)) {
      bucketBudgets.set(
        key,
        entry.bookTokenBudget == null
          ? DEFAULT_BUDGET_TOKENS
          : clampTokenBudget(entry.bookTokenBudget),
      );
    }
  }
  // 未显式传 budgetTokens 时，全局上限 = 所有出现桶预算之和（再封顶 8192）。
  let bucketBudgetSum = 0;
  for (const b of bucketBudgets.values()) bucketBudgetSum += b;
  const bucketUsed = new Map<string, number>();
  const globalBudget =
    opts.budgetTokens != null
      ? clampTokenBudget(opts.budgetTokens)
      : Math.min(bucketBudgetSum, MAX_TOTAL_BUDGET);

  // 角色书优先（scope 0），其次按 insertion_order 升序（低者先入提示词）
  const sorted = [...entries].sort(
    (a, b) => a.scope - b.scope || a.insertionOrder - b.insertionOrder || a.id.localeCompare(b.id),
  );

  const activated = new Map<string, WorldBookEntry>();
  const effectiveContent = new Map<string, string>();
  const effectiveDecorators = new Map<string, Record<string, string>>();
  // 本回合已占用分组名额的 group（跨递归轮次保持：每回合每组至多一个）
  const groupActivated = new Set<string>();
  // probability 每回合每条目最多掷一次：递归多轮复用同一结果
  const probabilityRolls = new Map<string, boolean>();
  let tokens = 0;
  let recurse = "";
  let steps = 0;
  let progressed = true;

  const fitsBudget = (entry: WorldBookEntry, cost: number): boolean => {
    if (entry.extensions.ignore_budget === true) return true;
    const bucketKey = entry.bookId ?? "__default__";
    const used = bucketUsed.get(bucketKey) ?? 0;
    const bucketBudget = bucketBudgets.get(bucketKey) ?? DEFAULT_BUDGET_TOKENS;
    if (used + cost > bucketBudget) return false; // 该书预算溢出：跳过
    if (tokens + cost > globalBudget) return false; // 全局预算溢出：跳过
    return true;
  };

  const passesProbability = (entryId: string, probability: number): boolean => {
    const cached = probabilityRolls.get(entryId);
    if (cached !== undefined) return cached;
    let ok: boolean;
    if (probability <= 0) ok = false;
    else if (probability >= 100) ok = true;
    else ok = random() * 100 < probability;
    probabilityRolls.set(entryId, ok);
    return ok;
  };

  const activateEntry = (
    entry: WorldBookEntry,
    content: string,
    decorators: Record<string, string>,
    dyn: WorldBookEntryDynamics,
    stickyAuto: boolean,
  ): void => {
    activated.set(entry.id, entry);
    effectiveContent.set(entry.id, content);
    effectiveDecorators.set(entry.id, decorators);
    const cost = estimateTokens(content);
    tokens += cost;
    const bucketKey = entry.bookId ?? "__default__";
    bucketUsed.set(bucketKey, (bucketUsed.get(bucketKey) ?? 0) + cost);
    if (dyn.group) groupActivated.add(dyn.group);
    if (!stickyAuto) {
      // 普通触发：写新的 sticky/cooldown 窗口（触发回合算 active）
      nextState[entry.id] = {
        lastTriggerTurn: turn,
        stickyUntilTurn: turn + dyn.sticky,
        cooldownUntilTurn: turn + dyn.sticky + dyn.cooldown,
      };
    }
    // sticky 自动激活不写 state（不延长 sticky、不重新进入 cooldown、不重复掷概率）
    progressed = true;
    const preventRecursion = entry.extensions.prevent_recursion === true;
    if (recursive && !preventRecursion && entry.bookRecursiveScanning !== false) {
      recurse += "\n" + content;
    }
  };

  while (progressed && steps <= MAX_RECURSION_STEPS) {
    progressed = false;

    // 1) sticky 自动激活：不看 key、不掷概率，但仍过 enabled 与预算检查。
    //    sticky 占用其 group 的本回合名额（同组仍至多激活一个）。
    for (const entry of sorted) {
      if (activated.has(entry.id) || !entry.enabled) continue;
      const st = nextState[entry.id];
      if (!st || st.stickyUntilTurn < turn) continue;
      const dyn = dynamics.get(entry.id)!;
      if (dyn.group && groupActivated.has(dyn.group)) continue;
      const { decorators, content } = parseDecorators(entry.content);
      if (!fitsBudget(entry, estimateTokens(content))) continue;
      activateEntry(entry, content, decorators, dyn, true);
    }

    // 2) 普通候选：delay → cooldown → key/constant → probability → 分组/预算
    const groupEvaluatedThisPass = new Set<string>();
    for (const entry of sorted) {
      if (activated.has(entry.id) || !entry.enabled) continue;
      const dyn = dynamics.get(entry.id)!;
      const st = nextState[entry.id];

      // sticky 自动激活已在上面处理（预算不足的留待下一轮再试，不进入普通候选）
      if (st && st.stickyUntilTurn >= turn) continue;
      // cooldown：sticky 结束后 turn <= cooldownUntilTurn 期间不能再次触发
      if (st && turn <= st.cooldownUntilTurn && turn > st.stickyUntilTurn) continue;
      // delay 只在从未触发过（无 state）时生效
      if (!st && turn < dyn.delay) continue;

      if (dyn.group) {
        if (groupActivated.has(dyn.group) || groupEvaluatedThisPass.has(dyn.group)) continue;
        groupEvaluatedThisPass.add(dyn.group);

        const candidates: {
          entry: WorldBookEntry;
          content: string;
          decorators: Record<string, string>;
          cost: number;
          priority: number;
        }[] = [];
        for (const member of sorted) {
          if (dynamics.get(member.id)!.group !== dyn.group) continue;
          if (activated.has(member.id) || !member.enabled) continue;
          const mst = nextState[member.id];
          if (mst && mst.stickyUntilTurn >= turn) continue; // sticky 已在上面处理
          if (mst && turn <= mst.cooldownUntilTurn && turn > mst.stickyUntilTurn) continue;
          const mdyn = dynamics.get(member.id)!;
          if (!mst && turn < mdyn.delay) continue;
          const { decorators, content } = parseDecorators(member.content);
          const scanDepth = effectiveScanDepth(member, decorators);
          const haystack = buildHaystack(opts.messages, scanDepth) + recurse;
          if (!entryMatches(member, haystack, decorators, mdyn.selectiveLogic)) continue;
          if (!passesProbability(member.id, mdyn.probability)) continue;
          candidates.push({
            entry: member,
            content,
            decorators,
            cost: estimateTokens(content),
            priority: mdyn.priority,
          });
        }
        // 分组选择排序：priority 降序 → insertionOrder 升序 → id 升序。
        // priority 只用于此处，不改变全局 insertion_order 顺序。
        candidates.sort(
          (a, b) =>
            b.priority - a.priority ||
            a.entry.insertionOrder - b.entry.insertionOrder ||
            a.entry.id.localeCompare(b.entry.id),
        );
        for (const c of candidates) {
          if (!fitsBudget(c.entry, c.cost)) continue; // 首选超预算 → 试下一个候选
          activateEntry(c.entry, c.content, c.decorators, dynamics.get(c.entry.id)!, false);
          break; // 同组本回合至多激活一个
        }
        continue;
      }

      const { decorators, content } = parseDecorators(entry.content);
      const scanDepth = effectiveScanDepth(entry, decorators);
      const haystack = buildHaystack(opts.messages, scanDepth) + recurse;
      if (!entryMatches(entry, haystack, decorators, dyn.selectiveLogic)) continue;
      if (!passesProbability(entry.id, dyn.probability)) continue;
      const cost = estimateTokens(content);
      if (!fitsBudget(entry, cost)) continue;
      activateEntry(entry, content, decorators, dyn, false);
    }

    steps++;
    if (!recursive) break;
  }

  // 组装：按 scope + insertion_order（低者在前）
  const beforeParts: string[] = [];
  const afterParts: string[] = [];
  const depthGroups = new Map<string, { depth: number; role: WorldBookRole; parts: string[] }>();

  for (const entry of sorted) {
    if (!activated.has(entry.id)) continue;
    const content = effectiveContent.get(entry.id) ?? entry.content;
    if (!content.trim()) continue;
    const decorators = effectiveDecorators.get(entry.id) ?? {};
    const position = (decorators.position as WorldBookPosition) ?? entry.position;
    const depth = decorators.depth ? Number(decorators.depth) : entry.depth;
    const role = (decorators.role as WorldBookRole) ?? entry.role;

    if (position === "after") {
      afterParts.push(content);
    } else if (position === "at_depth") {
      const key = `${depth}::${role}`;
      const g = depthGroups.get(key) ?? { depth, role, parts: [] };
      g.parts.push(content);
      depthGroups.set(key, g);
    } else {
      beforeParts.push(content);
    }
  }

  return {
    before: beforeParts.join("\n"),
    after: afterParts.join("\n"),
    depth: [...depthGroups.values()].map((g) => ({
      depth: g.depth,
      role: g.role,
      content: g.parts.join("\n"),
    })),
    activated: [...activated.keys()],
    state: nextState,
  };
}

/**
 * 生效扫描深度：@@scan_depth 装饰器 > entry.scanDepth > entry.bookScanDepth
 * > DEFAULT_SCAN_DEPTH，最终夹取到 0..100。非有限数视为未设置并继续回退。
 */
function effectiveScanDepth(
  entry: WorldBookEntry,
  decorators: Record<string, string>,
): number {
  const raw = decorators.scan_depth;
  if (raw !== undefined && raw.trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n)) return clampScanDepth(n);
  }
  if (entry.scanDepth != null && Number.isFinite(entry.scanDepth)) {
    return clampScanDepth(entry.scanDepth);
  }
  if (entry.bookScanDepth != null && Number.isFinite(entry.bookScanDepth)) {
    return clampScanDepth(entry.bookScanDepth);
  }
  return DEFAULT_SCAN_DEPTH;
}

/** 激活结果拼成一段注入文本（任务模式用；聊天模式按位置分别处理） */
export function activatedWorldBookText(a: ActivatedWorldBook): string {
  return [a.before, a.after, ...a.depth.map((d) => d.content)]
    .filter((s) => s.trim().length > 0)
    .join("\n");
}

/**
 * 单条命中判定（含装饰器强制开关与 selective/secondary/additional/exclude）。
 *
 * selectiveLogic（仅 selective 且 secondaryKeys 非空时生效；无 secondary 时忽略）：
 * 0 = ANY（任一 secondary 命中，旧行为）；1 = NOT ANY（全部未命中）；
 * 2 = NOT ALL（不是全部命中）；3 = ALL（全部命中）。
 */
function entryMatches(
  entry: WorldBookEntry,
  haystack: string,
  decorators: Record<string, string>,
  selectiveLogic: 0 | 1 | 2 | 3 = 0,
): boolean {
  if (decorators.activate !== undefined) return true;
  if (decorators.dont_activate !== undefined) return false;
  if (entry.constant) return true;

  const cs = entry.caseSensitive;
  const rx = entry.useRegex;
  const primary = matchKeys(haystack, entry.keys, { caseSensitive: cs, useRegex: rx });
  if (!primary) return false;

  if (entry.selective && entry.secondaryKeys.length > 0) {
    const hits = entry.secondaryKeys.map((key) =>
      matchKeys(haystack, [key], { caseSensitive: cs, useRegex: rx }),
    );
    let secondaryOk: boolean;
    if (selectiveLogic === 1) secondaryOk = hits.every((hit) => !hit); // NOT ANY
    else if (selectiveLogic === 2) secondaryOk = !hits.every(Boolean); // NOT ALL
    else if (selectiveLogic === 3) secondaryOk = hits.every(Boolean); // ALL
    else secondaryOk = hits.some(Boolean); // ANY（0，默认）
    if (!secondaryOk) return false;
  }
  // 装饰器附加/排除关键词
  if (decorators.additional_keys) {
    const keys = decorators.additional_keys.split(",").map((s) => s.trim()).filter(Boolean);
    if (keys.length && !matchKeys(haystack, keys, { caseSensitive: cs, useRegex: rx })) {
      return false;
    }
  }
  if (decorators.exclude_keys) {
    const keys = decorators.exclude_keys.split(",").map((s) => s.trim()).filter(Boolean);
    if (keys.length && matchKeys(haystack, keys, { caseSensitive: cs, useRegex: false })) {
      return false;
    }
  }
  return true;
}
