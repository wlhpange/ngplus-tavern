"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Cake,
  CircleAlert,
  Clock,
  Coffee,
  Coins,
  Gift,
  Heart,
  Info,
  Lock,
  Music,
  Package,
  RefreshCw,
  ScrollText,
  ShoppingBag,
  Sparkles,
  Star,
  Tag,
} from "lucide-react";
import { useDesktop } from "./context";
import { Badge, Btn, EmptyState, IconBtn, Kicker, PageShell, Spinner, cx } from "./ui";
import { GoldPill, InlineAlert, formatGold } from "./ShopSkillsShared";
import "./ShopSkills.css";

interface ShopItem {
  key: string;
  name: string;
  type: "consumable" | "gift";
  price: number;
  desc: string;
  count: number;
  unlocked: boolean;
  unlockHint: string | null;
  discount: { ratio: number; priceAfter: number } | null;
}

interface ShopIntimacy {
  stage: number;
  label: string;
  points: number;
}

interface ShopData {
  gold: number;
  level: number;
  rank: string;
  intimacy: ShopIntimacy | null;
  items: ShopItem[];
}

interface ShopReceipt {
  name?: string;
  price?: number;
  goldLeft?: number;
  count?: number;
  intimacyLabel?: string;
  stageUp?: boolean;
}

interface ShopPostResponse {
  ok?: boolean;
  error?: string;
  receipt?: ShopReceipt;
}

const SECTIONS: { type: ShopItem["type"]; label: string; hint: string }[] = [
  { type: "consumable", label: "道具", hint: "买了就进你的抽屉，到点自动生效" },
  { type: "gift", label: "给会长的礼物", hint: "送出去就是你们的共同回忆" },
];

function itemIcon(item: ShopItem) {
  switch (item.key) {
    case "rest_scroll":
      return <ScrollText size={23} strokeWidth={1.45} />;
    case "gift_tea":
      return <Coffee size={23} strokeWidth={1.45} />;
    case "gift_book":
      return <BookOpen size={23} strokeWidth={1.45} />;
    case "gift_sweet":
      return <Cake size={23} strokeWidth={1.45} />;
    case "gift_pocket_watch":
      return <Clock size={23} strokeWidth={1.45} />;
    case "gift_music_box":
      return <Music size={23} strokeWidth={1.45} />;
    case "gift_star_chart":
      return <Star size={23} strokeWidth={1.45} />;
    default:
      return item.type === "gift" ? <Gift size={23} strokeWidth={1.45} /> : <Package size={23} strokeWidth={1.45} />;
  }
}

function ShopHero({
  level,
  rank,
  intimacy,
  masterName,
}: {
  level: number;
  rank: string;
  intimacy: ShopIntimacy | null;
  masterName?: string;
}) {
  return (
    <section className="ngd-panel ngd-panel-gold ngd-shop-hero" aria-label="夜航柜台">
      <span className="ngd-shop-hero-art" aria-hidden>
        <span className="ngd-shop-hero-glow" />
        <span className="ngd-shop-hero-ring" />
        <Coins size={23} strokeWidth={1.35} />
        <i className="ngd-shop-hero-star s1">✦</i>
        <i className="ngd-shop-hero-star s2">·</i>
      </span>
      <div className="ngd-shop-hero-text">
        <Kicker text="THE NIGHT COUNTER" />
        <h2 className="ngd-shop-hero-title">夜航柜台</h2>
        <p className="ngd-shop-hero-desc">金币是走过的路换来的。在这里，把它换成一点让今晚更像今晚的东西。</p>
      </div>
      <div className="ngd-shop-hero-stats">
        <div className="ngd-shop-hero-stat">
          <span className="k">会籍</span>
          <span className="v">
            <b className="num">Lv.{level}</b>
            <span>{rank} 级</span>
          </span>
        </div>
        <span className="ngd-shop-hero-div" aria-hidden />
        <div className="ngd-shop-hero-stat">
          <span className="k">交情{masterName ? ` · ${masterName}` : ""}</span>
          <span className="v">
            {intimacy?.label ?? "初识"}
            <em>{intimacy ? `${intimacy.points} 点` : "尚无记录"}</em>
          </span>
        </div>
      </div>
    </section>
  );
}

function ShopKeeperNote() {
  return (
    <aside className="ngd-shop-tip" aria-label="掌柜的话">
      <Kicker text="THE KEEPER'S NOTE" />
      <p className="ngd-shop-tip-quote">“钱要花在让今天更像今天的地方。”</p>
      <p className="ngd-shop-tip-text">道具进了抽屉，会在需要的那晚替你兜底；礼物送出去，会变成会长记得的一件小事。</p>
      <p className="ngd-shop-tip-rule">只卖仪式感 · 不卖经验 · 不卖通融</p>
    </aside>
  );
}

const ShopCard = memo(function ShopCard({
  item,
  gold,
  busy,
  onBuy,
  onGift,
}: {
  item: ShopItem;
  gold: number;
  busy: string | null;
  onBuy: (item: ShopItem) => void;
  onGift: (item: ShopItem) => void;
}) {
  const locked = !item.unlocked;
  const owned = item.count > 0;
  const isGift = item.type === "gift";
  const effPrice = item.discount ? item.discount.priceAfter : item.price;
  const afford = !locked && gold >= effPrice;
  const shortfall = !locked && !afford ? Math.max(0, effPrice - gold) : 0;
  const buying = busy === `buy:${item.key}`;
  const gifting = busy === `gift:${item.key}`;

  let buyLabel = "买下";
  if (owned) buyLabel = isGift ? "买一份" : "再买一份";

  return (
    <article
      className={cx(
        "ngd-shop-card",
        isGift && "is-gift",
        locked && "is-locked",
        !locked && !afford && "is-short",
        item.discount && "is-sale",
      )}
    >
      <span className="ngd-shop-art" aria-hidden>
        {itemIcon(item)}
      </span>
      <div className="ngd-shop-main">
        <div className="ngd-shop-headrow">
          <div className="ngd-shop-titlerow">
            <h3 className="ngd-shop-name">{item.name}</h3>
            {item.discount ? (
              <Badge tint="gold" icon={<Tag size={10} strokeWidth={1.9} />}>
                今日折扣
              </Badge>
            ) : null}
            {locked ? (
              <Badge tint="muted" icon={<Lock size={10} strokeWidth={1.9} />}>
                未解锁
              </Badge>
            ) : null}
          </div>
          <div className="ngd-shop-price" title={item.discount ? `原价 ${item.price} 金币` : undefined}>
            {item.discount ? <span className="ngd-shop-price-old">{item.price}</span> : null}
            <span className="ngd-shop-price-now">
              <b>{effPrice}</b>
              <span>金币</span>
            </span>
          </div>
        </div>
        <p className="ngd-shop-desc">{item.desc}</p>
        <div className="ngd-shop-foot">
          <div className="ngd-shop-meta">
            <span className="ngd-shop-stock">
              持有 ×<b>{item.count}</b>
            </span>
            {locked ? (
              <span className="ngd-shop-need">
                <Lock size={10} strokeWidth={1.9} aria-hidden />
                {item.unlockHint ?? "货架未开放"}
              </span>
            ) : null}
            {!locked && !afford ? (
              <span className="ngd-shop-need is-short">
                还差 <b>{shortfall}</b> 金币
              </span>
            ) : null}
          </div>
          <div className="ngd-shop-btns">
            {!locked && isGift && owned ? (
              <Btn
                className="ngd-shop-gift"
                tone="gold"
                size="sm"
                icon={<Gift size={12} strokeWidth={1.9} />}
                loading={gifting}
                disabled={busy !== null}
                onClick={() => onGift(item)}
              >
                送 ta 一份
              </Btn>
            ) : null}
            {!locked ? (
              afford ? (
                <Btn
                  className="ngd-shop-buy"
                  tone="aqua"
                  size="sm"
                  icon={<Coins size={12} strokeWidth={1.9} />}
                  loading={buying}
                  disabled={busy !== null}
                  onClick={() => onBuy(item)}
                  title={`花费 ${effPrice} 金币买下「${item.name}」`}
                >
                  {buyLabel}
                </Btn>
              ) : (
                <Btn
                  className="ngd-shop-off"
                  tone="quiet"
                  size="sm"
                  icon={<Coins size={12} strokeWidth={1.9} />}
                  disabled
                  title={`还差 ${shortfall} 金币`}
                >
                  金币不够
                </Btn>
              )
            ) : (
              <Btn
                className="ngd-shop-off"
                tone="quiet"
                size="sm"
                icon={<Lock size={12} strokeWidth={1.9} />}
                disabled
                title={item.unlockHint ?? "货架未开放"}
              >
                未解锁
              </Btn>
            )}
          </div>
        </div>
      </div>
    </article>
  );
});

export default function ShopPage() {
  const { activeMaster, confirm, intimacyLabel, refreshShell, toast } = useDesktop();
  const [data, setData] = useState<ShopData | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloading, setReloading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const actionLock = useRef(false);

  const fetchShop = useCallback(async (): Promise<ShopData> => {
    const res = await fetch("/api/shop", { cache: "no-store" });
    if (!res.ok) throw new Error(`shop ${res.status}`);
    const raw = (await res.json()) as Partial<ShopData>;
    return {
      gold: typeof raw.gold === "number" ? raw.gold : 0,
      level: typeof raw.level === "number" ? raw.level : 1,
      rank: typeof raw.rank === "string" ? raw.rank : "—",
      intimacy: raw.intimacy ?? null,
      items: Array.isArray(raw.items) ? raw.items : [],
    };
  }, []);

  const load = useCallback(
    async (mode: "initial" | "refresh"): Promise<boolean> => {
      if (mode === "initial") setLoading(true);
      else setReloading(true);
      setLoadError(null);
      try {
        setData(await fetchShop());
        return true;
      } catch {
        setLoadError(
          mode === "initial"
            ? "没能从协会取回货架，请稍后再试。"
            : "刷新货架时出了点状况，请点右上角的刷新再试一次。",
        );
        return false;
      } finally {
        if (mode === "initial") setLoading(false);
        else setReloading(false);
      }
    },
    [fetchShop],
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

  const buyItem = useCallback(
    async (item: ShopItem) => {
      if (actionLock.current || !data) return;
      actionLock.current = true;
      try {
        const effPrice = item.discount ? item.discount.priceAfter : item.price;
        const after = Math.max(0, data.gold - effPrice);
        const ok = await confirm({
          title: `买下「${item.name}」？`,
          message: `将花费 ${formatGold(effPrice)} 金币，买完还剩 ${formatGold(after)} 金币。${
            item.type === "gift"
              ? "买下的礼物会先放进你的抽屉，之后可以送给会长。"
              : "买下后会立刻放进你的抽屉，到点自动生效。"
          }`,
          confirmText: "买下",
          cancelText: "再想想",
          tone: "gold",
        });
        if (!ok) return;
        setBusy(`buy:${item.key}`);
        setActionError(null);
        try {
          const res = await fetch("/api/shop", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ itemKey: item.key, action: "buy" }),
          });
          const payload = (await res.json().catch(() => ({}))) as ShopPostResponse;
          if (!res.ok || payload.error || payload.ok === false) {
            const msg = payload.error ?? "协会那边没办成，请稍后再试。";
            setActionError(msg);
            toast(msg, "error");
            await resync();
            return;
          }
          const name = payload.receipt?.name ?? item.name;
          toast(`记上了，「${name}」已经放进你的抽屉。`, "gold");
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
    [confirm, data, resync, toast],
  );

  const giftItem = useCallback(
    async (item: ShopItem) => {
      if (actionLock.current || !data) return;
      actionLock.current = true;
      try {
        const masterName = activeMaster?.name ?? "会长";
        const left = Math.max(0, item.count - 1);
        const ok = await confirm({
          title: `把「${item.name}」送给${masterName}？`,
          message: `会从抽屉里取出一份，并推进与${masterName}的交情。${
            left === 0 ? "这是抽屉里的最后一份。" : `送出后抽屉里还剩 ${left} 份。`
          }`,
          confirmText: "送 ta 一份",
          cancelText: "先留着",
          tone: "gold",
        });
        if (!ok) return;
        setBusy(`gift:${item.key}`);
        setActionError(null);
        try {
          const res = await fetch("/api/shop", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ itemKey: item.key, action: "gift" }),
          });
          const payload = (await res.json().catch(() => ({}))) as ShopPostResponse;
          if (!res.ok || payload.error || payload.ok === false) {
            const msg = payload.error ?? "协会那边没办成，请稍后再试。";
            setActionError(msg);
            toast(msg, "error");
            await resync();
            return;
          }
          const receipt = payload.receipt;
          const name = receipt?.name ?? item.name;
          if (receipt?.stageUp) {
            toast(`ta 收下了「${name}」。你们的交情到了「${receipt.intimacyLabel ?? "更深一层"}」。`, "gold");
          } else {
            toast(`${masterName}收下了「${name}」。`, "gold");
          }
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
    [activeMaster, confirm, data, resync, toast],
  );

  const intimacyText = data?.intimacy?.label ?? intimacyLabel;

  return (
    <PageShell
      kicker="THE EMPORIUM · 协会商店"
      title="买一点仪式感"
      subtitle="只有仪式感的消耗，没有数值的捷径——买不到经验，也买不到通融。"
      pageClassName="ngd-shop-page"
      bodyClassName="ngd-shop-body"
      actions={
        <>
          {data ? (
            <>
              <GoldPill amount={data.gold} />
              <Badge tint="rose" icon={<Heart size={11} strokeWidth={1.9} />}>
                交情 · {intimacyText}
              </Badge>
            </>
          ) : null}
          <IconBtn
            icon={<RefreshCw size={14} strokeWidth={1.8} className={reloading ? "ngd-spin" : undefined} />}
            label="刷新货架"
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
          <Spinner size={15} label="正在翻商品架子……" />
        </div>
      ) : null}

      {!loading && !data ? (
        <div className="ngd-ss-errstate" role="alert">
          <span className="ngd-ss-errstate-icon" aria-hidden>
            <CircleAlert size={22} strokeWidth={1.6} />
          </span>
          <p className="ngd-ss-errstate-title">商店没有开门</p>
          <p className="ngd-ss-errstate-text">{loadError ?? "没能从协会取回货架，请稍后再试。"}</p>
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

          <ShopHero level={data.level} rank={data.rank} intimacy={data.intimacy} masterName={activeMaster?.name} />

          {data.items.length === 0 ? (
            <EmptyState
              icon={<ShoppingBag size={22} strokeWidth={1.5} />}
              title="货架暂时是空的"
              text="掌柜还在往架子上摆东西。过一会儿再来看看，或者重新翻一遍货架。"
              action={
                <Btn tone="quiet" size="sm" icon={<RefreshCw size={12} strokeWidth={1.9} />} loading={reloading} onClick={reload}>
                  重新加载
                </Btn>
              }
            />
          ) : (
            SECTIONS.map((section) => {
              const list = data.items.filter((i) => i.type === section.type);
              if (list.length === 0) return null;
              const isGift = section.type === "gift";
              return (
                <section key={section.type} className={cx("ngd-shop-sec", isGift && "is-gift")}>
                  <div className="ngd-shop-sechead">
                    <span className="ngd-shop-secicon" aria-hidden>
                      {isGift ? <Gift size={13} strokeWidth={1.7} /> : <Package size={13} strokeWidth={1.7} />}
                    </span>
                    <h2 className="ngd-shop-sectitle">{section.label}</h2>
                    <span className="ngd-shop-sechint">{section.hint}</span>
                    <span className="ngd-shop-secmeta">{list.length} 件在售</span>
                  </div>
                  <div className="ngd-shop-grid">
                    {list.map((item) => (
                      <ShopCard key={item.key} item={item} gold={data.gold} busy={busy} onBuy={buyItem} onGift={giftItem} />
                    ))}
                    {section.type === "consumable" && list.length % 2 === 1 ? <ShopKeeperNote /> : null}
                  </div>
                </section>
              );
            })
          )}

          <p className="ngd-shop-footnote">
            <Info size={11} strokeWidth={1.9} aria-hidden />
            <span>礼物会消耗一份并推进与当前会长的交情；每位会长的交情各记一份。货架随会籍等级与评级逐级开放。</span>
          </p>
        </>
      ) : null}
    </PageShell>
  );
}
