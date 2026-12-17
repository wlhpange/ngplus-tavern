"use client";

import { memo } from "react";
import {
  ArrowLeftRight,
  BadgeCheck,
  Crown,
  Image as ImageIcon,
  KeyRound,
  Quote,
  Trash2,
} from "lucide-react";
import type { MasterItem } from "../types";
import { Badge, Btn, MasterPortrait, cx, loreFor } from "../ui";

export type MasterCardMode = "onboarding" | "manage";

export interface MasterCardProps {
  master: MasterItem;
  mode: MasterCardMode;
  active: boolean;
  rpEnabled: boolean;
  /** 这张卡的「交接 / 选 TA」正在提交。 */
  switching: boolean;
  /** 页面里有任何交接、跳过、归档在跑：锁住其它按钮。 */
  busy: boolean;
  deleting: boolean;
  onChoose: (id: string) => void;
  onPortrait?: (id: string) => void;
  onGreeting?: (id: string) => void;
  onRemove?: (master: MasterItem) => void;
}

function visibleTags(master: MasterItem): string[] {
  const raw = master.tags ?? [];
  return raw
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && t !== "官方" && t !== "会长");
}

export const MasterCard = memo(function MasterCard({
  master,
  mode,
  active,
  rpEnabled,
  switching,
  busy,
  deleting,
  onChoose,
  onPortrait,
  onGreeting,
  onRemove,
}: MasterCardProps) {
  const onboarding = mode === "onboarding";
  const lore = loreFor(master.id, master.name);
  const tags = visibleTags(master);
  const shownTags = tags.slice(0, 3);
  const moreTags = tags.length - shownTags.length;
  const usingAlt = rpEnabled && Boolean(master.avatarAlt);
  const imageURL = usingAlt ? master.avatarAlt : master.avatar;
  const intro = (master.selfIntro ?? "").trim();
  const back = (master.backstory ?? "").trim();
  const showBack = !onboarding && back.length > 0 && back !== intro;
  const canDelete = !onboarding && Boolean(master.isCustom) && !active;

  return (
    <article
      className={cx("ngd-mst-card", onboarding && "is-onboarding", active && "is-active")}
      style={{ ["--mst-accent" as string]: lore.accent }}
      data-master-id={master.id}
      aria-current={active ? "true" : undefined}
    >
      <div className="ngd-mst-band">
        <button
          type="button"
          className="ngd-mst-cover"
          onClick={() => onPortrait?.(master.id)}
          disabled={onboarding || busy}
          aria-label={onboarding ? master.name + "的肖像" : "打开 " + master.name + " 的肖像工作室"}
          title={onboarding ? undefined : "打开肖像工作室"}
        >
          <MasterPortrait
            masterId={master.id}
            name={master.name}
            imageURL={imageURL}
            alt={usingAlt}
            height={176}
          />
          {usingAlt ? <span className="ngd-mst-altflag">R18 · 暗面</span> : null}
          {!onboarding ? (
            <span className="ngd-mst-coverveil" aria-hidden>
              <ImageIcon size={13} strokeWidth={1.8} />
              肖像
            </span>
          ) : null}
        </button>

        <div className="ngd-mst-bandinfo">
          <div className="ngd-mst-namerow">
            <h2 className="ngd-mst-name" title={master.name}>
              {master.name}
            </h2>
            {master.isOfficial ? (
              <Badge
                tint="gold"
                icon={<BadgeCheck size={10} strokeWidth={2} />}
                className="ngd-mst-offbadge"
              >
                官方
              </Badge>
            ) : null}
          </div>
          <div className="ngd-mst-lore" style={{ color: lore.accent }} title={lore.epithet + " · " + lore.english}>
            {lore.epithet} · {lore.english}
          </div>
          {shownTags.length > 0 ? (
            <div className="ngd-mst-tagrow">
              {shownTags.map((t) => (
                <span className="ngd-mst-tag" key={t} title={t}>
                  {t}
                </span>
              ))}
              {moreTags > 0 ? (
                <span className="ngd-mst-tag is-more" title={tags.slice(3).join(" / ")}>
                  +{moreTags}
                </span>
              ) : null}
            </div>
          ) : null}
          {onboarding && intro ? (
            <p className="ngd-mst-obintro" title={intro}>
              {intro}
            </p>
          ) : null}
        </div>

        {active ? (
          <span className="ngd-mst-currentflag">
            <Crown size={10} strokeWidth={2} aria-hidden />
            现任
          </span>
        ) : null}
      </div>

      <div className="ngd-mst-detail">
        {!onboarding && intro ? (
          <p className="ngd-mst-intro" title={intro}>
            {intro}
          </p>
        ) : null}
        {showBack ? (
          <p className="ngd-mst-back" title={back}>
            {back}
          </p>
        ) : null}

        {onboarding ? (
          <Btn
            tone="gold"
            size="sm"
            full
            className="ngd-mst-actbtn"
            icon={<KeyRound size={12} strokeWidth={1.9} />}
            loading={switching}
            disabled={busy}
            onClick={() => onChoose(master.id)}
            title={"选 " + master.name + " 执掌协会"}
          >
            选 TA 执掌
          </Btn>
        ) : (
          <>
            <div className="ngd-mst-tools">
              <Btn
                tone="ghost"
                size="xs"
                icon={<ImageIcon size={11} strokeWidth={1.8} />}
                disabled={busy}
                onClick={() => onPortrait?.(master.id)}
                title={"为 " + master.name + " 设置肖像"}
              >
                肖像
              </Btn>
              <Btn
                tone="ghost"
                size="xs"
                icon={<Quote size={11} strokeWidth={1.8} />}
                disabled={busy}
                onClick={() => onGreeting?.(master.id)}
                title={"编辑 " + master.name + " 的开场白"}
              >
                开场白
              </Btn>
              {canDelete ? (
                <Btn
                  tone="ghost"
                  size="xs"
                  className="ngd-mst-delbtn"
                  icon={<Trash2 size={11} strokeWidth={1.8} />}
                  loading={deleting}
                  disabled={busy || deleting}
                  onClick={() => onRemove?.(master)}
                  title={"删除 " + master.name}
                >
                  删除
                </Btn>
              ) : null}
            </div>

            {active ? (
              <div className="ngd-mst-seat" role="status">
                <span className="ngd-mst-seatdot" aria-hidden />
                <span>当前会长</span>
                <span className="ngd-mst-seathint">在灯下</span>
              </div>
            ) : (
              <Btn
                tone="gold"
                size="sm"
                full
                icon={<ArrowLeftRight size={12} strokeWidth={1.9} />}
                loading={switching}
                disabled={busy}
                onClick={() => onChoose(master.id)}
                title={"换成 " + master.name}
              >
                换人
              </Btn>
            )}
          </>
        )}
      </div>
    </article>
  );
});
