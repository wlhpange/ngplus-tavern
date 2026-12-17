"use client";

import {
  BookOpen,
  Brain,
  History,
  House,
  ScrollText,
  Search,
  Settings,
  ShoppingBag,
  Sparkles,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useDesktop } from "./context";
import { Avatar, BrandMark } from "./ui";
import type { PageKey } from "./types";

export interface NavItem {
  page: PageKey;
  label: string;
  icon: LucideIcon;
  shortcut: string;
}

export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "会馆",
    items: [
      { page: "home", label: "主厅", icon: House, shortcut: "1" },
      { page: "quests", label: "委托告示板", icon: ScrollText, shortcut: "2" },
      { page: "character", label: "冒险者档案", icon: UserRound, shortcut: "3" },
      { page: "shop", label: "协会商店", icon: ShoppingBag, shortcut: "4" },
      { page: "skills", label: "技能星图", icon: Sparkles, shortcut: "5" },
    ],
  },
  {
    label: "秘藏",
    items: [
      { page: "worldbook", label: "世界书", icon: BookOpen, shortcut: "6" },
      { page: "memory", label: "记忆书", icon: Brain, shortcut: "7" },
      { page: "records", label: "聊天记录", icon: History, shortcut: "8" },
      { page: "masters", label: "会长们", icon: Users, shortcut: "9" },
    ],
  },
];

export default function Sidebar() {
  const { page, navigate, openSettings, activeMaster, character, masters, openPalette } = useDesktop();

  const masterName = activeMaster?.name ?? "会长";
  const avatarURL = activeMaster?.avatar ?? null;
  const level = character?.totalLevel;
  const rank = character?.rank;
  const gold = character?.gold;

  return (
    <aside className="ngd-sidebar">
      <button type="button" className="ngd-brand" onClick={() => navigate("home")} title="回到主厅">
        <BrandMark size={36} />
        <span>
          <span className="ngd-brand-name">二周目协会</span>
          <span className="ngd-brand-sub"><i /> NG+ GUILD</span>
        </span>
      </button>

      <nav className="ngd-nav" aria-label="主导航">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="ngd-navgroup">
            <div className="ngd-navlabel">{group.label}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = page === item.page;
              return (
                <button
                  key={item.page}
                  type="button"
                  className={`ngd-navitem ${active ? "is-active" : ""}`}
                  onClick={() => navigate(item.page)}
                  aria-current={active ? "page" : undefined}
                >
                  <span className="ngd-navicon"><Icon size={15} strokeWidth={active ? 1.9 : 1.6} /></span>
                  <span className="ngd-navtext">{item.label}</span>
                  <span className="ngd-navshortcut">⌘{item.shortcut}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="ngd-sidefoot">
        <button type="button" className="ngd-command" onClick={openPalette}>
          <Search size={12} strokeWidth={1.8} />
          <span>快速前往</span>
          <kbd>⌘K</kbd>
        </button>
        <button
          type="button"
          className={`ngd-side-link ${page === "settings" ? "is-active" : ""}`}
          onClick={() => openSettings("general")}
        >
          <Settings size={14} strokeWidth={1.6} />
          <span>协会设置</span>
          <kbd>⌘,</kbd>
        </button>
        <button type="button" className="ngd-profile" onClick={() => navigate("masters")} title="查看会长们">
          <Avatar name={masterName} url={avatarURL} size={38} />
          <span style={{ minWidth: 0 }}>
            <span className="ngd-profile-name" style={{ display: "block" }}>{masterName}</span>
            <span className="ngd-profile-sub"><span>Lv.{level ?? "—"}</span><span>·</span><span>{rank ?? "—"} 级</span></span>
          </span>
          <span className="ngd-profile-gold">{gold == null ? "" : `✦ ${gold}`}</span>
        </button>
        <span className="sr-only" data-masters-count={masters.length} />
      </div>
    </aside>
  );
}
