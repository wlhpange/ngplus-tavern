import type {
  ApiMessage,
  ChatResponse,
  ChatSessionSummary,
  HistoryResponse,
  Mode,
  Notice,
  ReplyOption,
  ReplyOptionsResponse,
  TimelineItem,
} from "@/components/chat/types";
import type { CeremonyEvent } from "@/components/CeremonyOverlay";
import type { SettlementCardData } from "@/components/SettlementCard";

export type { ApiMessage, ChatResponse, ChatSessionSummary, HistoryResponse, Mode, Notice, ReplyOption, ReplyOptionsResponse, TimelineItem };
export type { CeremonyEvent, SettlementCardData };

export type PageKey =
  | "home"
  | "quests"
  | "character"
  | "shop"
  | "skills"
  | "worldbook"
  | "memory"
  | "records"
  | "masters"
  | "settings";

export type SettingsTab = "general" | "model" | "image" | "data";

export type ToastKind = "info" | "success" | "gold" | "error";

export interface ToastItem {
  id: number;
  text: string;
  kind: ToastKind;
}

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  tone?: "gold" | "danger" | "quiet";
}

export interface PromptOptions {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  hint?: string;
  confirmText?: string;
  multiline?: boolean;
  maxLength?: number;
}

export interface NamedOption {
  id: string;
  label: string;
}

export interface MasterItem {
  id: string;
  name: string;
  avatar: string | null;
  avatarAlt?: string | null;
  sprite?: unknown;
  selfIntro: string;
  backstory?: string;
  tags?: string[];
  isOfficial?: boolean;
  isCustom?: boolean;
  tagList?: string[];
}

export interface MastersResponse {
  masters: MasterItem[];
  activeMasterId: string | null;
  intimacyLabel?: string;
  intimacy?: string;
}

export interface MasterBrief {
  id: string;
  name: string;
}

/** 暗面场景图：按会长聚合的图库条目（归属于会长，不跟某段对话绑定）。 */
export interface DarkSceneImage {
  id: string;
  masterId: string;
  sessionId: string | null;
  sourceMessageId?: string | null;
  filename: string;
  prompt: string;
  createdAt: number;
  url: string;
}

export type DarkSceneJobStatus = "queued" | "running" | "done" | "error";

export interface DarkSceneJob {
  id: string;
  masterId: string;
  sessionId: string;
  sourceMessageId: string;
  status: DarkSceneJobStatus;
  startedAt: number;
  finishedAt?: number;
  error?: string;
  imageId?: string;
}

export interface ImageConfig {
  enabled: boolean;
  backend: string;
  model: string;
  quantize: number;
  mfluxBin: string;
  hfEndpoint: string;
  steps: number;
  width: number;
  height: number;
  style: string;
  loraPath: string;
  loraScale: number;
  loraModel: string;
  loraTrigger: string;
  apiBaseUrl: string;
  apiKey: string;
  apiModel: string;
  veniceApiKey: string;
  veniceModel: string;
}

export interface ImageRequestModelOption {
  id: string;
  label: string;
  kind: "generate" | "edit";
  priceUsd: number;
  note: string;
  promptLimit: number;
}

export interface ImageRequestReference {
  label: string;
  filename: string;
  url: string;
}

/** API 模式下「生图请求预览」草稿：框里显示的就是将发送给 API 的内容（可编辑）。 */
export interface ImageRequestDraft {
  kind: "scene" | "dark";
  backend: "venice" | "api";
  prompt: string;
  model: string;
  models: ImageRequestModelOption[];
  width: number;
  height: number;
  aspectRatio: string;
  negativePrompt: string;
  safeMode: boolean;
  maxPromptChars: number;
  reference: ImageRequestReference | null;
  endpoint: string;
  sourceMessageId?: string;
  masterId?: string;
  sessionId?: string;
  notice?: string;
}

export interface ImageRequestEdits {
  backend: "venice" | "api" | "mflux";
  prompt: string;
  model?: string;
  width: number;
  height: number;
  aspectRatio?: string;
  negativePrompt?: string;
  safeMode?: boolean;
  sourceMessageId?: string;
}

export interface SettingsState {
  hasKey: boolean;
  apiKeyMasked: string | null;
  baseUrl: string | null;
  model: string;
  judgeModel: string | null;
  provider: string;
  models: NamedOption[];
  providers: NamedOption[];
  rp: { enabled: boolean } | null;
  image: ImageConfig;
  imageModels: NamedOption[];
  chatMasterId: string | null;
  chatMasterEffectiveId: string | null;
  activeMasterId: string | null;
  masters: MasterBrief[] | null;
}

export interface OnboardingState {
  onboarded: boolean;
  activeMasterId: string | null;
  masterName: string | null;
  needsGate: boolean;
}

export interface AttrSummary {
  xp: number;
  level: number;
  xpToNext: number;
}

export interface AchievementView {
  key: string;
  name: string;
  desc: string;
  hidden?: boolean;
  owned: boolean;
  unlockedAt: number | null;
}

export interface WeeklyBossView {
  week: string;
  name: string;
  desc: string;
  progress: number;
  target: number;
  claimed: boolean;
  reward: { gold: number; item: string; item_count: number };
}

export interface CharacterData {
  totalXp: number;
  totalLevel: number;
  xpToNextLevel: number;
  nextLevelXpRequired: number;
  rank: string;
  rankBadge: {
    current: string;
    next: { rank: string; levelsNeeded: number } | null;
  };
  ranks: { rank: string; minLevel: number }[];
  gold: number;
  attrs: Record<string, AttrSummary>;
  titles: string[];
  monthSummary: { xp: number; gold: number; count: number };
  skillSummary: { owned: number; total: number };
  achievements: AchievementView[];
  achievementSummary: { owned: number; total: number };
  weeklyBoss: WeeklyBossView;
}

export interface UserPersona {
  name: string;
  brief: string;
  description: string;
}

export interface UploadResponse {
  ok?: boolean;
  file?: string;
  error?: string;
}

export interface ActionResponse {
  ok?: boolean;
  error?: string;
  [key: string]: unknown;
}
