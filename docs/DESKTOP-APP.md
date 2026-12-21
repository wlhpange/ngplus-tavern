# 二周目协会 · macOS 桌面版（Electron）

> 2026-12-17 起，桌面端由 SwiftUI 版切换为 **Electron + 全新 React/CSS 桌面渲染层**。
> 业务、提示词、SQLite 存档、全部 API 与旧版完全共用；旧 SwiftUI 桌面实现已清理，不再随安装包分发。
> 本版提交在 `feat/electron-desktop` 分支（基于 `main` 的 Web/PWA 基线）。

![主厅 · 任务模式](screenshots/desktop/01-home-quest.jpg)

同一套后端、同一份数据、同一间「夜航会馆」的视觉语言，但交互层换成了 Chromium 的原生滚动、GPU 合成与 React 的细粒度更新——不再是原 SwiftUI 列表里那种发涩的操作感。

## 一页概览

| | |
|---|---|
| 应用形态 | 单窗口 macOS App，内置 Electron 45（Chromium + Node） |
| 渲染层 | 全新 `/desktop` App Router 路由：React 18 + 手写 CSS（`.ngd` 命名空间），不是旧移动 Web 页面 |
| 后端 | 沿用 Next.js standalone：提示词、判定、结算、记忆、世界书、角色卡、导入导出 |
| 数据 | `~/Library/Application Support/NgPlusGuild/data/ngplus.db`（与 SwiftUI 版同一份） |
| 服务 | 随包 Node runtime + standalone；启动在随机 `127.0.0.1` 端口，退出时结束 |
| 环境变量 / Key | `~/Library/Application Support/NgPlusGuild/env.local`（0600） |
| 窗口 | 默认 1440×900，最小 1180×760；隐藏式标题栏；原生菜单 / 输入框菜单 / 文件对话框 |
| 体积 | 约 535 MB（Electron 运行时 + 通用 Node + 后端） |
| 构建 | `scripts/build-electron.sh --install`，ad-hoc 本地签名 |
| 最低系统 | macOS 14+，arm64 |

## 为什么要换引擎

上一轮 SwiftUI 版已经把主厅静置 CPU 压到约 0.1%，但实际「操作」仍然不顺滑：滚动列表、连续输入、切换页面时的跟手感不行——这与静置 CPU 无关。与其继续修 SwiftUI 的手势/滚动模型，我们直接重做了整个呈现层：

1. **内核保留**：所有业务逻辑、SQLite schema、提示词、结算、测试基线都不动，用户数据无缝继承。
2. **外壳与界面重写**：Electron 窗口 + 全新 `/desktop` 页面体系（设计系统、布局、组件全部重写）。
3. **手感优先**：原生 CSS 滚动（非虚拟列表手搓位移）、消息区与输入框状态隔离、消息行 `memo`、仅在 `transform`/`opacity` 上做动效，不跑 `requestAnimationFrame` 循环、不用 `backdrop-filter`、不用大范围重 blur。
4. **桌面能力用 Electron 做**：隐藏式红绿灯标题栏、原生菜单与快捷键、系统文件对话框、原生剪贴板/中文输入法、在设置里直接保存 Key 后热重启后端。

## 架构

```text
┌──────────────────────────────────────────────────────────────┐
│                  二周目协会.app (Electron 45)                │
│  main.cjs  单实例 · 窗口 · 菜单 · 文件对话框 · 后端守护       │
│  preload.cjs  contextBridge → window.ngd                     │
│                                                              │
│  Resources/app  ── Electron 主进程 / preload / loading 入口   │
│  Resources/Backend  Next.js standalone（API + /desktop 渲染层）│
│  Resources/Runtime/node  包内 Node（与构建机同 ABI，当前 24.x）│
└──────────────────────────────────┬───────────────────────────┘
                                   │ 127.0.0.1:<随机端口> (仅回环)
                 ┌─────────────────▼──────────────────┐
                 │  Next.js standalone + SQLite       │
                 │  data/ngplus.db  · avatars · ...    │
                 └────────────────────────────────────┘
```

### 启动流程

1. 单实例锁；立即显示带星门的 loading 窗口（不是白屏）。
2. 首次运行时把 `Resources/Backend` 复制到 `Application Support/NgPlusGuild/runtime-electron-<build>/`（不写只读签名包）；保留 pnpm 相对符号链接让缓存自包含，并用 `backend-build-id.txt` 校验，同 tag 重建也会自动刷新。
3. 如果没有存档，从 `Backend/seed-data/ngplus.db` 播种；已有数据完全不碰。
4. 选空闲端口，用包内 Node 启动 `server.js`，把 `env.local` 的值合并进进程环境。
5. 轮询 `/api/health`，通过后加载 `http://127.0.0.1:<port>/desktop`。
6. 退出（⌘Q / ⌘W / 关闭窗口）时等待 `SIGTERM` 后端，4 秒不退再 `SIGKILL`，之后主进程才退出。
7. 后端意外退出时自动用同一端口重启（最多 3 次），恢复后主厅提示「本地服务已自动重新连上」。

### 主进程 IPC 桥

| `window.ngd` | 用途 |
|---|---|
| `saveTextFile(name, content)` | 系统保存对话框写导出文件；取消返回 `false` |
| `openPath(kind)` | 打开数据 / 日志 / 头像 / 背景 / 场景 / env 目录；日志页打开 `backend.log` |
| `pickAvatarFromDataDir()` | 从 `data/avatars` 选已上传的图片，返回 base64 + mime |
| `saveBuiltinKey(envName, value)` | 读写 `env.local`（保留其他键、0600），热重启后端并等健康 |
| `onCommand(cb)` | 原生菜单命令：⌘1…9、⌘,、⌘= / ⌘− / ⌘0 |
| `isDesktop` / `platform` | 能力探测 |

## 界面与功能

- **推门**：星空 / 金线拱门的第一屏，进入后新档走「择主」，已有存档直接进主厅。
- **主厅 · 任务 / 酒馆**：同一页双模式。任务模式接委托与结算，酒馆模式按会话保留开场白、背景与对白；SSE 流式回复；可删消息、换开场白、编辑开场白；右栏是会长肖像、冒险者数据、最近委托 / 对话卷宗。**暗面**模式下右栏还有独立的「暗面时刻」相册：以明面肖像为参考、严格按当前一幕生成，每点一次存一张；图库可单删/多选/全选删除，删会长卡时会询问是否一并删图。酒馆输入框下方 hint 行右侧有「字数 二档 · 1000–2000 字」小胶囊，点开是 360px 宽的上浮字数浮层（三档 100–1000 / 1000–2000 / 2000–5000 字，按会话各自记住）；每轮会长回复后不再自动出选项，而是在输入框上方显示「生成回复选项」按钮，点一下才按「上文为主 + 世界书加权」并带上会长性格 / 玩家 / 关系上下文生成可收起 / 展开的回复选项：R18 开启恰好 5 条（正常 → 幽默 → 反驳/嘲讽/训斥 → 神人 → R18），R18 关闭恰好 4 条（前 4 种，无 R18）；可换一批，展开态完整显示全部选项（极长文案 / 矮窗口才在选项区内滚动），点一条直接发送并沿用当前档位。
- **会长与夜航肖像**：常服 `avatar`、暗面 `avatar_alt`，无图时用金线星象牌兜底；聊天右栏 hero 下方可 **明面 / 暗面** 自由切换（暗面需 R18 开启且有 `avatar_alt`）；可上传、移除、从数据目录找回头像；开场白编辑、新建/导入/删除会长、onboarding 择主都在这一页。
- **委托告示板**：任务档案、筛选、详情、完成/部分完成、接取/放弃、取消与结算；新建委托；历史归档筛选。
- **冒险者档案**：段位徽章、等级与经验、六维星图与属性条、称号、图鉴、每周讨伐、金币账本、导出 CSV / Markdown。
- **协会商店**：金币、商品列表、解锁/购买确认；**技能星图**：技能节点、购买、条件分支。
- **世界书**：词条增删改、分类/启用、排序、搜索；**记忆书**：生理/情感/事实/关系等记忆、编辑/删除、按会话筛选。
- **聊天记录**：搜索（防抖）、筛选、日期跳转、时间线、结算详情与旧档案。
- **协会设置**：协会（界面字号、R18、聊天模式会长、冒险者卡、音效）；模型与渠道（3 个渠道、Key、测试连接）；**配图与暗面**（生图后端：本地 mflux / Venice API / 自定义 API；单一内置模型 + 内置 NSFW/Anatomy LoRA；Venice Key 与默认模型；分辨率/画风/步数/测试生图）；数据与备份（路径打开、备份清单）。字号在 100%–140% 之间实时生效（默认 118%，`⌘ = / − / 0`），仅缩放文字。
- **全局**：⌘K 命令面板、Toast、确认 / 输入弹层、灯箱、结算 / 晋段仪式、错误页；所有文案中文。

### 配图模块增补（2026-12-18）

- **单一本地模型**：FLUX.2 klein 4B · Q4（mflux 预量化，4.62GB）+ 内置 NSFW LoRA（Party Time – Female Nudity v2.1，0.65，仅 R18 时挂）+ Anatomy Fixer（2.0，始终挂）；旧占位双模型与手动 LoRA/量化表单已移除。模型在 `Application Support/NgPlusGuild/models/`，换机跑 `scripts/setup-image-models.sh`。
- **暗面场景图**：独立于消息级「给这一幕配图」——独立按钮/路由/表/资产目录；当前最新一幕必须是会长回复，文字模型提炼成严格的一帧描述（R18 如实、不写固定外貌），明面肖像为参考图，生成一张存一张并按会长跨会话聚合；相册可看网格、大图、当时的场景描述。
- 选型依据、LoRA 来源与 SHA-256、Prompt 策略、API/data schema、实测性能、E2E 与已知限制详见 **[IMAGE-MODULE.md](./IMAGE-MODULE.md)**。

### 配图模块增补（2026-12-19）：Venice API + 可编辑请求预览

- **Venice 云端 R18 API**：设置 → 配图与暗面 → 生图后端选「Venice API」并填 Key。按张预付（$0.01 起）：`wai-Illustrious` 二次元 $0.01、`lustify-v8` 写实 $0.01、`qwen-image-3` 高画质 $0.04（中英文皆可、无水印）、`qwen-edit-uncensored` 参考图锁脸 $0.04。实测 6–9 秒/张；R18 时默认 `safe_mode:false`，关闭 R18 强制 `safe_mode:true`。
- **API 模式先预览再发送**：点击消息「为这一幕配图」或暗面「生成当前暗面场景」→ 弹出 **可编辑请求框**（模型、英文 Prompt、宽/高或 `aspect_ratio`、negative_prompt、safe_mode、明面肖像参考、可展开的请求 JSON）→ 再次点「确认发送 · 生成」才真正调 API，或点「改用本地生成」走 mflux。第一次点击不会发送、不会扣费。取消无副作用。
- **暗面默认 Qwen Edit 锁脸**：以明面肖像为 `image` 参考走 `/image/edit`；下拉换成 WAI/Lustify/Qwen Image 3 时自动切换为 `/image/generate` 文生图（不发送参考图）。消息情景图走 `generate`，WAI/Lustify 的提示词在预览阶段自动生成英文。
- 新后端/contract：`src/server/image/venice.ts`、`src/server/image/request.ts`、`src/app/desktop/ImageRequestModal.tsx`；`/api/chat/image` 与 `/api/chat/dark-scenes` 新增 `action:"preview" | "confirm"`，`startSceneJob` / `startDarkSceneJob` 接受 `options`（finalPrompt/backend/model/width/height/aspectRatio/negativePrompt/safeMode）。原有本地直出路径保留。
- 详见 [IMAGE-MODULE.md](./IMAGE-MODULE.md) 的 2026-12-19 增补章节。

### 配图模块增补（2026-12-20）：移除消息级配图 · 暗面图库删除/多选/全选 · 删卡询问

- **消息级配图移除**：酒馆/任务消息泡下的「为这一幕配图」按钮、消息配图、轮询与「开启情景配图」设置开关全部移除；请求预览弹层只剩暗面入口。旧 11 张消息配图仍留在 `data/scenes/`（不显示、不删）；`/api/chat/image` 旧路由保留兼容但不被前台调用。设置栏「情景配图」→「配图与暗面」，页内文案改为暗面专属。
- **暗面图库管理**：`DarkSceneGallery` 每张带复选框；工具栏「全选 / 取消全选」「已选 N 张」「删除选中 (N)」；大图页「删除这张」。删除前确认（记录 + 文件一起删，不可找回），成功后更新右栏张数。`DELETE /api/chat/dark-scenes {masterId, ids}` 仅删本人本会长的 id。
- **暗面图按会长归档、不跟对话**：删会话/消息不会删暗面时刻（单测覆盖）；列表与删除只按 userId+masterId 过滤；归档会长不可再生成（prepare/run 双重 archivedAt 校验）。
- **删会长卡时询问暗面图**：先实时读该会长暗面数量；有图时三选一弹窗——取消 / 仅删会长，保留暗面图 / 删除会长并删 N 张暗面图（`POST /api/masters/delete` 新 `deleteDarkImages`；`archiveMaster` 第 5 参 + 返回统计）。保留仅留本机数据，目前没有归档会长的查看入口；并删会记录+文件永久删除。
- **验证**：新增 `tests/server/darkSceneDeletion.test.ts`（6 条）→ 53 文件 / 534 条；`scripts/qa-dark-gallery-delete.mjs` 基于真实数据副本（22 张暗面图 + QA 合成）→ **36/36 检查通过、console 0 error**：20→19→17→0、全选/取消全选、刷新持久化；144… 保留分支仍 2 张、048… 并删分支 0 张、取消无副作用。详见 [IMAGE-MODULE.md](./IMAGE-MODULE.md) 2026-12-20 增补。

### 酒馆增补（2026-12-20）：回复字数三档与回复选项

> 其中 6–8 条 / A–H / 旧风格（正常·搞怪·幽默·神人·调情·流氓 等）已被 2026122006 节「回复选项提示词 v4」取代；手动生成 / 世界书加权 / 展开完整显示保留。

- **会话档位与迁移**：`chat_sessions` 新增 `reply_length_tier INTEGER NOT NULL DEFAULT 2`（schema + DDL + 幂等迁移）；`ChatSession` 的 list/get/create/setter 与 `HistoryResponse.replyLengthTier` 都带出，前端 `loadTimeline` 收到非增量响应时更新字数控件。字数控件只显示在酒馆模式（首版为输入框下方大滑条，现为小胶囊点开浮层，见下节），三档 100–1000 / 1000–2000 / 2000–5000 字（默认二档）；选档后立即串行合并保存（`POST /api/chat/sessions {action:"setLengthTier"}`，路由统一按 `getChatMasterId` 校验聊天会长），每次 `/api/chat` 发送 body 带 `replyLengthTier`，未带则用会话保存值并同步存库。
- **共享规则与硬约束**：`src/lib/chatReplyLength.ts` 定义三档范围 / 字数统计（去空白后的字符数，含标点）/ 规则与句末收束 `clampReplyToMax`；`chatTurn.ts` 在 system prompt 最末尾追加【本轮回复字数 · 最高优先级】，开启档位时 `buildR18PostRules` 去掉 R18 旧写死的 "2,000 to 5,000" 建议；按档设 `maxOutputTokens` 2048 / 4096 / 8000。回复先展开卡宏再计字数，超出档位区间自动重写一次（流式先发 reset 清空草稿再重试，重试提示带上次实际字数）；重试后若仍超出上限则按完整句末确定性收束到上限内，不无限重试；不传档位保持旧行为。
- **回复选项服务端**：`src/server/llm/replyOptions.ts` 取本会话最近 10 条 user/master（最新会长消息放宽到 4200 字，前几条 700 / 350 截断）+ 会长角色卡 scenario/description 摘要；普通 `generateText` + JSON 文本解析（允许 json 代码围栏 / 前后说明，清洗 `A.` / `A：` 前缀、去重，少于 4 条报错）；30 分钟内存缓存（键加入角色卡 / 世界书 SHA1 指纹，见 2026122004 节），`force=true` 为「换一批」。新增 `POST /api/chat/reply-options {sessionId, force?}` → `{ok, forMessageId, options:[{style,text}]}`；最新一条不是会长回复时 400 中文错误。
- **选项 UI 行为**：最后一条为会长回复时只显示「生成回复选项」按钮，点按钮后才拉取（加载态 / 错误 + 重试，见 2026122004 节）；两列卡片显示字母、风格彩色标签与正文（前 6 条固定 正常 / 搞怪 / 幽默 / 神人 / 调情 / 流氓，可追加 1–2 条）；点一条走普通 `/api/chat` 发送并带当前档位，右上「换一批」；发送中 / 最后一条是用户 / 任务模式时隐藏并中止旧请求；换会话按新会话档位与最新会长消息刷新，兼容宽屏。
- **同毫秒顺序修复**：`loadHistory`、`extractChatMemories`、`replyOptions`、`darkScenes`、`records` 取消息及开场白查找统一加 SQLite `rowid` tie-break（`desc(createdAt), desc(rowid)` 等），保证同毫秒 user→master 顺序，并补同刻单测。
- **验证与截图**：新增 `tests/server/chatReplyLength.test.ts`（14 条）与 `tests/server/replyOptions.test.ts`（10 条）；全量 **55 文件 / 603 条**通过，tsc 0 错；`scripts/qa-reply-length-options.mjs`（Playwright Electron + mock 返回 8 条 JSON、按档回复 550 / 1500 / 3500 字并分块流式）用 demo 数据副本跑 **107/107 PASS，console errors 0**（含 2026122005 新增 2 条几何断言）：默认二档、8 条 A–H 风格正确、换一批 force、三档 3500 字 / 一档 550 字 / 二档手动 1500 字且 body 档位正确、按会话独立档位切换（切到「雨夜的茶会」显示自己的二档，切回仍是一档）、改一档刷新后仍为一档、任务模式隐藏、消息数 7→13；UI 收紧 / 全手动 / 世界书加权见 2026122003 / 2026122004 节，截图 20–24。


### 酒馆 UI 收紧（2026-12-20，2026122003）

> 其中 6–8 条 / A–H / 旧风格已被 v4 取代；手动生成 / 世界书加权 / 展开完整显示保留。回复选项的“开场白不自动、之后自动”行为已被下节「回复选项全手动 + 世界书加权」取代；字数小胶囊 / 浮层与收起 / 展开保留。

- **字数小胶囊 + 上浮浮层**：删除输入框下方三行整块卡片（标题 / 滑块 / 三格）；hint 行右侧只留 24px 高小胶囊「字数 二档 · 1000–2000 字」+ 下拉箭头（左侧 hint 改为「Enter 发送 · Shift+Enter 换行 · 点回复选项直接发送」）。点胶囊在输入框上方弹出 360px 宽紧凑浮层：本轮回复字数标题、滑块（min 1 / max 3）、三档刻度（一档 100–1000 / 二档 1000–2000 / 三档 2000–5000）、说明；点档位或 Esc / 点外面关闭，拖滑条或点刻度立即保存会话档位。组件改为 `ReplyLengthControl`（`ReplyControls.tsx`），旧 `.ngd-lengthctl` 样式移除。
- **开场白不自动生成选项**（历史；自动生成行为已被下节「回复选项全手动」取代）：HomePage 曾以当前消息中是否已有 user 消息（`hasUserMessage`）判定；新会话 / 刚进酒馆只有开场白时不自动请求，只在原位置显示小按钮「生成回复选项」+ 提示「开场白不自动生成 · 点一下为它写几条回复」，点击后才 `POST /api/chat/reply-options` 返回 8 条。当时有用户消息的会话、以及从选项 / 文字发出第一轮后的会长回复仍会自动生成下一轮；现全部轮次一律手动，见下节。
- **回复选项可收起 / 展开**：展开时「换一批」旁有「收起 ⌃」；收起后整块面板变一条约 30px 高窄条「✦ 回复选项 8 条备选 · 已收起 … 展开 ⌄」，点整条展开。收起状态保留在当前会话；切会话 / 切模式恢复展开；加载 / 失败时窄条显示「正在生成… / 生成失败」。
- **其余能力不变**：三档按会话独立持久化、硬规则 prompt + 超限重写 + 句末 `clampReplyToMax` 收束、6–8 条 A–H 风格、同毫秒 rowid tie-break、`getChatMasterId` 修复等延续上一节。
- **验证与截图**：全量单测 **55 文件 / 603 条**全过、tsc 0 错；`scripts/qa-reply-length-options.mjs` 扩至 **107/107 PASS，console errors 0**（demo 数据 + mock；含 2026122005 新增 2 条几何断言，全手动 / 世界书检查见下节）：胶囊高度 ≤28px、默认不展开浮层、点开 / 滑块值 = 2 / Esc 关闭、收起后高度缩小并只留窄条、展开恢复 8 条、开场白新会话 1.3s 内不自动请求且显示生成按钮、点按钮才出 8 条、开场白选项收起 / 展开、点开场白选项发送（tier=2）后会长回复落地仍回按钮态；原有三档字数与请求体、刷新 / 切会话档位、任务模式隐藏均仍在。截图 20–24 见下节。


### 回复选项全手动 + 世界书加权（2026-12-20，2026122004）

> 其中 6–8 条 / A–H / 旧风格已被 v4 取代；手动生成 / 世界书加权 / 展开完整显示保留。

- **全部改为手动生成**：HomePage 删除自动请求与 `hasUserMessage` 判断；effect 只在换消息 / 切会话 / 切模式 / 刷新时清掉旧批次。只要最后一条是会长回复（开场白或每轮真实回复；有历史 / 新会话 / 刷新 / 切会话后都一样）且当前无选项，就显示「生成回复选项」小按钮 + 提示「不自动生成 · 点一下按上文 + 世界书来写」；只有点击才 `POST /api/chat/reply-options`，返回 8 条后显示选项（可收起 / 展开）。点选项或手打发出后，下一轮会长回复落地时旧选项清除、按钮再次出现——绝不自动请求。
- **世界书扫描加权**：`replyOptions.ts` 取当前会长挂载的世界书 `listWorldBookEntries(db, userId, session.masterId)`；扫描上下文 = 会长名 + 角色卡摘要 + 最近 10 条完整消息（比聊天默认 `scanDepth=2` 更宽）；`activateWorldBook` 预算 3000 tokens（聊天默认 1500 的两倍），激活结果展开宏后注入生成 prompt。
- **权重规则与段落顺序**：system prompt 新增「【内容权重 · 必须遵守】」——以上文对话（尤其最新一条会长发言）为最主要依据；本轮特意提高世界书设定参与比例，明显更多运用世界书里的身份 / 关系 / 规矩 / 地点 / 信物 / 往事 / 语言习惯，约三分之一信息密度来自世界书但不得压过当前对话；冲突以上文为准，不强行编造 / 不整段照抄。用户 prompt 顺序：「【最高权重 · 最近对话（以上文为主）】」→「【高权重 · 世界书设定（本轮提高参与比例，请自然融入每条回复选项）】」→「【角色卡摘要（补充）】」。
- **缓存指纹**：缓存键加入角色卡 / 世界书 SHA1 指纹（`userId:sessionId:最新会长消息 id:指纹`）；改世界书或会长卡后，同一最新消息也会重新生成，不再返回旧缓存；「换一批」`force=true` 照旧跳缓存；API 合约不变。
- **验证与截图**：单元测试新增 2 条（世界书常驻 + 关键词注入 / 未命中不注入 / 权重声明与顺序；世界书修改后缓存指纹失效重新生成）→ **55 文件 / 603 条**全过、tsc 0 错；`scripts/qa-reply-length-options.mjs` 扩至 **107/107 PASS，console errors 0**（含 2026122005 新增 2 条几何断言；mock 日志新增 `worldHit` / `worldRule` / `contextFirst`，E2E 断言 demo 世界书注入成功）：初始不自动请求 + 显示按钮、点按钮出 8 条、三档 / 一档 / 手动 / 刷新 / 切会话 / 新会话开场白与开场白首轮回复后都不自动且按钮再次出现；收起展开、换一批、字数档位、任务模式等原检查保留。截图 20–24：[20-reply-controls.jpg](./screenshots/desktop/20-reply-controls.jpg)、[21-reply-length-popover.jpg](./screenshots/desktop/21-reply-length-popover.jpg)、[22-reply-options-collapsed.jpg](./screenshots/desktop/22-reply-options-collapsed.jpg)、[23-reply-greeting-button.jpg](./screenshots/desktop/23-reply-greeting-button.jpg)、[24-reply-manual-button.jpg](./screenshots/desktop/24-reply-manual-button.jpg)（新增）。


### 回复选项展开态完整显示（2026-12-20，2026122005）

> 其中 8 条 / A–H / 旧风格已被 v4 取代；手动生成 / 世界书加权 / 展开完整显示保留。

- **问题与修复**：8 个选项每条约 2–3 行时，选项滚动区原 `max-height: 26vh` 只够约 3 行，G/H 被半截裁切。`HomePage.css` 的 `.ngd-replyopts-grid` 改为 `max-height: min(48vh, 440px)`；保留 `overflow-y: auto` 与 `overscroll-behavior: contain` 作为极长文案 / 矮窗口兜底；收起 / 展开与手动生成行为不变。
- **验证**：mock 的 8 条选项文案加长到约 50 字/条（2 行卡）；`scripts/qa-reply-length-options.mjs` 新增 2 条几何断言——展开态 8 条全部在滚动区内完整显示（`scrollHeight <= clientHeight + 1` 且最后一张 bottom <= 网格 bottom；实测 scrollH=306 / clientH=306 / lastH=72），且输入框仍在窗口内（composerBottom=835 < innerH=900）→ E2E **107/107 PASS，console errors 0**；单元测试未变 **55 文件 / 599 条**，tsc 0 错。
- **截图**：20–24 全部刷新：[20-reply-controls.jpg](./screenshots/desktop/20-reply-controls.jpg) 为 8 条长选项展开完整可见 + 字数小胶囊，[21-reply-length-popover.jpg](./screenshots/desktop/21-reply-length-popover.jpg)、[22-reply-options-collapsed.jpg](./screenshots/desktop/22-reply-options-collapsed.jpg)、[23-reply-greeting-button.jpg](./screenshots/desktop/23-reply-greeting-button.jpg)、[24-reply-manual-button.jpg](./screenshots/desktop/24-reply-manual-button.jpg)。


### 回复选项提示词 v4：5 条 + R18 开关 + 去鱼八股（2026-12-21，2026122006）

- **v4 输出契约 / 风格矩阵**：旧 6–8 条 / A–H / 旧风格（正常·搞怪·幽默·神人·调情·流氓 等）已全部取代。**R18 开启恰好 5 条**，style 固定顺序 **正常 → 幽默 → 反驳/嘲讽/训斥 → 神人 → R18**；**R18 关闭恰好 4 条**（前 4 种，绝无 R18 / 色情 / 性俚语）；不追加第 6 条。前端 A–E 按数组顺序、5 条时 R18 跨两列、4 条双列；手动生成、字数档位、收起 / 展开 / 换一批 / 展开完整显示不变。
- **五种风格写法**：正常 = 中式口语、像微信回熟人；幽默 = 接具体点 → 一本正经换算具体小账 / 小麻烦 → 包袱压最后 4–12 字 → 说完就收；反驳/嘲讽/训斥 = 贴吧味在句法不在词库、抓原话 / 漏洞、3 句内短句连击、语气助词少；神人 = 弱智吧式自洽荒诞 / 超级迷惑行为（字面较真 / 离谱因果 / 突然迷惑行为 / 神转折 / 错位场景 / 正经流程错位，须能用一句话复述荒诞逻辑，非烂梗 / 发癫）；R18 = 成人露骨口语 + 俚语词库，按玩家性别选中性或对应词。每条 8–110 字且至少 2 条 ≤35 字。
- **R18 必含 / 内容校验 / 重试 / 关闭防泄漏**：R18 开启时第 5 条必须显式标 R18、足够露骨，同时命中露骨性行为动词 + 直白身体词 / 性俚语；解析器禁止 R18 位置补位；内容校验不合格自动带原因重试一次（关闭态含性俚语同样判不合格重试），再失败抛错且不写缓存；默认解析按 R18 关闭安全口径（4 条）。R18 关闭时 prompt 不携带开启专属词库 / 示例，并明确禁绝色情 / 性暗示 / 性俚语。
- **去鱼八股 / 去 AI 腔**：六类鱼八股（单字硬切 / 认错官腔 / 议论总结癖 / 穿帮自述 / 复读固定短语 / 固定句式）+ 万能接话与统一开头禁用 + 批内差异配额（反问 ≤2、问号收尾 ≤2、括号动作 ≤2 只给神人 / 正常、同梗 ≤2、破折号 ≤1）+ 言情 AI 腔 / 日式轻小说腔禁词 + 元话语收窄；去鱼八股 ≠ 硬加语气词。
- **上下文 / 缓存指纹 / 换一批**：保留最近 10 条对话（最高权重）与世界书高权重（3000 tokens、最近 10 条 + 卡 + 会长名、递归激活、宏展开；冲突以上文为准）；新增角色卡性格 / 说话方式摘要（≤1600）、冒险者设定（玩家本人）、当前关系阶段；缓存指纹含提示词版本、`r18Enabled`、卡、世界书、玩家设定、关系阶段；换一批带上一批避免重复，`force` 跳缓存；API 合约不变。
- **验证 / 抽检 / 截图**：真实模型抽检（OpenCode Go deepseek-v4.1-flash，DB 副本）：v4 R18 开一次通过 5 条；R18 关首次空响应被自动重试接住、第二次 4 条无色情。`scripts/qa-reply-length-options.mjs` 扩至 **107/107 PASS，console errors 0**；单元测试 **55 文件 / 603 条**全过，tsc 0 错。截图 20–25：20–24 覆盖为 5 条 A–E（R18 跨两列）、新增 [25-reply-options-r18-off.jpg](./screenshots/desktop/25-reply-options-r18-off.jpg) 为 R18 关闭 4 条 A–D；截图总数 27 张。详见 [REPLY-OPTIONS-PROMPT.md](./REPLY-OPTIONS-PROMPT.md)。


### 回复选项空响应修复（2026-12-21，2026122101）

- **问题 / 根因**：点「生成回复选项」出现「回复选项是空的。」；日志显示首次自动重试一次、两次模型均返回空正文。复现确认 OpenCode Go 的 deepseek-v4.1-flash 是 reasoning 模型：`maxOutputTokens: 2500` 会被思考吃光（实测 reasoningTokens 2073–4015、正文仅 216–225 tokens），思考稍长正文就是空串。不是内容过滤、不是手动按钮/缓存问题。
- **修复**：`REPLY_OPTIONS_MAX_OUTPUT_TOKENS = 8000`、`REPLY_OPTIONS_TIMEOUT_MS = 120_000`；空正文记录 `finishReason` / `usage`，`finishReason=length` 时带原因重试并在重试提示追加「直接给出最终 JSON，不要写分析或草稿」；两次都失败时给「模型这次没写出回复选项（思考用掉了输出额度），已自动重试仍未成功。请点「重试」再试一次。」；其它校验失败统一加「回复选项生成失败：…请点「重试」再试一次。」；模型调用异常/超时也转友好提示。成功缓存/手动生成/换一批等逻辑不变。
- **验证**：新增 4 条单测（8000 额度与温度记录、length 空正文重试、连续两次 length 空→友好错误且不写缓存、stop 空正文重试）→ **55 文件 / 603 条**全过、tsc 0 错；真实模型复测 Kiera 开场白 R18 开一次成功（34.5s，5 条，含合法 R18）；E2E **107/107 PASS，console errors 0**；构建/安装 **2.0.0 (2026122101)**，签名校验通过。详见 [REPLY-OPTIONS-PROMPT.md](./REPLY-OPTIONS-PROMPT.md) §6。

## 设计系统 · 夜航会馆

- 深墨蓝黑底 + 金色主线 + 青玉点光 + 少量紫/玫角色彩；宋体标题 + 等宽小标 + 清晰正文。
- 所有样式限定在 `.ngd` 与 `.ngd-*`，字号统一走 `calc(Npx * var(--ui-scale))`。
- 侧栏 236px；主内容区；右栏 292px；1440×900 下主厅不出现横向滚动。
- 静态 76 颗星 + 极轻的 CSS 闪烁/偶发流星（仅 opacity/transform 的合成器动画）。
- 可在「设置 → 协会 → 界面字号」或快捷键调节；140% 下仍保持单栏、无重叠。

## 构建与安装

```bash
pnpm install
scripts/build-electron.sh --install
# 等价于脚本里的：NEXT_OUTPUT=standalone node scripts/build.mjs → 组装 .app → ad-hoc 签名 → 安装
```

- 产物：`dist/二周目协会.app`；安装到 `/Applications/二周目协会.app`（会替换旧版）。
- `--install` 成功后会移除 `dist/二周目协会.app` 同名副本——否则 Finder/Spotlight 会搜到两个同名 app（且 dist 副本可能带旧 Electron 图标缩略图）。需要保留分发产物时，不带 `--install` 构建。
- `--install` 会先检查安装版是否正在运行：运行中会中止并提示先 ⌘Q；确认退出后用临时目录 ditto 再替换，不会在运行中删掉 app。
- 本次最终构建标签：`2026122101` —— `/Applications/二周目协会.app` 即此版本（**2.0.0 (2026122101)**，2026-12-21 回复选项空响应修复：reasoning 输出额度 2500→8000、120s 超时、finishReason 日志与友好错误）；`2026122006` 为回复选项提示词 v4（5 条 + R18 开关 + 神人/幽默/反驳 + 去鱼八股）；`2026122005` 为回复选项展开态完整显示（修复 G/H 被裁切），`2026122004` 回复选项全手动 + 世界书加权，`2026122003` 酒馆 UI 收紧（字数小胶囊 / 可收起选项 / 开场白手动按钮），`2026122002` 回复字数三档 + AI 风月式回复选项，`2026122001` 暗面图库 / 删卡 / 移除消息级配图，`2026121902` 代理修复，`2026121901` Venice 增补。
- 脚本会生成干净的 `Backend/seed-data/ngplus.db`，不触碰用户真实数据。
- **后端出站代理**：`electron/proxy.cjs` + `startBackend()` 会依次取 `NGPLUS_PROXY` → 已有 HTTP(S)_PROXY → macOS `scutil --proxy`，注入 `NODE_USE_ENV_PROXY=1`、HTTP(S)_PROXY、`NO_PROXY=localhost,127.0.0.1,::1`；并在 backend.log 记 `outbound proxy: system 127.0.0.1:7897`。`electron/proxy.cjs` 已加入 build 复制清单（main/preload/loading/proxy）。
- 干净克隆无需先手动下载 Electron：脚本检测到 `node_modules/electron/dist/Electron.app` 缺失时会执行 `node node_modules/electron/install.js`。
- 运行时缓存按 `backend-build-id.txt` 校验；复制保留相对符号链接（缓存自包含，移动 / 删除 .app 后仍可启动）。
- 构建后可设置 `NGPLUS_BUILD_TAG` 区分运行时缓存（`runtime-electron-<tag>`）。
- 开发预览：先 `pnpm dev`（或指定端口），再 `NGPLUS_DEV_URL=http://127.0.0.1:39002/desktop pnpm desktop:dev`。
- QA 环境变量：`NGPLUS_DATA_DIR`、`NGPLUS_ENV_FILE`、`NGPLUS_APP_SUPPORT`（同时隔离 Electron userData / 单实例锁）、`NGPLUS_INITIAL_PAGE`、`NGPLUS_INITIAL_TAB`、`NGPLUS_INITIAL_MODE`、`NGPLUS_QA_TEXT_SCALE`。
- QA 启动器：`scripts/launch-qa.sh [page] [tab] [mode]`（自动清除 `ELECTRON_RUN_AS_NODE`，只清理旧 QA 实例，不碰正式 app）。

## 数据与安全

- 单用户、本机运行；后端只监听 `127.0.0.1`；应用没有登录，**不要**把服务暴露公网。
- 不携带任何真实 API Key；Key 只在 `env.local`（0600）或本机数据库中。**写进项目根 `.env.local` 的 Key 不会自动被桌面版读取**——桌面版用 `Application Support` 里的 `env.local`，设置页「模型与渠道」可填。
- 配图模型与两枚 LoRA 在 `Application Support/NgPlusGuild/models/`（约 5GB；不进 Git，也不在 `data/` 里）。暗面图片在 `data/dark-scenes/` + `master_dark_images` 表；备份带走 `data/`，模型用 `scripts/setup-image-models.sh` 重下。
- Venice / 自定义生图 API Key 存在本机 `data/ngplus.db` 的 app_settings 中（不进 Git）；备份 DB 会包含密钥，注意保管。
- 与 SwiftUI 版共用 `NgPlusGuild` 数据目录，所以旧存档自动继承；但**不要同时运行两个版本**（构建脚本会替换旧 app；数据路径一致）。
- 首次启动不碰已有 `data/`；QA 一律用临时 `NGPLUS_DATA_DIR`。

## 验证与手感

最终产物：`/Applications/二周目协会.app`，版本 `2.0.0 (2026122101)`，535 MB，ad-hoc 签名校验通过。后端单测 `pnpm test`：55 个文件 / 603 条通过；`pnpm exec tsc --noEmit`：0 错。

> 2026-12-17 晚另做了一轮 bug 巡检：3 份只读静态审查 + 安装版动态回归，修复了运行时缓存自包含、Electron 自动下载、退出等待/后端自动恢复、Home 流式与加载竞态、导出上限、记忆/世界书/委托竞态等。详见 [BUG-TEST.md](./BUG-TEST.md)。

> 2026-12-18 配图模块增补：同一 tag 重新构建并安装。真实 mflux 暗面 E2E 两次生成 111s / 114s；重启图库、R18 关闭、设置保存、消息情景图回归均通过；见 [IMAGE-MODULE.md](./IMAGE-MODULE.md)。

> 2026-12-19 Venice 增补：真实 API E2E（QA 数据，余额从 $4.76 → $4.69）：Qwen Edit 暗面 8.1s（$0.04，编辑 prompt 原样入库）、WAI 暗面 6.1s（$0.01）、本地 mflux 备选成功（275s，系统波动）、消息 WAI 6.1s / Lustify 6.1s（各 $0.01）；预览→取消不扣费、不改图库。真实存档冒烟：backend=venice、默认 WAI、Key 已存，当前会长旧暗面 6 张正常加载，console 0 error。

> 2026-12-19 代理修复：从 Finder 启动的 app 不继承终端 proxy env，直连 api.venice.ai 会超时（实测直连 8s timeout，走系统代理 1.1s 200）。新增 system proxy 自动注入（`electron/proxy.cjs` + `startBackend`）；`scripts/build-electron.sh` 补复制 `proxy.cjs`；venice fetch 错误带 cause code 并写 backend.log。Finder 等价 QA（dist 启动时删掉所有 proxy env）：backend.log `outbound proxy: system 127.0.0.1:7897` → 暗面 Qwen Edit 8s 出图成功（$0.04）、console 0 error。新增 `tests/server/proxy.test.ts` → 52 文件 / 528 条。

### 安装版 Electron 真机（Playwright `_electron`，1440×900）

> 2026-12-20 暗面图库/删卡增补：dist 版（2026122001）用真实数据副本跑 `qa-dark-gallery-delete.mjs` → 36/36、console 0 error；消息泡无生图入口；删除会话不动暗面图；删卡保留/并删两分支与文件状态均核对。

- **全页巡检**：主厅任务 / 酒馆、委托、角色、商店、技能、世界书、记忆书、记录、会长、设置（4 个页签）均无 console error / pageerror、无横向溢出、无占位文本。
- **冷启动 onboarding**（全新空数据目录，自动播种）：推门 → 择主（4 卡）→「选 TA 执掌」→ 主厅；「先不选，直接进门」→ 主厅。两条路径都无错误。
- **桥接**：系统保存导出、从 `data/avatars` 选头像、打开数据 / 日志 / env 路径；`saveBuiltinKey` 写入 env.local（0600）→ 同端口热重启后端 → `/api/settings` 返回 `hasKey:true` 与掩码；设置页 UI 也真实验证「保存并应用」→ 重启 →「清除本机 Key」→ 确认 → 重启。期间修复了「重启误换随机端口导致页面 `Failed to fetch`」的真机 bug。
- **对话**：mock OpenAI 兼容服务；酒馆 / 任务两模式各真发一条：SSE 增量先出现在流式气泡（观测到 partialLen 48），完成后落库并进入时间线（7→9 / 8→10），无 error UI / console error。
- **真实存档副本**：5 位会长（含长名自定义会长与头像）、当前会长、opencode-go + hasKey、R18 开启、onboarding 完成均正常；首页 / 会长 / 角色 / 记录 / 设置模型无错误。原目录只读未写，QA 副本已清理。
- **字号与布局**：全页 140% 字号无横向溢出；共享 `.ngd-btn` 优先级已用 `:where()` 统一修复，金色按钮为深色字正确字号；140% 下侧栏品牌 / 等级 / 长会长名均正常。
- **菜单**：应用菜单为 二周目协会 / 编辑 / 前往 / 显示 / 窗口；⌘2 → 委托、⌘9 → 会长、⌘, → 设置；显示菜单字号命令 1.18 → 1.23 → 1.18。

### 帧间隔（本机高刷窗口，安装版 production 构建）

同一窗口注入 rAF 采样 + PerformanceObserver longtask：

| 操作 | 样本帧 | 中位数 | p95 | 最大 | longtask |
|---|---:|---:|---:|---:|---:|
| 静置 1.2s | 198 | 6.1ms | 6.5ms | 6.8ms | 0 |
| 滚轮上下滚动 28 次 | 263 | 6.1ms | 6.6ms | 6.8ms | 0 |
| 连续输入 25 字 | 166 | 6.1ms | 6.7ms | 6.9ms | 0 |

（此前 dev + HMR 测试曾出现 794ms 单帧尖峰；最终 production 版本无 longtask。以上是本机高分屏刷新节奏下的实测，不是跨机器保证。）

### 回归脚本

- `scripts/qa-final-electron.mjs`：安装版菜单 / 桥接 / Key 重启 / 快捷键
- `scripts/qa-final-settings-ui.mjs`：设置页真实保存 / 清除 Key
- `scripts/qa-final-chat-mock.mjs` / `qa-final-quest-mock.mjs`：mock LLM 流式
- `scripts/qa-final-pages-smooth.mjs`：全页巡检 + 帧间隔
- `scripts/qa-final-realdata.mjs`：真实数据副本冒烟
- `scripts/qa-packaged-onboarding.mjs`：全新档 onboarding（choose / skip）
- `scripts/qa-final-docs-shots.mjs`：文档截图
- `scripts/qa-dark-scene-e2e.mjs`：暗面场景图端到端（两次真实 mflux 生成、图库/大图、明暗切换、设置页、1180×760）
- `scripts/qa-dark-scene-regression.mjs`：重启图库、R18 关闭门禁、设置保存、消息级情景图回归
- `scripts/qa-venice-request-modal.mjs`：Venice API 可编辑请求弹层端到端（先预览不扣费 → 取消 → Qwen Edit → WAI → 本地生成 → 消息 WAI / Lustify → 设置页）
- `scripts/qa-venice-system-proxy.mjs`：Finder 等价（启动时删除 proxy env）验证系统代理自动注入 + 暗面 Qwen Edit 出图（需 VENICE_API_KEY 环境变量）
- `scripts/qa-dark-gallery-delete.mjs`：暗面图库单删/多选/全选/空态 + 删会长保留/并删（需先用真实数据副本准备 `/tmp/ngplus-delqa-*`）
- `scripts/qa-reply-length-options.mjs`：酒馆字数胶囊 / 浮层 + 回复选项 v4（R18 开启 5 条 A–E / 关闭 4 条 A–D、R18 跨两列、去鱼八股 / 神人 / R18 俚语 / 世界书、手动生成、收起展开、换一批、展开完整显示几何断言）；demo 数据 + mock；107/107 PASS、console errors 0
- `scripts/setup-image-models.sh`：下载 FLUX.2 klein 4B Q4 + 两枚 LoRA 到 App Support 并校验 SHA-256
- `scripts/qa-all-pages.mjs`：Chrome 1440×900（可带 `NGD_SCALE=1.4`）
- `scripts/qa-character.mjs`、`qa-shop-skills.mjs`、`qa-masters-*.mjs`、`qa-records.mjs`：页面级回归（子任务产出）
- `scripts/mock-openai-server.mjs`：本地 mock LLM（39321）

## 截图

全 27 张截图位于 [`docs/screenshots/desktop/`](./screenshots/desktop/)（20–25 与配图模块相关截图为 1600px 宽，其余 1440×900 @2x）：

| | |
|---|---|
| [00-gate](./screenshots/desktop/00-gate.jpg) · [00-onboarding](./screenshots/desktop/00-onboarding.jpg) | 推门 / 择主 |
| [01-home-quest](./screenshots/desktop/01-home-quest.jpg) · [02-home-chat](./screenshots/desktop/02-home-chat.jpg) | 主厅 · 任务 / 酒馆 |
| [03-quests](./screenshots/desktop/03-quests.jpg) · [04-character](./screenshots/desktop/04-character.jpg) | 委托告示板 / 冒险者档案 |
| [05-shop](./screenshots/desktop/05-shop.jpg) · [06-skills](./screenshots/desktop/06-skills.jpg) | 协会商店 / 技能星图 |
| [07-worldbook](./screenshots/desktop/07-worldbook.jpg) · [08-memory](./screenshots/desktop/08-memory.jpg) | 世界书 / 记忆书 |
| [09-records](./screenshots/desktop/09-records.jpg) · [10-masters](./screenshots/desktop/10-masters.jpg) | 聊天记录 / 会长们与夜航肖像 |
| [11-settings-general](./screenshots/desktop/11-settings-general.jpg) · [12-settings-model](./screenshots/desktop/12-settings-model.jpg) | 设置 · 协会 / 模型 |
| [13-settings-image](./screenshots/desktop/13-settings-image.jpg) · [14-settings-data](./screenshots/desktop/14-settings-data.jpg) | 设置 · 配图与暗面（2026-12-20 更新，已无情景配图开关）/ 数据 |
| [15-dark-rail](./screenshots/desktop/15-dark-rail.jpg) · [16-dark-gallery](./screenshots/desktop/16-dark-gallery.jpg) | 暗面右栏 · 明暗切换 / 暗面时刻相册 |
| [17-request-preview](./screenshots/desktop/17-request-preview.jpg) · [18-request-preview-scene](./screenshots/desktop/18-request-preview-scene.jpg) | 暗面请求预览 / 消息情景请求预览（旧界面，已随消息级配图移除） |
| [19-dark-gallery-manage](./screenshots/desktop/19-dark-gallery-manage.jpg) | 暗面时刻相册 · 复选框 / 全选 / 删除选中（demo 占位图） |
| [20-reply-controls](./screenshots/desktop/20-reply-controls.jpg) | 点「生成回复选项」后的 5 条 A–E（R18 跨两列，展开完整可见）+ 字数小胶囊 |
| [21-reply-length-popover](./screenshots/desktop/21-reply-length-popover.jpg) | 本轮回复字数浮层 · 滑块 + 三档刻度 |
| [22-reply-options-collapsed](./screenshots/desktop/22-reply-options-collapsed.jpg) | 回复选项收起窄条 · 5 条备选 · 展开 |
| [23-reply-greeting-button](./screenshots/desktop/23-reply-greeting-button.jpg) | 只有开场白 · 「生成回复选项」按钮（不自动生成） |
| [24-reply-manual-button](./screenshots/desktop/24-reply-manual-button.jpg) | 有历史消息会话 · 会长回复后仍需点「生成回复选项」（不自动生成） |
| [25-reply-options-r18-off](./screenshots/desktop/25-reply-options-r18-off.jpg) | R18 关闭 · 雨夜的茶会 · 4 条 A–D 无 R18 |

## 清理与归档

- 旧 SwiftUI 实现已清理：`macos/` 源码、`docs/NATIVE-APP.md`、`docs/screenshots/native/` 与旧 SwiftUI 构建辅助脚本已不在仓库内；当前桌面端只维护 Electron 实现。
- Web / PWA 页面继续保留：`pnpm dev` → `/`；Web 设计系统文档仍在 `docs/design/`，移动截图在 `docs/screenshots/`（桌面截图在 `docs/screenshots/desktop/`）。
