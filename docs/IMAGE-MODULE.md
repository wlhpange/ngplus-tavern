# 配图模块 · 本地单模型 + Venice API + 暗面场景图（2026-12-18 / 12-19 / 12-20）

本轮按验收要求完成配图模块：**只保留一个本地模型**（带 NSFW LoRA），并在聊天右栏加入 **明面 / 暗面自由切换** 与独立的 **暗面场景图库**。

![暗面右栏](screenshots/desktop/15-dark-rail.jpg)

> 更多截图：[16-dark-gallery.jpg](screenshots/desktop/16-dark-gallery.jpg) · [13-settings-image.jpg](screenshots/desktop/13-settings-image.jpg)

## 2026-12-20 增补：移除消息级配图 · 暗面图库可删/多选/全选 · 删卡询问

![暗面时刻相册 · 多选删除](screenshots/desktop/19-dark-gallery-manage.jpg)

> 新版相册：复选框 + 已选 N 张 + 全选 + 删除选中（截图用 demo 数据与占位图）。

> 本节覆盖下面 2026-12-19 增补里关于「消息级·为这一幕配图」的流程与截图：那套入口已全部移除；其余 Venice API / 可编辑请求框（现在只服务暗面）保持不变。

### 1. 酒馆消息泡下不再有图片生成

- 移除 UI：MessageRow 的「为这一幕配图」按钮、消息图缩略图、「正在作画」状态；HomePage 的 sceneBusy / scenePreparing / generateScene 轮询与 scene 预览/提交分支全部删除；请求弹层现在只由暗面「生成当前暗面场景」打开。
- 设置：删除「开启情景配图」开关与「测试生图」的 `image.enabled` 门禁（测试生图不再要求旧开关）；`image.enabled` 字段保留仅为兼容，不再影响前台。设置栏「情景配图」改为「配图与暗面」，页内文案改为暗面专属（lead / Venice Key 说明 / LoRA 说明 / 数据备份说明同步）。
- 旧数据未删：真实库 11 张消息配图（`data/scenes/`）与 chat_log 记录保留；旧路由 `/api/chat/image` 也保留（兼容/历史），但前台不再调用、旧消息图不再显示。若要清旧图或迁入暗面库需另做迁移。
- 音频/任务等页面同用 MessageRow——一并去掉消息级生图入口。

### 2. 暗面图库按会长归档，不跟对话

- 图库列表与删除只按 userId + masterId 过滤；`master_dark_images.sessionId / sourceMessageId` 只作生成上下文审计，不参与图库归属。**删除 chat session / 消息不会删除暗面图**（新增单测：deleteSession 后记录与文件仍在）。
- 生成仍依据点按钮时的当前会话最新一条会长回复（按当前场景）；但生成后属于该会长图库，不跟某段对话绑定。
- 归档会长不可再生成：`prepareDarkSceneSource` 拒绝 `archivedAt`；`runDarkSceneWork` 生成前后都校验 archivedAt，避免删卡瞬间的在途任务往归档会长图库塞孤儿图。

### 3. 暗面图库的单删 / 多选 / 全选

- `DELETE /api/chat/dark-scenes`：body `{masterId, ids}`，只删属于当前 user+master 的 id；返回 `{ok, deletedIds, deletedFiles, images, job}`；同时删 `master_dark_images` 行与 `data/dark-scenes/` 文件。
- helper：`deleteDarkSceneImages(db,userId,masterId,ids)`、`deleteAllDarkSceneImagesForMaster(db,userId,masterId)`（`src/server/image/darkScenes.ts`；按 user+master 过滤，越权 id 自动忽略）。
- UI `src/app/desktop/DarkSceneGallery.tsx`：
  - 每张左上角 checkbox；工具栏「全选 / 取消全选」「已选 N 张」「删除选中 (N)」；未选时删除按钮禁用。
  - 点缩略图进大图；footer「删除这张」，删后自动回网格。删除前都要 confirm（单张/批量文案不同）；成功后 `onDeleted(ids)` 更新 HomePage `darkImages` 与右栏张数。
  - 相册顶部文案：「共 N 张 · 暗面时刻按会长归档，不属于某一段对话…」；空态也说明按会长归档。
  - 选中项金色描边 + 金底色勾选；错误内嵌显示；删除中按钮 loading；ESC/关闭在 busy 时忽略。
- 实跑 20→单删 19→多选 2 删 17→全选 17→取消全选清空 → 全选删空 → 空态；右栏 0；刷新重载后仍 0；API 与文件对账一致；旧消息图 `scenes` 11 文件未动。

### 4. 删会长卡时询问暗面时刻图片

- Server：`archiveMaster(db,userId,masterId,now,opts)` 新增第 5 参数 `{ deleteDarkImages?: boolean }`（旧调用兼容，第 4 个 `now` 不变），返回 `{ok, darkImagesDeleted, darkImagesKept}`。true→删该会长全部暗面记录+文件；false/缺省→保留（原行为）。
- API：`POST /api/masters/delete` 接受 `{masterId, deleteDarkImages?: boolean}`，返回统计。
- UI `MastersPage`：点「删除」先 `GET /api/chat/dark-scenes?masterId=…` 取**实时**图片数（不依赖可能过期的列表数据），再开 Modal：
  - 标题 删除「X」？展示「这位会长的暗面时刻图库有 N 张」。
  - 三按钮：**取消** / **仅删会长，保留暗面图** / **删除会长并删 N 张暗面图**。
  - 取消：无变化；保留：记录与文件都在（该会长归档后暂无查看入口）；并删：记录与文件永久删除、不可找回。失败在弹层内报错；成功后 toast 带 删除/保留 数量。
  - 该会长没有暗面图时，弹窗只显示 取消 / 删除会长。
- 旧 Web `src/app/masters/select.tsx` 无路由引用、未改（不带参默认保留）；桌面版才有询问 UI。

### 5. 验证 / 构建

- 单测新增 `tests/server/darkSceneDeletion.test.ts`（6 条：按 id 删除只动本人本会长的图与文件、空/无效 id 幂等、deleteAll 只清该会长、删会话不动图、archive 默认保留 2 张、archive+deleteDarkImages 删 2 张并核对文件）→ 全量 **53 文件 / 534 条**全过；`tsc --noEmit` 0 错。
- 安装版 dist E2E `scripts/qa-dark-gallery-delete.mjs`：基于真实数据副本（22 张暗面图：9dd… 20、144… 2；另为 048… 塞 2 张 QA 合成图；unarchive 这两个自定义会长并在 QA 副本里置空它们已失效的头像）→ **36/36 checks PASS，console error 0**。
  - Phase 1：酒馆消息泡无「为这一幕配图」/无消息图/无「正在作画」；暗面 20→单删 19→多选删 2→17→全选/取消全选→全选删空→空态；右栏 0；刷新后 0；API 一致。
  - Phase 2：144… 删卡弹窗显示 2 张 → 取消仍 2 张 → 「仅删会长，保留暗面图」后卡消失、图库仍 2 张；048… 删卡选「删除会长并删 2 张暗面图」→ 卡消失、图库 0、文件删；/api/masters 都不再列出这两张卡。
  - 结束核对：144 归档留 2 图+文件；048 归档 0 图；9dd 0 图；dark 文件 2；scenes 11 未动。
- 构建 tag **2026122001**（2.0.0）。
- 已知限制：选「保留暗面图」后暂无已归档会长的查看入口（只留本机数据/文件）；旧消息配图仍在 data/scenes 但不显示；删除提示只在桌面 UI，直接调 API 不传 deleteDarkImages 默认保留；图片删除无回收站。

## 0. 2026-12-19 增补：Venice 云端 R18 API + 可编辑请求预览

本地 FLUX.2 klein 4B Q4 实测要 111–275 秒/张，4B 画质也有限；按用户要求接入第三方 **Venice AI** 云端 API（明确支持成人内容，按张付费），并改成「API 模式先弹可编辑请求框，二次确认才发送」。

![暗面请求预览](screenshots/desktop/17-request-preview.jpg)

> 更多截图：[18-request-preview-scene.jpg](screenshots/desktop/18-request-preview-scene.jpg) · [13-settings-image.jpg](screenshots/desktop/13-settings-image.jpg)（Venice 设置）

### 0.1 平台与模型（2026-12-19 实测）

Venice 文档明确：不模糊的成人输出对所有 API 用户开放，无需 Pro；API 按张从账户 USD 余额扣费（充值可用卡/加密货币）；文生图 /image/generate 同步返回；带参考图的编辑走 /image/edit（无 OpenAI 兼容 edit 端点）；新 Key 的 safeMode 默认 false，请求仍显式传 safe_mode。

| 模型 | 类别 | 价格 | 实测 | 说明 |
|---|---|---:|---|---|
| wai-Illustrious | 二次元 generate | $0.01/张 | 5–8s | 官方说明 including adult content，uncensored:true，Private；**英文 prompt 效果很好，中文会跑偏**；左下带小 Venice 水印 |
| lustify-v8 | 写实 generate | $0.01/张 | 5–8s | 写实成人向，uncensored:true / most_uncensored，Private；英文 prompt；带 Venice 水印 |
| qwen-image-3 | 高画质 generate | $0.04/张 | 7–10s | 中文/英文皆可；实测中文/英文、NSFW 成功，**无水印**；metadata uncensored:true |
| qwen-edit-uncensored | 参考图 edit | $0.04/次 | 7–10s | 官方唯一明确「无审查编辑器」；以明面肖像为 image，base64 发送，按当前场景重绘并保持脸/蓝发/画风；无水印 |

- **Flux 3.1（$0.04）实测被 422 拒绝显式 R18**（credits 已退），因此不放进选项，避免点了才失败。Qwen Image 3 和 Qwen Edit Uncensored 都实测可 NSFW。
- 其他候选（AI Horde 免费但队列/画质不稳；NovelAI/自建 GPU）暂未接。
- 文档：<https://docs.venice.ai/guides/media/image-generation> · <https://docs.venice.ai/guides/media/image-editing> · <https://docs.venice.ai/models/wai-illustrious> · <https://docs.venice.ai/models/lustify-v8> · <https://docs.venice.ai/models/qwen-image-3> · <https://docs.venice.ai/models/qwen-edit-uncensored>

### 0.2 后端接入

- 设置 → 配图与暗面 → 生图后端 → **Venice API**（第三个选项，和「本地 mflux / 自定义 API」并列）。填 **Venice API Key**（密码框，仅存本机 DB）与默认模型（WAI/Lustify/Qwen Image 3）；image.veniceApiKey / image.veniceModel / image.backend=venice 存 app_settings。也可用环境变量 VENICE_API_KEY / VENICE_IMAGE_MODEL / IMAGE_BACKEND=venice。
- 新模块 **src/server/image/venice.ts**：
  - generateVeniceImage(cfg, input)：模型决定端点。generate → POST {base}/image/generate（model/prompt/width/height/safe_mode/format:webp + 可选 negative_prompt）；edit → POST {base}/image/edit（model/prompt/image(base64)/aspect_ratio/safe_mode/output_format:webp，响应原始字节）。
  - WAI 宽高需 16 的倍数、Lustify 8 的倍数、Qwen3 1；snapVeniceSize 自动对齐；允许 256–1536。
  - 错误映射：401 Key、402 余额/Key 消费上限、422 模型内容政策（含 credits_refunded 提示「未扣费」）、429/503→可重试；429/500/503 自动重试一次（约 0.8s）；180s 超时。
  - safe_mode 由调用方传；R18 开启默认 false，关闭 R18 强制 true。generateImage 保持统一入口，新增 input override：backend/model/width/height/aspectRatio/negativePrompt/safeMode。
- **src/server/image/request.ts**：草稿构造与确认校验；**src/app/desktop/ImageRequestModal.tsx**：请求预览弹层；两个入口路由新增 action: preview / confirm。
- 密钥安全：key 存在本机 app_settings.image.venice_api_key；不进 Git；不含在发给 API 的 JSON 里；设置 API 会回传本地 UI（与现有自定义 API Key 一致）。**备份 DB 即包含 Key，注意保管。** 真实机器已把 backend 切到 venice、默认 WAI、Key 写入并备份迁移前 DB（2026-12-19）。

### 0.3 API 模式：可编辑请求预览 → 二次确认

**只要当前后端是 API（Venice 或自定义 API）**，无论点击消息「为这一幕配图」或暗面「生成当前暗面场景」，第一次点击都只准备草稿并弹出请求框：

- 顶部 banner：「现在还没有发送，也不会扣费」——验证预览前后余额不变、无 job、无图。
- 字段（全部实时同步到下方 JSON 预览）：
  - **模型**：Venice 下拉——暗面有参考图时默认 qwen-edit-uncensored（参考图编辑，$0.04），还可选 WAI 二次元 / Lustify 写实 / Qwen Image 3 高画质；消息情景图默认 WAI。自定义 API 时是模型名输入框。
  - **画面描述 Prompt**：默认由文字模型提炼（API/Venice 模式改为**英文输出**，WAI/Lustify 中文会跑偏；提示词上限按模型 1500/10000 动态显示字符数）。完全可改，改后原样发送并入库/进图库描述。
  - **参考图**：暗面显示明面肖像缩略图 + 文件名（master.avatar，无明面才退暗面）；选 Qwen Edit 时标注「会发送」并用它做 image base64；换其他模型标注「当前模型不发送参考图，会长长相可能不一致」。
  - **宽 / 高**（文生图，px）或 **画幅 aspect_ratio**（参考图编辑）；**负面提示词**（Venice 文生图）；**safe_mode** 勾选框（勾选=打码；R18 建议不勾）。
  - **查看将发送的 API JSON（不含 API Key）** 内联展开，内容与 venice.ts 实际 payload 一致。
- 按钮：**取消**（无副作用）、**改用本地生成**（backend=mflux，用当前编辑后的 prompt / 宽高走本机 FLUX.2 klein 4B）、**确认发送 · 生成 / 参考图编辑**（显示 ≈$0.01–0.04）。只有这个按钮会发出 API 请求。
- 暗面 confirm 会带 sourceMessageId；如果预览后对话又新增了消息，409 提示重新打开确认框。
- 自定义 API：只能文生图（无参考图编辑）；草稿会提示「不支持参考图编辑」。仍然享受可编辑请求框与「改用本地生成」。
- 后端枚举：backend=venice（Venice）、api（自定义 OpenAI 兼容）、mflux（本地直出，不弹预览框，行为同 12-18 版）。在弹层点「改用本地生成」时传 backend:mflux，server 用同一串行队列执行 local mflux。

### 0.4 API contract（新增）

- POST /api/chat/image：{action:"preview", messageId} → {ok, draft}（不创建 job）；{action:"confirm", messageId, request} → {ok, status, startedAt}（验证后启动原 scene job）。
- POST /api/chat/dark-scenes：{action:"preview", masterId, sessionId} → {ok, draft}；{action:"confirm", masterId, sessionId, request} → {ok, job}；对 sourceMessageId 做 staleness 检查（409）。
- request = {backend, prompt, model?, width, height, aspectRatio?, negativePrompt?, safeMode?, sourceMessageId?}；服务端 parseImageRequestEdits 校验 prompt 非空/长度、模型白名单、参考编辑仅暗面且有参考图、宽高 256–1536/倍数、R18 关闭强制 safeMode=true。
- startSceneJob(..., options?) / startDarkSceneJob(..., options?) 新增 options：finalPrompt, backend, model, width, height, aspectRatio, negativePrompt, safeMode；finalPrompt 出现过则不再提取/不再拼风格；暗面图库 master_dark_images.prompt 记录确认后的完整 prompt（旧图仍是短场景描述）。
- 设置接口：image.backend 可为 venice；新增 image.veniceApiKey、image.veniceModel。

### 0.5 实测 / 验收（2026-12-19）

- 单测：新增 tests/server/venice.test.ts（12 条）+ tests/server/imageRequest.test.ts（8 条）→ 全量 **51 文件 / 521 条**全过；tsc --noEmit 0 错。
- 安装版 E2E（scripts/qa-venice-request-modal.mjs，QA 副本，真实 Venice，余额 $4.76→$4.69）：
  - 预览框出现（默认 Qwen Edit、明面参考、英文场景、safe_mode checkbox 未勾、JSON safe_mode:false）；**预览前后余额不变，图库 0、无 job**；取消后仍 0 张。
  - 改 prompt 追加 A faint smile… → 确认 → Qwen Edit **8.1s** 出图 1 张，入库 prompt 与编辑文本一致，扣 **$0.04**。
  - 弹层切 wai-Illustrious → 参考图标为不使用、出现宽高字段 → 确认 **6.1s** 出第 2 张（新文件），扣 **$0.01**。
  - 弹层点「改用本地生成」→ 本地 mflux 成功出第 3 张（本次 275s，系统波动；前几轮 111–114s），不扣费。
  - 消息「为这一幕配图」→ 弹框（无参考图、默认 WAI、英文）→ 确认 **6.1s** 出图；另一条换 Lustify → **6.1s** 出图；暗面图库仍 3 张，不串。
  - 设置页：后端=venice、默认=wai-Illustrious、Key 长度 63、存在。
  - console 0 error。
- 真实数据冒烟（无修改生图）：backend=venice、默认 WAI、Key 已存；当前会长旧图库 6 张正常加载（另 1 位会长 2 张，共 8 张）；R18 已开；console 0 error。
- 补充：Qwen Image 3 用弹层同款 payload（width:832,height:1216 + negative_prompt）实测 200 / 9s；NSFW 实测成功、无水印。
- 额外验证：WAI 中文 prompt 出完全不同的黑发角色 → 因此 API 预览阶段英文提炼；WAI/Lustify 带 Venice 水印；Qwen Edit / Qwen Image 3 无水印。

### 0.6 增补限制 / 注意

- 网络：请求发往 api.venice.ai；参考图（明面肖像 base64）与 prompt 会离开本机。文档标注 WAI/Lustify/Qwen Edit 为 Private（不存 prompt），Qwen Image 3 为 Anonymized；仍请自行判断隐私。
- 费用：按钮显示的是估算价（按模型官方单价），实际以 Venice 账单为准；余额不足返回 402。没有预算上限 UI；可在 venice.ai 给 Key 设消费上限。
- 画质/风格：WAI 二次元必须英文；Lustify 写实英文；Qwen Image 3 中文可；Qwen Edit 风格跟随明面肖像（脸/发型/画风一致度高，但非 100% 复制）。暗面若想写实，需要换文生图模型牺牲锁脸，或后续加「写实 LoRA / 高质量 edit」。
- 水印：WAI/Lustify generate 左下角有 Venice 水印（negative_prompt 未去掉）；Qwen3 / Qwen Edit 无水印。
- 预览弹层仅 API 模式出现；本地 mflux 仍是点击后直接生成。设置页「测试生图」仍直接调用，不经过请求预览框。
- 图片编辑接口的 aspect_ratio 可选值来自 Venice；默认 2:3。编辑不回传 base64（我们直接用 raw bytes）。
- 本地切换时长波动很大（111–275s）；UI 文案改成「约 2–5 分钟」。
- Key 备份提示同上；真实 DB 的旧 mflux 设置保留，可随时在设置页切回本地。
- **网络 / 代理（2026-12-19 补丁）**：从 Finder 启动的 Electron 不继承终端的 proxy env，Node fetch 还需要 NODE_USE_ENV_PROXY=1；直连 api.venice.ai 会超时。现由 electron/proxy.cjs 读取 macOS `scutil --proxy`（或 NGPLUS_PROXY / 已有 HTTP(S)_PROXY），startBackend() 注入后端环境；backend.log 有 `outbound proxy: system 127.0.0.1:7897` 行可核对。可用 env.local 的 NGPLUS_PROXY=http://127.0.0.1:7897 手动指定，NGPLUS_PROXY=off 强制直连。新增 tests/server/proxy.test.ts（6 条）→ 全量 52 文件 / 528 条。Finder 等价 QA 通过（无 proxy env、system 代理、Qwen Edit 8s），构建 tag 2026121902。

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
