"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  FileUp,
  RotateCw,
  UserPlus,
  Users,
} from "lucide-react";
import "./MastersPage.css";
import { useDesktop } from "./context";
import type { MasterItem } from "./types";
import {
  Badge,
  BrandMark,
  Btn,
  EmptyState,
  Kicker,
  Modal,
  PageShell,
  cx,
} from "./ui";
import { MasterCard } from "./masters-desk/MasterCard";
import { PortraitStudio } from "./masters-desk/PortraitStudio";
import { GreetingDialog } from "./masters-desk/GreetingDialog";
import { CreateMasterDialog } from "./masters-desk/CreateMasterDialog";
import { ImportCardDialog } from "./masters-desk/ImportCardDialog";
import {
  Notice,
  errorText,
  readJson,
  type ImportResult,
  type PortraitVariant,
} from "./masters-desk/shared";

interface AvatarOverride {
  avatar?: string | null;
  avatarAlt?: string | null;
}

/** 会不会与旧版的「换人」重复：只在 onboarding 出现顶部跳过，管理页只在页头出入口。 */
export default function MastersPage() {
  const {
    onboarding,
    masters: ctxMasters,
    activeMasterId,
    activeMaster,
    intimacyLabel,
    rpEnabled,
    refreshShell,
    completeOnboarding,
    toast,
    openSettings,
  } = useDesktop();

  const [studioId, setStudioId] = useState<string | null>(null);
  const [greetingId, setGreetingId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MasterItem | null>(null);
  const [deleteDarkCount, setDeleteDarkCount] = useState(0);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [checkingDeleteId, setCheckingDeleteId] = useState<string | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [avatarOverride, setAvatarOverride] = useState<Record<string, AvatarOverride>>({});
  const queryHandled = useRef(false);

  /** 头像刚换完时先用本地路径顶上，refreshShell 回来后再以服务端为准。 */
  const masters = useMemo<MasterItem[]>(
    () =>
      ctxMasters.map((m) => {
        const o = avatarOverride[m.id];
        if (!o) return m;
        return {
          ...m,
          avatar: o.avatar !== undefined ? o.avatar : m.avatar,
          avatarAlt: o.avatarAlt !== undefined ? o.avatarAlt : m.avatarAlt,
        };
      }),
    [ctxMasters, avatarOverride],
  );

  const activeId = activeMasterId ?? activeMaster?.id ?? null;
  const activeNow = useMemo(
    () => masters.find((m) => m.id === activeId) ?? null,
    [masters, activeId],
  );
  const studioMaster = studioId ? masters.find((m) => m.id === studioId) ?? null : null;
  const greetingMaster = greetingId ? masters.find((m) => m.id === greetingId) ?? null : null;
  const pageBusy = switchingId !== null || skipping || deletingId !== null || checkingDeleteId !== null;

  const portraitCount = masters.filter((m) => Boolean(m.avatar)).length;
  const sigilCount = masters.filter((m) => !m.avatar).length;
  const altCount = masters.filter((m) => Boolean(m.avatarAlt)).length;

  // 方便用 ?portrait=master_vila（或会长名字）直达肖像工作室。
  useEffect(() => {
    if (onboarding || queryHandled.current) return;
    const q = new URLSearchParams(window.location.search);
    const wanted = q.get("portrait") ?? q.get("studio");
    if (!wanted) {
      queryHandled.current = true;
      return;
    }
    if (masters.length === 0) return;
    queryHandled.current = true;
    const found = masters.find((m) => m.id === wanted || m.name === wanted);
    if (found) setStudioId(found.id);
  }, [masters, onboarding]);

  // 名册变了（归档 / 换人后重新读取）就收起已经不存在的主角的弹窗。
  useEffect(() => {
    if (studioId && !masters.some((m) => m.id === studioId)) setStudioId(null);
    if (greetingId && !masters.some((m) => m.id === greetingId)) setGreetingId(null);
  }, [masters, studioId, greetingId]);

  const reloadMasters = useCallback(
    async (announce = false) => {
      if (refreshing) return;
      setRefreshing(true);
      try {
        const res = await fetch("/api/masters", { cache: "no-store" });
        if (!res.ok) throw new Error("bad");
        await refreshShell();
        setError(null);
        if (announce) toast("名册已重新读取。", "success");
      } catch {
        setError("没能读到协会名册，请检查本地服务后再试。");
      } finally {
        setRefreshing(false);
      }
    },
    [refreshing, refreshShell, toast],
  );

  const applyLocalPortrait = useCallback(
    (masterId: string, variant: PortraitVariant, url: string | null) => {
      setAvatarOverride((prev) => ({
        ...prev,
        [masterId]: {
          ...prev[masterId],
          ...(variant === "alt" ? { avatarAlt: url } : { avatar: url }),
        },
      }));
    },
    [],
  );

  const chooseMaster = useCallback(
    async (id: string) => {
      if (switchingId || skipping || deletingId) return;
      setSwitchingId(id);
      setError(null);
      try {
        const res = await fetch("/api/masters/activate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ masterId: id }),
        });
        const data = await readJson(res);
        const msg = errorText(data, "");
        if (!res.ok || msg) {
          setError(msg || "交接仪式出了点状况，请再试一次。");
          return;
        }
        if (onboarding) {
          try {
            await completeOnboarding();
          } catch {
            setError("会长已经选好了，但开门时出了点状况。请再点一次「选 TA 执掌」。");
          }
          return;
        }
        await refreshShell();
        const chosen = ctxMasters.find((m) => m.id === id);
        toast((chosen?.name ?? "会长") + " 接过了协会的钥匙。", "gold");
      } catch {
        setError("网络不通，没能完成交接。请检查本地服务后再试。");
      } finally {
        setSwitchingId(null);
      }
    },
    [switchingId, skipping, deletingId, onboarding, completeOnboarding, refreshShell, ctxMasters, toast],
  );

  const skipOnboarding = useCallback(async () => {
    if (switchingId || skipping) return;
    setSkipping(true);
    setError(null);
    try {
      await completeOnboarding();
    } catch {
      setError("门还没开成，请再点一次「先不选，直接进门」。");
    } finally {
      setSkipping(false);
    }
  }, [switchingId, skipping, completeOnboarding]);

  const askRemove = useCallback(
    async (m: MasterItem) => {
      if (deletingId || switchingId || checkingDeleteId || deleteTarget) return;
      setCheckingDeleteId(m.id);
      setError(null);
      let count = 0;
      try {
        const res = await fetch("/api/chat/dark-scenes?masterId=" + encodeURIComponent(m.id), { cache: "no-store" });
        const d = (await res.json().catch(() => null)) as { ok?: boolean; images?: unknown[]; error?: string } | null;
        if (!res.ok || !d?.ok || !Array.isArray(d.images)) {
          throw new Error(d?.error ?? "没能读取暗面时刻图库。");
        }
        count = d.images.length;
      } catch (e) {
        setCheckingDeleteId(null);
        setError("先没能读到这位会长的暗面时刻图库，所以没有删除：" + (e instanceof Error ? e.message : "网络不通"));
        return;
      }
      setCheckingDeleteId(null);
      setDeleteError(null);
      setDeleteDarkCount(count);
      setDeleteTarget(m);
    },
    [deletingId, switchingId, checkingDeleteId, deleteTarget],
  );

  const doRemove = useCallback(
    async (alsoDeleteDark: boolean) => {
      const target = deleteTarget;
      if (!target || deletingId) return;
      setDeletingId(target.id);
      setDeleteError(null);
      setError(null);
      try {
        const res = await fetch("/api/masters/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ masterId: target.id, deleteDarkImages: alsoDeleteDark }),
        });
        const data = (await readJson(res)) as {
          ok?: boolean;
          error?: string;
          darkImagesDeleted?: number;
          darkImagesKept?: number;
        } | null;
        const msg = errorText(data, "");
        if (!res.ok || msg) {
          const text = msg || "删除失败，请再试一次。";
          setError(text);
          setDeleteError(text);
          return;
        }
        const deleted = Number(data?.darkImagesDeleted ?? 0);
        const kept = Number(data?.darkImagesKept ?? 0);
        setDeleteTarget(null);
        setDeleteDarkCount(0);
        setAvatarOverride((prev) => {
          if (!(target.id in prev)) return prev;
          const next = { ...prev };
          delete next[target.id];
          return next;
        });
        await refreshShell();
        if (alsoDeleteDark && deleted > 0) {
          toast("「" + target.name + "」已经离开了协会，" + deleted + " 张暗面时刻一并删除。", "info");
        } else if (!alsoDeleteDark && kept > 0) {
          toast("「" + target.name + "」已经离开了协会；" + kept + " 张暗面时刻保留在本机，没有删除。", "info");
        } else {
          toast("「" + target.name + "」已经离开了协会。", "info");
        }
      } catch {
        const text = "网络不通，没能删除这位会长。";
        setError(text);
        setDeleteError(text);
      } finally {
        setDeletingId(null);
      }
    },
    [deleteTarget, deletingId, refreshShell, toast],
  );

  const handleCreated = useCallback(
    async (masterId: string, name: string) => {
      setCreateOpen(false);
      setError(null);
      setSwitchingId(masterId);
      try {
        await refreshShell();
        const res = await fetch("/api/masters/activate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ masterId }),
        });
        const data = await readJson(res);
        const msg = errorText(data, "");
        if (!res.ok || msg) {
          setError(
            "「" + name + "」已经入席，但还没能接过钥匙：" + (msg || "请稍后在名册里点「换人」。"),
          );
          return;
        }
        await refreshShell();
        toast("「" + name + "」入席，接过了协会的钥匙。", "gold");
      } catch {
        setError("「" + name + "」可能已经入席，但刷新名册时出了点状况。请点「重新读取」确认。");
      } finally {
        setSwitchingId(null);
      }
    },
    [refreshShell, toast],
  );

  const handleImported = useCallback(
    async (result: ImportResult) => {
      setImportOpen(false);
      setError(null);
      try {
        await refreshShell();
        const wbNote =
          result.worldBookEntries > 0 ? "，世界书 " + result.worldBookEntries + " 条" : "";
        const tr = result.translated;
        const trNote =
          tr.fields > 0 || tr.entries > 0
            ? "（已翻译 " +
              tr.fields +
              " 处字段" +
              (tr.entries > 0 ? "、" + tr.entries + " 条世界书" : "") +
              "）"
            : "";
        const specNote = result.spec ? "（" + result.spec.toUpperCase() + "）" : "";
        toast(
          "已请来「" + result.name + "」" + specNote + wbNote + trNote + "。",
          "success",
        );
        if (result.warning) toast(result.warning, "error");
      } catch {
        setError("角色卡已导入，但刷新名册时出了点状况。请点「重新读取」确认。");
      }
    },
    [refreshShell, toast],
  );

  const defaultName =
    activeNow?.name ?? masters.find((m) => m.isOfficial)?.name ?? "薇拉";

  if (onboarding) {
    return (
      <div className="ngd-mst-onboard">
        <div className="ngd-mst-onboard-inner">
          <header className="ngd-mst-obtop">
            <div className="ngd-mst-obbrand">
              <BrandMark size={30} />
              <div>
                <div className="ngd-mst-obname">二周目协会</div>
                <div className="ngd-mst-obsub">
                  <i aria-hidden />
                  NG+ GUILD
                </div>
              </div>
            </div>
            <div className="ngd-mst-obtopright">
              <Btn
                tone="ghost"
                size="sm"
                className="ngd-mst-skip"
                loading={skipping}
                disabled={switchingId !== null}
                trailingIcon={
                  skipping ? undefined : <ArrowRight size={13} strokeWidth={1.9} />
                }
                onClick={() => void skipOnboarding()}
              >
                先不选，直接进门
              </Btn>
              <span className="ngd-mst-obphase">
                <i aria-hidden />
                第二幕 · 择主
              </span>
            </div>
          </header>

          <div className="ngd-mst-obhead">
            <Kicker text="THE SECOND ACT · 择主" />
            <h1 className="ngd-mst-obtitle">这间协会在等它的主人</h1>
            <p className="ngd-mst-obdesc">
              你想让它落在谁手里？换人是游戏内事件：记忆保留，每位会长各有自己的好感。不选也没关系——协会默认由
              {defaultName}执掌。
            </p>
          </div>

          {error ? (
            <div className="ngd-mst-obnotice">
              <Notice tone="danger" onDismiss={() => setError(null)}>
                {error}
              </Notice>
            </div>
          ) : null}

          {masters.length === 0 ? (
            <div className="ngd-panel ngd-mst-emptywrap">
              <EmptyState
                icon={<Users size={22} strokeWidth={1.7} />}
                title="候选人们还在路上"
                text="名册暂时是空的。稍等片刻，或者重新读取一次。"
                action={
                  <Btn
                    tone="quiet"
                    size="sm"
                    icon={<RotateCw size={12} strokeWidth={1.8} />}
                    loading={refreshing}
                    onClick={() => void reloadMasters(true)}
                  >
                    重新读取名册
                  </Btn>
                }
              />
            </div>
          ) : (
            <div className="ngd-mst-grid ngd-mst-obgrid">
              {masters.map((m) => (
                <MasterCard
                  key={m.id}
                  master={m}
                  mode="onboarding"
                  active={m.id === activeId}
                  rpEnabled={rpEnabled}
                  switching={switchingId === m.id}
                  busy={pageBusy}
                  deleting={false}
                  onChoose={(id) => void chooseMaster(id)}
                />
              ))}
            </div>
          )}

          <p className="ngd-mst-obfoot">
            协会默认由{defaultName}执掌；进门后也可以随时在「会长们」里换人。
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <PageShell
        kicker="THE CURATORS · 会长们"
        title="今夜，谁在灯下等你"
        subtitle={
          "换人是游戏内事件：记忆保留；每位会长各有自己的好感（当前：" +
          (intimacyLabel || "初识") +
          "）。"
        }
        actions={
          <>
            <Btn
              tone="quiet"
              size="sm"
              icon={<UserPlus size={13} strokeWidth={1.9} />}
              onClick={() => setCreateOpen(true)}
            >
              新增会长
            </Btn>
            <Btn
              tone="gold"
              size="sm"
              icon={<FileUp size={13} strokeWidth={1.9} />}
              onClick={() => setImportOpen(true)}
            >
              导入角色卡
            </Btn>
          </>
        }
        pageClassName="ngd-mst-page"
        bodyClassName="ngd-mst-body"
      >
        <div className="ngd-mst-layout">
          <div className="ngd-mst-maincol">
            {error ? (
              <div className="ngd-mst-pageerror">
                <Notice
                  tone="danger"
                  onDismiss={() => setError(null)}
                  action={
                    <Btn
                      tone="quiet"
                      size="xs"
                      icon={<RotateCw size={11} strokeWidth={1.8} />}
                      loading={refreshing}
                      onClick={() => void reloadMasters(false)}
                    >
                      重新读取
                    </Btn>
                  }
                >
                  {error}
                </Notice>
              </div>
            ) : null}

            {masters.length === 0 ? (
              <div className="ngd-panel ngd-mst-emptywrap">
                <EmptyState
                  icon={<Users size={22} strokeWidth={1.7} />}
                  title="名册还是空的"
                  text="协会还空着。用右上角的「新增会长」手填一张卡，或「导入角色卡」把酒馆里的角色请进来。"
                  action={
                    <Btn
                      tone="quiet"
                      size="sm"
                      icon={<RotateCw size={12} strokeWidth={1.8} />}
                      loading={refreshing}
                      onClick={() => void reloadMasters(true)}
                    >
                      重新读取名册
                    </Btn>
                  }
                />
              </div>
            ) : (
              <>
                <div className="ngd-mst-grid">
                  {masters.map((m) => (
                    <MasterCard
                      key={m.id}
                      master={m}
                      mode="manage"
                      active={m.id === activeId}
                      rpEnabled={rpEnabled}
                      switching={switchingId === m.id}
                      busy={pageBusy}
                      deleting={deletingId === m.id}
                      onChoose={(id) => void chooseMaster(id)}
                      onPortrait={setStudioId}
                      onGreeting={setGreetingId}
                      onRemove={(item) => void askRemove(item)}
                    />
                  ))}
                </div>
                <p className="ngd-mst-colophon">
                  换人不清空记忆；每位会长各自记着与你的旧账。
                </p>
              </>
            )}
          </div>

          <aside className="ngd-mst-side" aria-label="协会侧栏">
            <section className="ngd-panel ngd-mst-sidecard">
              <Kicker text="夜航肖像" tint="var(--n-gold)" />
              <div className="ngd-mst-sidehead">
                <h2 className="ngd-mst-sidetitle">立绘卡</h2>
                <Badge tint={rpEnabled ? "rose" : "muted"}>
                  {rpEnabled ? "暗面已开启" : "仅常服"}
                </Badge>
              </div>
              <p className="ngd-mst-sidetext">
                大幅肖像会出现在主厅右侧和会长卡上。没有立绘的会长，使用金线星象牌兜底。
              </p>
              <div className="ngd-mst-stats">
                <div className="ngd-mst-stat">
                  <b>{portraitCount}</b>
                  <span>常服</span>
                </div>
                <div className="ngd-mst-stat">
                  <b>{sigilCount}</b>
                  <span>星象牌</span>
                </div>
                <div className={cx("ngd-mst-stat", rpEnabled ? "is-rose" : "is-locked")}>
                  <b>{altCount}</b>
                  <span>暗面</span>
                </div>
              </div>
              {rpEnabled ? (
                <p className="ngd-mst-sidefootnote">
                  R18 已开启：设置过暗面的会长会优先展示暗面肖像。
                </p>
              ) : (
                <p className="ngd-mst-sidefootnote is-locked">
                  暗面立绘随 R18 内容开启可见。
                  <button
                    type="button"
                    className="ngd-mst-textlink"
                    onClick={() => openSettings("general")}
                  >
                    去设置开启
                  </button>
                </p>
              )}
              <p className="ngd-mst-sidehint">在会长卡上点「肖像」，即可上传常服或暗面立绘。</p>
            </section>

            <section className="ngd-panel ngd-mst-sidecard">
              <Kicker text="协会座位" tint="var(--n-aqua)" />
              <div className="ngd-mst-seatrow">
                <span>现任</span>
                <b className="ngd-mst-seatname" title={activeNow?.name ?? ""}>
                  {activeNow?.name ?? "—"}
                </b>
              </div>
              <div className="ngd-mst-seatrow">
                <span>好感</span>
                <b className="ngd-mst-seatgold">{intimacyLabel || "初识"}</b>
              </div>
              <div className="ngd-mst-seatrow">
                <span>在册</span>
                <b className="ngd-mst-seatcount">{masters.length} 位</b>
              </div>
              <div className="ngd-mst-sidehr" />
              <p className="ngd-mst-sidetext is-small">
                会长记得所有交接过的旧账；删除一位会长会带走 ta 的酒馆对话，但账目不会说谎。
              </p>
            </section>

            <div className="ngd-mst-sidereload">
              <button
                type="button"
                className="ngd-mst-reload"
                onClick={() => void reloadMasters(true)}
                disabled={refreshing}
              >
                <RotateCw
                  size={12}
                  strokeWidth={1.8}
                  className={refreshing ? "ngd-spin" : undefined}
                />
                重新读取名册
              </button>
              <span className="ngd-mst-sidemotto">人不是档案，但协会把你们放在一起</span>
            </div>
          </aside>
        </div>
      </PageShell>

      {studioMaster ? (
        <PortraitStudio
          key={studioMaster.id}
          master={studioMaster}
          rpEnabled={rpEnabled}
          onClose={() => setStudioId(null)}
          onLocalPortrait={applyLocalPortrait}
          onGoSettings={() => {
            setStudioId(null);
            openSettings("general");
          }}
        />
      ) : null}

      {greetingMaster ? (
        <GreetingDialog
          key={greetingMaster.id}
          master={greetingMaster}
          onClose={() => setGreetingId(null)}
          onSaved={async () => {
            await refreshShell();
            toast("已为「" + greetingMaster.name + "」记下新的开场白。", "success");
          }}
        />
      ) : null}

      {createOpen ? (
        <CreateMasterDialog onClose={() => setCreateOpen(false)} onCreated={handleCreated} />
      ) : null}

      {importOpen ? (
        <ImportCardDialog onClose={() => setImportOpen(false)} onImported={handleImported} />
      ) : null}

      {deleteTarget ? (
        <Modal
          title={"删除「" + deleteTarget.name + "」？"}
          kicker="ARCHIVE MEMBER"
          width={540}
          onClose={() => {
            if (deletingId) return;
            setDeleteTarget(null);
            setDeleteError(null);
          }}
          footer={
            <>
              <Btn
                tone="ghost"
                size="sm"
                disabled={Boolean(deletingId)}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteError(null);
                }}
              >
                取消
              </Btn>
              {deleteDarkCount > 0 ? (
                <Btn
                  tone="ghost"
                  size="sm"
                  disabled={Boolean(deletingId)}
                  onClick={() => void doRemove(false)}
                >
                  仅删会长，保留暗面图
                </Btn>
              ) : null}
              <Btn
                tone="danger"
                size="sm"
                loading={deletingId === deleteTarget.id}
                disabled={Boolean(deletingId)}
                onClick={() => void doRemove(true)}
              >
                {deleteDarkCount > 0 ? "删除会长并删 " + deleteDarkCount + " 张暗面图" : "删除会长"}
              </Btn>
            </>
          }
        >
          <p className="ngd-dialog-msg">
            「{deleteTarget.name}」的交接记录会留在协会卷宗里，但 ta 的酒馆聊天记录、任务记录与记忆会一并删除，无法恢复。
          </p>
          {deleteDarkCount > 0 ? (
            <div className="ngd-del-darkbox">
              <strong>这位会长的暗面时刻图库有 {deleteDarkCount} 张</strong>
              <p>删除会长时，要不要一起删除这些暗面时刻图片？</p>
              <p className="ngd-del-darkhint">
                选「仅删会长，保留暗面图」：图片文件与图库记录留在本机（不删文件；该会长从名册消失后暂无查看入口）。选「删除会长并删 … 张暗面图」：记录与文件一并永久删除，无法找回。
              </p>
            </div>
          ) : null}
          {deleteError ? (
            <div className="ngd-del-error" role="alert">{deleteError}</div>
          ) : null}
        </Modal>
      ) : null}
    </>
  );
}