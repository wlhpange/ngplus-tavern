/**
 * SillyTavern 角色卡 extensions.regex_scripts 声明式子集（P1-3）。
 *
 * 纯函数模块：不依赖 Node / React；不执行 eval / 函数式 replacement / 任意 JS。
 * 安全边界：
 * - 最多读取 50 条脚本；pattern ≤ 200 字符；replaceString ≤ 20000 字符；
 *   trimStrings ≤ 20 项且单项 ≤ 50 字符；单次输入 > 200k 字符直接跳过正则；
 *   输出总长上限 500k 字符（超限截断并停止后续脚本）；单脚本最多替换 1000 处
 *   （超过后保留余下原文，停止该脚本的替换，继续执行后续脚本）。
 * - findRegex 支持 ST 常见 /pattern/flags 形式（最后一个未转义 / 分隔 flags），
 *   也支持裸 pattern。裸 pattern 没有 flags（不是全局，只替换首次匹配）；
 *   flags 只允许 g i m s u，其余（y/d/v 等）拒绝。
 * - 拒绝：空 pattern、反向引用（\1..\9 / \k<name>）、lookaround
 *   （?= / ?! / ?<= / ?<!）、明显的嵌套量词（量化组内再量化，如 (a+)+ /
 *   (.*)* / (a{2,})+）；substituteRegex 非 0 模式（不支持替换指向 JS/其他正则）。
 * - 模板只支持 $1..$99、$&、$$；未知捕获引用替换为空串；trimStrings 对每个
 *   捕获组与整个匹配做字面量子串删除（不用正则），再生成替换文本。
 * - placement：1=user，2=assistant，6=assistant（reasoning 合并），5=world；
 *   缺失/空 → 默认 [1,2]。system 角色映射到 world，user 消息映射到 user，
 *   assistant/master 消息映射到 assistant。
 * - 范围：promptOnly 仅 prompt；markdownOnly 仅 display；两者都为 true 时
 *   markdownOnly 优先（仅 display）；否则两者都应用。
 * - 深度：minDepth/maxDepth 任一有值时，调用方必须提供数字 depth 且落在
 *   闭区间内（depth 0 = 最新消息）；否则跳过该脚本。未提供 depth 时受限脚本跳过。
 * - 细粒度 ReDoS 防护是保守静态扫描而非形式化证明；残余风险见汇报。
 */

export type RegexScope = "prompt" | "display";
export type RegexTarget = "user" | "assistant" | "world";

export interface CardRegexScript {
  id: string;
  name: string;
  findRegex: string;
  replaceString: string;
  placement: number[];
  disabled: boolean;
  markdownOnly: boolean;
  promptOnly: boolean;
  minDepth: number | null;
  maxDepth: number | null;
  trimStrings: string[];
  /** 原卡字段：仅用于 compile 拒绝非 0 模式（0/undefined/false 视为未启用） */
  substituteRegex?: unknown;
}

export interface CompiledRegexScript extends CardRegexScript {
  regex: RegExp;
}

export interface RegexScriptError {
  id: string;
  name: string;
  reason: string;
}

export const MAX_REGEX_SCRIPTS = 50;
export const MAX_REGEX_PATTERN_LENGTH = 200;
export const MAX_REGEX_REPLACE_LENGTH = 20_000;
export const MAX_REGEX_TRIM_STRINGS = 20;
export const MAX_REGEX_TRIM_STRING_LENGTH = 50;
export const MAX_REGEX_INPUT_LENGTH = 200_000;
export const MAX_REGEX_OUTPUT_LENGTH = 500_000;
export const MAX_REGEX_REPLACEMENTS = 1000;

const ALLOWED_FLAGS_RE = /^[gimsu]*$/;

function normalizeDepth(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.floor(value));
}

function normalizePlacement(value: unknown): number[] {
  if (!Array.isArray(value)) return [1, 2];
  const out: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isFinite(item)) continue;
    const n = Math.trunc(item);
    if (n > 0 && !out.includes(n)) out.push(n);
  }
  return out.length > 0 ? out : [1, 2];
}

function normalizeTrimStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0) continue;
    out.push(item);
    // 防止异常卡用超大数组占内存；>20 的合法条目仍会被保留到 compile 报错。
    if (out.length >= 1000) break;
  }
  return out;
}

/** 从 PersonaJson.extensions 提取并容错归一 regex_scripts（不抛异常）。 */
export function extractRegexScripts(
  extensions: Record<string, unknown> | null | undefined,
): CardRegexScript[] {
  if (!extensions || typeof extensions !== "object" || Array.isArray(extensions)) {
    return [];
  }
  const rawList = extensions.regex_scripts;
  if (!Array.isArray(rawList)) return [];
  const out: CardRegexScript[] = [];
  for (let index = 0; index < rawList.length; index++) {
    if (out.length >= MAX_REGEX_SCRIPTS) break;
    const raw = rawList[index];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.findRegex !== "string" || r.findRegex.trim().length === 0) continue;
    if (typeof r.replaceString !== "string") continue;
    const rawId = r.id;
    const id =
      typeof rawId === "string" && rawId.length > 0
        ? rawId
        : typeof rawId === "number" && Number.isFinite(rawId)
          ? String(rawId)
          : `script-${index}`;
    const name =
      typeof r.scriptName === "string" && r.scriptName.length > 0
        ? r.scriptName
        : typeof r.name === "string" && r.name.length > 0
          ? r.name
          : id;
    out.push({
      id,
      name,
      findRegex: r.findRegex,
      replaceString: r.replaceString,
      placement: normalizePlacement(r.placement),
      disabled: r.disabled === true,
      markdownOnly: r.markdownOnly === true,
      promptOnly: r.promptOnly === true,
      minDepth: normalizeDepth(r.minDepth),
      maxDepth: normalizeDepth(r.maxDepth),
      trimStrings: normalizeTrimStrings(r.trimStrings),
      ...(r.substituteRegex !== undefined ? { substituteRegex: r.substituteRegex } : {}),
    });
  }
  return out;
}

function parseFindRegex(
  findRegex: string,
): { pattern: string; flags: string } | { error: string } {
  if (findRegex.length === 0 || findRegex.trim().length === 0) {
    return { error: "findRegex 为空" };
  }
  if (findRegex.startsWith("/")) {
    const lastSlash = findRegex.lastIndexOf("/");
    if (lastSlash <= 0) return { error: "findRegex 不是合法的 /pattern/flags 形式" };
    const pattern = findRegex.slice(1, lastSlash);
    const flags = findRegex.slice(lastSlash + 1);
    return { pattern, flags };
  }
  return { pattern: findRegex, flags: "" };
}

function containsLookaround(pattern: string): boolean {
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      continue;
    }
    if (c === "[") {
      inClass = true;
      continue;
    }
    if (c === "(" && pattern[i + 1] === "?") {
      const n = pattern[i + 2];
      if (n === "=" || n === "!") return true;
      if (n === "<" && (pattern[i + 3] === "=" || pattern[i + 3] === "!")) return true;
    }
  }
  return false;
}

function containsBackreference(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== "\\") continue;
    const next = pattern[i + 1];
    if (next === undefined) break;
    if (next >= "1" && next <= "9") return true;
    if (next === "k" && pattern[i + 2] === "<") return true;
    i++;
  }
  return false;
}

interface QuantifierInfo {
  end: number;
  repeating: boolean;
}

function readQuantifier(pattern: string, start: number): QuantifierInfo | null {
  const c = pattern[start];
  if (c === "+" || c === "*") {
    let end = start + 1;
    if (pattern[end] === "?") end++;
    return { end, repeating: true };
  }
  if (c === "?") {
    let end = start + 1;
    if (pattern[end] === "?") end++;
    return { end, repeating: false };
  }
  if (c === "{") {
    const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(start));
    if (!m) return null;
    let end = start + m[0].length;
    if (pattern[end] === "?") end++;
    const min = Number(m[1]);
    const hasComma = m[2] !== undefined;
    const maxStr = m[3];
    let repeating: boolean;
    if (!hasComma) repeating = min > 1;
    else if (maxStr === "") repeating = true;
    else repeating = Number(maxStr) > 1;
    return { end, repeating };
  }
  return null;
}

/** 保守静态扫描：量化组内再次量化（嵌套量词），如 (a+)+ / (.*)* / (a{2,})+。 */
function hasNestedQuantifiers(pattern: string): boolean {
  const stack: boolean[] = [false];
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "[") {
      let j = i + 1;
      if (pattern[j] === "^") j++;
      if (pattern[j] === "]") j++;
      while (j < pattern.length && pattern[j] !== "]") {
        if (pattern[j] === "\\") j++;
        j++;
      }
      i = j + 1;
      continue;
    }
    if (c === "(") {
      stack.push(false);
      i++;
      if (pattern[i] === "?") {
        i++;
        if (pattern[i] === ":") {
          i++;
        } else if (pattern[i] === "<") {
          // 命名捕获组前缀 (?<name>)，跳过组名（lookaround 已在前面拒绝）
          i++;
          while (i < pattern.length && pattern[i] !== ">") {
            if (pattern[i] === "\\") i++;
            i++;
          }
          if (i < pattern.length) i++;
        } else if (pattern[i] === "=" || pattern[i] === "!") {
          i++;
        } else {
          // 内联 flags 前缀 (?imsx-imsx:...) / (?imsx-imsx)
          while (i < pattern.length && /[a-zA-Z-]/.test(pattern[i]!)) i++;
          if (pattern[i] === ":") i++;
        }
      }
      continue;
    }
    if (c === ")") {
      i++;
      if (stack.length > 1) {
        const inner = stack.pop()!;
        const q = readQuantifier(pattern, i);
        if (q) {
          if (inner && q.repeating) return true;
          stack[stack.length - 1] = true;
          i = q.end;
        } else if (inner) {
          stack[stack.length - 1] = true;
        }
      }
      continue;
    }
    if (c === "+" || c === "*" || c === "?" || c === "{") {
      const q = readQuantifier(pattern, i);
      if (q) {
        stack[stack.length - 1] = true;
        i = q.end;
        continue;
      }
    }
    i++;
  }
  return false;
}

function validatePattern(pattern: string, flags: string): string | null {
  if (pattern.length === 0) return "findRegex 为空 pattern";
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    return `pattern 超过 ${MAX_REGEX_PATTERN_LENGTH} 字符`;
  }
  if (!ALLOWED_FLAGS_RE.test(flags)) {
    return `不支持的 flags（仅允许 g i m s u）：${flags}`;
  }
  if (containsBackreference(pattern)) return "不支持反向引用（\\1..\\9 / \\k<name>）";
  if (containsLookaround(pattern)) return "不支持 lookaround（?= / ?! / ?<= / ?<!）";
  if (hasNestedQuantifiers(pattern)) return "拒绝嵌套量词（疑似 ReDoS）";
  return null;
}

/** 校验并编译单个 pattern + flags；不安全或非法返回 null。 */
export function safeRegex(pattern: string, flags = ""): RegExp | null {
  if (typeof pattern !== "string" || typeof flags !== "string") return null;
  const error = validatePattern(pattern, flags);
  if (error) return null;
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

/** 校验并编译脚本；无效脚本记入 errors 并跳过，不抛异常。 */
export function compileRegexScripts(scripts: CardRegexScript[]): {
  compiled: CompiledRegexScript[];
  errors: RegexScriptError[];
} {
  const compiled: CompiledRegexScript[] = [];
  const errors: RegexScriptError[] = [];
  if (!Array.isArray(scripts)) return { compiled, errors };
  for (const script of scripts) {
    if (!script || typeof script !== "object") continue;
    const id = typeof script.id === "string" ? script.id : "";
    const name = typeof script.name === "string" ? script.name : id;
    const reject = (reason: string) => errors.push({ id, name, reason });
    if (typeof script.findRegex !== "string" || script.findRegex.trim().length === 0) {
      reject("findRegex 必须是非空字符串");
      continue;
    }
    if (
      script.substituteRegex !== undefined &&
      script.substituteRegex !== null &&
      script.substituteRegex !== 0 &&
      script.substituteRegex !== false
    ) {
      reject("不支持 substituteRegex 非 0 模式");
      continue;
    }
    if (typeof script.replaceString !== "string") {
      reject("replaceString 必须是字符串");
      continue;
    }
    if (script.replaceString.length > MAX_REGEX_REPLACE_LENGTH) {
      reject(`replaceString 超过 ${MAX_REGEX_REPLACE_LENGTH} 字符`);
      continue;
    }
    const rawTrim = (script as { trimStrings?: unknown }).trimStrings;
    if (rawTrim !== undefined && rawTrim !== null && !Array.isArray(rawTrim)) {
      reject("trimStrings 必须是字符串数组");
      continue;
    }
    const trimStrings = Array.isArray(rawTrim) ? rawTrim : [];
    if (trimStrings.length > MAX_REGEX_TRIM_STRINGS) {
      reject(`trimStrings 超过 ${MAX_REGEX_TRIM_STRINGS} 项`);
      continue;
    }
    if (trimStrings.some((t) => typeof t !== "string")) {
      reject("trimStrings 必须是字符串数组");
      continue;
    }
    if (trimStrings.some((t) => (t as string).length > MAX_REGEX_TRIM_STRING_LENGTH)) {
      reject(`trimStrings 单项超过 ${MAX_REGEX_TRIM_STRING_LENGTH} 字符`);
      continue;
    }
    const parsed = parseFindRegex(script.findRegex);
    if ("error" in parsed) {
      reject(parsed.error);
      continue;
    }
    const patternError = validatePattern(parsed.pattern, parsed.flags);
    if (patternError) {
      reject(patternError);
      continue;
    }
    let regex: RegExp;
    try {
      regex = new RegExp(parsed.pattern, parsed.flags);
    } catch (e) {
      reject(`无效正则：${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    compiled.push({
      ...script,
      id,
      name,
      placement: normalizePlacement(script.placement),
      disabled: script.disabled === true,
      markdownOnly: script.markdownOnly === true,
      promptOnly: script.promptOnly === true,
      minDepth: normalizeDepth(script.minDepth),
      maxDepth: normalizeDepth(script.maxDepth),
      trimStrings: (trimStrings as string[]).filter((t) => t.length > 0),
      regex,
    });
  }
  return { compiled, errors };
}

function placementAllows(placement: unknown, target: RegexTarget): boolean {
  const p = Array.isArray(placement) && placement.length > 0 ? placement : [1, 2];
  if (target === "user") return p.includes(1);
  if (target === "assistant") return p.includes(2) || p.includes(6);
  if (target === "world") return p.includes(5);
  return false;
}

function trimLiteral(value: string, trimStrings: string[]): string {
  if (!value || trimStrings.length === 0) return value;
  let out = value;
  for (const trim of trimStrings) {
    if (!trim || !out.includes(trim)) continue;
    out = out.split(trim).join("");
  }
  return out;
}

function buildReplacement(
  template: string,
  match: RegExpExecArray,
  trimStrings: string[],
): string {
  const whole = trimLiteral(match[0] ?? "", trimStrings);
  const cache = new Map<number, string>();
  const capture = (index: number): string => {
    if (index <= 0 || index >= match.length) return "";
    let value = cache.get(index);
    if (value === undefined) {
      value = trimLiteral(match[index] ?? "", trimStrings);
      cache.set(index, value);
    }
    return value;
  };
  let out = "";
  for (let i = 0; i < template.length; i++) {
    const c = template[i];
    if (c !== "$" || i + 1 >= template.length) {
      out += c;
      continue;
    }
    const next = template[i + 1];
    if (next === "$") {
      out += "$";
      i++;
      continue;
    }
    if (next === "&") {
      out += whole;
      i++;
      continue;
    }
    if (next >= "0" && next <= "9") {
      const after = template[i + 2];
      const twoDigits = after !== undefined && after >= "0" && after <= "9";
      if (twoDigits) {
        const n = Number(next + after);
        if (n > 0 && n < match.length) {
          out += capture(n);
          i += 2;
          continue;
        }
        const n1 = Number(next);
        if (n1 > 0 && n1 < match.length) {
          out += capture(n1);
          out += after;
          i += 2;
          continue;
        }
        // 两位捕获引用未知 → 空串
        i += 2;
        continue;
      }
      out += capture(Number(next));
      i++;
      continue;
    }
    if (next === "<") {
      const close = template.indexOf(">", i + 2);
      if (close >= 0) {
        // 不支持命名捕获引用 → 视为未知引用，替换为空串
        i = close;
        continue;
      }
    }
    out += c;
  }
  return out;
}

function runOneScript(
  input: string,
  script: CompiledRegexScript,
  regex: RegExp,
): { value: string; budgetExhausted: boolean } {
  // 只允许安全 flags；手工构造的 compiled 对象若带 y 等直接跳过
  if (!/^[gimsu]*$/.test(regex.flags)) return { value: input, budgetExhausted: false };
  let re: RegExp;
  try {
    re = new RegExp(regex.source, regex.flags);
  } catch {
    return { value: input, budgetExhausted: false };
  }
  const isGlobal = re.global;
  const template = typeof script.replaceString === "string" ? script.replaceString : "";
  const trims = Array.isArray(script.trimStrings)
    ? script.trimStrings.filter((t): t is string => typeof t === "string" && t.length > 0)
    : [];
  let out = "";
  let cursor = 0;
  let replacements = 0;
  let budgetExhausted = false;
  const append = (chunk: string): boolean => {
    if (!chunk) return true;
    const remain = MAX_REGEX_OUTPUT_LENGTH - out.length;
    if (remain <= 0) {
      budgetExhausted = true;
      return false;
    }
    if (chunk.length > remain) {
      out += chunk.slice(0, remain);
      budgetExhausted = true;
      return false;
    }
    out += chunk;
    return true;
  };
  re.lastIndex = 0;
  while (true) {
    let match: RegExpExecArray | null;
    try {
      match = re.exec(input);
    } catch {
      return { value: input, budgetExhausted: false };
    }
    if (!match) break;
    const start = match.index;
    const whole = match[0];
    if (!append(input.slice(cursor, start))) break;
    if (replacements >= MAX_REGEX_REPLACEMENTS) {
      // 超过替换次数上限：保留该处起的剩余原文，仅停止本脚本后续替换
      append(input.slice(start));
      cursor = input.length;
      break;
    }
    let replacement: string;
    try {
      replacement = buildReplacement(template, match, trims);
    } catch {
      return { value: input, budgetExhausted: false };
    }
    replacements++;
    if (!append(replacement)) break;
    cursor = start + whole.length;
    if (!isGlobal) break;
    if (whole.length === 0) {
      if (start >= input.length) break;
      if (re.lastIndex <= start) re.lastIndex = start + 1;
    }
    if (re.lastIndex <= start) {
      // 防御性推进，避免异常 RegExp 实现导致死循环
      if (whole.length === 0) re.lastIndex = start + 1;
      else break;
    }
  }
  if (budgetExhausted) {
    return { value: out.slice(0, MAX_REGEX_OUTPUT_LENGTH), budgetExhausted: true };
  }
  if (cursor < input.length) append(input.slice(cursor));
  return { value: out, budgetExhausted };
}

/** 按顺序应用匹配 scope/target/depth 的 regex_scripts；不修改输入。 */
export function applyRegexScripts(
  text: string,
  scripts: CardRegexScript[] | CompiledRegexScript[],
  opts: { scope: RegexScope; target: RegexTarget; depth?: number | null },
): string {
  if (typeof text !== "string" || text.length === 0) return text;
  if (!opts || typeof opts !== "object") return text;
  if (opts.scope !== "prompt" && opts.scope !== "display") return text;
  if (opts.target !== "user" && opts.target !== "assistant" && opts.target !== "world") {
    return text;
  }
  if (text.length > MAX_REGEX_INPUT_LENGTH) return text;
  if (!Array.isArray(scripts) || scripts.length === 0) return text;
  const isCompiled = scripts.every(
    (s) => s && typeof s === "object" && (s as CompiledRegexScript).regex instanceof RegExp,
  );
  const compiled = isCompiled
    ? (scripts as CompiledRegexScript[])
    : compileRegexScripts(scripts as CardRegexScript[]).compiled;
  if (compiled.length === 0) return text;
  let current = text;
  for (const script of compiled) {
    if (!script || typeof script !== "object" || script.disabled === true) continue;
    if (!(script.regex instanceof RegExp)) continue;
    // 范围：markdownOnly 优先 display；否则 promptOnly 仅 prompt；否则两者都。
    if (script.markdownOnly === true) {
      if (opts.scope !== "display") continue;
    } else if (script.promptOnly === true) {
      if (opts.scope !== "prompt") continue;
    }
    if (!placementAllows(script.placement, opts.target)) continue;
    const min = script.minDepth;
    const max = script.maxDepth;
    if ((min !== null && min !== undefined) || (max !== null && max !== undefined)) {
      if (typeof opts.depth !== "number" || !Number.isFinite(opts.depth)) continue;
      if (min !== null && min !== undefined && opts.depth < min) continue;
      if (max !== null && max !== undefined && opts.depth > max) continue;
    }
    try {
      const result = runOneScript(current, script, script.regex);
      current = result.value;
      if (result.budgetExhausted) break;
    } catch {
      continue;
    }
  }
  return current;
}
