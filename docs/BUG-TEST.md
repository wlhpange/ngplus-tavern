# Electron 桌面版 · Bug 巡检记录

日期：2026-12-17 晚 · 分支：`feat/electron-desktop` · 安装版：`/Applications/二周目协会.app`（2.0.0 / 2026121721）

本轮先清理仓库、创建分支并推送 Electron 版，然后做了「只读静态审查 × 3 + 安装版动态回归」的 bug 巡检。以下记录发现、修复与残留项。

## 巡检方法

- **只读静态审查**：3 位独立审查员分别检查 Home/总控/弹层、业务子页面（委托/角色/商店/技能/世界书/记忆/记录/会长/设置）、Electron 壳/构建/安全。只报有明确触发路径的问题，不直接改文件。
- **安装版动态回归**（Playwright `_electron`，1440×900 与 1180×760）：
  - Home：开场白编辑（Esc/保存/恢复）、删消息、新建会话、换开场白、改名、背景上传/清除、删会话、⌘K、字号 reload 持久化。
  - 会话/发送竞态：流式中切会话；人为延迟历史接口 350/1300/1500ms 后立刻发送。
  - 设置：真实 bridge 保存/清除内置 Key（同端口热重启）、测试连接打到本地 mock、R18 开关→主厅/会长卡联动、字号 100–140%。
  - 会长肖像工作室：`?portrait=master_galo` 直达、从数据目录选图（真实 IPC）、常服/暗面上传 + 移除。
  - 生命周期：SIGKILL 后端→自动恢复；关闭窗口→后端退出；第二实例只聚焦；全新档 onboarding choose/skip。
  - 其它：1180×760 全路由元素越界扫描、140% 字号、系统级窗口截图（红绿灯与品牌不重叠）。
- **本地 mock LLM**（`scripts/mock-openai-server.mjs`）：流式 SSE、消息落库、settings「测试连接」；不消耗真实 Key。
- 静态：`pnpm exec tsc --noEmit`（0 错）、`pnpm test`（48 文件 / 488 条）。

## 本轮修复

### Electron / 构建 / 生命周期

- **运行时缓存不再是自包含的**：`fs.cpSync` 默认把 pnpm 相对符号链接改写为指向 `.app` 的绝对路径；移动/删除首次启动的 `.app` 后二次启动会起不来。改为保留相对链接（`verbatimSymlinks`，失败回退 dereference），缓存 marker 加入 `v2|tag|build-id`。
- **同 tag 重建会复用旧后端**：新增每 build 唯一的 `Backend/backend-build-id.txt`，`ensureRuntime()` 对比 marker 自动重拷，旧运行时缓存也自动刷新。
- **干净克隆首次构建必失败**：electron 包无 postinstall，Electron 二进制按需下载。构建脚本检测到缺失时自动执行 `node node_modules/electron/install.js`。
- **退出不等待后端**：`before-quit` 改为 `preventDefault` → await `stopBackend()`（SIGTERM，4s 后 SIGKILL）→ 再 `app.quit()`，与文档一致。
- **后端意外退出无感知**：子进程 exit 后自动用同一端口重启（最多 3 次），恢复后发 `backend-restarted`，主厅 Toast「本地服务已自动重新连上」。
- **log fd 泄漏**：每次 Key 重启父进程未关闭 logFd；现在 spawn 后/失败时立即关闭。
- **env.local 非原子重写**：改为同目录临时文件（0600）+ rename，崩溃不截断其它 Key。
- **seed 构建失败遗留 server**：补 `trap cleanup_seed EXIT`。
- **开发预览保存 Key 假成功**：`NGPLUS_DEV_URL` 模式不再写 env 并假装重启成功，直接返回「请重启 dev server 或使用安装版」。
- **QA 与正式 app 单实例互抢**：`NGPLUS_APP_SUPPORT` 存在时把 Electron `userData` 也指向它，QA 可用独立单实例锁；`launch-qa.sh` 不再全局 pkill，只清理自己的旧 pid 与 QA support 下的 server。
- **菜单可用性**：补「关闭窗口 ⌘W」；About/Hide/Quit/Undo/Copy/Paste/Select All 等 role 标签中文化，快捷键保持。
- **直接启动测试环境坑**：Electron-based 终端会继承 `ELECTRON_RUN_AS_NODE=1` 导致二进制以 Node 运行并静默退出；`launch-qa.sh` 与 `desktop:dev` 已清除该变量（用户从 Finder 打开不受影响）。

### Home / 对话 / 总控

- **流式回复泄漏到别的会话/模式**：delta/reset 绑定发送时的 `(mode, sessionId)`；渲染只在 `sendingHere` 时展示流式气泡与「正在回复」；切换后旧流不再出现在新视图。发送结束切回原会话可读到完整问答。
- **加载窗口期还能发送**：选择会话立即同步 `sessionId`，`items === null` 期间 Composer 禁用、`send()` 也直接拒绝——不会把消息发到旧会话，也不会被加载响应覆盖乐观气泡。
- **timeline 请求无序号**：`loadTimeline` 加 generation，旧请求/旧模式/旧会话的乱序响应被丢弃；卸载时使 generation 失效。
- **发送中 quiet 刷新把 pending 置 true**：发送期间跳过 quiet 刷新（包括可见性刷新），避免「回复已落地还显示正在回复 / 用户消息重复」。
- **`settlementNotices` 被 `??` 吞掉**：改为与 `reminderNotices` 合并去重。
- **配图失败后 generating 卡死**：error/idle 时把对应消息的 `generating` 置 false，可重试。
- **在途乐观消息可被删**：发送期间点删除改为提示「等它落地后再删」，不再出现回复无提问/刷新又回来。
- **弹层打开仍响应 ⌘1…9 / ⌘, / ⌘K / 字号**：有 modal/lightbox 时屏蔽；命令面板打开时也屏蔽页面切换；Escape 仍关闭。
- **弹层焦点**：Modal 初始聚焦、Tab 焦点陷阱、关闭后焦点恢复（确认框不再让 Enter 反复触发底层删除按钮）。
- **删非当前会话会把视图带走**：仅删当前会话时切换；删别的只更新列表。
- **开场白保存后当前聊天刷新拿不到新 greeting**：改为非增量刷新；新增备选立即可用。
- **重命名上限 60 vs 服务端 40**：统一为 40。

### 页面

- **冒险者档案导出被截断在 200 条**：`queryRecords` 的 `MAX_LIMIT` 200 → 5000，导出接口的 `EXPORT_LIMIT=5000` 终于生效。
- **称号计数口径不一**：头部「已获 X 枚称号」排除 `ach_*` 成就项，与称号卡一致。
- **记忆书**：写入/重载在途时禁止切会长或范围（旧响应会覆盖新选择）。
- **世界书**：任意写操作在途时禁用书架切书册（旧详情刷新可能把新书册卡在加载态）。
- **委托异议**：离开页面后 SSE 完成不再强行 `goHome()`；卸载后也不弹错误 toast。

## 复测结果（bugfix 安装版）

- `pnpm exec tsc --noEmit` → 0；`pnpm test` → 48 文件 / 488 条通过（含记录查询上限修改）。
- 生命周期：`node_modules/next → .pnpm/...` 相对链接、marker `v2|2026121721|…`；Key 保存/清除 `hasKey true→false`；SIGKILL 后端后自动恢复并出现 toast；「关闭窗口」菜单使 app close=true、端口 listener 0。
- Home：流式中切到另一会话 → 新视图无旧流文字/streamrow；旧发送完成后仍无泄漏；切回原会话 user+reply 均存在。延迟历史 1.3s 时立刻发送 → 后端计数 9→9（未发出）、输入保留。弹层打开 ⌘2 不导航、焦点在 modal 内、Esc 关闭。
- 全新档 onboarding（choose / skip）仍无错误；onboarding、设置 Key UI、R18、肖像 bridge/最小窗口等此前回归仍通过。
- 安装版无长时间运行内存/CPU 回归；生产包帧间隔数据见 DESKTOP-APP.md。

## 验收反馈修复（2026-12-17 深夜）

用户验收时发现两个问题，已复现并修复：

1. **聊天发送后输入框残留文字**
   - 根因：`Composer.submit()` 在 `await onSend(value)` 之后才 `setText("")`，而 `send()` 要等整段流式回复完成才 resolve，所以发送后文字一直留在框里，回复结束才清。
   - 修复：调用 `onSend` 前立刻清空；发送失败且用户还没写新草稿时恢复原文；流式期间写下的新草稿不会被回复完成事件清掉。
   - 验证：点击发送 60ms 后输入框为空且 `streamrow=1`（确实已在流式），240ms 仍为空；流式期间输入新草稿，回复完成后草稿保留；人为 abort POST 后原文恢复。
2. **世界书编辑弹层打一个字就失焦到弹层大框**
   - 根因：上一轮加的 Modal focus effect 依赖 `onClose`；EntryEditor 每次输入都重渲染并传入新 `onClose`，effect cleanup 把焦点还回旧按钮再重新 `dialog.focus()`，焦点落到 `.ngd-modal`。
   - 修复：`onClose` 改走 ref，焦点/焦点陷阱 effect 依赖改为 `[]` 只在挂载时执行；Esc 仍用最新 onClose。
   - 验证：在编辑条目 textarea 输入 `a` 后 activeElement 仍为 `TEXTAREA.ngd-textarea`，继续输入 `bc` 成功（52→55 字，`endsWith("abc")`）；关键词 input 也正常；Esc 关闭；编辑→保存→reload→再打开值完全一致。
3. **安装时若应用正在运行会被直接替换/关闭（本轮发现）**
   - `--install` 原先会 `rm -rf /Applications/二周目协会.app`；重建修复版时可能关掉了正在验收的窗口。
   - 已改为：检测到安装版正在运行就中止并提示先 ⌘Q；用 `/Applications/.二周目协会.app.new.<pid>` ditto 后替换。以后不会强杀正在使用的窗口。
   - 端到端验证：运行中 QA 窗口存在时执行 `--install` 返回 1，输出「检测到 … 正在运行（PID: …）」提示，没有「已安装」、app 目录 inode 未变；修复了 macOS bash 3.2 把 `$RUNNING）` 全角括号算进变量名导致报错无提示的问题（改用 `${RUNNING}`）。
4. **Finder/Spotlight 搜到两个同名「二周目协会.app」且图标不同**
   - 两份分别是 `/Applications/二周目协会.app`（正式安装版）与 `dist/二周目协会.app`（项目构建副本）。两份 `AppIcon.icns` 的 SHA-256 相同；`dist` 那份显示白色原子图标是 Spotlight 的旧缩略图缓存，并非缺图标。
   - `.metadata_never_index` 对本机旧索引无效（把 dist 挪走再挪回，仍会被重新索引）；处理为 `--install` 成功后删除 `dist/二周目协会.app` 同名副本。需要分发产物时，不带 `--install` 构建。
   - 验证：删除 `dist` 副本后 `mdfind -name 二周目协会.app` 仅返回 `/Applications/二周目协会.app`。
   - 复验：运行 `--install` 成功后日志输出「已移除同名构建副本：…/dist/二周目协会.app」；dist 仅剩 `.metadata_never_index`，`mdfind -name 二周目协会.app` 只列 `/Applications/二周目协会.app`，AppIcon.icns 哈希为 `d8ca0124…`。

## 已知残留（不阻塞本轮验收）

以下来自静态审查，触发窗口较窄/改动面较大，本轮未动，留待后续：

1. 设置页「保存并应用」在途时仍可继续输入，响应会用旧快照回填刚输入内容（Model/Image/Persona）。
2. 商店/技能：手动刷新与购买/点亮并发时，旧 GET 可能回写旧金币/持有数（缺请求序号）。
3. 条目编辑器/新建会长/开场白/记忆编辑等：Escape/点遮罩/取消无 dirty 二次确认；设置切页签丢未保存内容。
4. 开场白备选超过 8 条（导入卡）：打开再保存会被服务端上限 8 截断。
5. 分页游标为严格 `<` 时间戳；极少数同毫秒记录在分页边界可能漏。
6. 多层弹层同时按 Esc 会一起关闭；`loadEarlierChat` 未接入 generation 序号（快速切换时仍可能与主加载竞争）。
7. 外部模型路径（AI 补全/翻译导入/生图/真实 LLM）未用真实 Key 打远端；本轮对话/测试连接用本地 mock 验证。
8. 自动化无法通过 Playwright 合成键验证 macOS 原生菜单 ⌘W 加速键（合成键不经过原生菜单）；已通过菜单点击（`mainWindow.close()`）与 Menu 的 accelerator 字段验证。

## 复现脚本

- `scripts/qa-bugfix-lifecycle.mjs`：运行时链接/marker、Key 重启、后端自动恢复、关闭窗口。
- `scripts/qa-bugfix-home.mjs`：流式切会话隔离、加载中发送拦截、弹层快捷键/焦点/Esc。
- `scripts/qa-bugfix-input-modal.mjs`：输入框发送即清空、流式草稿保留、失败恢复；世界书编辑弹层逐字输入焦点。
- `scripts/qa-bugfix-worldbook-save.mjs`：世界书条目编辑→保存→reload→重开校验。
- 既有：`qa-final-*.mjs`、`qa-packaged-onboarding.mjs` 等；本轮一次性的 `qa-buground-*` 调试脚本已在提交前清理。
