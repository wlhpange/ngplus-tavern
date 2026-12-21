# 更新日志

## 回复选项空响应修复：reasoning 输出额度 2500 → 8000 — 2026-12-21

- **问题 / 根因**：点「生成回复选项」显示「回复选项是空的。」；后端日志显示首次自动重试一次、两次尝试模型均返回空正文。复现确认 OpenCode Go 的 deepseek-v4.1-flash 是 reasoning 模型：`maxOutputTokens: 2500` 会被思考吃光（实测 reasoningTokens 2073–4015、正文仅 216–225 tokens），思考稍长正文就是空串。不是内容过滤，也不是手动按钮/缓存问题。
- **修复**：`REPLY_OPTIONS_MAX_OUTPUT_TOKENS = 8000`、`REPLY_OPTIONS_TIMEOUT_MS = 120_000`；空正文记录 `finishReason` / `usage`；`finishReason=length` 时带原因重试并在重试提示追加「直接给出最终 JSON，不要写分析或草稿」；两次都失败给「模型这次没写出回复选项（思考用掉了输出额度），已自动重试仍未成功。请点「重试」再试一次。」；其它校验失败加「回复选项生成失败：…请点「重试」再试一次。」前缀；模型调用异常/超时也转友好提示。成功缓存、手动生成、换一批等逻辑不变。
- **验证 / 构建**：新增 4 条单测（8000 额度与温度记录、length 空正文重试、连续两次 length 空→友好错误且不写缓存、stop 空正文重试）→ **55 文件 / 603 条**全过、tsc 0 错；真实模型复测 Kiera 开场白 R18 开一次成功（34.5s，5 条，含合法 R18）；E2E **107/107 PASS，console errors 0**；构建标签 **2026122101**，安装版 **2.0.0 (2026122101)**。`docs/REPLY-OPTIONS-PROMPT.md` §6 与 `docs/DESKTOP-APP.md` 已同步。

## 回复选项提示词 v4：5 条 + R18 开关 + 神人/幽默/反驳 + 去鱼八股 — 2026-12-21

- **旧问题 → v4 契约**：旧 6–8 条 / A–H / 正常·搞怪·幽默·神人·调情·流氓 + 可追加 主动 / 温柔已全部取代。v4 改为：**R18 开启恰好 5 条**，style 固定顺序 **正常 → 幽默 → 反驳/嘲讽/训斥 → 神人 → R18**；**R18 关闭恰好 4 条**（前 4 种，绝无 R18 / 色情 / 性俚语）；不追加第 6 条，前端 A–E 字母按数组顺序、5 条时 R18 跨两列、4 条双列。手动生成、字数档位、收起 / 展开 / 换一批 / 展开完整显示不变。
- **五种风格写法**：正常 = 中式口语、像微信回熟人；幽默 = 接具体点 → 一本正经换算具体小账 / 小麻烦 → 包袱压最后 4–12 字 → 说完就收；反驳/嘲讽/训斥 = 贴吧味在句法不在词库、抓原话 / 漏洞、3 句内短句连击、语气助词少；神人 = 弱智吧式自洽荒诞 / 超级迷惑行为（字面较真 / 离谱因果 / 突然迷惑行为 / 神转折 / 错位场景 / 正经流程错位，须能用一句话复述荒诞逻辑，非烂梗 / 发癫）；R18 = 成人露骨口语 + 俚语词库，按玩家性别选中性或对应词。每条 8–110 字且至少 2 条 ≤35 字。
- **R18 必含 + 内容校验 / 重试 / 防泄漏**：R18 开启时第 5 条必须显式标 R18、足够露骨，同时命中露骨性行为动词 + 直白身体词 / 性俚语；解析器禁止 R18 位置补位；内容校验不合格自动带原因重试一次（关闭态含性俚语同样判不合格重试），再失败抛错且不写缓存；默认解析按 R18 关闭安全口径（4 条）；R18 关闭时 prompt 不带开启专属词库 / 示例，并明确禁绝色情 / 性暗示 / 性俚语。
- **去鱼八股 / 去 AI 腔**：六类鱼八股（单字硬切 / 认错官腔 / 议论总结癖 / 穿帮自述 / 复读固定短语 / 固定句式）+ 万能接话与统一开头禁用 + 批内差异配额（反问 ≤2、问号收尾 ≤2、括号动作 ≤2 只给神人 / 正常、同梗 ≤2、破折号 ≤1）+ 言情 AI 腔 / 日式轻小说腔禁词 + 元话语收窄；去鱼八股 ≠ 硬加语气词。调研来源与完整提示词见 [docs/REPLY-OPTIONS-PROMPT.md](./docs/REPLY-OPTIONS-PROMPT.md)。
- **上下文 / 缓存 / 换一批**：以最近对话为最高权重，世界书高权重（3000 tokens、最近 10 条 + 卡 + 会长名、递归激活、宏展开；冲突以上文为准）；新增角色卡性格 / 说话方式摘要（≤1600）、冒险者设定（玩家本人）、当前关系阶段；缓存指纹含提示词版本、`r18Enabled`、卡、世界书、玩家设定、关系阶段；换一批带上一批避免重复；API 合约不变。
- **验证 / 构建 / 截图**：真实模型抽检（OpenCode Go deepseek-v4.1-flash，DB 副本）：v4 R18 开一次通过 5 条；R18 关首次空响应被自动重试接住、第二次 4 条无色情。`scripts/qa-reply-length-options.mjs` 扩至 **107/107 PASS，console errors 0**；单元测试 **55 文件 / 599 条**全过，tsc 0 错。截图 20–25（20–24 覆盖、25 新增）：`20-reply-controls.jpg` 为 5 条 A–E（R18 跨两列）、`25-reply-options-r18-off.jpg` 为 R18 关闭 4 条 A–D；截图总数 26 → **27**。构建标签 **2026122006**，安装版 **2.0.0 (2026122006)**。

## 回复选项展开态完整显示（修复 G/H 被裁切） — 2026-12-20

> 本条及更早回复选项条目中的 8 条 / A–H / 旧风格已被上条「回复选项提示词 v4」取代（手动生成、世界书加权、展开完整显示保留）。

- **问题 / 原因**：截图与实测发现，8 个选项每条约 2–3 行时，选项滚动区原 `max-height: 26vh` 只够约 3 行，G/H 被半截裁切。
- **修复**：`src/app/desktop/HomePage.css` 的 `.ngd-replyopts-grid` 的 `max-height` 从 `26vh` 改为 `min(48vh, 440px)`；`overflow-y: auto` 与 `overscroll-behavior: contain` 保留作为极长文案 / 矮窗口兜底；收起 / 展开与手动生成行为不变。
- **验证 / 构建 / 截图**：`scripts/mock-openai-server.mjs` 的 8 条选项文案加长到约 50 字/条（2 行卡，贴近截图场景）；`scripts/qa-reply-length-options.mjs` 新增 2 条几何断言——展开态 8 条全部在滚动区内完整显示（`scrollHeight <= clientHeight + 1` 且最后一张 bottom <= 网格 bottom；实测 scrollH=306 / clientH=306 / lastH=72），输入框仍在窗口内（composerBottom=835 < innerH=900）→ E2E **62/62 PASS，console errors 0**；单元测试未变 **55 文件 / 558 条**，tsc 0 错。截图 20–24 全部刷新：`20-reply-controls.jpg` 为 8 条长选项展开完整可见 + 字数小胶囊。构建标签 **2026122005**，安装版 **2.0.0 (2026122005)**。

## 回复选项全手动 + 世界书加权 — 2026-12-20

- **全部改为手动生成**：HomePage 删除自动请求与 `hasUserMessage` 判断；effect 只在换消息 / 切会话 / 切模式 / 刷新时清掉旧批次。只要最后一条是会长回复（开场白或每轮真实回复；有历史 / 新会话 / 刷新 / 切会话后都一样）且当前无选项，就显示「生成回复选项」小按钮 + 提示「不自动生成 · 点一下按上文 + 世界书来写」；只有点击才 `POST /api/chat/reply-options`，返回后显示 6–8 条选项，可收起 / 展开。点选项或手打发出后，下一轮会长回复落地时旧选项清除、按钮再次出现——**绝不自动请求**。
- **世界书扫描加权**：`src/server/llm/replyOptions.ts` 取当前会长挂载的世界书 `listWorldBookEntries(db, userId, session.masterId)`；扫描上下文 = 会长名 + 角色卡摘要 + 最近 10 条完整消息（比聊天默认 `scanDepth=2` 更宽）；`activateWorldBook` 预算 3000 tokens（聊天默认 1500 的两倍），激活结果展开宏后注入生成 prompt。
- **权重规则与段落顺序**：系统 prompt 新增「【内容权重 · 必须遵守】」——以上文对话（尤其最新一条会长发言）为最主要依据；本轮特意提高世界书设定的参与比例，明显更多运用【世界书设定】里的身份 / 关系 / 规矩 / 地点 / 信物 / 往事 / 语言习惯，约三分之一信息密度来自世界书但不得压过当前对话；世界书与当前对话冲突以上文为准，不强行编造 / 不整段照抄。用户 prompt 顺序：「【最高权重 · 最近对话（以上文为主）】」→「【高权重 · 世界书设定（本轮提高参与比例，请自然融入每条回复选项）】」→「【角色卡摘要（补充）】」。
- **缓存指纹**：缓存键加入角色卡 / 世界书 SHA1 指纹（`userId:sessionId:最新会长消息 id:指纹`）；改了世界书或会长卡后，同一最新消息也会重新生成（不再返回旧缓存）；「换一批」照旧 `force=true` 跳过缓存；API 合约不变。
- **验证 / 构建 / 截图**：单元测试新增 2 条（世界书常驻 + 关键词注入 / 未命中不注入 / 权重声明与顺序；世界书修改后缓存指纹失效、重新生成）→ 全量 **55 文件 / 558 条**全过，tsc 0 错；`scripts/qa-reply-length-options.mjs` 扩至 **60/60 PASS，console errors 0**（mock 日志新增 `worldHit` / `worldRule` / `contextFirst`，E2E 断言 demo 世界书注入成功）：初始不自动请求 + 显示按钮、点按钮出 8 条、三档 / 一档 / 手动 / 刷新 / 切会话 / 新会话开场白与开场白首轮回复后都不自动且按钮再次出现，收起展开 / 换一批 / 字数档位 / 任务模式等原检查保留。截图 20–24（20–23 覆盖、24 新增）：`20-reply-controls.jpg` / `21-reply-length-popover.jpg` / `22-reply-options-collapsed.jpg` / `23-reply-greeting-button.jpg` / `24-reply-manual-button.jpg`；构建标签 **2026122004**，安装版 **2.0.0 (2026122004)**。

## 酒馆 UI 收紧：字数胶囊 / 可收起选项 / 开场白手动生成 — 2026-12-20

> 本条为 2026122003 历史记录；其中“开场白之外自动生成回复选项”的行为已被上条「回复选项全手动 + 世界书加权」取代。

- **字数档位收成 24px 小胶囊 + 上浮浮层**（自动生成行为已被上条取代）：删除输入框下方三行整块卡片（标题 / 滑块 / 三格）。hint 行右侧只留 24px 高小胶囊「字数 二档 · 1000–2000 字」+ 下拉箭头（左侧 hint 改为「Enter 发送 · Shift+Enter 换行 · 点回复选项直接发送」）。点胶囊在输入框上方弹出 360px 宽紧凑浮层：本轮回复字数标题、滑块（min 1 / max 3）、三档刻度（一档 100–1000 / 二档 1000–2000 / 三档 2000–5000）、说明；点档位或 Esc / 点外面关闭，拖滑条或点刻度立即保存会话档位。组件改为 `ReplyLengthControl`（`ReplyControls.tsx`），旧 `.ngd-lengthctl` 样式移除。
- **开场白不自动生成回复选项**：HomePage 用当前消息中是否已有 user 消息（`hasUserMessage`）判断。新会话 / 刚进酒馆只有开场白时**不自动请求**，只在选项原位置显示小按钮「生成回复选项」+ 提示「开场白不自动生成 · 点一下为它写几条回复」；点击后才 `POST /api/chat/reply-options`，返回 8 条可选。此后（有用户消息的会话、以及从选项 / 文字发出第一轮后会长回复）仍自动生成下一轮选项；刷新后只有开场白仍回到按钮态（服务端有 30 分钟缓存，点按钮很快）。
- **回复选项可收起 / 展开**：展开时标题右侧（「换一批」旁）有「收起 ⌃」；收起后整个面板变一条约 30px 高窄条「✦ 回复选项 8 条备选 · 已收起 … 展开 ⌄」，再点整条即展开。收起状态保留在当前会话；切会话 / 切模式恢复展开；加载 / 失败时收起条显示「正在生成… / 生成失败」。
- **其余能力保持**：三档按会话独立持久化、硬规则 prompt + 超限重写 + 句末收束、6–8 条 A–H 风格、行级 rowid 修复、`getChatMasterId` 修复等均不变。
- **验证 / 构建 / 截图**：单元测试未增减 → **55 文件 / 556 条**全过，tsc 0 错；`scripts/qa-reply-length-options.mjs` 重写扩展至 **50/50 PASS，console errors 0**（demo 数据 + mock）：胶囊高度 ≤28px、默认不展开浮层、点开 / 滑块值 / Esc 关闭、收起后高度缩小并只留窄条、展开恢复 8 条、开场白新会话 1.3s 内不自动请求并显示生成按钮、点按钮才出 8 条、开场白选项收起 / 展开、点开场白选项发送（tier=2）后会长回复自动出新选项，原有三档字数与请求体校验、刷新 / 切会话档位、任务模式隐藏均仍在。截图 20–23（20 覆盖）：`20-reply-controls.jpg` / `21-reply-length-popover.jpg` / `22-reply-options-collapsed.jpg` / `23-reply-greeting-button.jpg`；构建标签 **2026122003**，安装版 **2.0.0 (2026122003)**。

## 回复字数三档 + AI 风月式回复选项 — 2026-12-20

- **酒馆回复字数三档滑动条**（UI 形态后继见上条）：酒馆输入框下方新增「本轮回复字数」滑动条 + 三档刻度——一档 100–1000 字（轻聊）、二档 1000–2000 字（标准，默认）、三档 2000–5000 字（长篇）；只显示在酒馆模式，任务模式隐藏。档位**按每段会话独立保存**（`chat_sessions.reply_length_tier`，默认 2，刷新 / 重启仍在）：滑到某档立即串行合并保存（`POST /api/chat/sessions {action:"setLengthTier", sessionId, replyLengthTier}`，并统一使用 `getChatMasterId` 支持独立聊天会长），每次发送（手动输入或点回复选项）都在 `/api/chat` body 带 `replyLengthTier`，未带则用会话保存值并同步存库。
- **「严格」执行字数档位**：新增前后端共享模块 `src/lib/chatReplyLength.ts`（三档范围、去空白后的字符数含标点、规则与超长句末截断 `clampReplyToMax`）；`chatTurn.ts` 在 system prompt 最末尾追加【本轮回复字数 · 最高优先级】硬规则，开启档位时 `buildR18PostRules` 去掉旧的 "2,000 to 5,000" 建议，并按档设 `maxOutputTokens`（2048 / 4096 / 8000）。回复先展开卡宏再计字数，超出档位区间**自动重写一次**（流式先发 reset 清空草稿再重试，重试提示带上次实际字数）；重试后若仍超出上限则按完整句末确定性收束到上限内（不无限重试）。不传 `replyLengthTier` 的旧调用保持原行为。
- **AI 风月式「回复选项」**：每轮会长回复后按当前场景自动生成 6–8 条玩家回复选项（A–H）：前 6 条风格与顺序固定为 正常 / 搞怪 / 幽默 / 神人 / 调情 / 流氓，可再加 1–2 条（如 主动 / 温柔 / 直球 / 抽象 / 阴阳怪气 / 病娇）；每条 15–120 字、玩家第一人称、可直接发送、不替会长演反应。服务端 `src/server/llm/replyOptions.ts` 取本会话最近 10 条 user/master（最新会长消息放宽到 4200 字，前几条 700 / 350 截断）+ 会长角色卡 scenario/description 摘要，普通 `generateText` + JSON 文本解析（不用 `generateObject`，兼容 OpenAI 兼容渠道；允许 json 代码围栏 / 前后说明，清洗 `A.` / `A：` 前缀、去重，少于 4 条报错）；30 分钟内存缓存（`userId:sessionId:最新会长消息 id`），`force=true` 为「换一批」。
- **回复选项 API 与界面**：新增 `POST /api/chat/reply-options {sessionId, force?}` → `{ok, forMessageId, options:[{style,text}]}`；最新一条不是会长回复时 400 中文错误（如「等会长回复这一轮后，再看看新的回复选项。」）。HomePage 在最后一条为会长回复时自动拉取（加载态 / 错误 + 重试），两列卡片显示字母、风格彩色标签与正文；点任意一条直接走普通 `/api/chat` 发送并沿用当前字数档位，右上「换一批」；发送中 / 最后一条是用户 / 切到任务模式时隐藏并中止旧请求；换会话自动按新会话档位与最新会长消息刷新，兼容宽屏。
- **同毫秒排序修复**：user + master 两条消息常常同一毫秒，原先按 `createdAt` + 随机 UUID 取「最新」会随机把 user 当最新，导致刚回复完选项接口报「等会长回复这一轮后」。`loadHistory`、`extractChatMemories`、`replyOptions`、`darkScenes`、`records` 取消息及开场白查找统一加 SQLite `rowid` 次序 tie-break（`desc(createdAt), desc(rowid)` 等），保证同毫秒 user→master 顺序，并补同刻单测。
- **验证 / 构建 / 截图**：新增 `tests/server/chatReplyLength.test.ts`（14 条）、`tests/server/replyOptions.test.ts`（8 条），含三档边界 / 解析 / 字数统计 / 超长句末收束、R18 旧句覆盖、会话持久化、超短自动重试与流式 reset、不传档位旧行为、JSON 解析与风格补全、缓存 / force / 最新非会长拒绝、同毫秒 `loadHistory` 顺序；全量 **55 个测试文件 / 556 条**全过，tsc 0 错。新增 `scripts/qa-reply-length-options.mjs`（Playwright Electron + `mock-openai-server.mjs` 扩展：选项返回 8 条 JSON、按档回复 550 / 1500 / 3500 字并分块流式），demo 数据副本 E2E **33/33 PASS，console errors 0**：默认二档、8 条 A–H 风格正确、换一批 force、三档 3500 字 / 一档 550 字 / 二档手动 1500 字且 body.replyLengthTier 正确、按会话独立档位切换（切到「雨夜的茶会」显示自己的二档并自动出 8 条选项，切回仍是一档）、改一档刷新后仍为一档、任务模式隐藏、消息数 7→13。新截图 `docs/screenshots/desktop/20-reply-controls.jpg`；构建安装 `/Applications/二周目协会.app` **2.0.0 (2026122002)**。

## 暗面图库管理 + 移除消息级配图 — 2026-12-20

- **移除酒馆/任务消息泡下的「为这一幕配图」**：删掉 MessageRow 的按钮、消息图显示、「正在作画」以及 HomePage 的 sceneBusy/scenePreparing/generateScene 轮询与 scene 请求分支；请求预览弹层现在只服务暗面「生成当前暗面场景」。旧 11 张消息配图（`data/scenes/`）与 chat_log 记录保留不删，只是不再显示；`/api/chat/image` 旧路由保留兼容、前台不再调用。设置里「开启情景配图」开关及测试生图对 `image.enabled` 的依赖移除；设置栏「情景配图」→「配图与暗面」，文案改为暗面专属。
- **暗面时刻按会长归档，不跟对话绑定**：图库列表/删除只按 userId+masterId；删除会话/消息不删暗面图（新增单测）；sessionId/sourceMessageId 仅保留为生成上下文审计。归档会长不可再生成（prepareDarkSceneSource 拒绝 archivedAt；runDarkSceneWork 生成前后双重校验，防止在途任务塞孤儿图）。
- **暗面图库单删 / 多选删 / 全选**：`DarkSceneGallery` 每张 checkbox、工具栏「全选 / 取消全选」「已选 N 张」「删除选中 (N)」、大图页「删除这张」；删除前确认、成功后更新右栏张数与空态，失败内嵌报错。新增 `DELETE /api/chat/dark-scenes {masterId, ids}` 与 helper `deleteDarkSceneImages` / `deleteAllDarkSceneImagesForMaster`（删 master_dark_images 行 + data/dark-scenes 文件；按 user+master 过滤）。
- **删会长卡时询问暗面图**：点删除先实时读该会长暗面数量；有图时弹三选一 Modal——取消 / 仅删会长，保留暗面图 / 删除会长并删 N 张暗面图（含说明与数量）。新增 `/api/masters/delete {masterId, deleteDarkImages}`；`archiveMaster(..., now, opts)` 第 5 参并返回 `{darkImagesDeleted, darkImagesKept}`。保留仅保留本机记录/文件（暂无归档会长查看入口）；并删永久删记录+文件。
- **测试**：新增 `tests/server/darkSceneDeletion.test.ts`（6 条）→ 全量 **53 文件 / 534 条**全过，tsc 0 错。`scripts/qa-dark-gallery-delete.mjs` 用真实数据副本（20+2 张暗面 + 给 048 造 2 张）→ **36/36 PASS，console 0 error**：20→19→17→0、全选/取消全选、刷新持久化；删卡取消/保留（144 仍 2 张）/并删（048 0 张）；旧 scenes 11 未动。
- 构建安装 **2.0.0 (2026122001)**；文档同步 README / IMAGE-MODULE / DESKTOP-APP（顶部 2026-12-20 增补覆盖旧消息级配图描述）。


## 修复 — 2026-12-19 · Finder 启动时 Venice 请求未走系统代理

- **现象**：点确认后一直显示「连接 Venice 失败：fetch failed。请检查网络 / 代理后重试。」
- **根因**：从 Finder 启动的 Electron 不继承终端的 `http_proxy/https_proxy/NODE_USE_ENV_PROXY`，而我此前用 Playwright 从终端启动 QA，恰好继承了这些变量所以能通。实测本机直连 `api.venice.ai` 8 秒超时；走系统代理 `127.0.0.1:7897` 1.1 秒 200。`scutil --proxy` 显示 macOS 系统 HTTP/HTTPS/SOCKS 代理均开，但 Node `fetch` 不会自动用它。
- **修复**：新增 `electron/proxy.cjs`（解析 `scutil --proxy`，支持 `NGPLUS_PROXY` 覆盖与 `off` 直连）；`main.cjs` 的 `startBackend()` 注入 `NODE_USE_ENV_PROXY=1`、`HTTP(S)_PROXY`、`NO_PROXY=localhost,127.0.0.1,::1`，并在 backend.log 记 `outbound proxy: system 127.0.0.1:7897`。`scripts/build-electron.sh` 补复制 `electron/proxy.cjs`（原先漏打导致 dist 启动异常）。
- **诊断**：`venice.ts` fetch 异常现在带底层 cause code（如 `UND_ERR_CONNECT_TIMEOUT`）并写 backend.log；错误提示给出系统代理 / `NGPLUS_PROXY` 指引。`.env.example` 增加 `NGPLUS_PROXY` 注释。
- **测试**：新增 `tests/server/proxy.test.ts`（6 条：scutil 解析 / 优先级 / off / 无代理），新增 Venice fetch-cause 诊断用例 → 全量 **52 文件 / 528 条**全过，tsc 0 错。
- **验证**：模拟 Finder（启动 dist 时删除所有 proxy env）→ backend.log `outbound proxy: system 127.0.0.1:7897` → 暗面预览 → 默认 Qwen Edit 确认 → **8 秒出图成功**，API `images:1 / job:done`，console 0 error。
- 重新构建安装 `/Applications/二周目协会.app`：**2.0.0 (2026121902)**。
- 另发现约 67 个历史孤儿 `next-server`（12/16–17 旧 QA，共约 467MB，父进程 1），不属本次功能、未清理。

## 配图模块增补 — 2026-12-19 · Venice 云端 API + 可编辑请求预览

### Venice 云端 R18 API（第三种生图后端）

- 新增 **Venice API** 后端与设置：API Key（密码框、存本机 DB）、默认模型（WAI 二次元 / Lustify v8 写实 / Qwen Image 3 高画质）、后端选项；环境变量 VENICE_API_KEY / VENICE_IMAGE_MODEL。
- 新模型（2026-12-19 实测）：wai-Illustrious 二次元 $0.01、lustify-v8 写实 $0.01、qwen-image-3 高画质 $0.04（中英文、无水印）、qwen-edit-uncensored 参考图锁脸 $0.04；文生图 6–9 秒、参考编辑 8 秒。Flux 3.1 实测 422 拒绝显式 R18，未列入。
- **src/server/image/venice.ts**：/image/generate（safe_mode / format:webp / 可选 negative_prompt）与 /image/edit（base64 参考图、aspect_ratio、output_format:webp）；401/402/422/429/503 中文错误映射、429/500/503 重试一次、180s 超时；宽高按模型 divisor 对齐。
- R18 默认 safe_mode:false；R18 关闭时强制 safe_mode:true；API key 不进 Git、不写日志、不在请求 JSON 里。

### API 模式：可编辑请求预览 → 再次确认才发送

- **当前后端为 API（Venice 或自定义 API）时**，消息「为这一幕配图」与暗面「生成当前暗面场景」第一次点击只打开 **可编辑请求框**（现在还没发送，不扣费）：
  - 可改模型、英文 Prompt、宽/高或 aspect_ratio、negative_prompt、safe_mode；显示明面肖像参考缩略图、依据模型显示参考图会否发送；可展开「将发送的 API JSON（不含 Key）」。实时字符计数与上限校验。
  - 底部：取消 / **改用本地生成**（用编辑后的 prompt 走 mflux，不扣费）/ **确认发送 · 生成 / 参考图编辑**（显示 ≈$0.01–0.04）。只有确认才真正调用 API。
  - 暗面默认 **qwen-edit-uncensored** 以明面肖像锁脸；下拉切 WAI/Lustify/Qwen Image 3 自动改为文生图（不发送参考图，不再锁脸）。消息情景图默认 WAI。
- **英文提炼**：Venice 的 WAI/Lustify 中文 prompt 会跑偏；API 预览草稿的 scene 提炼增加英文模式（默认中文不变，MAX_SCENE_CHARS_EN=420 / MAX_DARK_SCENE_CHARS_EN=420）；原文本地 mflux 路径不变。
- 后端：/api/chat/image 与 /api/chat/dark-scenes 新增 action: preview | confirm；新增 src/server/image/request.ts（buildSceneRequestDraft / buildDarkRequestDraft / parseImageRequestEdits）与 src/app/desktop/ImageRequestModal.tsx。
- startSceneJob / startDarkSceneJob 新增 options（finalPrompt/backend/model/width/height/aspectRatio/negativePrompt/safeMode）；预览确认过的 prompt 原样发送并入库描述；暗面 confirm 用 sourceMessageId 防对话推进后误发旧请求。
- 本地 mflux 直出路径保留：后端为 mflux 时不弹请求框。自定义 API 只能文生图（无参考图），弹层会提示。
- 真实数据：已把用户当前数据 backend 切至 venice、venice_model=wai-Illustrious、写入 Key（备份 /tmp/ngplus-real-db-before-venice-20261219.db）；旧 8 张暗面图/68 条消息/所有设置保留，当前会长图库 6 张正常加载。

### 验证 / 构建

- 单测新增 tests/server/venice.test.ts + tests/server/imageRequest.test.ts → **51 文件 / 521 条全过**，tsc 0 错。
- 真实 Venice E2E（qa-venice-request-modal.mjs，余额 $4.76→$4.69）：预览不扣费、取消无副作用；改 prompt → Qwen Edit 8.1s/$0.04；切 WAI 6.1s/$0.01；本地生成成功（275s，波动）；消息 WAI 6.1s、Lustify 6.1s（各 $0.01），暗面图库 3 张不串；设置页 Venice 配置正确；console 0 error。
- 文档：IMAGE-MODULE 新增 2026-12-19 增补（平台/模型/contract/限制）；README、DESKTOP-APP 同步；新增截图 17-request-preview.jpg / 18-request-preview-scene.jpg，更新 13-settings-image.jpg（共 20 张）。
- 重新构建安装 /Applications/二周目协会.app：2.0.0 (2026121901)，535MB。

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
