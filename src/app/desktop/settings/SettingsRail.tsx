"use client";

import { Cpu, Database, Image as ImageIcon, ScrollText, type LucideIcon } from "lucide-react";
import { useDesktop } from "../context";
import type { SettingsTab } from "../types";
import { cx } from "../ui";

interface TabDef {
  key: SettingsTab;
  label: string;
  sub: string;
  icon: LucideIcon;
}

const TABS: TabDef[] = [
  { key: "general", label: "协会", sub: "偏好 · 字号 · 冒险者卡", icon: ScrollText },
  { key: "model", label: "模型与渠道", sub: "DeepSeek / Go / 自定义", icon: Cpu },
  { key: "image", label: "配图与暗面", sub: "mflux / Venice · 锁脸", icon: ImageIcon },
  { key: "data", label: "数据与备份", sub: "目录 · 备份 · 应用", icon: Database },
];

export default function SettingsRail() {
  const { settingsTab, setSettingsTab } = useDesktop();
  return (
    <nav className="ngd-panel ngd-set-rail" role="tablist" aria-orientation="vertical" aria-label="设置分区">
      <div className="ngd-set-railhead">CHAPTERS · 章程</div>
      {TABS.map((tab) => {
        const Icon = tab.icon;
        const on = settingsTab === tab.key;
        return (
          <button
            key={tab.key}
            id={`ngd-set-tab-${tab.key}`}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls="ngd-set-panel"
            className={cx("ngd-set-tab", on && "is-on")}
            onClick={() => setSettingsTab(tab.key)}
          >
            <span className="ngd-set-tabicon" aria-hidden><Icon size={15} strokeWidth={on ? 1.9 : 1.6} /></span>
            <span className="ngd-set-tabtext">
              <span className="ngd-set-tabtitle">{tab.label}</span>
              <span className="ngd-set-tabsub">{tab.sub}</span>
            </span>
          </button>
        );
      })}
      <div className="ngd-set-railfoot">
        <span>协会章程里藏着一些旧纸页。</span>
        <span>NG+ GUILD · NOCTURNE</span>
      </div>
    </nav>
  );
}
