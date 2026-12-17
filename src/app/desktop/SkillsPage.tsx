"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpCircle,
  BadgeCheck,
  Check,
  CircleAlert,
  Coins,
  Flame,
  HandCoins,
  Lock,
  RefreshCw,
  Sparkles,
  Sunrise,
} from "lucide-react";
import { useDesktop } from "./context";
import { Badge, Btn, EmptyState, IconBtn, Kicker, PageShell, ProgressBar, Spinner, cx } from "./ui";
import { GoldPill, InlineAlert, formatGold } from "./ShopSkillsShared";
import "./ShopSkills.css";

interface SkillEffect {
  type: string;
  value: number;
}

interface SkillView {
  key: string;
  name: string;
  desc: string;
  cost_gold: number;
  min_level: number;
  effect: SkillEffect;
  owned: boolean;
  levelOk: boolean;
  affordable: boolean;
}

interface SkillsData {
  gold: number;
  totalLevel: number;
  skills: SkillView[];
}

interface SkillsPostResponse {
  ok?: boolean;
  error?: string;
  skill?: { key?: string; name?: string };
  goldLeft?: number;
}

type SkillKind = "owned" | "ready" | "level" | "gold";

function skillKind(skill: SkillView): SkillKind {
  if (skill.owned) return "owned";
  if (!skill.levelOk) return "level";
  if (!skill.affordable) return "gold";
  return "ready";
}

function skillGlyph(key: string) {
  switch (key) {
    case "early_bird":
      return <Sunrise size={20} strokeWidth={1.5} />;
    case "checkin_boon":
      return <BadgeCheck size={20} strokeWidth={1.5} />;
    case "iron_streak":
      return <Flame size={20} strokeWidth={1.5} />;
    case "golden_touch":
      return <HandCoins size={20} strokeWidth={1.5} />;
    default:
      return <Sparkles size={20} strokeWidth={1.5} />;
  }
}

function shortNumber(n: number): string {
  return String(Number(n.toFixed(2)));
}

function effectText(effect: SkillEffect): string {
  switch (effect.type) {
    case "morning_gold_ratio":
      return `晨间金币 +${Math.round(effect.value * 100)}%`;
    case "checkin_bonus_ratio":
      return `签到收益 +${Math.round(effect.value * 100)}%`;
    case "streak_bonus_cap_add":
      return `连击上限 +${shortNumber(effect.value)}`;
    case "over_bonus_cap_add":
      return `超额上限 +${shortNumber(effect.value)}`;
    default:
      return `星图效果 +${shortNumber(effect.value)}`;
  }
}

function constellationCaption(owned: number, total: number): string {
  if (total === 0) return "星图尚未落下第一颗星";
  if (owned >= total) return "整张星图已经亮起";
  if (owned === 0) return "从第一颗星开始点亮";
  return `还差 ${total - owned} 项，星图就完整了`;
}

function SkillHero({ owned, total }: { owned: number; total: number }) {
  return (
    <section className="ngd-panel ngd-panel-gold ngd-sk-hero" aria-label="被动星图">
      <span className="ngd-sk-hero-art" aria-hidden>
        <span className="ngd-sk-halo" />
        <span className="ngd-sk-ring r1" />
        <span className="ngd-sk-ring r2" />
        <span className="ngd-sk-arc" />
        <span className="ngd-sk-spark s1">✦</span>
        <span className="ngd-sk-spark s2">·</span>
        <svg className="ngd-sk-hero-star" viewBox="0 0 48 64" fill="none">
          <defs>
            <linearGradient id="ngd-sk-star-fill" x1="24" y1="2" x2="24" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#f9dca0" />
              <stop offset="0.55" stopColor="#e7bd79" />
              <stop offset="1" stopColor="#b98e54" stopOpacity="0.55" />
            </linearGradient>
          </defs>
          <path
            d="M24 2c2.1 17.2 6 23 22 30-16 7-19.9 12.8-22 30-2.1-17.2-6-23-22-30 16-7 19.9-12.8 22-30Z"
            fill="url(#ngd-sk-star-fill)"
          />
        </svg>
      </span>
      <div className="ngd-sk-hero-text">
        <Kicker text="PASSIVE CONSTELLATION" />
        <h2 className="ngd-sk-hero-title">被动星图</h2>
        <p className="ngd-sk-hero-desc">
          已点亮 {owned} 项被动。技能效果在结算或签到时自动生效，界面上不会改变你的数值，只改变你走过的每一步的重量。
        </p>
      </div>
      <div className="ngd-sk-hero-progress">
        <div className="ngd-sk-hero-progress-head">
          <span className="k">星图进度</span>
          <span className="ngd-sk-hero-count">
            <b>{owned}</b>
            <span>/ {total}</span>
          </span>
        </div>
        <ProgressBar value={total > 0 ? owned / total : 0} tint="var(--n-gold)" height={4} />
        <span className="ngd-sk-hero-cap">{constellationCaption(owned, total)}</span>
      </div>
    </section>
  );
}

const SkillCard = memo(function SkillCard({
  skill,
  totalLevel,
  gold,
  busy,
  onUnlock,
}: {
  skill: SkillView;
  totalLevel: number;
  gold: number;
  busy: string | null;
  onUnlock: (skill: SkillView) => void;
}) {
  const kind = skillKind(skill);
  const unlocking = busy === skill.key;
  const levelGap = Math.max(0, skill.min_level - totalLevel);
  const goldGap = Math.max(0, skill.cost_gold - gold);

  return (
    <article className={cx("ngd-sk-card", `is-${kind}`)} data-skill={skill.key}>
      <div className="ngd-sk-top">
        <span className="ngd-sk-glyph" aria-hidden>
          {skillGlyph(skill.key)}
        </span>
        <div className="ngd-sk-main">
          <div className="ngd-sk-headline">
            <h3 className="ngd-sk-name">{skill.name}</h3>
            {kind === "owned" ? (
              <Badge tint="gold" icon={<Check size={10} strokeWidth={2.2} />}>已点亮</Badge>
            ) : kind === "ready" ? (
              <Badge tint="aqua" icon={<Sparkles size={10} strokeWidth={1.9} />}>可点亮</Badge>
            ) : kind === "level" ? (
              <Badge tint="muted" icon={<Lock size={10} strokeWidth={1.9} />}>等级不足</Badge>
            ) : (
              <Badge tint="rose" icon={<Coins size={10} strokeWidth={1.9} />}>金币不足</Badge>
            )}
            <span className="ngd-sk-cost">
              {kind === "owned" ? (
                "已拥有"
              ) : (
                <>
                  <b>{skill.cost_gold}</b>
                  <span>金币</span>
                </>
              )}
            </span>
          </div>
          <p className="ngd-sk-desc">{skill.desc}</p>
        </div>
      </div>

      <div className="ngd-sk-meta">
        <span className="ngd-sk-stat is-effect">
          <Sparkles size={10} strokeWidth={1.8} aria-hidden />
          <span className="k">效果</span>
          <b>{effectText(skill.effect)}</b>
        </span>
        <span className="ngd-sk-stat is-level">
          <ArrowUpCircle size={10} strokeWidth={1.8} aria-hidden />
          <span className="k">门槛</span>
          <b>Lv.{skill.min_level}</b>
        </span>
      </div>

      <div className="ngd-sk-foot">
        <span className={cx("ngd-sk-note", `is-${kind}`)}>
          {kind === "owned" ? (
            "已在星图上升起，一直生效"
          ) : kind === "ready" ? (
            "点亮后立即生效，一直有效"
          ) : kind === "level" ? (
            <>
              还差 <b>{levelGap}</b> 级
              {!skill.affordable ? (
                <>
                  {" · "}还差 <b>{goldGap}</b> 金币
                </>
              ) : null}
            </>
          ) : (
            <>
              还差 <b>{goldGap}</b> 金币
            </>
          )}
        </span>
        {kind === "owned" ? (
          <span className="ngd-sk-owned">
            <Check size={12} strokeWidth={2.2} aria-hidden />
            已生效
          </span>
        ) : kind === "ready" ? (
          <Btn
            className="ngd-sk-unlock"
            tone="gold"
            size="sm"
            icon={<Sparkles size={12} strokeWidth={1.9} />}
            loading={unlocking}
            disabled={busy !== null}
            onClick={() => onUnlock(skill)}
          >
            点亮
          </Btn>
        ) : kind === "level" ? (
          <Btn
            className="ngd-sk-off"
            tone="quiet"
            size="sm"
            icon={<Lock size={12} strokeWidth={1.9} />}
            disabled
            title={`需要 Lv.${skill.min_level}`}
          >
            需要 Lv.{skill.min_level}
          </Btn>
        ) : (
          <Btn
            className="ngd-sk-off"
            tone="quiet"
            size="sm"
            icon={<Coins size={12} strokeWidth={1.9} />}
            disabled
            title={`还差 ${goldGap} 金币`}
          >
            金币不够
          </Btn>
        )}
      </div>
    </article>
  );
});

export default function SkillsPage() {
  const { confirm, navigate, refreshShell, toast } = useDesktop();
  const [data, setData] = useState<SkillsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloading, setReloading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const actionLock = useRef(false);

  const fetchSkills = useCallback(async (): Promise<SkillsData> => {
    const res = await fetch("/api/skills", { cache: "no-store" });
    if (!res.ok) throw new Error(`skills ${res.status}`);
    const raw = (await res.json()) as Partial<SkillsData>;
    return {
      gold: typeof raw.gold === "number" ? raw.gold : 0,
      totalLevel: typeof raw.totalLevel === "number" ? raw.totalLevel : 1,
      skills: Array.isArray(raw.skills) ? raw.skills : [],
    };
  }, []);

  const load = useCallback(
    async (mode: "initial" | "refresh"): Promise<boolean> => {
      if (mode === "initial") setLoading(true);
      else setReloading(true);
      setLoadError(null);
      try {
        setData(await fetchSkills());
        return true;
      } catch {
        setLoadError(
          mode === "initial"
            ? "技能树没能取出来，请稍后再试。"
            : "刷新技能树时出了点状况，请点右上角的刷新再试一次。",
        );
        return false;
      } finally {
        if (mode === "initial") setLoading(false);
        else setReloading(false);
      }
    },
    [fetchSkills],
  );

  useEffect(() => {
    void load("initial");
  }, [load]);

  const reload = useCallback(() => {
    void load(data ? "refresh" : "initial");
  }, [data, load]);

  const resync = useCallback(async () => {
    await load("refresh");
    await refreshShell();
  }, [load, refreshShell]);

  const unlockSkill = useCallback(
    async (skill: SkillView) => {
      if (actionLock.current) return;
      actionLock.current = true;
      try {
        const ok = await confirm({
          title: `点亮「${skill.name}」？`,
          message: `将花费 ${formatGold(skill.cost_gold)} 金币，点亮后一直生效。${skill.desc}`,
          confirmText: "点亮",
          cancelText: "再想想",
          tone: "gold",
        });
        if (!ok) return;
        setBusy(skill.key);
        setActionError(null);
        try {
          const res = await fetch("/api/skills", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ skillKey: skill.key }),
          });
          const payload = (await res.json().catch(() => ({}))) as SkillsPostResponse;
          if (!res.ok || payload.error || payload.ok === false) {
            const msg = payload.error ?? "协会那边没办成，请稍后再试。";
            setActionError(msg);
            toast(msg, "error");
            await resync();
            return;
          }
          const name = payload.skill?.name ?? skill.name;
          toast(`点亮了「${name}」。它已经生效了。`, "gold");
          await resync();
        } catch {
          const msg = "协会那边没办成，请稍后再试。";
          setActionError(msg);
          toast(msg, "error");
        } finally {
          setBusy(null);
        }
      } finally {
        actionLock.current = false;
      }
    },
    [confirm, resync, toast],
  );

  const ownedCount = data ? data.skills.filter((s) => s.owned).length : 0;
  const totalCount = data ? data.skills.length : 0;

  return (
    <PageShell
      kicker="THE CONSTELLATION · 技能树"
      title="让习惯长出枝桠"
      subtitle="金币 + 等级解锁，点亮后一直生效。它不会替你完成任务，只会让每天更值得一点。"
      pageClassName="ngd-sk-page"
      bodyClassName="ngd-sk-body"
      actions={
        <>
          {data ? (
            <>
              <Badge tint="aqua" icon={<ArrowUpCircle size={12} strokeWidth={1.8} />}>
                Lv.{data.totalLevel}
              </Badge>
              <GoldPill amount={data.gold} />
              <Badge tint="gold" icon={<Sparkles size={11} strokeWidth={1.9} />}>
                {ownedCount}/{totalCount} 已点亮
              </Badge>
            </>
          ) : null}
          <IconBtn
            icon={<RefreshCw size={14} strokeWidth={1.8} className={reloading ? "ngd-spin" : undefined} />}
            label="刷新技能树"
            onClick={reload}
            disabled={loading || reloading || busy !== null}
          />
        </>
      }
    >
      {loading && !data ? (
        <div className="ngd-ss-loading" role="status" aria-live="polite">
          <span className="ngd-ss-orb" aria-hidden>
            <Sparkles size={20} strokeWidth={1.4} />
          </span>
          <Spinner size={15} label="正在翻技能树……" />
        </div>
      ) : null}

      {!loading && !data ? (
        <div className="ngd-ss-errstate" role="alert">
          <span className="ngd-ss-errstate-icon" aria-hidden>
            <CircleAlert size={22} strokeWidth={1.6} />
          </span>
          <p className="ngd-ss-errstate-title">星图暂时暗着</p>
          <p className="ngd-ss-errstate-text">{loadError ?? "技能树没能取出来，请稍后再试。"}</p>
          <div className="ngd-ss-errstate-action">
            <Btn tone="quiet" size="sm" icon={<RefreshCw size={12} strokeWidth={1.9} />} onClick={reload}>
              重新加载
            </Btn>
          </div>
        </div>
      ) : null}

      {data ? (
        <>
          {loadError ? <InlineAlert text={loadError} onRetry={reload} /> : null}
          {actionError ? <InlineAlert text={actionError} onDismiss={() => setActionError(null)} /> : null}

          <SkillHero owned={ownedCount} total={totalCount} />

          {data.skills.length === 0 ? (
            <EmptyState
              icon={<Sparkles size={22} strokeWidth={1.5} />}
              title="星图还没有落笔"
              text="技能目录暂时空着。过一会儿再来看看，或者重新翻一遍星图。"
              action={
                <Btn tone="quiet" size="sm" icon={<RefreshCw size={12} strokeWidth={1.9} />} loading={reloading} onClick={reload}>
                  重新加载
                </Btn>
              }
            />
          ) : (
            <div className="ngd-sk-grid">
              {data.skills.map((skill) => (
                <SkillCard
                  key={skill.key}
                  skill={skill}
                  totalLevel={data.totalLevel}
                  gold={data.gold}
                  busy={busy}
                  onUnlock={unlockSkill}
                />
              ))}
            </div>
          )}

          <footer className="ngd-sk-footnote">
            <Sparkles size={11} strokeWidth={1.9} aria-hidden />
            <span>技能的数值全部由引擎读取；这里只负责展示与解锁。</span>
            <span className="ngd-sk-footspace" />
            <Btn tone="ghost" size="xs" icon={<ArrowLeft size={12} strokeWidth={1.9} />} onClick={() => navigate("character")}>
              回到面板
            </Btn>
          </footer>
        </>
      ) : null}
    </PageShell>
  );
}
