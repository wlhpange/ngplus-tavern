"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { Sparkles, Upload, UserPlus } from "lucide-react";
import { Btn, MasterPortrait, Modal, TextArea, TextInput } from "../ui";
import {
  Notice,
  avatarPath,
  errorText,
  readJson,
  uploadAvatarBlob,
  validateImage,
  type ForgedCard,
} from "./shared";

/** 新增会长：手填角色卡字段 + 可选头像 + 可选 AI 补全（/api/masters/forge）。 */
export function CreateMasterDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (masterId: string, name: string) => void | Promise<void>;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [personality, setPersonality] = useState("");
  const [scenario, setScenario] = useState("");
  const [firstMes, setFirstMes] = useState("");
  const [tags, setTags] = useState("");

  const [avatarFile, setAvatarFile] = useState<string | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  const [forging, setForging] = useState(false);
  const [forgedPersona, setForgedPersona] = useState<ForgedCard | null>(null);
  const [forgeMsg, setForgeMsg] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasSomeField = Boolean(
    name.trim() ||
      description.trim() ||
      personality.trim() ||
      scenario.trim() ||
      firstMes.trim() ||
      tags.trim(),
  );
  const canSubmit = Boolean(name.trim()) && Boolean(description.trim() || firstMes.trim());
  const locked = creating || forging;

  function handleClose() {
    if (creating || forging) return;
    onClose();
  }

  async function onAvatarFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || avatarBusy) return;
    const invalid = validateImage(file);
    if (invalid) {
      setError(invalid);
      return;
    }
    setAvatarBusy(true);
    setError(null);
    try {
      const stored = await uploadAvatarBlob(file, file.name);
      setAvatarFile(stored);
      setAvatarPreview(avatarPath(stored));
    } catch (err) {
      setError(err instanceof Error ? err.message : "头像没有传上，请再试一次。");
    } finally {
      setAvatarBusy(false);
    }
  }

  function clearAvatar() {
    setAvatarFile(null);
    setAvatarPreview(null);
  }

  async function forge() {
    if (forging || creating || !hasSomeField) return;
    setForging(true);
    setError(null);
    setForgeMsg(null);
    try {
      const res = await fetch("/api/masters/forge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          description,
          personality,
          scenario,
          firstMes,
          tags,
        }),
      });
      const data = await readJson(res);
      const msg = errorText(data, "");
      if (!res.ok || msg) {
        setError(msg || "AI 没能生成，请再试一次。");
        return;
      }
      const card = (data as { card?: ForgedCard } | null)?.card;
      if (!card) {
        setError("AI 没有返回可用的角色卡，请再试一次。");
        return;
      }
      if (!name.trim()) setName(card.name ?? "");
      if (!description.trim()) setDescription(card.description ?? card.self_intro ?? "");
      if (!personality.trim()) setPersonality((card.personality ?? []).join("，"));
      if (!scenario.trim()) setScenario(card.scenario ?? "");
      if (!firstMes.trim()) setFirstMes(card.first_mes ?? "");
      if (!tags.trim()) setTags((card.tags ?? []).join("，"));
      setForgedPersona(card);
      setForgeMsg("已按你写的内容补全，检查一遍，没问题就点「创建这位会长」。");
    } catch {
      setError("网络不通，AI 没能生成。");
    } finally {
      setForging(false);
    }
  }

  async function create() {
    if (creating || forging || avatarBusy) return;
    if (!name.trim()) {
      setError("请先给这位会长起个名字。");
      return;
    }
    if (!description.trim() && !firstMes.trim()) {
      setError("至少写一段描述，或一句开场白——不然会长不知道该怎么说话。");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/masters/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          card: {
            name,
            description,
            personality,
            scenario,
            firstMes,
            tags,
            avatar: avatarFile ?? "",
          },
          persona: forgedPersona,
        }),
      });
      const data = await readJson(res);
      const msg = errorText(data, "");
      if (!res.ok || msg) {
        setError(msg || "新增失败。");
        return;
      }
      const d = data as { masterId?: string; name?: string } | null;
      if (!d?.masterId) {
        setError("新增失败：没有拿到会长的编号，请再试一次。");
        return;
      }
      await onCreated(d.masterId, d.name ?? name.trim());
    } catch {
      setError("网络不通，没能新增会长。");
    } finally {
      setCreating(false);
    }
  }

  return (
    <Modal
      title="请一位新会长入席"
      kicker="NEW CURATOR · 新增会长"
      icon={<UserPlus size={18} strokeWidth={1.8} />}
      onClose={handleClose}
      width={820}
      className="ngd-mst-create"
      footer={
        <>
          <Btn tone="ghost" size="sm" disabled={locked} onClick={handleClose}>
            取消
          </Btn>
          <Btn
            tone="gold"
            size="sm"
            icon={<UserPlus size={12} strokeWidth={1.9} />}
            loading={creating}
            disabled={!canSubmit || locked || avatarBusy}
            onClick={() => void create()}
          >
            创建这位会长
          </Btn>
        </>
      }
    >
      <div className="ngd-mst-createbody">
        <p className="ngd-mst-createintro">
          填一张会长卡：名字、描述、性格、场景、开场白。填不动的部分，可以交给 AI 按你已写的补全。
        </p>

        <div className="ngd-mst-createcols">
          <div className="ngd-mst-createcol">
            <div className="ngd-mst-createavatar">
              <div className="ngd-mst-createposter">
                <MasterPortrait
                  masterId="master_new"
                  name={name.trim() || "新"}
                  imageURL={avatarPreview}
                  height={128}
                />
              </div>
              <div className="ngd-mst-createavatarmeta">
                <span className="ngd-mst-formlabel">
                  头像<em>可选</em>
                </span>
                <span className="ngd-hint">推荐竖幅 2:3 · 单张 ≤ 8MB</span>
                <div className="ngd-mst-createavatarbtns">
                  <Btn
                    tone="quiet"
                    size="xs"
                    icon={<Upload size={11} strokeWidth={1.8} />}
                    loading={avatarBusy}
                    disabled={avatarBusy || locked}
                    onClick={() => avatarInputRef.current?.click()}
                  >
                    {avatarFile ? "更换头像" : "上传头像"}
                  </Btn>
                  {avatarFile ? (
                    <Btn
                      tone="ghost"
                      size="xs"
                      disabled={avatarBusy || locked}
                      onClick={clearAvatar}
                    >
                      移除
                    </Btn>
                  ) : null}
                </div>
              </div>
            </div>

            <TextInput
              label="名字"
              hint="必填 · 最多 40 字"
              value={name}
              onChange={(v) => setName(v)}
              placeholder="这位会长叫什么？"
              maxLength={40}
              autoFocus
              disabled={locked}
            />
            <TextInput
              label="性格"
              hint="逗号分隔，如：爽朗、精明、护短"
              value={personality}
              onChange={(v) => setPersonality(v)}
              placeholder="爽朗、精明、护短"
              maxLength={400}
              disabled={locked}
            />
            <TextInput
              label="标签"
              hint="逗号分隔，可留空"
              value={tags}
              onChange={(v) => setTags(v)}
              placeholder="温柔，可靠"
              maxLength={200}
              disabled={locked}
            />
          </div>

          <div className="ngd-mst-createcol">
            <TextArea
              label="描述"
              hint="ta 是谁、什么来历 · 最多 2000 字"
              value={description}
              onChange={(v) => setDescription(v)}
              placeholder="ta 是谁、什么来历……"
              rows={4}
              maxLength={2000}
              disabled={locked}
            />
            <TextArea
              label="场景"
              hint="此刻你们在哪里、在做什么 · 最多 800 字"
              value={scenario}
              onChange={(v) => setScenario(v)}
              placeholder="此刻你们在哪里、在做什么……"
              rows={2}
              maxLength={800}
              disabled={locked}
            />
            <TextArea
              label="开场白"
              hint="ta 见到你说的第一句话 · 最多 800 字"
              value={firstMes}
              onChange={(v) => setFirstMes(v)}
              placeholder="ta 见到你说的第一句话……"
              rows={3}
              maxLength={800}
              disabled={locked}
            />
          </div>
        </div>

        <div className="ngd-mst-forge">
          <div className="ngd-mst-forgehead">
            <span className="ngd-mst-forgekicker">
              <Sparkles size={12} strokeWidth={1.8} aria-hidden />
              AI 补全
            </span>
            <Btn
              tone="violet"
              size="xs"
              icon={<Sparkles size={11} strokeWidth={1.8} />}
              loading={forging}
              disabled={forging || creating || !hasSomeField}
              onClick={() => void forge()}
            >
              按已填内容补全其余
            </Btn>
          </div>
          <p className="ngd-mst-forgehint">
            上面任意一栏填了字就能用：只填名字就按名字起，只填场景就按场景起，多填几栏会一起参考。你写过的框保持不变，AI
            只补空着的。
          </p>
          {forgeMsg ? (
            <p className="ngd-mst-msg" role="status">
              {forgeMsg}
            </p>
          ) : null}
        </div>

        <p className="ngd-mst-formreq">
          名字必填；「描述」与「开场白」至少写一段。创建后，新会长会接过协会的钥匙。
        </p>

        {error ? (
          <Notice tone="danger" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        ) : null}
      </div>

      <input
        ref={avatarInputRef}
        type="file"
        accept="image/*"
        className="ngd-mst-file"
        aria-hidden="true"
        tabIndex={-1}
        disabled={avatarBusy || locked}
        onChange={(e) => void onAvatarFile(e)}
      />
    </Modal>
  );
}
