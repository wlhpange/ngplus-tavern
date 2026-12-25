"use client";

import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, FileJson, Upload } from "lucide-react";
import { Badge, Btn, MasterPortrait, Modal, Spinner, Toggle } from "../ui";
import {
  Notice,
  avatarPath,
  errorText,
  readJson,
  type CardSupportReport,
  type ImportPreview,
  type ImportResult,
} from "./shared";

type Phase = "pick" | "reading" | "preview" | "importing";

function specLabel(spec: string): string {
  return spec ? spec.toUpperCase() : "V1";
}

/** P1-5 导入预览：静态兼容报告（纯 React 文本，不渲染卡内 HTML）。 */
function CardSupportPanel({ support }: { support: CardSupportReport }) {
  if (support.findings.length === 0) {
    return (
      <div
        className="ngd-mst-importok"
        style={{ alignItems: "flex-start", flexWrap: "wrap", columnGap: 8, rowGap: 2 }}
      >
        <CheckCircle2 size={13} strokeWidth={1.9} aria-hidden style={{ marginTop: 2 }} />
        <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          兼容检查通过：没有发现当前版本不支持的特性。
        </span>
        {support.supported.length > 0 ? (
          <span style={{ color: "var(--n-faint)", fontSize: "calc(9.5px * var(--ui-scale))" }}>
            可直接使用：{support.supported.join("、")}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <section
      aria-label="酒馆兼容提示"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 7,
        minWidth: 0,
        padding: "10px 12px",
        border: "1px solid var(--n-line-strong)",
        borderRadius: 12,
        background: "rgba(255, 255, 255, 0.025)",
        overflowWrap: "anywhere",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", flexWrap: "wrap", gap: 6 }}>
        <AlertTriangle
          size={13}
          strokeWidth={1.9}
          aria-hidden
          style={{ flex: "0 0 auto", marginTop: 2, color: "var(--n-gold)" }}
        />
        <span
          style={{
            fontWeight: 600,
            fontSize: "calc(10.5px * var(--ui-scale))",
            color: "var(--n-ink)",
          }}
        >
          酒馆兼容提示
        </span>
        <span
          style={{
            marginLeft: "auto",
            color: "var(--n-faint)",
            fontSize: "calc(9px * var(--ui-scale))",
            lineHeight: 1.6,
          }}
        >
          可以继续导入，以下特性可能不生效
        </span>
      </div>
      <ul
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 7,
          margin: 0,
          padding: 0,
          listStyle: "none",
        }}
      >
        {support.findings.map((finding) => {
          const danger = finding.severity === "unsupported";
          const tone = danger ? "var(--n-danger)" : "var(--n-gold)";
          return (
            <li
              key={finding.id}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 2,
                minWidth: 0,
                paddingLeft: 9,
                borderLeft: "2px solid " + tone,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  flexWrap: "wrap",
                  columnGap: 6,
                  rowGap: 1,
                }}
              >
                <span
                  style={{
                    fontWeight: 600,
                    color: tone,
                    fontSize: "calc(10.5px * var(--ui-scale))",
                    overflowWrap: "anywhere",
                  }}
                >
                  {finding.label}
                </span>
                {finding.count > 1 ? (
                  <span
                    style={{
                      color: "var(--n-muted)",
                      fontFamily: "var(--n-mono)",
                      fontSize: "calc(9px * var(--ui-scale))",
                      whiteSpace: "nowrap",
                    }}
                  >
                    ×{finding.count}
                  </span>
                ) : null}
                <span
                  style={{
                    marginLeft: "auto",
                    color: tone,
                    fontSize: "calc(8.5px * var(--ui-scale))",
                    whiteSpace: "nowrap",
                  }}
                >
                  {danger ? "不支持" : "部分支持"}
                </span>
              </div>
              <p
                style={{
                  color: "var(--n-muted)",
                  fontSize: "calc(10px * var(--ui-scale))",
                  lineHeight: 1.65,
                  overflowWrap: "anywhere",
                }}
              >
                {finding.detail}
              </p>
              {finding.examples && finding.examples.length > 0 ? (
                <p
                  style={{
                    color: "var(--n-faint)",
                    fontFamily: "var(--n-mono)",
                    fontSize: "calc(8.5px * var(--ui-scale))",
                    lineHeight: 1.6,
                    overflowWrap: "anywhere",
                  }}
                >
                  例：{finding.examples.join(" · ")}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      {support.supported.length > 0 ? (
        <p
          style={{
            color: "var(--n-faint)",
            fontSize: "calc(9px * var(--ui-scale))",
            lineHeight: 1.6,
            overflowWrap: "anywhere",
          }}
        >
          已适配：{support.supported.join("、")}
        </p>
      ) : null}
    </section>
  );
}

/**
 * 导入角色卡：选择 .json / 带卡 PNG → /api/masters/import?preview=1 预览 →
 * 确认后以 JSON 提交（可选翻译）落库。带卡 PNG 的卡面会在预览时存为资产，
 * 落库成功后再回填成新会长的肖像。
 */
export function ImportCardDialog({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (result: ImportResult) => void | Promise<void>;
}) {
  const [phase, setPhase] = useState<Phase>("pick");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [translate, setTranslate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const locked = phase === "reading" || phase === "importing";

  function handleClose() {
    if (locked) return;
    onClose();
  }

  function pickFile() {
    if (locked) return;
    fileRef.current?.click();
  }

  async function previewCard(file: File) {
    setPhase("reading");
    setError(null);
    setPreview(null);
    setTranslate(false);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/masters/import?preview=1", { method: "POST", body: form });
      const data = await readJson(res);
      const msg = errorText(data, "");
      if (!res.ok || msg) {
        setError(msg || "读取角色卡失败：这张卡可能不是有效的 V1–V3 角色卡。");
        setPhase("pick");
        return;
      }
      const pv = (data as { preview?: ImportPreview } | null)?.preview;
      if (!pv || !pv.card || !pv.name) {
        setError("这张角色卡没有返回可用的内容，请换一张再试。");
        setPhase("pick");
        return;
      }
      setPreview(pv);
      setPhase("preview");
    } catch {
      setError("网络不通，没能读到角色卡。");
      setPhase("pick");
    }
  }

  async function onFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || locked) return;
    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".json") && !lower.endsWith(".png")) {
      setError("请选择 .json 或 .png 角色卡文件。");
      setPhase("pick");
      return;
    }
    await previewCard(file);
  }

  async function commit() {
    if (!preview || phase === "importing" || phase === "reading") return;
    setPhase("importing");
    setError(null);
    try {
      const res = await fetch("/api/masters/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ card: preview.card, translate }),
      });
      const data = await readJson(res);
      const msg = errorText(data, "");
      if (!res.ok || msg) {
        setError(msg || "导入失败。");
        setPhase("preview");
        return;
      }
      const d = data as {
        id?: string;
        masterId?: string;
        name?: string;
        spec?: string;
        worldBookEntries?: number;
        translated?: { fields?: number; entries?: number };
      } | null;
      const newId = d?.id ?? d?.masterId;
      let avatarLinked = false;
      let warning: string | null = null;

      if (newId && preview.avatarFile) {
        try {
          const avatarRes = await fetch("/api/masters/avatar", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ masterId: newId, file: preview.avatarFile }),
          });
          const avatarData = await readJson(avatarRes);
          if (!avatarRes.ok || errorText(avatarData, "")) {
            warning = "角色卡已导入，但 PNG 卡面没能自动贴上，稍后可在「肖像」里手动上传。";
          } else {
            avatarLinked = true;
          }
        } catch {
          warning = "角色卡已导入，但 PNG 卡面没能自动贴上，稍后可在「肖像」里手动上传。";
        }
      }

      const result: ImportResult = {
        name: d?.name ?? preview.name,
        spec: d?.spec ?? preview.spec,
        worldBookEntries: typeof d?.worldBookEntries === "number" ? d.worldBookEntries : 0,
        translated: {
          fields: d?.translated?.fields ?? 0,
          entries: d?.translated?.entries ?? 0,
        },
        avatarLinked,
        warning,
      };
      await onImported(result);
    } catch {
      setError("网络不通，导入失败。");
      setPhase("preview");
    }
  }

  const persona = preview?.card.persona;
  const desc = typeof persona?.description === "string" ? persona.description.trim() : "";
  const excerpt = desc.length > 240 ? desc.slice(0, 240) + "…" : desc;

  let footer: ReactNode;
  if (phase === "preview" || phase === "importing") {
    footer = (
      <>
        <Btn tone="ghost" size="sm" disabled={phase === "importing"} onClick={pickFile}>
          重新选择
        </Btn>
        <Btn
          tone="gold"
          size="sm"
          loading={phase === "importing"}
          disabled={phase === "importing"}
          onClick={() => void commit()}
        >
          {translate ? "翻译并导入" : "确认导入"}
        </Btn>
      </>
    );
  } else {
    footer = (
      <Btn tone="ghost" size="sm" disabled={phase === "reading"} onClick={handleClose}>
        取消
      </Btn>
    );
  }

  return (
    <Modal
      title="导入角色卡"
      kicker="IMPORT CHARACTER CARD · 邀请来客"
      icon={<FileJson size={18} strokeWidth={1.7} />}
      onClose={handleClose}
      width={660}
      className="ngd-mst-import"
      footer={footer}
    >
      <div className="ngd-mst-importbody">
        {phase === "pick" ? (
          <>
            {error ? (
              <Notice tone="danger" onDismiss={() => setError(null)}>
                {error}
              </Notice>
            ) : null}
            <div className="ngd-mst-importpick">
              <span className="ngd-mst-importpickico" aria-hidden>
                <FileJson size={24} strokeWidth={1.5} />
              </span>
              <p className="ngd-mst-importpicktitle">把酒馆里的角色卡请进协会</p>
              <p className="ngd-mst-importpicktext">
                支持 Character Card V1 / V2 / V3：.json 文件，或内嵌角色卡数据的 PNG。
                卡里的世界书也会一并请进来。
              </p>
              <Btn tone="gold" size="md" icon={<Upload size={13} strokeWidth={1.8} />} onClick={pickFile}>
                选择角色卡文件
              </Btn>
              <p className="ngd-mst-importpickhint">
                只在本机解析，不会上传到第三方。选择后会先给你看一眼，再确认导入。
              </p>
            </div>
          </>
        ) : null}

        {phase === "reading" ? (
          <div className="ngd-mst-importloading">
            <Spinner size={17} label="正在读懂这张角色卡……" />
            <p className="ngd-hint">解析角色设定与内嵌世界书，只差一小会儿。</p>
          </div>
        ) : null}

        {(phase === "preview" || phase === "importing") && preview ? (
          <div className="ngd-mst-importpreview">
            <div className="ngd-mst-importcard">
              <div className="ngd-mst-importportrait">
                <MasterPortrait
                  masterId="master_import"
                  name={preview.name}
                  imageURL={preview.avatarFile ? avatarPath(preview.avatarFile) : null}
                  height={165}
                />
              </div>
              <div className="ngd-mst-importmeta">
                <div className="ngd-mst-importbadges">
                  <Badge tint="gold">{specLabel(preview.spec)} 角色卡</Badge>
                  {preview.avatarFile ? <Badge tint="violet">PNG 卡面作肖像</Badge> : null}
                  {preview.needed ? <Badge tint="rose">含外文内容</Badge> : null}
                </div>
                <h3 className="ngd-mst-importname" title={preview.name}>
                  {preview.name}
                </h3>
                <p className={desc ? "ngd-mst-importdesc" : "ngd-mst-importdesc is-empty"}>
                  {excerpt || "这张卡没有写简介，仍可导入；导入后可在会长卡上补写开场白。"}
                </p>
                <p className="ngd-mst-importmeta2">
                  确认后，这张卡会成为一位新的自定义会长，卡里的世界书词条只分配给它。
                </p>
              </div>
            </div>

            {preview.needed ? (
              <div className="ngd-mst-translatebox">
                <p className="ngd-mst-translatetext">
                  检测到 {preview.fields} 处外文描述
                  {preview.entries > 0 ? "、" + preview.entries + " 条外文世界书词条" : ""}。
                </p>
                <Toggle
                  checked={translate}
                  onChange={setTranslate}
                  tint="var(--n-aqua)"
                  disabled={phase === "importing"}
                  label="翻译成中文后导入"
                  hint="开启后会调用当前模型翻译这些内容；关闭则保留原文导入。"
                />
              </div>
            ) : (
              <p className="ngd-mst-importok">
                <CheckCircle2 size={13} strokeWidth={1.9} aria-hidden />
                没有检测到外文内容，可以直接请入协会。
              </p>
            )}

            {/* P1-5 酒馆特性兼容报告：确认导入前给用户一个预期 */}
            {preview.support ? <CardSupportPanel support={preview.support} /> : null}

            <p className="ngd-mst-importnote">
              导入后可随时在会长卡上换肖像、改开场白；删除这位会长会一并删除它的世界书与酒馆对话。
            </p>

            {phase === "importing" ? (
              <div className="ngd-mst-importbusy" role="status">
                <Spinner size={13} />
                <span>
                  {translate
                    ? "正在翻译并请入协会，可能要等一会儿……"
                    : "正在请入协会……"}
                </span>
              </div>
            ) : null}

            {error ? (
              <Notice tone="danger" onDismiss={() => setError(null)}>
                {error}
              </Notice>
            ) : null}
          </div>
        ) : null}
      </div>

      <input
        ref={fileRef}
        type="file"
        accept=".json,.png,application/json,image/png"
        className="ngd-mst-file"
        aria-hidden="true"
        tabIndex={-1}
        disabled={locked}
        onChange={(e) => void onFileChange(e)}
      />
    </Modal>
  );
}
