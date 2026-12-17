# 更新日志

## 配图模块增补 — 2026-12-18 · 单模型 + NSFW LoRA + 暗面场景图

### 单一本地模型（取代两个占位模型）

- 只保留 **FLUX.2 klein 4B · Q4**（`mflux-community/flux2-klein-4b-mflux-q4`，4.62GB，4 步，`--base-model flux2-klein-4b`，预量化不再传 `-q`）；移除 FLUX.2 klein 4B bf16 / Z-Image turbo 两个占位选项及设置页模型下拉、手动 LoRA/量化表单。
- 内置 **NSFW LoRA**：Party Time – Female Nudity · Klein 4B v2.1（CivitAI 3373883，353MB，0.65）——只在 R18 开启 / 暗面场景图时挂载；**Anatomy Fixer**：Klein Anatomy / Quality Fixer · 4B（CivitAI 2617474，11MB，2.0）——普通与成人场景都挂。
- 模型/LoRA 放 `~/Library/Application Support/NgPlusGuild/models/`（不进 Git）；新增 `scripts/setup-image-models.sh`（下载 + SHA-256 校验）。
- 生成参数加 `--low-ram`（16GB）；子进程清 `NO_PROXY/no_proxy`，修本机 NO_PROXY 含 `[::1]` 导致 mflux `InvalidURL` 的问题。
- `getImageConfig` 强制归一：`model=flux2-klein-4b`、内置 LoRA 路径与 0.65；旧 DB 占位值/旧 LoRA 不再生效（仅 `IMAGE_LORA_PATH / IMAGE_LORA_SCALE` 调试覆盖）。

### 暗面场景图（独立功能）

- 聊天右栏 hero 下新增 **明面 / 暗面** 分段开关（暗面需 R18 开启 + 会长有 `avatar_alt`，否则禁用并提示原因）；同一页刷新保留，页内切换即时生效。
- 暗面时右栏新增「暗面时刻 · SIDE B」卡片：该会长总张数、最近 4 张缩略图、「查看全部 N 张」、**生成当前暗面场景**按钮（loading / 轮询 / 错误提示）。
- **严格按当前一幕**：最新消息必须是会长回复（否则拒绝）；文字模型把最新回复提炼为 ≤140 字的一帧画面描述（R18 如实、不审查；不写固定外貌以免压过参考图；失败回退原文）；最终 prompt 追加 same-character 身份句。
- **以明面肖像为参考**：`master.avatar` 作为 `--image-paths`（无明面才退暗面）；`generateImage(adult=true)` 走 flux2 edit + 两枚 LoRA。
- **生成一张存一张**：独立 `masterDarkImages` 表（DDL 自动为老库建表）+ `data/dark-scenes/`（新资产 kind `dark`，1280 长边 WebP）；每点一次新 UUID / 新记录，不覆盖；按会长**跨会话**聚合并倒序显示。
- 新 API `GET/POST /api/chat/dark-scenes`（GET 返回 images + job；POST R18 未开 403、场景不合法 400）；同会长 queued/running 幂等；与消息情景图共用 mflux 串行链，但路由/任务/表/文件目录完全独立。
- 新相册弹层：网格 → 大图 + 当时的场景描述 + 时间（第 N 次）；空态/加载/错误文案齐全。

### 文档 / 测试 / 构建

- 新增 [docs/IMAGE-MODULE.md](./docs/IMAGE-MODULE.md)、截图 `15-dark-rail.jpg` / `16-dark-gallery.jpg`，更新 `13-settings-image.jpg`；README / DESKTOP-APP 同步。
- 单测：更新 image 旧断言到单模型/条件 LoRA；新增 `tests/server/darkScenes.test.ts` → **49 文件 / 501 条全过**，`tsc --noEmit` 0 错。
- 安装版 E2E：两次真实暗面生成 **111s / 114s**；2 张 ID/文件名唯一；明暗切换、大图/描述、设置页、1180×760 无溢出、console 零 error。
- 回归：重开 app 图库仍在；关 R18 开关禁用且回明面；设置保存后单模型/LoRA 不变；原有消息级「为这一幕配图」成功且不写暗面图库。
- 真机验证 NSFW LoRA 生效（明确成人 prompt → 成年裸体、蓝发同人、解剖正常，峰值 5.70GB）；未将测试图放入仓库。
- 重新构建并安装 `/Applications/二周目协会.app`（`2.0.0 / 2026121721`）；`dist` 同名副本按守卫清理。

## v2.0.0 — 2026-12-17 · Electron 桌面版

桌面端整体更换引擎：**Electron 45 + 全新 React/CSS 桌面渲染层**（`/desktop`）。业务、提示词、SQLite 存档、全部 API 与旧版共用；macOS 桌面版安装包使用打包的 Node runtime + Next.js standalone 后端。本版在 `feat/electron-desktop` 分支。

### 新增

- **新桌面壳**：隐藏式标题栏窗口（默认 1440×900，最小 1180×760）、原生菜单与中文输入、⌘1…9 导航、⌘, 设置、⌘K 命令面板、字号 ⌘= / ⌘− / ⌘0、系统保存/打开文件对话框。
- **全新桌面渲染层**：主厅任务 / 酒馆双模式、委托告示板、冒险者档案、协会商店、技能星图、世界书、记忆书、聊天记录、会长与夜航肖像、协会设置（协会 / 模型与渠道 / 情景配图 / 数据与备份）、推门与择主。
- **流式对话**：SSE 流式气泡、增量轮询、会话 / 背景 / 开场白编辑、消息删除、单条消息配图、结算卡与结算仪式。
- **会长肖像**：常服 `avatar` 与暗面 `avatar_alt`，无头像用星象牌；暗面仅 R18 开启时可见；肖像工作室支持上传 / 移除 / 从数据目录选图。
- **界面字号**：默认 118%，100%–140% 可调，只缩放文字。
- **Electron 桥接**：`window.ngd` 提供保存文本、打开数据/日志/env、选头像、写入 `env.local` 并同端口热重启后端。
- **QA 工具**：`scripts/qa-*.mjs`、`scripts/mock-openai-server.mjs`、文档截图 16 张。

### 修复 / 优化

- 确认/输入弹层 resolve 后卸载遮罩，避免挡住后续点击。
- Toast 去重并移出输入区；共享按钮样式优先级修正。
- 保存内置 Key 后同端口重启后端（修复页面 `Failed to fetch`）。
- 生产包帧间隔实测：空闲 / 滚动 / 连续输入 rAF 中位数 6.1ms，p95 ≤6.7ms，无 long task。
- 保留 118% / 140% 下无横向溢出；长会长名 2 行截断。

### 清理

- 移除旧 SwiftUI 桌面实现（`macos/`、旧文档、旧截图、SwiftUI 构建辅助脚本）。
- 移除 119MB 的 `research/` 参考素材、旧原生截图产物、根目录散落参考图、`build/` 构建暂存。
- 图标资源固定到 `electron/AppIcon.icns`，干净克隆可重新构建；QA 脚本整理命名。

### Bug 巡检修复（2026-12-17 晚）

详见 [docs/BUG-TEST.md](./docs/BUG-TEST.md)。

- 运行时缓存改用相对符号链接（自包含）+ `backend-build-id.txt` 校验；同 tag 重建自动刷新。
- 干净克隆构建自动下载 Electron 运行时；补 seed 清理 trap；build 不再依赖旧 SwiftUI staging。
- 退出时等待后端停止（SIGTERM→4s SIGKILL）；后端意外退出自动同端口重启并向页面提示。
- 菜单补「关闭窗口 ⌘W」，role 标签中文化；Key 文件名透写原子化、log fd 泄漏修复。
- QA 用独立 userData/单实例锁，`launch-qa.sh` 不再全局 kill 正式 app；清除 `ELECTRON_RUN_AS_NODE`。
- Home：流式 delta 绑定发起上下文、加载窗口禁发、timeline 请求序号、发送中跳过 quiet 刷新、通知合并、配图失败复位、弹层打开屏蔽导航快捷键、Modal 焦点陷阱、会话删除/改名/开场白刷新修复。
- 页面：导出流水上限 200→5000；称号计数统一；记忆书/世界书写操作期间禁止切换；委托异议离开后不再拉回主厅。
- 复测：`tsc` 0 错、`pnpm test` 488 条通过；安装版生命周期/Home 竞态/onboarding 回归全过。
- 验收反馈：聊天发送时立即清空输入框（失败恢复原文、流式期间新草稿保留）；修复 Modal 焦点 effect 依赖不稳定 `onClose` 导致世界书编辑每输入一字失焦到弹层大框的问题；`--install` 检测运行中的 app 并改用临时目录替换。
- `--install` 成功后移除 `dist/二周目协会.app` 同名副本，避免 Finder/Spotlight 搜出两个「二周目协会.app」（dist 副本的旧 Electron 图标是 Spotlight 缩略图缓存）；需要分发产物时不带 `--install` 构建。


## v1.0.0 — 2026-11-25

第一个稳定版。单用户、本地优先、移动优先的 AI 会长养成 PWA。

### 核心

- **任务模式**：委托起草 / 接受 / 汇报 / 结算；六维属性、等级、评级、连击、主线里程碑、签到委托。
- **酒馆模式**：独立会话、角色卡、世界书、记忆书、R18 开关；与任务模式数据隔离。
- **引擎账本**：LLM 只负责叙事，结算 / 复核 / 购买 / 赠送走确定性引擎与事务；复核只加不减、不动金币。
- **会长**：官方人格、AI 锻造、Character Card V2/V3 导入导出、翻译、头像与像素小人。
- **内容**：商店、技能树、成就、周常 Boss、每日事件、亲密度与礼物、异议复核。
- **生图**：本地 mflux（Apple Silicon）或 OpenAI 兼容接口；后台串行任务，可取消。
- **PWA**：离线 shell、静态资源缓存、安装；所有数据保存在本地 `data/`。

### 工程

- Next.js 14 + React 18 + TypeScript strict + SQLite（Drizzle + better-sqlite3）。
- 480 个单元 / 集成测试；`tsc`、`vitest`、`next build` 全绿。
- 上传资产自动压缩为 WebP；`pnpm assets:optimize` 可批量瘦身旧图。
- 服务端模块拆分：对话 / 工具 / 世界书 / 首屏数据 / 事务层；SSE 流式 + 增量轮询。
- 打开 `noUnusedLocals` / `noUnusedParameters`，类型检查会拦截死代码。

### 说明

- 非商业许可（PolyForm Noncommercial 1.0.0）。
- 单用户、无鉴权，请勿部署到公网。
- R18 默认关闭，18+。
- 备份：整个 `data/` 目录；当前版本尚未提供内置的全量备份 / 恢复。

更早的版本见 git 历史与 `v0.1.x` 标签。
