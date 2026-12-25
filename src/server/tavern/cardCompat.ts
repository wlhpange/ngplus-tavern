import type { PersonaJson } from "../llm/prompts";

export type DepthPromptRole = "system" | "user" | "assistant";

export interface DepthPrompt {
  role: DepthPromptRole;
  depth: number;
  prompt: string;
}

const VALID_ROLES = new Set<string>(["system", "user", "assistant"]);
const DEFAULT_DEPTH = 4;
const MAX_DEPTH = 1000;

/**
 * 读取 CC 卡的 extensions.depth_prompt（SillyTavern 的「作者注释」深度位）。
 * prompt 为空字符串/缺失 → null；role 非法 → system；
 * depth 非法/缺失 → 4，向下取整并 clamp 到 0..1000。
 */
export function extractDepthPrompt(card: PersonaJson): DepthPrompt | null {
  const raw = card.extensions?.depth_prompt;
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.prompt !== "string" || obj.prompt.trim().length === 0) return null;

  const role =
    typeof obj.role === "string" && VALID_ROLES.has(obj.role)
      ? (obj.role as DepthPromptRole)
      : "system";

  let depth = DEFAULT_DEPTH;
  if (typeof obj.depth === "number" && Number.isFinite(obj.depth)) {
    depth = Math.floor(obj.depth);
  }
  depth = Math.min(MAX_DEPTH, Math.max(0, depth));

  return { role, depth, prompt: obj.prompt.trim() };
}
