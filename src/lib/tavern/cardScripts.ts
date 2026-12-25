/**
 * P2-2 卡内声明式脚本元数据提取（纯逻辑，无 DB / React / DOM 依赖）。
 *
 * 只读取角色卡 extensions 里「显式声明」的脚本容器（TavernHelper / MVU 等常见键），
 * 不扫描普通文本字段 / 世界书 / 正则里的 <script> 或 JS 片段 —— 那些不是脚本声明，
 * 也不会被 P2-2 执行。是否允许执行完全由用户按卡、按脚本的显式开关决定，这里只提取。
 *
 * 永不抛出：坏结构 / 循环引用 / getter 抛错都只会让对应部分被跳过。
 */

export const MAX_CARD_SCRIPT_CHARS = 100000;
export const MAX_CARD_SCRIPTS = 16;
export const FALLBACK_SCRIPT_NAME = "未命名脚本";

/** 每个脚本上限裁剪后的名称长度（展示用）。 */
const MAX_SCRIPT_NAME_CHARS = 120;
/** 扫描容器时的防御性上限，避免畸形/巨型数组拖慢请求（正常卡远小于此）。 */
const MAX_SCAN_ITEMS = 1024;

export interface CardScript {
  /** 稳定 id：scr_<fnv1a32(sourcePath \0 name \0 content)>[_n]；内容或位置变了就是新脚本 */
  id: string;
  name: string;
  /** 如 extensions.TavernHelper_characterScripts[0]、data.extensions.scripts.foo */
  sourcePath: string;
  content: string;
  chars: number;
  /** fnv1a32(content) 的 8 位十六进制，展示/完整性用 */
  hash: string;
}

/** 已知的 extensions 脚本声明键（顺序固定，决定提取顺序与 id 稳定性）。 */
const SCRIPT_CONTAINER_KEYS = [
  "TavernHelper_characterScripts",
  "TavernHelper_globalScripts",
  "tavern_helper_scripts",
  "character_scripts",
  "scripts",
] as const;

const SCRIPT_ITEM_KEYS = new Set<string>([
  "name",
  "content",
  "script",
  "code",
  "enabled",
  "disabled",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  try {
    return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * FNV-1a 32-bit（按 UTF-16 code unit 计算），返回 8 位小写 hex。
 * 纯函数、永不抛；非字符串入参按字符串处理。
 */
export function fnv1a32(text: string): string {
  let s: string;
  try {
    s = typeof text === "string" ? text : String(text ?? "");
  } catch {
    s = "";
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** 脚本完整性短哈希（内容）。 */
export function hashCardScriptContent(content: string): string {
  return fnv1a32(content);
}

/** 稳定脚本 id（未含冲突序号）。 */
export function cardScriptBaseId(sourcePath: string, name: string, content: string): string {
  return "scr_" + fnv1a32(sourcePath + "\0" + name + "\0" + content);
}

function pickContent(item: Record<string, unknown>): string | undefined {
  for (const key of ["content", "script", "code"] as const) {
    const value = own(item, key);
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return undefined;
}

function looksLikeScriptItem(item: Record<string, unknown>): boolean {
  for (const key of SCRIPT_ITEM_KEYS) {
    if (own(item, key) !== undefined) return true;
  }
  return false;
}

function sameHolder(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * 从原始角色卡（parseCardBytes / masters.card_raw_json 解析后的对象）提取脚本。
 *
 * 支持形状：
 * - rawCard.extensions.<已知键> 或 rawCard.data.extensions.<已知键>（CC v1 / v2 / v3）
 * - extensions.tavern_helper.scripts（数组或对象映射）
 * - 容器为数组：逐项；容器为对象映射：值为 string 或脚本对象
 * - 脚本项：string，或 { name?, content? | script? | code?, enabled?, disabled? }
 *   （enabled / disabled 只是被容忍的卡作者字段；是否执行只由本应用 DB 权限开关决定）
 *
 * 不读取：description / first_mes / mes_example / 世界书 / regex_scripts / 顶层任意 JS 文本。
 * 安全上限：单项 content.length > 100000 跳过；每卡最多 16 个；空脚本跳过。
 */
export function extractCardScripts(rawCard: unknown): CardScript[] {
  const out: CardScript[] = [];
  try {
    if (!isRecord(rawCard)) return out;
    const data = own(rawCard, "data");
    const dataObj = isRecord(data) ? data : rawCard;
    const holders: { ext: Record<string, unknown>; prefix: string }[] = [];
    try {
      const dataExt = own(dataObj, "extensions");
      if (isRecord(dataExt)) {
        holders.push({ ext: dataExt, prefix: dataObj === rawCard ? "extensions" : "data.extensions" });
      }
      if (dataObj !== rawCard) {
        const rawExt = own(rawCard, "extensions");
        if (isRecord(rawExt) && !sameHolder(rawExt, dataExt)) {
          holders.push({ ext: rawExt, prefix: "extensions" });
        }
      }
    } catch {
      // 读取 extensions 失败：按无脚本处理
    }

    const visited = new WeakSet<object>();
    const usedIds = new Set<string>();

    const pushItem = (item: unknown, path: string): void => {
      if (out.length >= MAX_CARD_SCRIPTS) return;
      let content: string | undefined;
      let name: string | undefined;
      if (typeof item === "string") {
        content = item;
      } else if (isRecord(item)) {
        const rawName = own(item, "name");
        if (typeof rawName === "string" && rawName.trim().length > 0) {
          name = rawName.trim().slice(0, MAX_SCRIPT_NAME_CHARS);
        }
        content = pickContent(item);
      }
      if (typeof content !== "string" || content.trim().length === 0) return;
      if (content.length > MAX_CARD_SCRIPT_CHARS) return;
      const finalName = (name && name.length > 0 ? name : path || FALLBACK_SCRIPT_NAME).slice(
        0,
        MAX_SCRIPT_NAME_CHARS,
      );
      const base = cardScriptBaseId(path, finalName, content);
      let id = base;
      let seq = 2;
      while (usedIds.has(id)) {
        id = base + "_" + seq;
        seq += 1;
      }
      usedIds.add(id);
      out.push({
        id,
        name: finalName,
        sourcePath: path,
        content,
        chars: content.length,
        hash: hashCardScriptContent(content),
      });
    };

    const visitContainer = (container: unknown, path: string): void => {
      if (out.length >= MAX_CARD_SCRIPTS) return;
      if (Array.isArray(container)) {
        try {
          if (visited.has(container)) return;
          visited.add(container);
          const len = Math.min(container.length, MAX_SCAN_ITEMS);
          for (let i = 0; i < len && out.length < MAX_CARD_SCRIPTS; i += 1) {
            let item: unknown;
            try {
              item = container[i];
            } catch {
              continue;
            }
            pushItem(item, path + "[" + i + "]");
          }
        } catch {
          // 畸形数组：跳过
        }
        return;
      }
      if (isRecord(container)) {
        try {
          if (visited.has(container)) return;
          visited.add(container);
        } catch {
          return;
        }
        let single = false;
        try {
          single = looksLikeScriptItem(container);
        } catch {
          single = false;
        }
        if (single) {
          pushItem(container, path);
          return;
        }
        let keys: string[];
        try {
          keys = Object.keys(container).slice(0, MAX_SCAN_ITEMS);
        } catch {
          return;
        }
        for (const key of keys) {
          if (out.length >= MAX_CARD_SCRIPTS) break;
          let value: unknown;
          try {
            value = container[key];
          } catch {
            continue;
          }
          pushItem(value, path + "." + key);
        }
      }
    };

    for (const holder of holders) {
      if (out.length >= MAX_CARD_SCRIPTS) break;
      const ext = holder.ext;
      for (const key of SCRIPT_CONTAINER_KEYS) {
        if (out.length >= MAX_CARD_SCRIPTS) break;
        let container: unknown;
        try {
          container = own(ext, key);
        } catch {
          continue;
        }
        if (container === undefined) continue;
        visitContainer(container, holder.prefix + "." + key);
      }
      if (out.length >= MAX_CARD_SCRIPTS) break;
      // 兼容 extensions.tavern_helper.scripts 数组/对象
      try {
        const helper = own(ext, "tavern_helper");
        if (isRecord(helper)) {
          const scripts = own(helper, "scripts");
          if (scripts !== undefined) {
            visitContainer(scripts, holder.prefix + ".tavern_helper.scripts");
          }
        }
      } catch {
        // ignore
      }
    }
    return out;
  } catch {
    return out;
  }
}
