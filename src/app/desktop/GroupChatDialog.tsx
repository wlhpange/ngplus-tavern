"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Trash2, UserMinus, Users } from "lucide-react";
import { Avatar, Badge, Btn, Field, Modal, Spinner, TextInput, cx } from "./ui";

/**
 * P2-5 群聊管理对话框（桌面端 HomePage 挂载）。
 * - 创建：当前聊天会长固定为 host，另选 1..3 位角色（总人数 2..4）；
 * - 管理当前群聊：显示参与者、逐个移除（至少保留 2 位）、内联确认后删除群聊；
 * - 数据来自 GET /api/masters 与 GET /api/chat/group?sessionId=；所有文本纯 React 渲染。
 */

export interface GroupChatParticipantView {
  masterId: string;
  name: string;
  position?: number;
  isHost?: boolean;
}

interface MasterOption {
  id: string;
  name: string;
  avatar?: string | null;
  /** 服务端 /api/masters 已过滤归档；这里仍做防御性判断。 */
  archived?: boolean | null;
  archivedAt?: number | null;
}

interface GroupPayload {
  ok?: boolean;
  sessionId?: string;
  title?: string;
  masterId?: string;
  isGroup?: boolean;
  participants?: GroupChatParticipantView[];
  error?: string;
}

const MIN_PARTICIPANTS = 2;
const MAX_OTHER_PARTICIPANTS = 3;
const TITLE_MAX_LENGTH = 40;

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export default function GroupChatDialog({
  open,
  onClose,
  currentMaster,
  sessionId,
  onCreated,
  onChanged,
  onDeleted,
}: {
  open: boolean;
  onClose: () => void;
  currentMaster: { id: string; name: string } | null;
  sessionId: string | null;
  onCreated: (sessionId: string) => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const [masters, setMasters] = useState<MasterOption[] | null>(null);
  const [mastersLoading, setMastersLoading] = useState(false);
  const [mastersError, setMastersError] = useState<string | null>(null);

  const [group, setGroup] = useState<GroupPayload | null>(null);
  const [groupLoading, setGroupLoading] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [manageError, setManageError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const mastersSeq = useRef(0);
  const groupSeq = useRef(0);

  const loadMasters = useCallback(async () => {
    const seq = ++mastersSeq.current;
    setMastersLoading(true);
    setMastersError(null);
    try {
      const res = await fetch("/api/masters", { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as {
        masters?: MasterOption[];
        error?: string;
      } | null;
      if (seq !== mastersSeq.current) return;
      if (!res.ok || !body || !Array.isArray(body.masters)) {
        throw new Error(body?.error || "读取会长列表失败，请稍后重试。");
      }
      setMasters(body.masters);
    } catch (e) {
      if (seq !== mastersSeq.current) return;
      setMasters(null);
      setMastersError(messageOf(e, "读取会长列表失败，请稍后重试。"));
    } finally {
      if (seq === mastersSeq.current) setMastersLoading(false);
    }
  }, []);

  const loadGroup = useCallback(async (sid: string) => {
    const seq = ++groupSeq.current;
    setGroupLoading(true);
    setGroupError(null);
    try {
      const res = await fetch(
        `/api/chat/group?sessionId=${encodeURIComponent(sid)}`,
        { cache: "no-store" },
      );
      const body = (await res.json().catch(() => null)) as GroupPayload | null;
      if (seq !== groupSeq.current) return;
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error || "读取群聊信息失败，请稍后重试。");
      }
      setGroup(body);
    } catch (e) {
      if (seq !== groupSeq.current) return;
      setGroup(null);
      setGroupError(messageOf(e, "读取群聊信息失败，请稍后重试。"));
    } finally {
      if (seq === groupSeq.current) setGroupLoading(false);
    }
  }, []);

  // 每次打开（或所在会话变化）重新读取名册与当前群聊信息，并清掉上一次的草稿/确认态。
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelected([]);
    setTitle("");
    setCreateError(null);
    setCreating(false);
    setManageError(null);
    setRemovingId(null);
    setConfirmDelete(false);
    setDeleting(false);
    void loadMasters();
    if (sessionId) {
      void loadGroup(sessionId);
    } else {
      groupSeq.current += 1;
      setGroup(null);
      setGroupLoading(false);
      setGroupError(null);
    }
    return () => {
      mastersSeq.current += 1;
      groupSeq.current += 1;
    };
  }, [open, sessionId, loadMasters, loadGroup]);

  const hostId = currentMaster?.id ?? null;
  const otherMasters = useMemo(
    () =>
      (masters ?? []).filter(
        (m) => m.id !== hostId && !m.archived && m.archivedAt == null,
      ),
    [masters, hostId],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return otherMasters;
    return otherMasters.filter((m) => m.name.toLowerCase().includes(q));
  }, [otherMasters, query]);

  // 名册刷新后，剔除已不存在或已归档的角色，避免带着坏 id 提交。
  useEffect(() => {
    if (!masters) return;
    setSelected((prev) => {
      const next = prev.filter((id) => otherMasters.some((m) => m.id === id));
      return next.length === prev.length ? prev : next;
    });
  }, [masters, otherMasters]);

  const groupParticipants =
    group?.isGroup && Array.isArray(group.participants) ? group.participants : [];
  const hasCurrentGroup = groupParticipants.length > 0;
  const canRemove = groupParticipants.length > MIN_PARTICIPANTS;
  const atLimit = selected.length >= MAX_OTHER_PARTICIPANTS;

  function toggleCandidate(id: string) {
    if (creating) return;
    setCreateError(null);
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= MAX_OTHER_PARTICIPANTS) return prev;
      return [...prev, id];
    });
  }

  async function handleCreate() {
    if (creating) return;
    if (!currentMaster) {
      setCreateError("还没有可用的聊天会长，请先选择会长后再发起群聊。");
      return;
    }
    if (selected.length < 1) {
      setCreateError("至少选择 1 位其他角色。");
      return;
    }
    if (selected.length > MAX_OTHER_PARTICIPANTS) {
      setCreateError("最多选择 3 位其他角色（含主持共 4 人）。");
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch("/api/chat/group", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          hostMasterId: currentMaster.id,
          participantIds: selected,
          title: title.trim() || undefined,
        }),
      });
      const body = (await res.json().catch(() => null)) as GroupPayload | null;
      if (!res.ok || !body?.ok || typeof body.sessionId !== "string") {
        throw new Error(body?.error || "创建群聊失败，请稍后重试。");
      }
      onCreated(body.sessionId);
      onClose();
    } catch (e) {
      setCreateError(messageOf(e, "创建群聊失败，请稍后重试。"));
    } finally {
      setCreating(false);
    }
  }

  async function handleRemove(participant: GroupChatParticipantView) {
    if (!sessionId || removingId || deleting || !hasCurrentGroup) return;
    if (!canRemove) {
      setManageError(`群聊至少需要保留 ${MIN_PARTICIPANTS} 位参与者。`);
      return;
    }
    const nextIds = groupParticipants
      .map((p) => p.masterId)
      .filter((id) => id !== participant.masterId);
    setRemovingId(participant.masterId);
    setManageError(null);
    setConfirmDelete(false);
    try {
      const res = await fetch("/api/chat/group", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "updateParticipants",
          sessionId,
          participantIds: nextIds,
        }),
      });
      const body = (await res.json().catch(() => null)) as GroupPayload | null;
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error || "移除参与者失败，请稍后重试。");
      }
      if (Array.isArray(body.participants)) {
        setGroup((prev) => (prev ? { ...prev, participants: body.participants } : prev));
      }
      onChanged();
    } catch (e) {
      setManageError(messageOf(e, "移除参与者失败，请稍后重试。"));
    } finally {
      setRemovingId(null);
    }
  }

  async function handleDelete() {
    if (!sessionId || deleting || removingId) return;
    setDeleting(true);
    setManageError(null);
    try {
      const res = await fetch("/api/chat/group", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "delete", sessionId }),
      });
      const body = (await res.json().catch(() => null)) as GroupPayload | null;
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error || "删除群聊失败，请稍后重试。");
      }
      onDeleted();
      onClose();
    } catch (e) {
      setManageError(messageOf(e, "删除群聊失败，请稍后重试。"));
    } finally {
      setDeleting(false);
    }
  }

  if (!open) return null;

  return (
    <Modal
      title="群聊"
      kicker="GROUP CHAT · 多人同席"
      icon={<Users size={18} strokeWidth={1.7} />}
      onClose={onClose}
      width={660}
      footer={
        <div className="ngd-group-foot">
          <span className="ngd-group-footnote">群聊归属当前聊天会长；可在「对话卷宗」里随时切回。</span>
          <Btn tone="quiet" size="sm" onClick={onClose}>关闭</Btn>
        </div>
      }
    >
      <div className="ngd-group-dialog">
        <p className="ngd-group-lead">
          让当前会长担任主持，邀请 1–3 位其他角色同席（最多 4 人）。每轮默认按参与者顺序自动轮换发言，也可以在下方的「本轮发言」里指定发言人。
        </p>

        {groupLoading ? (
          <div className="ngd-group-loading"><Spinner size={14} label="读取当前群聊……" /></div>
        ) : null}

        {groupError ? (
          <div className="ngd-group-error" role="alert">
            <span>{groupError}</span>
            {sessionId ? (
              <button type="button" className="ngd-textbtn gold" onClick={() => void loadGroup(sessionId)}>重试</button>
            ) : null}
          </div>
        ) : null}

        {!groupLoading && !groupError && hasCurrentGroup ? (
          <section className="ngd-group-section" aria-label="当前群聊">
            <div className="ngd-group-sectionhead">
              <h3 className="ngd-group-h3">当前群聊</h3>
              <span className="ngd-group-sessiontitle">{group?.title || "群聊"}</span>
            </div>
            <div className="ngd-group-rows">
              {groupParticipants.map((p) => (
                <div key={p.masterId} className="ngd-group-row">
                  <Avatar name={p.name} size={30} />
                  <div className="ngd-group-rowmain">
                    <span className="ngd-group-name">{p.name}</span>
                    {p.isHost ? <span className="ngd-group-hostmark">主持 / 发起</span> : null}
                  </div>
                  {p.isHost ? (
                    <Badge tint="gold">主持</Badge>
                  ) : (
                    <Btn
                      tone="ghost"
                      size="xs"
                      icon={<UserMinus size={11} />}
                      loading={removingId === p.masterId}
                      disabled={!canRemove || removingId !== null || deleting}
                      onClick={() => void handleRemove(p)}
                      title={canRemove ? "从当前群聊移除这位角色" : "群聊至少保留 2 位参与者，不能再移除"}
                    >
                      {removingId === p.masterId ? "移除中…" : "移除"}
                    </Btn>
                  )}
                </div>
              ))}
            </div>
            <p className="ngd-group-hint">
              {canRemove
                ? "移除角色会清掉该角色在本会话的变量与专属记忆，历史消息保留。"
                : `群聊至少保留 ${MIN_PARTICIPANTS} 位参与者，现在不能再移除。`}
            </p>
            <p className="ngd-group-note">
              默认按参与者顺序确定性轮换发言：上一位发言者的下一位接力。群聊暂不支持脚本沙箱（仅单聊可用）。
            </p>
            {manageError ? <div className="ngd-group-error" role="alert">{manageError}</div> : null}
            {!confirmDelete ? (
              <div className="ngd-group-danger">
                <Btn
                  tone="danger"
                  size="xs"
                  icon={<Trash2 size={11} />}
                  disabled={removingId !== null || deleting}
                  onClick={() => { setConfirmDelete(true); setManageError(null); }}
                >
                  删除群聊
                </Btn>
                <span className="ngd-group-hint">删除后，本群聊的消息会一起离开协会，无法找回。</span>
              </div>
            ) : (
              <div className="ngd-group-confirm" role="group" aria-label="确认删除群聊">
                <p>确定删除「{group?.title || "群聊"}」？这段群聊与其中的消息会被永久删除。</p>
                <div className="ngd-group-confirmactions">
                  <Btn tone="quiet" size="xs" disabled={deleting} onClick={() => setConfirmDelete(false)}>取消</Btn>
                  <Btn tone="danger" size="xs" loading={deleting} onClick={() => void handleDelete()}>确认删除</Btn>
                </div>
              </div>
            )}
          </section>
        ) : null}

        <section className="ngd-group-section" aria-label="发起群聊">
          <div className="ngd-group-sectionhead">
            <h3 className="ngd-group-h3">发起新群聊</h3>
            <span className="ngd-group-count">含主持共 2–4 人</span>
          </div>

          {currentMaster ? (
            <div className="ngd-group-host">
              <Avatar name={currentMaster.name} size={34} />
              <div className="ngd-group-rowmain">
                <span className="ngd-group-name">{currentMaster.name}</span>
                <span className="ngd-group-sub">当前聊天会长 · 固定为主持 / 发起，不可取消</span>
              </div>
              <Badge tint="gold">主持 / 发起</Badge>
            </div>
          ) : (
            <div className="ngd-group-error" role="alert">
              还没有可用的聊天会长。请先到「会长」中选择一位会长，再回来发起群聊。
            </div>
          )}

          <Field label="搜索其他角色">
            <input
              className="ngd-input"
              type="search"
              value={query}
              placeholder="按名字筛选"
              disabled={creating}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="搜索其他角色"
            />
          </Field>

          <div className="ngd-group-pickhead">
            <span className="ngd-label">选择其他角色</span>
            <span className="ngd-group-count">
              {selected.length === 0
                ? "至少选择 1 位，最多 3 位其他角色"
                : `已选 ${selected.length} / ${MAX_OTHER_PARTICIPANTS} 位其他角色`}
            </span>
          </div>

          {mastersLoading && masters === null ? (
            <div className="ngd-group-loading"><Spinner size={14} label="读取会长名册……" /></div>
          ) : null}

          {mastersError ? (
            <div className="ngd-group-error" role="alert">
              <span>{mastersError}</span>
              <button type="button" className="ngd-textbtn gold" onClick={() => void loadMasters()}>重试</button>
            </div>
          ) : null}

          {masters !== null ? (
            filtered.length === 0 ? (
              <p className="ngd-group-empty">
                {otherMasters.length === 0
                  ? "没有其他可选角色——至少还需要一位不同角色才能发起群聊。"
                  : "没有匹配的角色，换个关键词试试。"}
              </p>
            ) : (
              <div className="ngd-group-candidates" role="group" aria-label="可邀请的角色">
                {filtered.map((m) => {
                  const checked = selected.includes(m.id);
                  const blocked = !checked && atLimit;
                  return (
                    <label
                      key={m.id}
                      className={cx("ngd-group-candidate", checked && "is-on", blocked && "is-full")}
                      title={blocked ? "最多选择 3 位其他角色" : undefined}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={creating || blocked}
                        onChange={() => toggleCandidate(m.id)}
                      />
                      <Avatar name={m.name} url={m.avatar ?? null} size={28} />
                      <span className="ngd-group-candidate-name">{m.name}</span>
                      {checked ? <Check size={13} strokeWidth={2.1} aria-hidden /> : null}
                    </label>
                  );
                })}
              </div>
            )
          ) : null}

          <TextInput
            label="群聊标题（可选）"
            hint={`留空时标题用「群聊」；${TITLE_MAX_LENGTH} 字以内。`}
            value={title}
            onChange={(value) => { setTitle(value); setCreateError(null); }}
            placeholder="群聊"
            maxLength={TITLE_MAX_LENGTH}
            disabled={creating}
          />

          {createError ? <div className="ngd-group-error" role="alert">{createError}</div> : null}

          <div className="ngd-group-createactions">
            <Btn
              tone="gold"
              size="sm"
              icon={<Users size={12} />}
              loading={creating}
              disabled={!currentMaster || selected.length < 1 || selected.length > MAX_OTHER_PARTICIPANTS}
              onClick={() => void handleCreate()}
            >
              创建群聊
            </Btn>
            <span className="ngd-group-hint">
              {!currentMaster
                ? "先选择一位会长后才能创建群聊。"
                : selected.length < 1
                  ? "还需至少选择 1 位其他角色。"
                  : `共 ${selected.length + 1} 位参与者（含主持）。`}
            </span>
          </div>
        </section>
      </div>
    </Modal>
  );
}

