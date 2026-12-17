"use client";

import { useRef, useState, type ChangeEvent } from "react";
import {
  Aperture,
  ArrowRight,
  Check,
  FolderOpen,
  Image as ImageIcon,
  LockKeyhole,
  MoonStar,
  Trash2,
  Upload,
} from "lucide-react";
import { useDesktop } from "../context";
import type { MasterItem } from "../types";
import { Btn, MasterPortrait, Modal, Spinner, cx, loreFor } from "../ui";
import {
  Notice,
  avatarPath,
  errorText,
  readJson,
  uploadAvatarBlob,
  validateImage,
  type PortraitVariant,
} from "./shared";

/**
 * 夜航肖像 · 肖像工作室。
 * 常服 / 暗面两种立绘；R18 未开启时暗面 tab 上锁，只展示「去设置开启」。
 */
export function PortraitStudio({
  master,
  rpEnabled,
  onClose,
  onLocalPortrait,
  onGoSettings,
}: {
  master: MasterItem;
  rpEnabled: boolean;
  onClose: () => void;
  onLocalPortrait: (masterId: string, variant: PortraitVariant, url: string | null) => void;
  onGoSettings: () => void;
}) {
  const { toast, refreshShell } = useDesktop();
  const [tab, setTab] = useState<PortraitVariant>("normal");
  const [busy, setBusy] = useState<"upload" | "remove" | "pick" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const lore = loreFor(master.id, master.name);
  const locked = tab === "alt" && !rpEnabled;
  const isAlt = tab === "alt";
  const currentUrl = isAlt ? master.avatarAlt ?? null : master.avatar ?? null;
  const hasBridge = typeof window !== "undefined" && Boolean(window.ngd?.pickAvatarFromDataDir);
  const busyText =
    busy === "upload"
      ? "正在上传并保存肖像……"
      : busy === "remove"
        ? "正在移除肖像……"
        : busy === "pick"
          ? "正在读取数据目录里的图片……"
          : null;

  function handleClose() {
    if (busy) return;
    onClose();
  }

  function selectTab(next: PortraitVariant) {
    if (busy) return;
    setError(null);
    setTab(next);
  }

  async function applyFile(blob: Blob, filename: string, route: "upload" | "pick") {
    const target = tab;
    setBusy(route);
    setError(null);
    try {
      const stored = await uploadAvatarBlob(blob, filename);
      const res = await fetch("/api/masters/avatar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          target === "alt"
            ? { masterId: master.id, file: stored, variant: "alt" }
            : { masterId: master.id, file: stored },
        ),
      });
      const data = await readJson(res);
      const msg = errorText(data, "");
      if (!res.ok || msg) throw new Error(msg || "肖像没有保存成功。");
      onLocalPortrait(master.id, target, avatarPath(stored));
      await refreshShell();
      toast(
        target === "alt"
          ? "暗面肖像已为「" + master.name + "」点亮。"
          : "常服肖像已为「" + master.name + "」点亮。",
        "success",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "肖像没有换成功，请再试一次。");
    } finally {
      setBusy(null);
    }
  }

  async function onFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || busy || locked) return;
    const invalid = validateImage(file);
    if (invalid) {
      setError(invalid);
      return;
    }
    await applyFile(file, file.name, "upload");
  }

  async function removePortrait() {
    if (busy || locked || !currentUrl) return;
    const target = tab;
    setBusy("remove");
    setError(null);
    try {
      const res = await fetch("/api/masters/avatar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          target === "alt"
            ? { masterId: master.id, file: null, variant: "alt" }
            : { masterId: master.id, file: null },
        ),
      });
      const data = await readJson(res);
      const msg = errorText(data, "");
      if (!res.ok || msg) throw new Error(msg || "没能移除这张肖像。");
      onLocalPortrait(master.id, target, null);
      await refreshShell();
      toast("已移除「" + master.name + "」的" + (target === "alt" ? "暗面" : "常服") + "肖像。", "info");
    } catch (e) {
      setError(e instanceof Error ? e.message : "没能移除这张肖像，请再试一次。");
    } finally {
      setBusy(null);
    }
  }

  async function pickFromDataDir() {
    const bridge = typeof window !== "undefined" ? window.ngd : undefined;
    if (!bridge?.pickAvatarFromDataDir || busy || locked) return;
    setError(null);
    let picked: { canceled: boolean; name?: string; base64?: string; mime?: string; error?: string };
    try {
      picked = (await bridge.pickAvatarFromDataDir()) as {
        canceled: boolean;
        name?: string;
        base64?: string;
        mime?: string;
        error?: string;
      };
    } catch {
      setError("没能打开数据目录里的图片，请再试一次。");
      return;
    }
    if (picked.canceled) return;
    if (picked.error) {
      setError(picked.error);
      return;
    }
    if (!picked.base64) {
      setError("没有读到那张图片，请换一张。");
      return;
    }
    try {
      const dataUrl = "data:" + (picked.mime || "image/png") + ";base64," + picked.base64;
      const blob = await (await fetch(dataUrl)).blob();
      await applyFile(blob, picked.name || "portrait.png", "pick");
    } catch {
      setError("读取数据目录里的图片失败了，请换一张。");
    }
  }

  const variantWord = isAlt ? "暗面" : "常服";

  return (
    <Modal
      title="会长肖像"
      kicker="NOCTURNE PORTRAIT · 夜航肖像"
      icon={<Aperture size={19} strokeWidth={1.7} />}
      onClose={handleClose}
      width={920}
      className="ngd-mst-studio"
      footer={
        <div className="ngd-mst-studio-foot">
          <span className="ngd-mst-studio-footnote">
            图片只保存在本机数据目录，不会上传到任何第三方服务。
          </span>
          <Btn
            tone="gold"
            size="sm"
            icon={<Check size={13} strokeWidth={2} />}
            disabled={busy !== null}
            onClick={handleClose}
          >
            完成
          </Btn>
        </div>
      }
    >
      <div className="ngd-mst-studio-body">
        <div className="ngd-mst-studio-left">
          {locked ? (
            <div className="ngd-mst-lockcard" role="status">
              <span className="ngd-mst-lockseal" aria-hidden>
                <LockKeyhole size={26} strokeWidth={1.4} />
              </span>
              <span className="ngd-mst-lockkicker">SEALED · 未启封</span>
              <p className="ngd-mst-locktitle">暗面立绘还锁着</p>
              <p className="ngd-mst-locktext">
                它只在 R18 内容开启后才会显示。开启后，主厅、会长卡与这里都会换用暗面肖像。
              </p>
            </div>
          ) : (
            <div className="ngd-mst-previewwrap">
              <div className="ngd-mst-stage">
                <MasterPortrait
                  masterId={master.id}
                  name={master.name}
                  imageURL={currentUrl}
                  alt={isAlt}
                  height={396}
                />
                <div className="ngd-mst-stagecap">
                  <div className="ngd-mst-stagename" title={master.name}>
                    {master.name}
                  </div>
                  <div className="ngd-mst-stagelore" style={{ color: lore.accent }}>
                    {lore.epithet} · {lore.english}
                  </div>
                </div>
                {isAlt ? <span className="ngd-mst-stageflag">R18 · 暗面</span> : null}
              </div>
              <div className="ngd-mst-stagehint">
                <span>{currentUrl ? "当前" + variantWord + "肖像" : "星象牌兜底"}</span>
                <span>推荐竖幅 2:3 · JPG / PNG / WebP</span>
              </div>
            </div>
          )}
        </div>

        <div className="ngd-mst-studio-right">
          <div className="ngd-mst-studiotitle">
            为 <span>{master.name}</span> 选一张肖像
          </div>
          <p className="ngd-mst-studiosub">
            大幅肖像会出现在主厅右侧、会长卡与设定页。没有立绘时，金线星象牌会替你守着这盏灯。
          </p>

          <div className="ngd-mst-studiotabs" role="tablist" aria-label="肖像类型">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "normal"}
              className={cx("ngd-mst-studiotab", tab === "normal" && "is-on")}
              onClick={() => selectTab("normal")}
            >
              <ImageIcon size={13} strokeWidth={1.8} aria-hidden />
              常服
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "alt"}
              className={cx(
                "ngd-mst-studiotab",
                tab === "alt" && "is-on",
                !rpEnabled && "is-locked",
              )}
              onClick={() => selectTab("alt")}
              title={!rpEnabled ? "暗面立绘未开启：先开启 R18 内容" : "查看暗面立绘"}
            >
              {rpEnabled ? (
                <MoonStar size={13} strokeWidth={1.8} aria-hidden />
              ) : (
                <LockKeyhole size={13} strokeWidth={1.8} aria-hidden />
              )}
              暗面
              {!rpEnabled ? <span className="ngd-mst-tablock">未开启</span> : null}
            </button>
          </div>

          {busyText ? (
            <div className="ngd-mst-busyline" role="status">
              <Spinner size={12} />
              <span>{busyText}</span>
            </div>
          ) : null}

          {locked ? (
            <div className="ngd-mst-lockpane">
              <div className="ngd-mst-lockrow">
                <LockKeyhole size={16} strokeWidth={1.7} aria-hidden />
                <div>
                  <div className="ngd-mst-lockh">R18 内容尚未开启</div>
                  <p>
                    暗面立绘是可选内容，只在「设置 → 协会 → R18 内容与暗面肖像」开启后可见。现在它不会出现在任何页面，
                    也不会被常服肖像替代展示。
                  </p>
                </div>
              </div>
              <div className="ngd-mst-lockactions">
                <Btn
                  tone="rose"
                  size="sm"
                  icon={<LockKeyhole size={12} strokeWidth={1.8} />}
                  onClick={onGoSettings}
                >
                  去设置开启
                </Btn>
                <Btn tone="ghost" size="sm" onClick={() => selectTab("normal")}>
                  先看常服
                </Btn>
              </div>
            </div>
          ) : (
            <>
              <div className={cx("ngd-mst-variantrow", isAlt && "is-alt")}>
                <span className="ngd-mst-variantico" aria-hidden>
                  {isAlt ? (
                    <MoonStar size={16} strokeWidth={1.7} />
                  ) : (
                    <ImageIcon size={16} strokeWidth={1.7} />
                  )}
                </span>
                <div className="ngd-mst-varianttext">
                  <div className="ngd-mst-varianttitle">{variantWord}立绘</div>
                  <div className="ngd-mst-variantmeta">
                    {currentUrl
                      ? isAlt
                        ? "已设置 · R18 开启时优先显示"
                        : "已设置 · 常驻显示"
                      : "尚未设置 · 使用金线星象牌兜底"}
                  </div>
                </div>
                <div className="ngd-mst-variantacts">
                  <Btn
                    tone="quiet"
                    size="sm"
                    icon={<Upload size={12} strokeWidth={1.8} />}
                    loading={busy === "upload"}
                    disabled={busy !== null}
                    onClick={() => fileRef.current?.click()}
                  >
                    {currentUrl ? "更换图片" : "上传图片"}
                  </Btn>
                  {currentUrl ? (
                    <Btn
                      tone="ghost"
                      size="sm"
                      icon={<Trash2 size={12} strokeWidth={1.8} />}
                      loading={busy === "remove"}
                      disabled={busy !== null}
                      onClick={() => void removePortrait()}
                    >
                      移除
                    </Btn>
                  ) : null}
                </div>
              </div>

              <p className={cx("ngd-mst-studiohint", isAlt && "is-alt")}>
                {isAlt
                  ? "R18 已开启：暗面肖像会显示在主厅与会长卡上；关闭 R18 后自动切回常服肖像。"
                  : "暗面肖像只会在 R18 模式下展示；平时自动隐藏，不会出现在常服状态。"}
              </p>

              {hasBridge ? (
                <button
                  type="button"
                  className="ngd-mst-bridgebtn"
                  onClick={() => void pickFromDataDir()}
                  disabled={busy !== null}
                >
                  <FolderOpen size={13} strokeWidth={1.8} aria-hidden />
                  从数据目录选一张已上传过的图片
                  <ArrowRight size={12} strokeWidth={1.8} aria-hidden />
                </button>
              ) : null}

              <p className="ngd-mst-studiolegal">
                推荐竖幅 2:3 · JPG / PNG / WebP · 单张不超过 8MB。上传后的图片会压缩并保存到本机数据目录的
                avatars 文件夹，不会上传到任何第三方服务。
              </p>
            </>
          )}

          {error ? (
            <div className="ngd-mst-studio-err">
              <Notice tone="danger" onDismiss={() => setError(null)}>
                {error}
              </Notice>
            </div>
          ) : null}
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="ngd-mst-file"
        aria-hidden="true"
        tabIndex={-1}
        disabled={busy !== null}
        onChange={(e) => void onFileChange(e)}
      />
    </Modal>
  );
}
