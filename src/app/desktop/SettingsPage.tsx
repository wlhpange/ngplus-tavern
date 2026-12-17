"use client";

import { useState } from "react";
import { Cpu, RotateCw, ScrollText, Sparkles } from "lucide-react";
import { useDesktop } from "./context";
import { Badge, Btn, EmptyState, PageShell } from "./ui";
import SettingsRail from "./settings/SettingsRail";
import GeneralPane from "./settings/GeneralPane";
import ModelPane from "./settings/ModelPane";
import ImagePane from "./settings/ImagePane";
import DataPane from "./settings/DataPane";
import "./SettingsPage.css";

export default function SettingsPage() {
  const { settings, settingsTab, refreshShell } = useDesktop();
  const [reloading, setReloading] = useState(false);

  async function reload() {
    if (reloading) return;
    setReloading(true);
    try {
      await refreshShell();
    } finally {
      setReloading(false);
    }
  }

  return (
    <PageShell
      kicker="THE PREFERENCES · 设置"
      title="协会章程"
      subtitle="会长与酒馆的规矩都在这。所有偏好只在本机保存。"
      actions={
        settings ? (
          <div className="ngd-set-headbadges">
            <Badge tint="gold" icon={<Sparkles size={10} strokeWidth={1.9} />}>v2.0.0</Badge>
            <Badge
              tint={settings.hasKey ? "success" : "muted"}
              icon={<Cpu size={10} strokeWidth={1.9} />}
            >
              {settings.hasKey ? "模型已配置" : "模型未配置"}
            </Badge>
          </div>
        ) : undefined
      }
      bodyClassName="ngd-set-body"
    >
      {settings ? (
        <>
          <SettingsRail />
          <div
            className="ngd-set-panes ngd-scroll"
            id="ngd-set-panel"
            role="tabpanel"
            aria-labelledby={`ngd-set-tab-${settingsTab}`}
          >
            {settingsTab === "general" ? <GeneralPane initial={settings} /> : null}
            {settingsTab === "model" ? <ModelPane initial={settings} /> : null}
            {settingsTab === "image" ? <ImagePane initial={settings} /> : null}
            {settingsTab === "data" ? <DataPane /> : null}
          </div>
        </>
      ) : (
        <div className="ngd-set-missing">
          <EmptyState
            icon={<ScrollText size={22} strokeWidth={1.7} />}
            title="还没读到协会章程"
            text="本地服务可能还在打盹。稍等片刻再翻开，或者重新读取一次。"
            action={
              <Btn
                tone="gold"
                icon={<RotateCw size={12} strokeWidth={1.9} />}
                loading={reloading}
                onClick={() => void reload()}
              >
                重新读取
              </Btn>
            }
          />
        </div>
      )}
    </PageShell>
  );
}
