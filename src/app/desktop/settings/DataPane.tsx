"use client";

import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Database,
  FileText,
  FolderOpen,
  LoaderCircle,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { useDesktop } from "../context";
import { Badge, Kicker } from "../ui";
import { Banner, PaneHead } from "./shared";

const DATA_ROOT = "~/Library/Application Support/NgPlusGuild";

interface PathRow {
  key: string;
  title: string;
  desc: string;
  path: string;
  openKind: "data" | "logs";
  icon: LucideIcon;
}

const PATH_ROWS: PathRow[] = [
  {
    key: "data",
    title: "数据目录",
    desc: "SQLite、肖像、背景与配图",
    path: `${DATA_ROOT}/data`,
    openKind: "data",
    icon: FolderOpen,
  },
  {
    key: "db",
    title: "数据库",
    desc: "ngplus.db · 单文件 SQLite",
    path: `${DATA_ROOT}/data/ngplus.db`,
    openKind: "data",
    icon: Database,
  },
  {
    key: "logs",
    title: "后端日志",
    desc: "backend.log · 本地服务输出",
    path: `${DATA_ROOT}/logs/backend.log`,
    openKind: "logs",
    icon: FileText,
  },
];

const APP_INFO: { label: string; value: string; mono?: boolean }[] = [
  { label: "版本", value: "2.0.0", mono: true },
  { label: "外壳", value: "Electron · React 桌面渲染层" },
  { label: "本地服务", value: "Next.js · 仅本机回环" },
  { label: "数据", value: "单用户 · 不上传" },
  { label: "许可", value: "PolyForm Noncommercial 1.0.0", mono: true },
];

const BACKUP_STEPS: { title: string; text: string }[] = [
  { title: "完全退出协会", text: "等本地服务停下，避免数据库写到一半时被复制。" },
  { title: "复制整个数据目录", text: "包含 ngplus.db、会长头像、聊天背景与暗面时刻等图片；备份时整个文件夹一起拷走。" },
  { title: "换机时放回原处", text: "把目录放回同样的位置，再打开协会即可接着用。" },
];

export default function DataPane() {
  const { toast } = useDesktop();
  const [hasBridge, setHasBridge] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    setHasBridge(typeof window !== "undefined" && typeof window.ngd?.openPath === "function");
  }, []);

  async function openRow(row: PathRow) {
    if (!hasBridge || opening) return;
    const bridge = window.ngd;
    if (!bridge?.openPath) {
      toast("当前环境读不到桌面桥接，无法打开访达。", "info");
      return;
    }
    setOpening(row.key);
    try {
      await bridge.openPath(row.openKind);
      if (row.key === "db") {
        toast("已打开数据目录；数据库文件是其中的 ngplus.db。", "info");
      }
    } catch {
      toast("没能打开这个位置，请稍后再试。", "error");
    } finally {
      setOpening(null);
    }
  }

  return (
    <div className="ngd-set-pane ngd-set-data">
      <PaneHead
        kicker="THE LEDGER ROOM"
        title="数据与备份"
        lead="所有数据都在本机的一个文件夹里：SQLite 数据库、会长头像、聊天背景与暗面时刻等图片。备份时把整个文件夹拷走即可；删掉它等于清档。"
        right={<Badge tint="aqua" icon={<ShieldCheck size={10} strokeWidth={1.9} />}>仅存本机</Badge>}
      />

      <section className="ngd-panel ngd-set-card" aria-labelledby="ngd-set-files-title">
        <header className="ngd-set-cardhead">
          <div>
            <Kicker text="LOCAL FILES" />
            <h2 id="ngd-set-files-title" className="ngd-set-cardtitle">本机文件</h2>
          </div>
          <Badge tint={hasBridge ? "aqua" : "muted"}>{hasBridge ? "访达可打开" : "网页预览"}</Badge>
        </header>
        <div className="ngd-set-pathlist">
          {PATH_ROWS.map((row) => {
            const Icon = row.icon;
            return (
              <button
                key={row.key}
                type="button"
                className="ngd-set-pathrow"
                onClick={() => void openRow(row)}
                disabled={!hasBridge || opening !== null}
                title={hasBridge ? `在访达中打开${row.title}` : "请在桌面应用中打开"}
              >
                <span className="ngd-set-pathicon" aria-hidden><Icon size={15} strokeWidth={1.7} /></span>
                <span className="ngd-set-pathtext">
                  <span className="ngd-set-pathtitle">
                    {row.title}
                    <em>{row.desc}</em>
                  </span>
                  <span className="ngd-set-pathvalue">{row.path}</span>
                </span>
                {opening === row.key ? (
                  <LoaderCircle size={14} className="ngd-spin ngd-set-patharrow" aria-hidden />
                ) : (
                  <ArrowUpRight size={14} strokeWidth={1.8} className="ngd-set-patharrow" aria-hidden />
                )}
              </button>
            );
          })}
        </div>
        {hasBridge ? (
          <p className="ngd-set-note">点击任意路径，会在访达中打开对应位置；数据库一行会打开它所在的数据目录。</p>
        ) : (
          <Banner tone="info">
            当前是网页预览，读不到桌面桥接，目录入口已禁用。在桌面应用里点击任意路径，即可在访达中打开对应位置。
          </Banner>
        )}
      </section>

      <div className="ngd-set-datagrid">
        <section className="ngd-panel ngd-set-card" aria-labelledby="ngd-set-appinfo-title">
          <header>
            <Kicker text="THE GUILD" />
            <h3 id="ngd-set-appinfo-title" className="ngd-set-h3">应用信息</h3>
          </header>
          <dl className="ngd-set-inforows">
            {APP_INFO.map((item) => (
              <div key={item.label} className="ngd-set-inforow-line">
                <dt>{item.label}</dt>
                <dd className={item.mono ? "is-mono" : undefined}>{item.value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="ngd-panel ngd-set-card" aria-labelledby="ngd-set-backup-title">
          <header>
            <Kicker text="THE LEDGER" tint="var(--n-aqua)" />
            <h3 id="ngd-set-backup-title" className="ngd-set-h3">备份清单</h3>
          </header>
          <ol className="ngd-set-steps">
            {BACKUP_STEPS.map((step, i) => (
              <li key={step.title}>
                <span className="ngd-set-stepnum" aria-hidden>{i + 1}</span>
                <span className="ngd-set-steptext">
                  <b>{step.title}</b>
                  <span>{step.text}</span>
                </span>
              </li>
            ))}
          </ol>
          <p className="ngd-set-note">
            备份数据目录不会带走本机 Key（env.local）；换机后请在「模型与渠道」重新填写。删除数据目录前，请确认已经另存了一份可用的备份。
          </p>
        </section>
      </div>

      <div className="ngd-set-footnote">
        <ShieldCheck size={12} strokeWidth={1.8} aria-hidden />
        <span>所有内容只保存在这台电脑上；协会不会上传你的档案、对话或 Key。</span>
      </div>
    </div>
  );
}
