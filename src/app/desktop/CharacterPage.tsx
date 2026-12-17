"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  Award,
  BadgeCheck,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Coins,
  Download,
  FileText,
  Gift,
  LoaderCircle,
  Lock,
  ReceiptText,
  RefreshCw,
  ScrollText,
  ShoppingBag,
  Sparkles,
  Swords,
  Table2,
  TrendingUp,
  TriangleAlert,
} from "lucide-react";
import { ATTR_LABEL, ATTR_ORDER, KIND_LABEL, itemDisplay } from "@/lib/labels";
import { useDesktop } from "./context";
import type { CharacterData } from "./types";
import {
  Badge,
  Btn,
  EmptyState,
  Kicker,
  PageShell,
  ProgressBar,
  Spinner,
  cx,
} from "./ui";
import "./CharacterPage.css";

// ----------------------------------------------------------------------------
// Types & constants
// ----------------------------------------------------------------------------

interface SettlementRecord {
  id: string;
  kind: string;
  questTitle: string | null;
  completionRatio: number | null;
  xpAwarded: number;
  goldAwarded: number;
  attrSplit: Record<string, number>;
  adjustments: Record<string, unknown> | null;
  createdAt: number;
}

interface SettlementsResponse {
  settlements?: SettlementRecord[];
  hasMore?: boolean;
  nextBefore?: number | null;
}

/** 月账单类型筛选：kinds 参数可逗号多选，与旧 Web 面板一致。 */
const BILL_FILTERS: { key: string; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "quest_complete,mainline_complete", label: "委托" },
  { key: "review_adjustment", label: "复核" },
  { key: "purchase", label: "购买" },
  { key: "gift", label: "赠送" },
  { key: "skill_purchase", label: "技能" },
  { key: "title_grant", label: "称号" },
];

/** 六维分类色：优先用原面板 token，缺失时回退到原面板配色（数据编码专用）。 */
const ATTR_COLOR: Record<string, string> = {
  vitality: "var(--attr-vitality, #E2795E)",
  mind: "var(--attr-mind, #6FA6D8)",
  willpower: "var(--attr-will, #A98BE8)",
  wealth: "var(--attr-wealth, #D9B061)",
  social: "var(--attr-social, #D98FB5)",
  creativity: "var(--attr-create, #5FD8C4)",
};

const TITLE_LABEL: Record<string, string> = {
  streak_7: "七日不熄",
  first_gold: "第一桶金",
};

const RADAR_W = 340;
const RADAR_H = 300;
const RADAR_CX = 170;
const RADAR_CY = 150;
const RADAR_R = 86;
const RADAR_LABEL_R = 114;

// ----------------------------------------------------------------------------
// Small helpers
// ----------------------------------------------------------------------------

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("zh-CN");
}

function signed(n: number): string {
  return `${n > 0 ? "+" : ""}${fmtInt(n)}`;
}

function fmtBillTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtFullTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtDay(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
}

function todayStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function weekLabel(week: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(week);
  return m ? `${m[2]}.${m[3]} 当周` : week;
}

/** 称号 key 兜底显示：数据库还有 rank_x、attr_x 等程序化授予的 key，不能原样暴露。 */
function titleDisplay(key: string): string {
  if (TITLE_LABEL[key]) return TITLE_LABEL[key];
  if (key.startsWith("rank_")) return `突破徽记 · ${key.slice(5).toUpperCase()}`;
  const attrMatch = /^attr_([a-z]+)_(\d+)$/.exec(key);
  if (attrMatch) {
    return `${ATTR_LABEL[attrMatch[1]] ?? attrMatch[1]} Lv${attrMatch[2]}`;
  }
  return key.replaceAll("_", " ");
}

/** 称号章内字符：段位称号显示段位字母，其余取标签首字。 */
function titleSeal(key: string, label: string): string {
  if (key.startsWith("rank_")) return key.slice(5, 6).toUpperCase();
  return label.slice(0, 1);
}

function downloadTextFile(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function kindIcon(kind: string) {
  switch (kind) {
    case "purchase":
      return <ShoppingBag size={14} strokeWidth={1.8} aria-hidden />;
    case "gift":
      return <Gift size={14} strokeWidth={1.8} aria-hidden />;
    case "review_adjustment":
      return <BadgeCheck size={14} strokeWidth={1.8} aria-hidden />;
    case "skill_purchase":
      return <Sparkles size={14} strokeWidth={1.8} aria-hidden />;
    case "title_grant":
      return <Award size={14} strokeWidth={1.8} aria-hidden />;
    case "weekly_boss":
      return <Swords size={14} strokeWidth={1.8} aria-hidden />;
    case "mainline_complete":
      return <BookOpen size={14} strokeWidth={1.8} aria-hidden />;
    case "level_up":
      return <TrendingUp size={14} strokeWidth={1.8} aria-hidden />;
    case "achievement":
      return <Award size={14} strokeWidth={1.8} aria-hidden />;
    default:
      return <ScrollText size={14} strokeWidth={1.8} aria-hidden />;
  }
}

// ----------------------------------------------------------------------------
// Rank seal
// ----------------------------------------------------------------------------

function RankSeal({ rank }: { rank: string }) {
  return (
    <div className="ch-seal" role="img" aria-label={`当前评级 ${rank}`}>
      <span className="ch-seal-ring" aria-hidden />
      <span className="ch-seal-dash" aria-hidden />
      <span className="ch-seal-letter" aria-hidden>
        {rank}
      </span>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Radar chart (SVG, six attributes)
// ----------------------------------------------------------------------------

function radarPoint(i: number, ratio: number): [number, number] {
  const angle = (Math.PI * 2 * i) / 6 - Math.PI / 2;
  return [RADAR_CX + Math.cos(angle) * RADAR_R * ratio, RADAR_CY + Math.sin(angle) * RADAR_R * ratio];
}

function radarRing(ratio: number): string {
  return Array.from({ length: 6 }, (_, i) => radarPoint(i, ratio).join(",")).join(" ");
}

const RADAR_ANCHORS = ["middle", "start", "start", "middle", "end", "end"] as const;

function RadarChart({ data }: { data: CharacterData }) {
  const values = ATTR_ORDER.map((key) => ({
    key,
    label: ATTR_LABEL[key] ?? key,
    level: data.attrs[key]?.level ?? 1,
  }));
  // 以当前最高维为满格（下限 5 级，避免早期图形缩成一点）；顶点仍写真实等级。
  const maxLevel = Math.max(5, ...values.map((v) => v.level));
  const dataPoints = values.map((v, i) => radarPoint(i, Math.min(1, v.level / maxLevel)));
  const polygon = dataPoints.map((p) => p.join(",")).join(" ");
  const summary = values.map((v) => `${v.label} ${v.level} 级`).join("，");

  return (
    <div className="ch-radar-wrap">
      <svg
        className="ch-radar-svg"
        viewBox={`0 0 ${RADAR_W} ${RADAR_H}`}
        role="img"
        aria-label={`六维属性雷达图：${summary}`}
      >
        {[0.25, 0.5, 0.75, 1].map((r) => (
          <polygon key={r} points={radarRing(r)} className={cx("ch-radar-ring", r === 1 && "is-outer")} />
        ))}
        {values.map((v, i) => {
          const [x, y] = radarPoint(i, 1);
          return <line key={v.key} x1={RADAR_CX} y1={RADAR_CY} x2={x} y2={y} className="ch-radar-axis" />;
        })}
        <polygon points={polygon} className="ch-radar-area" />
        {dataPoints.map(([x, y], i) => (
          <g key={values[i].key}>
            <circle cx={x} cy={y} r={6} className="ch-radar-halo" style={{ fill: ATTR_COLOR[values[i].key] }} />
            <circle cx={x} cy={y} r={2.8} style={{ fill: ATTR_COLOR[values[i].key] }} />
          </g>
        ))}
        <circle cx={RADAR_CX} cy={RADAR_CY} r={30} className="ch-radar-hub" />
        <text x={RADAR_CX} y={RADAR_CY - 3} textAnchor="middle" dominantBaseline="middle" className="ch-radar-center">
          Lv.{data.totalLevel}
        </text>
        <text x={RADAR_CX} y={RADAR_CY + 14} textAnchor="middle" dominantBaseline="middle" className="ch-radar-caption">
          星图
        </text>
        {values.map((v, i) => {
          const [x, y] = radarPoint(i, RADAR_LABEL_R / RADAR_R);
          return (
            <text
              key={v.key}
              x={x}
              y={y}
              textAnchor={RADAR_ANCHORS[i]}
              dominantBaseline="middle"
              className="ch-radar-label"
            >
              <tspan x={x} dy="-7" className="ch-radar-labelname">
                {v.label}
              </tspan>
              <tspan x={x} dy="14" className="ch-radar-labelval" style={{ fill: ATTR_COLOR[v.key] }}>
                {v.level}
              </tspan>
            </text>
          );
        })}
      </svg>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Hero card
// ----------------------------------------------------------------------------

function HeroCard({
  data,
  onShop,
  onSkills,
}: {
  data: CharacterData;
  onShop: () => void;
  onSkills: () => void;
}) {
  const levelRatio = Math.max(0, Math.min(1, 1 - data.xpToNextLevel / Math.max(1, data.nextLevelXpRequired)));
  const currentIndex = data.ranks.findIndex((r) => r.rank === data.rankBadge.current);
  const next = data.rankBadge.next;

  return (
    <section className="ngd-panel ngd-panel-gold ch-hero" aria-label="英雄档案">
      <div className="ch-hero-main">
        <div className="ch-hero-topline">
          <Kicker text="ADVENTURER RECORD" />
          <span className="ch-cert">
            <BadgeCheck size={12} strokeWidth={1.8} aria-hidden />
            协会账本认证
          </span>
        </div>

        <div className="ch-hero-id">
          <RankSeal rank={data.rankBadge.current} />
          <div className="ch-hero-level">
            <div className="ch-hero-lvline">
              <span className="ch-lv">Lv.{data.totalLevel}</span>
              <span className="ch-lvnote">
                距下一级 <b>{fmtInt(data.xpToNextLevel)}</b> XP
              </span>
            </div>
            <div className="ch-hero-xp">
              <ProgressBar value={levelRatio} tint="var(--n-gold)" height={6} />
              <span className="ch-hero-pct">{Math.round(levelRatio * 100)}%</span>
            </div>
            <p className="ch-hero-tagline">
              <span>{data.rankBadge.current} 级冒险者</span>
              <i aria-hidden />
              <span>累计 {fmtInt(data.totalXp)} XP</span>
              <i aria-hidden />
              <span>已获 {data.titles.filter((t) => !t.startsWith("ach_")).length} 枚称号</span>
            </p>
          </div>
        </div>

        <div className="ch-ranktrail">
          <div className="ch-rankrow" role="img" aria-label={`评级轨：当前 ${data.rankBadge.current} 级`}>
            {data.ranks.map((r, i) => {
              const active = r.rank === data.rankBadge.current;
              const passed = currentIndex >= 0 && i < currentIndex;
              return (
                <span
                  key={r.rank}
                  className={cx("ch-rankchip", active && "is-active", passed && "is-passed")}
                  title={`${r.rank} 级 · Lv.${r.minLevel} 起`}
                >
                  <b>{r.rank}</b>
                  <em>Lv.{r.minLevel}</em>
                </span>
              );
            })}
          </div>
          <p className="ch-breakline">
            <TrendingUp size={12} strokeWidth={1.8} aria-hidden />
            {next ? (
              <span>
                下一次突破：<b>{data.rankBadge.current}</b>
                <ChevronRight size={10} strokeWidth={2.2} aria-hidden />
                <b className="is-next">{next.rank}</b>（还需 {next.levelsNeeded} 级）
              </span>
            ) : (
              <span>
                已达最高评级 <b className="is-next">S</b> · 突破圆满
              </span>
            )}
          </p>
        </div>
      </div>

      <aside className="ch-hero-aside" aria-label="金币与本月统计">
        <div className="ch-goldblock">
          <span className="ch-asidelabel">
            <Coins size={11} strokeWidth={1.8} aria-hidden /> 金币
          </span>
          <strong className="ch-goldnum">{fmtInt(data.gold)}</strong>
        </div>

        <div className="ch-monthblock">
          <span className="ch-asidelabel">本月</span>
          <div className="ch-monthgrid">
            <div>
              <strong>+{fmtInt(data.monthSummary.xp)}</strong>
              <span>XP</span>
            </div>
            <div>
              <strong>{signed(data.monthSummary.gold)}</strong>
              <span>金币</span>
            </div>
            <div>
              <strong>{fmtInt(data.monthSummary.count)}</strong>
              <span>笔流水</span>
            </div>
          </div>
        </div>

        <div className="ch-hero-actions">
          <Btn tone="gold" size="sm" icon={<ShoppingBag size={13} strokeWidth={1.9} aria-hidden />} onClick={onShop}>
            去商店
          </Btn>
          <Btn
            tone="quiet"
            size="sm"
            icon={<Sparkles size={13} strokeWidth={1.9} aria-hidden />}
            onClick={onSkills}
          >
            技能树 · {data.skillSummary.owned}/{data.skillSummary.total}
          </Btn>
        </div>
      </aside>
    </section>
  );
}

// ----------------------------------------------------------------------------
// Radar card
// ----------------------------------------------------------------------------

function RadarCard({ data }: { data: CharacterData }) {
  return (
    <article className="ngd-panel ch-card ch-radarcard" aria-labelledby="ch-radar-title">
      <div className="ch-cardhead">
        <div className="ch-cardhead-main">
          <Kicker text="CONSTELLATION" tint="var(--n-aqua)" />
          <h2 className="ch-cardtitle" id="ch-radar-title">
            属性星图
          </h2>
        </div>
        <span className="ch-cardmeta">六维 · 雷达</span>
      </div>
      <RadarChart data={data} />
      <p className="ch-radarnote">星轨依当前最高维度等比铺开，每个顶点写着它此刻的等级。</p>
    </article>
  );
}

// ----------------------------------------------------------------------------
// Attribute bars
// ----------------------------------------------------------------------------

function AttrsCard({ attrs }: { attrs: CharacterData["attrs"] }) {
  return (
    <article className="ngd-panel ch-card ch-attrs" aria-labelledby="ch-attrs-title">
      <div className="ch-cardhead">
        <div className="ch-cardhead-main">
          <Kicker text="ATTRIBUTES" tint="var(--n-gold)" />
          <h2 className="ch-cardtitle" id="ch-attrs-title">
            属性条
          </h2>
        </div>
        <span className="ch-cardmeta">六维等级</span>
      </div>
      <div className="ch-attrlist">
        {ATTR_ORDER.map((key) => {
          const a = attrs[key];
          if (!a) return null;
          const required = a.level * 100 + 50;
          const ratio = Math.max(0, Math.min(1, 1 - a.xpToNext / Math.max(1, required)));
          return (
            <div
              className="ch-attrrow"
              key={key}
              title={`累计 ${fmtInt(a.xp)} XP · 距下一级还差 ${fmtInt(a.xpToNext)} XP`}
            >
              <span
                className="ch-attrdot"
                style={{ "--ch-attr": ATTR_COLOR[key] } as CSSProperties}
                aria-hidden
              />
              <span className="ch-attrname">{ATTR_LABEL[key] ?? key}</span>
              <span className="ch-attrlv">Lv.{a.level}</span>
              <ProgressBar value={ratio} tint={ATTR_COLOR[key]} height={5} />
              <span className="ch-attrdiff">差 {fmtInt(a.xpToNext)}</span>
            </div>
          );
        })}
      </div>
      <div className="ch-attrs-foot">
        <p>属性等级来自委托的结算分流；六维不会单独升级，它只负责记住你走过的路。</p>
      </div>
    </article>
  );
}

// ----------------------------------------------------------------------------
// Weekly hunt
// ----------------------------------------------------------------------------

function WeeklyCard({ boss }: { boss: CharacterData["weeklyBoss"] }) {
  const ratio = Math.max(0, Math.min(1, boss.progress / Math.max(1, boss.target)));
  const pct = Math.round(ratio * 100);
  const shortName = boss.name.replace(/^本周讨伐[：:]\s*/, "") || boss.name;
  const rewardItem = boss.reward.item_count > 0 ? itemDisplay(boss.reward.item) : "";

  return (
    <article className="ngd-panel ch-card ch-weekly" aria-labelledby="ch-weekly-title">
      <div className="ch-cardhead">
        <div className="ch-cardhead-main">
          <Kicker text="WEEKLY HUNT" tint="var(--n-violet)" />
          <h2 className="ch-cardtitle" id="ch-weekly-title">
            每周讨伐
          </h2>
        </div>
        <Badge tint={boss.claimed ? "gold" : "muted"}>
          {boss.claimed ? "已达成" : `${boss.progress}/${boss.target}`}
        </Badge>
      </div>

      <div className="ch-weekly-body">
        <span className="ch-weekly-orb" aria-hidden>
          <Swords size={18} strokeWidth={1.6} />
        </span>
        <div className="ch-weekly-text">
          <h3 className="ch-weekly-name">{shortName}</h3>
          <p className="ch-weekly-desc">{boss.desc}</p>
        </div>
      </div>

      <div className="ch-weekly-meter">
        <div className="ch-weekly-numbers">
          <span className="ch-weekly-progress">
            <b>{boss.progress}</b>
            <i>/ {boss.target}</i>
          </span>
          <span className="ch-weekly-pct">{pct}%</span>
        </div>
        <ProgressBar value={ratio} tint={boss.claimed ? "var(--n-gold)" : "var(--n-violet)"} height={5} />
      </div>

      {boss.target > 0 && boss.target <= 12 ? (
        <div className="ch-weekly-steps">
          {Array.from({ length: boss.target }, (_, i) => (
            <span
              key={i}
              className={cx("ch-weekly-step", i < boss.progress && "is-on")}
              title={`第 ${i + 1} 次${i < boss.progress ? " · 已达成" : " · 未达成"}`}
            >
              {i < boss.progress ? <Check size={10} strokeWidth={2.6} aria-hidden /> : i + 1}
            </span>
          ))}
        </div>
      ) : null}

      <div className="ch-weekly-reward">
        <Gift size={12} strokeWidth={1.8} aria-hidden />
        <span>
          奖励：{fmtInt(boss.reward.gold)} 金币
          {rewardItem ? ` + ${rewardItem} ×${boss.reward.item_count}` : ""}（达标自动入袋）
        </span>
      </div>

      <p className="ch-weekly-foot">
        <span>{weekLabel(boss.week)}</span>
        <i aria-hidden />
        <span>每周一凌晨重置</span>
      </p>
    </article>
  );
}

// ----------------------------------------------------------------------------
// Achievements
// ----------------------------------------------------------------------------

type Achievement = CharacterData["achievements"][number];

const AchCard = memo(function AchCard({ a }: { a: Achievement }) {
  return (
    <div
      className={cx("ch-achitem", a.owned ? "is-owned" : "is-locked", a.hidden && !a.owned && "is-hidden")}
      title={a.owned ? `已获得 · ${a.name}` : a.hidden ? "隐藏成就 · 达成后揭晓" : "尚未达成"}
    >
      <span className="ch-achicon" aria-hidden>
        {a.owned ? <Sparkles size={12} strokeWidth={1.9} /> : <Lock size={11} strokeWidth={1.8} />}
      </span>
      <div className="ch-achtext">
        <p className="ch-achname">{a.name}</p>
        <p className="ch-achdesc">{a.desc}</p>
        {a.owned && a.unlockedAt ? <span className="ch-achdate">{fmtDay(a.unlockedAt)} 解锁</span> : null}
      </div>
      {a.owned ? (
        <span className="ch-achcheck">
          <Check size={12} strokeWidth={2.2} aria-hidden />
          <span className="ch-sr">已获得</span>
        </span>
      ) : null}
    </div>
  );
});

function AchievementsCard({ data }: { data: CharacterData }) {
  const { achievements, achievementSummary } = data;
  const ratio = achievementSummary.total > 0 ? achievementSummary.owned / achievementSummary.total : 0;

  return (
    <article className="ngd-panel ch-card ch-ach" aria-labelledby="ch-ach-title">
      <div className="ch-cardhead">
        <div className="ch-cardhead-main">
          <Kicker text="CODEX" tint="var(--n-gold)" />
          <h2 className="ch-cardtitle" id="ch-ach-title">
            图鉴
          </h2>
        </div>
        <div className="ch-achprogress">
          <span className="ch-achcount">
            <b>{achievementSummary.owned}</b> / {achievementSummary.total}
          </span>
          <ProgressBar value={ratio} tint="var(--n-gold)" height={3} />
        </div>
      </div>
      <p className="ch-achnote">每一枚印记都由账本作证。未达成的条目保留位置；隐藏成就将在达成后揭晓。</p>
      {achievements.length === 0 ? (
        <p className="ch-emptyline">图鉴还没有条目。</p>
      ) : (
        <div className="ch-achgrid">
          {achievements.map((a) => (
            <AchCard key={a.key} a={a} />
          ))}
        </div>
      )}
    </article>
  );
}

// ----------------------------------------------------------------------------
// Titles + skill summary
// ----------------------------------------------------------------------------

function TitlesCard({
  titles,
  skills,
}: {
  titles: string[];
  skills: CharacterData["skillSummary"];
}) {
  const honourTitles = titles.filter((t) => !t.startsWith("ach_"));
  const pips = Math.max(0, skills.total);

  return (
    <article className="ngd-panel ch-card ch-titles" aria-labelledby="ch-titles-title">
      <div className="ch-cardhead">
        <div className="ch-cardhead-main">
          <Kicker text="HONOURS" tint="var(--n-gold)" />
          <h2 className="ch-cardtitle" id="ch-titles-title">
            称号
          </h2>
        </div>
        <span className="ch-cardmeta">{honourTitles.length} 枚</span>
      </div>
      {honourTitles.length === 0 ? (
        <p className="ch-emptyline">还没有称号。完成委托、保持连击，协会会为你授勋。</p>
      ) : (
        <div className="ch-titlegrid">
          {honourTitles.map((t) => {
            const label = titleDisplay(t);
            return (
              <div className="ch-titleitem" key={t} title={label}>
                <span className="ch-titleseal" aria-hidden>
                  {titleSeal(t, label)}
                </span>
                <span className="ch-titlename">{label}</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="ch-skills">
        <div className="ch-skills-head">
          <span className="ch-skills-label">
            <Sparkles size={12} strokeWidth={1.8} aria-hidden /> 技能树
          </span>
          <span className="ch-skills-count">
            <b>{skills.owned}</b> / {skills.total}
          </span>
        </div>
        <div className="ch-skillpips" aria-hidden>
          {Array.from({ length: pips }, (_, i) => (
            <i key={i} className={cx(i < skills.owned && "is-on")} />
          ))}
        </div>
        <p className="ch-skills-note">
          已点亮 {skills.owned} / {skills.total} 项，点亮后一直在结算里生效。
        </p>
      </div>
    </article>
  );
}

// ----------------------------------------------------------------------------
// Ledger
// ----------------------------------------------------------------------------

const BillRow = memo(function BillRow({ s }: { s: SettlementRecord }) {
  const kindLabel = KIND_LABEL[s.kind] ?? s.kind;
  const title = s.questTitle || kindLabel;
  const adjustments = s.adjustments ?? {};
  const reason = typeof adjustments.reason === "string" ? adjustments.reason : null;
  const itemKey = typeof adjustments.item_key === "string" ? adjustments.item_key : null;
  const ratio = s.completionRatio;
  const attrEntries = Object.entries(s.attrSplit ?? {});
  const isSpend = s.goldAwarded < 0 || s.xpAwarded < 0;
  const noNumbers = s.xpAwarded === 0 && s.goldAwarded === 0 && attrEntries.length === 0;

  return (
    <li className="ch-billrow">
      <span className={cx("ch-billicon", isSpend ? "is-spend" : "is-gain")} aria-hidden>
        {kindIcon(s.kind)}
      </span>
      <div className="ch-billmain">
        <div className="ch-billtitleline">
          <span className="ch-billtitle">{title}</span>
          {title !== kindLabel ? <span className="ch-billkind">{kindLabel}</span> : null}
          {ratio != null && ratio < 1 ? (
            <span className="ch-billratio">完成度 {Math.round(ratio * 100)}%</span>
          ) : null}
        </div>
        <div className="ch-billmeta">
          {s.xpAwarded !== 0 ? (
            <span className={cx("ch-billxp", s.xpAwarded < 0 && "is-neg")}>{signed(s.xpAwarded)} XP</span>
          ) : null}
          {s.goldAwarded !== 0 ? (
            <span className={cx("ch-billgold", s.goldAwarded < 0 && "is-neg")}>{signed(s.goldAwarded)} 金币</span>
          ) : null}
          {attrEntries.map(([k, v]) => (
            <span key={k} className={cx("ch-billattr", v < 0 && "is-neg")}>
              <i aria-hidden style={{ "--ch-attr": ATTR_COLOR[k] ?? "var(--n-faint)" } as CSSProperties} />
              {ATTR_LABEL[k] ?? k} {signed(v)}
            </span>
          ))}
          {noNumbers ? <span className="ch-billattr">无数值变动</span> : null}
        </div>
        {reason ? (
          <p className="ch-billnote">
            <span>{s.kind === "review_adjustment" ? "复核理由" : "备注"}</span>
            {reason}
          </p>
        ) : null}
        {itemKey ? (
          <p className="ch-billnote ch-billitem">
            <span>{s.kind === "purchase" ? "购入" : s.kind === "gift" ? "送出" : "物品"}</span>
            {itemDisplay(itemKey)}
          </p>
        ) : null}
      </div>
      <time className="ch-billtime" dateTime={new Date(s.createdAt).toISOString()} title={fmtFullTime(s.createdAt)}>
        {fmtBillTime(s.createdAt)}
      </time>
    </li>
  );
});

interface BillCardProps {
  summary: CharacterData["monthSummary"];
  bill: SettlementRecord[] | null;
  kind: string;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  onKind: (kind: string) => void;
  onLoadMore: () => void;
  onRetry: () => void;
}

function BillSkeleton() {
  return (
    <div className="ch-billskel" role="status" aria-live="polite">
      <div aria-hidden>
        {Array.from({ length: 5 }, (_, i) => (
          <div className="ch-billskelrow" key={i}>
            <span className="ch-skel ch-skel-orb" />
            <div className="ch-skel-lines">
              <span className="ch-skel ch-skel-line" style={{ width: `${54 - i * 7}%` }} />
              <span className="ch-skel ch-skel-line is-short" />
            </div>
            <span className="ch-skel ch-skel-time" />
          </div>
        ))}
      </div>
      <div className="ch-skel-loading">
        <Spinner size={14} label="正在翻账本……" />
      </div>
    </div>
  );
}

function BillCard({
  summary,
  bill,
  kind,
  loading,
  loadingMore,
  hasMore,
  error,
  onKind,
  onLoadMore,
  onRetry,
}: BillCardProps) {
  const initialLoading = bill === null && loading && !error;
  const initialError = bill === null && error !== null;
  const isEmpty = bill !== null && bill.length === 0 && !error;

  return (
    <article className="ngd-panel ch-card ch-bill" aria-labelledby="ch-bill-title">
      <div className="ch-billhead">
        <div className="ch-billhead-main">
          <Kicker text="LEDGER" tint="var(--n-gold)" />
          <div className="ch-billtitleline">
            <h2 className="ch-cardtitle" id="ch-bill-title">
              月账单
            </h2>
            <p className="ch-billsum">
              本月 <b className="is-xp">+{fmtInt(summary.xp)} XP</b> ·
              <b className="is-gold">{signed(summary.gold)} 金币</b> · {fmtInt(summary.count)} 笔
            </p>
          </div>
        </div>
        <div className="ch-chips" role="group" aria-label="按类型筛选流水">
          {BILL_FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className={cx("ch-chip", kind === f.key && "is-on")}
              aria-pressed={kind === f.key}
              onClick={() => onKind(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {initialLoading ? (
        <BillSkeleton />
      ) : initialError ? (
        <div className="ch-billerror" role="alert">
          <TriangleAlert size={20} strokeWidth={1.6} aria-hidden />
          <div>
            <p className="ch-billerror-title">账本没能取出来</p>
            <p className="ch-billerror-text">{error}</p>
          </div>
          <Btn tone="quiet" size="sm" icon={<RefreshCw size={13} strokeWidth={1.9} aria-hidden />} onClick={onRetry}>
            重新加载
          </Btn>
        </div>
      ) : isEmpty ? (
        <EmptyState
          icon={<ReceiptText size={22} strokeWidth={1.6} />}
          title="这个筛选下还没有记录"
          text="换一个类型看看，或等下一笔结算入账。"
        />
      ) : bill ? (
        <>
          {error ? (
            <div className="ch-billwarn" role="alert">
              <TriangleAlert size={13} strokeWidth={1.8} aria-hidden />
              <span>{error}</span>
              <Btn tone="ghost" size="xs" icon={<RefreshCw size={12} strokeWidth={1.9} aria-hidden />} onClick={onRetry}>
                重试
              </Btn>
            </div>
          ) : null}
          <ul className="ch-billlist">
            {bill.map((s) => (
              <BillRow key={s.id} s={s} />
            ))}
          </ul>
          <div className="ch-billfoot">
            {hasMore ? (
              <Btn
                tone="quiet"
                size="sm"
                loading={loadingMore}
                disabled={loadingMore}
                icon={<ChevronDown size={13} strokeWidth={2} aria-hidden />}
                onClick={onLoadMore}
              >
                加载更早
              </Btn>
            ) : (
              <p className="ch-billend">账本至此为止 · 本页共 {bill.length} 笔</p>
            )}
          </div>
        </>
      ) : null}
    </article>
  );
}

// ----------------------------------------------------------------------------
// Loading skeleton
// ----------------------------------------------------------------------------

function CharacterSkeleton() {
  return (
    <div className="ch-loading" role="status" aria-live="polite">
      <div className="ch-loading-head">
        <Spinner size={16} label="正在翻开你的冒险者档案……" />
      </div>
      <div className="ch-skel-hero ngd-panel" aria-hidden>
        <span className="ch-skel ch-skel-seal" />
        <div className="ch-skel-lines">
          <span className="ch-skel ch-skel-line" style={{ width: "28%" }} />
          <span className="ch-skel ch-skel-line" style={{ width: "58%" }} />
          <span className="ch-skel ch-skel-line is-short" />
        </div>
      </div>
      <div className="ch-grid3" aria-hidden>
        {Array.from({ length: 3 }, (_, i) => (
          <div className="ch-skel-card ngd-panel" key={i} />
        ))}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Page
// ----------------------------------------------------------------------------

export default function CharacterPage() {
  const { character, navigate, toast } = useDesktop();

  const [data, setData] = useState<CharacterData | null>(character);
  const [loading, setLoading] = useState(character === null);
  const [error, setError] = useState<string | null>(null);
  const charSeq = useRef(0);

  const loadCharacter = useCallback(async () => {
    const seq = ++charSeq.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/character", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const next = (await res.json()) as CharacterData;
      if (seq !== charSeq.current) return;
      setData(next);
    } catch {
      if (seq !== charSeq.current) return;
      setError("档案没能取出来，刷新一下再试。");
    } finally {
      if (seq === charSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (character) {
      setData(character);
      setLoading(false);
    }
    void loadCharacter();
    return () => {
      charSeq.current += 1;
    };
  }, [character, loadCharacter]);

  // ----- 月账单 -----
  const [bill, setBill] = useState<SettlementRecord[] | null>(null);
  const [billKind, setBillKind] = useState("all");
  const [billLoading, setBillLoading] = useState(true);
  const [billLoadingMore, setBillLoadingMore] = useState(false);
  const [billHasMore, setBillHasMore] = useState(false);
  const [billNext, setBillNext] = useState<number | null>(null);
  const [billError, setBillError] = useState<string | null>(null);
  const billSeq = useRef(0);

  const loadBill = useCallback(
    async (opts: { reset: boolean; kind: string; before?: number | null }) => {
      const seq = ++billSeq.current;
      if (opts.reset) {
        setBill(null);
        setBillHasMore(false);
        setBillNext(null);
        setBillError(null);
        setBillLoading(true);
        setBillLoadingMore(false);
      } else {
        setBillError(null);
        setBillLoadingMore(true);
      }
      try {
        const params = new URLSearchParams({ limit: "30" });
        if (opts.kind !== "all") params.set("kinds", opts.kind);
        if (!opts.reset && opts.before) params.set("before", String(opts.before));
        const res = await fetch(`/api/character/settlements?${params.toString()}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = (await res.json()) as SettlementsResponse;
        if (seq !== billSeq.current) return;
        const rows = d.settlements ?? [];
        setBill((prev) => (opts.reset ? rows : [...(prev ?? []), ...rows]));
        setBillHasMore(Boolean(d.hasMore));
        setBillNext(d.nextBefore ?? null);
        setBillError(null);
      } catch {
        if (seq !== billSeq.current) return;
        setBillError(opts.reset ? "账本没能取出来，稍后再试。" : "更早的账页没能翻出来，稍后再试。");
      } finally {
        if (seq === billSeq.current) {
          setBillLoading(false);
          setBillLoadingMore(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadBill({ reset: true, kind: billKind });
    return () => {
      billSeq.current += 1;
    };
  }, [billKind, loadBill]);

  const loadMoreBill = useCallback(() => {
    if (!billHasMore || billNext == null || billLoading || billLoadingMore) return;
    void loadBill({ reset: false, kind: billKind, before: billNext });
  }, [billHasMore, billKind, billLoading, billLoadingMore, billNext, loadBill]);

  const retryBill = useCallback(() => {
    if (bill !== null && bill.length > 0 && billHasMore && billNext != null) {
      void loadBill({ reset: false, kind: billKind, before: billNext });
      return;
    }
    void loadBill({ reset: true, kind: billKind });
  }, [bill, billHasMore, billKind, billNext, loadBill]);

  // ----- 导出账单（页面唯一入口） -----
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState<"csv" | "md" | null>(null);
  const exportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!exportOpen) return;
    const onPointer = (e: PointerEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) setExportOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExportOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [exportOpen]);

  const handleExport = useCallback(
    async (format: "csv" | "md") => {
      if (exporting) return;
      setExportOpen(false);
      setExporting(format);
      const filename = `ngplus-settlements-${todayStamp()}.${format}`;
      try {
        const res = await fetch(`/api/character/settlements?format=${format}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        const bridge = window.ngd;
        if (bridge?.saveTextFile) {
          const saved = await bridge.saveTextFile(filename, text);
          if (saved) toast(format === "csv" ? "账单已导出。" : "Markdown 账单已导出。", "success");
          else toast("已取消导出。", "info");
          return;
        }
        downloadTextFile(
          filename,
          text,
          format === "csv" ? "text/csv;charset=utf-8" : "text/markdown;charset=utf-8",
        );
        toast(format === "csv" ? "账单已导出。" : "Markdown 账单已导出。", "success");
      } catch {
        toast("导出失败，请稍后再试。", "error");
      } finally {
        setExporting(null);
      }
    },
    [exporting, toast],
  );

  const actions = (
    <div className="ch-headactions">
      {data ? (
        <>
          <Badge tint="gold" icon={<Award size={11} strokeWidth={1.9} aria-hidden />}>
            {data.rankBadge.current} 级
          </Badge>
          <Badge tint="aqua" icon={<Sparkles size={11} strokeWidth={1.9} aria-hidden />}>
            Lv.{data.totalLevel}
          </Badge>
        </>
      ) : null}
      <div className="ch-export" ref={exportRef}>
        <button
          type="button"
          className={cx("ch-exportbtn", exportOpen && "is-open")}
          aria-haspopup="menu"
          aria-expanded={exportOpen}
          aria-label="导出账单"
          disabled={exporting !== null}
          onClick={() => setExportOpen((v) => !v)}
        >
          {exporting ? (
            <LoaderCircle className="ngd-spin" size={13} strokeWidth={2} aria-hidden />
          ) : (
            <Download size={13} strokeWidth={1.9} aria-hidden />
          )}
          <span>{exporting ? "正在导出…" : "导出账单"}</span>
          <ChevronDown size={12} strokeWidth={2} className="ch-exportchev" aria-hidden />
        </button>
        {exportOpen ? (
          <div className="ch-exportmenu" role="menu" aria-label="导出账单">
            <button type="button" role="menuitem" className="ch-exportitem" onClick={() => void handleExport("csv")}>
              <span className="ch-exportitem-icon" aria-hidden>
                <Table2 size={15} strokeWidth={1.7} />
              </span>
              <span className="ch-exportitem-text">
                <b>导出 CSV</b>
                <em>电子表格 · 便于对账</em>
              </span>
            </button>
            <button type="button" role="menuitem" className="ch-exportitem" onClick={() => void handleExport("md")}>
              <span className="ch-exportitem-icon" aria-hidden>
                <FileText size={15} strokeWidth={1.7} />
              </span>
              <span className="ch-exportitem-text">
                <b>导出 Markdown</b>
                <em>可读文本 · 便于归档</em>
              </span>
            </button>
            <p className="ch-exportfoot">导出全部流水，不限当前筛选。</p>
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <PageShell
      kicker="THE ARCHIVE · 冒险者档案"
      title="你的第二份人生"
      subtitle="协会卷宗室 · 与结算记录同源。所有数值都由账本写下，不靠感觉。"
      actions={actions}
      pageClassName="ch-page"
      bodyClassName="ch-body"
    >
      {!data ? (
        loading ? (
          <CharacterSkeleton />
        ) : (
          <div className="ch-errorwrap">
            <EmptyState
              icon={<TriangleAlert size={22} strokeWidth={1.6} />}
              title="档案没有打开"
              text={error ?? "请稍后再试。"}
              action={
                <Btn
                  tone="quiet"
                  size="sm"
                  icon={<RefreshCw size={13} strokeWidth={1.9} aria-hidden />}
                  onClick={() => void loadCharacter()}
                >
                  重新加载
                </Btn>
              }
            />
          </div>
        )
      ) : (
        <>
          {error ? (
            <div className="ch-warn" role="alert">
              <TriangleAlert size={14} strokeWidth={1.8} aria-hidden />
              <span>{error} 下面显示的是上一次取到的档案。</span>
              <Btn
                tone="ghost"
                size="xs"
                icon={<RefreshCw size={12} strokeWidth={1.9} aria-hidden />}
                onClick={() => void loadCharacter()}
              >
                重新加载
              </Btn>
            </div>
          ) : null}
          <div className="ch-stack">
            <HeroCard
              data={data}
              onShop={() => navigate("shop")}
              onSkills={() => navigate("skills")}
            />
            <div className="ch-grid3">
              <RadarCard data={data} />
              <AttrsCard attrs={data.attrs} />
              <WeeklyCard boss={data.weeklyBoss} />
            </div>
            <div className="ch-grid2">
              <AchievementsCard data={data} />
              <TitlesCard titles={data.titles} skills={data.skillSummary} />
            </div>
            <BillCard
              summary={data.monthSummary}
              bill={bill}
              kind={billKind}
              loading={billLoading}
              loadingMore={billLoadingMore}
              hasMore={billHasMore}
              error={billError}
              onKind={setBillKind}
              onLoadMore={loadMoreBill}
              onRetry={retryBill}
            />
          </div>
        </>
      )}
    </PageShell>
  );
}
