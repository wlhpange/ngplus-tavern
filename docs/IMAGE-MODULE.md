# 配图模块 · 单模型 + 暗面场景图（2026-12-18）

本轮按验收要求完成配图模块：**只保留一个本地模型**（带 NSFW LoRA），并在聊天右栏加入 **明面 / 暗面自由切换** 与独立的 **暗面场景图库**。

![暗面右栏](screenshots/desktop/15-dark-rail.jpg)

> 更多截图：[16-dark-gallery.jpg](screenshots/desktop/16-dark-gallery.jpg) · [13-settings-image.jpg](screenshots/desktop/13-settings-image.jpg)

## 1. 选型结论（Apple M4 / 16GB / 82GB 可用）

**唯一内置模型：FLUX.2 klein 4B · Q4（mflux 预量化）**

| 项 | 值 |
|---|---|
| mflux 模型 id | `flux2-klein-4b`（`--base-model flux2-klein-4b`） |
| 权重仓库 | [`mflux-community/flux2-klein-4b-mflux-q4`](https://huggingface.co/mflux-community/flux2-klein-4b-mflux-q4) · 4.62GB · ungated |
| 本地目录 | `Application Support/NgPlusGuild/models/flux2-klein-4b-q4/` |
| 生成 | 4 步；`mflux-generate-flux2`（文生图）/ `mflux-generate-flux2-edit`（参考图编辑，`--image-paths`） |
| 16GB 内存 | 文生图 512² 峰值 MLX 3.02GB；768×1024 edit + 2 LoRA 峰值 5.69GB；统一加 `--low-ram` |
| 参考图 | 支持 `--image-paths`（暗面场景图以明面肖像为参考） |

为什么不是另外几个：
- **FLUX.2 klein 9B + NSFW LoRA**：NSFW LoRA 更成熟（`diroverflo/FLux_Klein_9B_NSFW` 等），但 16GB 上 q4 峰值约 30GB wired（需 32GB+），这台 M4 16GB 跑不动。
- **Z-Image Turbo + NSFW LoRA**：6B、16GB 实测多、NSFW LoRA 丰富（NSFW-MASTER、Pornmaster 等），但 mflux **没有 Z-Image 的 `--image-paths` 指令式编辑**，只能普通 img2img，无法满足「以明面的图为标准」的身份保持。备选未采用。
- **Qwen-Image 2.1 / Krea 2 / FLUX 3 Klein**：16GB 不稳或 gated / 缺 LoRA。
- 旧占位模型（FLUX.2 klein 4B bf16 / Z-Image turbo）已从 `MFLUX_MODELS` 与设置 UI 移除。

## 2. 内置 LoRA

| 用途 | 来源 | 文件 / 大小 / SHA-256 | 触发词 | 权重 | 何时挂载 |
|---|---|---|---|---|---|
| **NSFW（R18）** | CivitAI [Party Time – Female Nudity (Klein 4B)](https://civitai.com/models/2458332) v2.1 | `party_time_nudity_4b.safetensors` · 353MB · `3a281e338b72e5219d6ffcea6ca8700d436ecb83abbd9c1124814a622f68fa51` | 无 | **0.65** | `adult=true`（R18 开启 / 暗面场景图）时 |
| 解剖 / 质量修正 | CivitAI [Klein Anatomy / Quality Fixer](https://civitai.com/models/2324991) 4B | `klein_anatomy_fixer_4b.safetensors` · 11MB · `e035a00e66790d203f93eb714fa57f768847f316fa5810758dc563fd093a4eb9` | 无 | **2.0** | 始终（SFW/R18 都挂） |

- 选 `Party Time` 原因：Klein 4B 公开可下且明确 NSFW；另一个候选 `Klein Fixes (NSFW)` 4B 被作者设为必须登录 CivitAI 才能下载（curl 401），未采用（也不去动用户账号）。
- 已实测（直接 mflux，同一套参数）：明确成人 prompt + 明面肖像参考 → 成年女性裸体、蓝发同人、解剖正常，证实 NSFW LoRA 确实生效；SFW 时只挂 Anatomy Fixer，不挂 Party Time，不污染普通场景。
- **R18 关闭时不会挂 NSFW LoRA**；暗面场景图 API 在 R18 关闭时直接拒绝（403）。
- 模型与 LoRA 都在 `Application Support/NgPlusGuild/models/`，**不进 Git**；换机/重装运行：

```bash
scripts/setup-image-models.sh
```

（下载 Q4 模型 4.62GB + 两枚 LoRA；校验 SHA-256。默认走 hf-mirror，被限流时可 `HF_ENDPOINT=https://huggingface.co` 直连 / 代理。）

## 3. 生成参数与运行细节

- `src/server/image/mflux.ts`：
  - `MFLUX_MODELS` 仅一项（`flux2-klein-4b`，label 含「内置 NSFW LoRA」）；设置 API 的 `imageModels` 随之只剩一项。
  - 预量化仓库：**不传 `-q`**，改传 `--base-model flux2-klein-4b`；本地目录存在时传本地目录，否则传 HF repo id。
  - 统一 `--low-ram`；有参考图用 `mflux-generate-flux2-edit --image-paths ...`，无参考图用 `mflux-generate-flux2`。
  - `adult` 布尔决定是否追加 NSFW LoRA；`anatomyLoraPath` 存在时追加 Anatomy Fixer。
  - 子进程清理 `NO_PROXY/no_proxy`（本机 NO_PROXY 里的 `[::1]` 会让 httpx 抛 `InvalidURL: Invalid port`），并清代理直连 hf-mirror，`HF_HUB_DISABLE_XET=1`。
- 旧占位模型/旧 LoRA 面板设置一律被归一/忽略：`getImageConfig` 始终返回 `model=flux2-klein-4b`，`loraPath=内置 Party Time`，`loraScale=0.65`；仅 `IMAGE_LORA_PATH / IMAGE_LORA_SCALE` 环境变量可覆盖（测试/调试）。
- 设置页：模型下拉与手动 LoRA/量化输入已移除，改为「内置生图模型（已内置）」+ NSFW/Anatomy 两枚 LoRA 只读卡；保留后端选择（本地 mflux / 自定义 API）、分辨率、画风、步数、mflux 路径、HF 端点、测试生图。

## 4. 暗面场景图（独立于消息情景配图）

### 交互
1. 聊天右栏 hero 下出现 **明面 / 暗面** 分段开关（暗面需：R18 开启 + 该会长设置了 `avatar_alt`；否则禁用并提示原因）。页面内切换即时生效，刷新同页保留；跨应用重启不记忆（随机端口 origins 的 localStorage 限制，默认明面）。
2. 切到暗面后，右栏出现「暗面时刻 · SIDE B」卡片：显示该会长已有张数、最近 4 张缩略图、「查看全部 N 张 →」、「生成当前暗面场景」按钮。
3. 点生成：按钮 loading「正在描摹当前这一幕…」；后端排队/生成；前端每 2s 轮询。完成 Toast「这一张暗面时刻已经收进相册」，缩略图 + 计数更新。失败显示错误文案、可再点重试。
4. 点缩略图或「查看全部」打开弹层「{会长名} · 暗面时刻」：网格 → 点任一张看大图 + 当时的场景描述 + 时间；标题含「第 N 次」。按会长跨会话聚合，**只增不覆盖**。
5. 明面/暗面切换时，暗面卡片出现/消失；切回暗面重新拉取图库。

### 服务端流程（`src/server/image/darkScenes.ts`）
- `prepareDarkSceneSource`：取当前会话（无 sessionId 时取该会长最近活跃会话）→ **最新一条消息必须是会长回复**（否则拒绝：「等会长回复这一轮之后再生成暗面——要严格以当前场景来写」）；缺消息时提示先聊两句。取最近 8 条作为 `recent` 摘录，并复用 `buildSceneContext`（角色设定 + 命中的世界书）。
- `buildDarkSceneExtractionPrompt / extractDarkScene`：用当前文字模型把最新一幕提炼成**一帧画面描述**（≤140 字）：
  - 严格依据当前这一幕，不续写、不换场景；
  - R18 已开启时明确要求如实写亲密/裸露/性行为，不审查、不淡化；
  - **不写固定外貌**（发色/发型/瞳色/体型以明面参考图为准；剧情明确改变才写）；
  - 只输出画面描述，不含台词/旁白/数值；LLM 失败回退原文（同样截断）。
- `darkSceneReferencePaths`：以 **`master.avatar`（明面肖像）** 为 `--image-paths` 参考；无明面时退而用暗面，再没有则纯文生图。
- 最终 prompt = `buildScenePrompt(style, scene)` + `same character as the reference image, same face, same hairstyle, same hair color, same eye color`（`buildDarkScenePrompt`）。
- `generateImage`（adult=true，走 mflux edit + 两枚 LoRA）→ `saveAsset("dark", bytes)`（压到 1280 长边 WebP，存 `data/dark-scenes/<uuid>.webp`）→ 插入 `master_dark_images` 行（id、userId、masterId、sessionId、sourceMessageId、filename、prompt、createdAt）→ 任务 done。
- 任务队列：`startDarkSceneJob` 立即返回 `queued`；工作经 `enqueueImageWork` 与消息情景图共用**同一条 mflux 串行链**（同一时间只跑一个）；同会长已有 queued/running 任务时返回同一 job（幂等）；失败置 `error` + 可读错误；状态在内存 Map（含 `latestByMaster` 供刷新后恢复轮询）。
- 独立边界：`master_dark_images` 表 / `data/dark-scenes/` / `dark` 资产 kind（`/api/assets/dark/<file>`）/ `/api/chat/dark-scenes` 路由 / 独立 jobs 都与消息级 `/api/chat/image`（`data/scenes/<messageId>` 文件）分开。

### API
```
GET  /api/chat/dark-scenes?masterId=master_vila
 → { ok, images: [{ id, masterId, sessionId, sourceMessageId, filename, prompt, createdAt, url }], job: {...} | null }

POST /api/chat/dark-scenes
 body: { masterId, sessionId }
 403 R18 未开启；400 当前没有可依据的会长回复等；200 { ok, job: { id, masterId, sessionId, sourceMessageId, status, startedAt, ... } }
```

### 数据表 `master_dark_images`（DDL 自动给老库建表）
`id TEXT PK · user_id · master_id · session_id · source_message_id · filename · prompt · created_at` + 索引 `(user_id, master_id, created_at)`。

## 5. 实测（本机，安装版）

- **单元/集成**：`pnpm test` → 49 文件 / 501 条全过（含 `tests/server/darkScenes.test.ts`：严格/成人 prompt、长度上限/回退、最新必须为会长、任务状态机与幂等、图库按会长跨会话倒序、URL）；`pnpm exec tsc --noEmit` → 0 错。
- **mflux 真机冒烟**：
  - 512² 文生图 4 步：**27.3s**，峰值 MLX 3.02GB，0 swaps。
  - 768×1024 edit + 明面肖像 + 两枚 LoRA：**81.3s**，峰值 5.69GB；日志 `Loading 2 LoRA file(s) … All LoRA weights applied successfully`。
  - 身份验证：prompt 写「silver hair」会压过参考图 → 改成不写固定外貌 + identity suffix 后，成图保持 **蓝发、同脸、同画风**。
  - NSFW 验证：明确成人 prompt（同套参数）→ 成年裸体、蓝发同人、解剖正常，NSFW LoRA 生效。
- **安装版 E2E**（`scripts/qa-dark-scene-e2e.mjs`，真实两次生成）：
  - 明面→暗面切换 hero 变 `demo_vila_alt.webp`，暗面卡片出现；第 1 张 **111s** 完成、API n=1、相册 1 卡/大图/描述；第 2 张 **114s** 完成、n=2、ID/文件名均唯一（生成一张存一张）。
  - 切明面 hero 回 `demo_vila.webp`、暗面卡片消失；切回暗面仍见 2 张；设置页有「配图与暗面 / FLUX.2 klein 4B / NSFW LoRA / Party Time」，无旧 Z-Image、无模型下拉；1180×760 无横向溢出；console 零 error。
- **回归**（`scripts/qa-dark-scene-regression.mjs`）：重开 app 点暗面 → 2 张历史仍在；关 R18 → 开关禁用/说明「R18 未开启」/hero 回明面/暗面卡片消失，重开恢复；设置保存后 `model=flux2-klein-4b, loraScale=0.65` 保持；**原有「为这一幕配图」** 生成 `/api/assets/scene/<messageId>.webp` 成功，且暗面图库仍 2 张（互不干扰）。
- 第一次 E2E 用普通聊天 mock（带台词）当提炼结果 → 画面出现乱码文字；给 `scripts/mock-openai-server.mjs` 加了「暗面提炼 → 返回纯视觉描述」规则后，干净成图无乱码。**真实使用时由文字模型按提炼 prompt 输出**；若文字模型不可用，回退的原文可能带台词，可能生成文字伪影。

## 6. 已知限制

- M4 16GB：暗面 832×1216 一张约 **111–114s**（首次含加载）；比 512 冒烟慢很多；同时开大内存 app 可能变慢/换页。生成时别并发做别的重任务（串行链会自动排队）。
- 4B 的 NSFW 能力靠 LoRA 提升，复杂姿势/多人/解剖仍可能不稳定；没有 negative prompt；可后续换更强 LoRA 或尝试 9B（需 32GB+）。
- 提示词提炼依赖文字 LLM；失败回退原文可能含台词。
- 暗面任务状态在内存中：app/后端重启会丢 in-flight 状态（已落库的图不受影响）；没有取消按钮；同会话切换不会自动重生成；图库暂无删除/下载功能。
- 暗面场景图不受「开启情景配图」开关限制（R18 + 模型就绪即可，因为它是独立功能）；情景配图仍受该开关控制。
- 「明面/暗面」选择用 localStorage，按随机端口 origin 隔离，重启 app 默认回明面（页内刷新保持）；需要跨重启记忆可后续挪到 app_settings。
- 选型/模型/ LoRA 许可证：底模 Apache-2.0；CivitAI LoRA 许可证以作者页为准（仅个人本地使用）；请遵守当地法律与 18+ 要求。
- 暗面图库数据在 `data/dark-scenes/` + `master_dark_images` 表，备份整个 `data/` 即可；模型资产在上级 `models/`（备份时单独带走，或重跑 `scripts/setup-image-models.sh`）。
