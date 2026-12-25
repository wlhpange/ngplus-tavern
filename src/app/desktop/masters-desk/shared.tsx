"use client";

import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import type {
  CardSupportFinding,
  CardSupportReport,
  CardSupportSeverity,
} from "@/lib/tavern/cardFeatures";

export type { CardSupportFinding, CardSupportReport, CardSupportSeverity };

export type PortraitVariant = "normal" | "alt";

/** /api/masters/forge 返回的完整人格卡（回填表单 + 落库时携带）。 */
export interface ForgedCard {
  name?: string;
  self_intro?: string;
  description?: string;
  personality?: string[];
  scenario?: string;
  first_mes?: string;
  tags?: string[];
  [key: string]: unknown;
}

export interface ImportedPersona {
  description?: string;
  personality?: string[];
  scenario?: string;
  first_mes?: string;
  alternate_greetings?: string[];
  tags?: string[];
  [key: string]: unknown;
}

export interface ImportedCard {
  name: string;
  spec?: string;
  persona?: ImportedPersona;
  characterBook?: unknown;
  [key: string]: unknown;
}

export interface ImportPreview {
  name: string;
  spec: string;
  fields: number;
  entries: number;
  needed: boolean;
  avatarFile: string | null;
  /** P1-5 导入预览的静态兼容性报告（旧版后端可能没有这个字段） */
  support?: CardSupportReport;
  card: ImportedCard;
}

export interface ImportResult {
  name: string;
  spec: string;
  worldBookEntries: number;
  translated: { fields: number; entries: number };
  avatarLinked: boolean;
  warning: string | null;
}

export function errorText(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const err = (data as { error?: unknown }).error;
    if (typeof err === "string" && err.trim()) return err;
  }
  return fallback;
}

export async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export function validateImage(file: File): string | null {
  if (file.type && !file.type.startsWith("image/")) {
    return "请选择一张图片（JPG / PNG / WebP）。";
  }
  if (file.size > 8 * 1024 * 1024) return "图片超过 8MB，请换一张小一点的。";
  return null;
}

export function avatarPath(file: string): string {
  return "/api/assets/avatar/" + encodeURIComponent(file);
}

/** 上传一张头像原图到 /api/assets/upload?kind=avatar，返回保存后的裸文件名。 */
export async function uploadAvatarBlob(blob: Blob, filename: string): Promise<string> {
  const form = new FormData();
  form.append("file", blob, filename || "portrait.png");
  const res = await fetch("/api/assets/upload?kind=avatar", { method: "POST", body: form });
  const data = await readJson(res);
  const file = data && typeof data === "object" ? (data as { file?: string }).file : undefined;
  if (!res.ok || !file) throw new Error(errorText(data, "图片没有上传成功。"));
  return file;
}

export function Notice({
  tone = "danger",
  children,
  onDismiss,
  action,
}: {
  tone?: "danger" | "success" | "info" | "gold";
  children: ReactNode;
  onDismiss?: () => void;
  action?: ReactNode;
}) {
  const Icon = tone === "success" ? CheckCircle2 : tone === "danger" ? AlertTriangle : Info;
  return (
    <div className={"ngd-mst-notice is-" + tone} role={tone === "danger" ? "alert" : "status"}>
      <Icon size={13} strokeWidth={1.9} className="ngd-mst-notice-ico" aria-hidden />
      <div className="ngd-mst-notice-body">{children}</div>
      {action ? <div className="ngd-mst-notice-action">{action}</div> : null}
      {onDismiss ? (
        <button type="button" className="ngd-mst-notice-x" aria-label="关闭提示" onClick={onDismiss}>
          <X size={12} strokeWidth={1.9} />
        </button>
      ) : null}
    </div>
  );
}
