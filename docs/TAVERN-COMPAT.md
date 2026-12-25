# 酒馆（SillyTavern）角色卡兼容层：架构设计与路线图

> 仓库：ngplus-tavern（Next.js 14 · React 18 · TypeScript · SQLite）
> 分支：feat/electron-desktop（已推 origin；截至 `6812d2e`：`8a09941` 前三轮兼容层、`6fd5a4e` 字数+scoped CSS+变量、`e87e93c` iframe+脚本沙箱、`21b5cd7` 群聊+报告同步、`6812d2e` 尾空行清理）　　文档日期：2026-12-26
> 依据：上述提交后的仓库代码。本文覆盖四轮：**首轮**状态栏/状态/提示词接入（§4.1–4.5）；**第二轮** P1-1 书级世界书配置 + P1-5 导入兼容报告 + P1-0 一致性修复（§4.6）；**第三轮** P1-2 动态世界书 + P1-3 正则脚本 + P1-4 常用宏 + P1-6 原始字段/元数据保真（§4.7）；**第四轮（夜间）**字数第 4 档与流式修复 + P2-4/P2-1/P2-2/P2-3/P2-5 全部落地（§4.8）。
>
> 状态标记：
> - **既有**：改动前已存在，本文只做核对；
> - **本次落地**：当前工作区已实现并有测试；
> - **规划**：尚未实现。文中出现的接口名、表名、文件名均为设计建议，不在当前代码中。

## 0. 结论摘要

- 酒馆卡的主体是**数据**：Character Card V2/V3 字段、世界书、宏模板、带内联样式的 HTML。正确做法是修一条通用管线（规范化 → 提示词槽位 → 安全富文本 → 状态回填），而不是给某张卡写分支。
- 本次补齐了真实卡暴露的故障链：HTML 不再显示成代码块；六个状态占位符不再被当未知宏删掉；`mes_example` 与 `extensions.depth_prompt` 进入聊天提示词；旧会话的首条开场白可自动修复。
- 第二轮补上 **书级世界书配置**（`scan_depth`/`token_budget`/`recursive_scanning`，按书保存并生效）、**导入预览静态兼容报告**（`analyzeCardSupport`），并修了 `at_depth` 宏展开与 fallback 快照回灌（§4.6）。书级配置只从 `character_book.extensions` 自动读取；顶层 spec 同名字段只是声明、不自动生效，可在 UI 手动设置。
- 第三轮把剩余 P1 落地：**动态世界书语义**（probability / group / sticky / cooldown / delay / selectiveLogic；会话级状态表）、**声明式 regex_scripts 子集**、**SillyTavern 常用宏**（random/pick/roll/time/date/weekday/newline）、**原始卡与书级元数据保真**（§4.7）。`priority` 只用于组内选择，不再只是存储。
- 第四轮（夜间，§4.8）完成 **P2 全量**并修生成体验：回复字数新增第 4 档「不限制」，流式不再自动重试 / 清屏重写（1–3 档超长只静默按句末收束，取消 reset）；作用域自定义 CSS（`<style>` + class 子集）、自动注册的显式会话变量与面板、受限脚本沙箱、`tavern-frame` iframe 卡片、确定性 2–4 人群聊；兼容报告同步覆盖 P2 能力。最终 **80 测试文件 / 1114 测试通过**。
- 现有边界（P2 其他 / 已知限制）：V3 assets / CHARX 不解码；脚本只能面板手动运行、仅同步、非完整 TavernHelper/MVU API；群聊脚本未接线、网页端不能建群、UI 只能移除角色；frame 无跨刷新状态、无 CPU 超时；scoped CSS 的子代组合器降级、`@supports/@keyframes` 拒绝；regex 仍在主线程且 ReDoS 防护是保守静态扫描（非形式化证明）；状态快照字段仍固定六个。详见 §2.6 C17–C20 与 §5。
- 需要执行 JS 的卡（TavernHelper / JS-Slash-Runner / MVU）以及自定义 CSS、交互控件的卡，**不能靠扩大 HTML 白名单解决**：现在已有显式启用的受限隔离沙箱（P2-2/P2-3，§3.7、§4.8），但 HTML 白名单仍不放行 `script/style/iframe/on*`，沙箱也不是完整 TavernHelper/MVU 运行时。

---

## 1. 背景与目标

### 1.1 真实卡暴露的故障链

导入的 V2 卡《斗罗：神级金词条，开局魅魔体质》（下称「斗罗卡」）包含：

| 内容 | 规模 / 形式 |
| --- | --- |
| 开场白 | first_mes + 4 条 alternate_greetings；正文末尾是 SillyTavern 风格状态栏：div / details / summary / ul / li / span / strong + 内联 style；常被缩进 4 个空格 |
| 状态占位符 | `{{char_loc}}` 地点、`{{char_status}}` 当前状态、`{{system_status}}` 系统状态、`{{user_traits}}` 持有词条列表项、`{{user_inventory}}` 装备/物品列表项、`{{other_characters_status}}` 在场其他人物 |
| mes_example | 约 8 KB，第一组样例里也有完整状态栏（数值是真实状态） |
| extensions.depth_prompt | role=system、depth=4 |
| character_book | 285 条；constant、keys/secondary_keys、position before/after、insertion_order、extensions.depth/role |
| 其他 | system_prompt 含 `{{original}}`；有 post_history_instructions；正文处处是 `{{user}}`/`{{char}}` |

修复前是**三个问题叠加**，所以只修最外层仍然看不到状态栏：

1. 渲染器不挂 rehype-raw，且 4 空格缩进被 Markdown 解析成缩进代码块 —— 页面露出代码样式的 HTML 残片。
2. `expandReplyMacros` 把不认识的 `{{...}}` 一律删除；六个状态占位符不在白名单里，被清空后**已经落库**（后补渲染也恢复不了原文本）。
3. `mes_example` 与 `depth_prompt` 虽被导入保存，却从未进入提示词；状态值也没有任何填充来源。

### 1.2 设计目标

| 编号 | 目标 | 可检验的表述 |
| --- | --- | --- |
| G1 | 数据成为数据 | 代码里没有按卡名/角色文案写的分支；换一张同构卡，只改导入数据。`stci_` 前缀与中文标签是内置六字段的通用约定，不是按卡特判；自定义占位符由字段自动发现（§3.6，P2-1），内置六字段的专用抽取仍保留。 |
| G2 | 默认不信任 | 卡文本与模型输出都是不可信输入；富文本先按标签/属性/style 白名单过滤再交给 React，绝不把字符串拼进 HTML。 |
| G3 | 顺序固定 | 宏替换、状态填充、未知宏清理的次序固定并有单测；提示词侧与输出侧不混用。 |
| G4 | 可降级、可见 | 缺字段用固定 fallback；不支持的能力必须能说明（导入预览、文档），不静默吞掉。 |
| G5 | 老数据不破坏 | 旧会话可识别；首条开场白可原地修复；不删除历史。 |
| G6 | 扩展有边界 | 声明式能力进白名单；可执行代码、交互控件走显式开关控制的隔离沙箱；任意 CSS 仅经 AST/属性白名单作用域化，贴近的 raw script/iframe/style 仍不进 rehype schema。 |

**非目标**：复刻 SillyTavern 的完整功能（所有宏、完整角色组/MVU/TavernHelper API、V3 assets/CHARX）；在应用同源环境执行卡内 JS；做可被卡篡改的提示词管理器。多角色群聊只做确定性 2–4 人子集（§4.8F），不是完整群组模拟。

---

## 2. 当前能力盘点（以代码为准）

### 2.1 导入与规范化

入口：`src/app/api/masters/import/route.ts`。支持 multipart 预览（`?preview=1`，不落库，返回卡名、spec、翻译需求计数、待提交的 card，以及静态兼容报告 `support`）、JSON 提交（`{ card, translate }`）、以及无 preview 的 multipart 兼容旧直落。PNG 文件会被另存为头像。commit/旧字段不变。

导入预览的 `support` 来自纯静态分析 `analyzeCardSupport(rawCard)`（§4.6）：`findings` 逐项说明当前不支持/部分支持的特性，`supported` 列出可直接用的能力；只提示，不阻断导入。

| 能力 | 现状 |
| --- | --- |
| 格式 | JSON 文本；PNG 的 **tEXt** chunk（`chara` = V2、`ccv3` = V3；base64 JSON；**ccv3 优先**）；文件名以 .png 结尾也走 PNG 解析 |
| CHUNK | 只读 tEXt；iTXt/zTXt 不读。**CHARX（zip）不支持** |
| 版本判定 | `spec === "chara_card_v3"` → v3；`"chara_card_v2"` → v2；否则 v1。`spec_version` 未保存 |
| V1 | `data` 不存在时读平铺字段 |
| 违约处理 | 没有 name 抛错；name 落库 `slice(0, 40)` |
| PNG 头像 | 上传的是 PNG 时整张图作为头像保存（失败不影响导入） |

**已映射字段**（`toImportedCard` → `PersonaJson`）：

| CC 字段 | 映射 |
| --- | --- |
| name | master.name（40 字截断） |
| description / scenario / first_mes / mes_example | 同名字符串字段 |
| system_prompt / post_history_instructions / creator_notes / creator / character_version | 同名字符串字段。creator_notes 只用于翻译，不进提示词 |
| personality | `toTextArray`：数组过滤非 string；**字符串**按 `\n`、`、`、`,`、`，` 切成数组 |
| alternate_greetings / tags | 同上；字符串也会被切开 |
| extensions | 必须是 object；**原样**存成 `Record<string, unknown>` |
| character_book | 从 persona 中拆出，交给 `createMasterFromCard` 落成世界书（`persona.character_book` 字段实际从未被赋值） |

**未映射字段（当前）**：V3 的 `nickname`、`assets`、`creation_date`、`modification_date` 及根级未知字段不进 PersonaJson，但 P1-6 起整张原始卡以 opaque `rawCard` 存入 `masters.card_raw_json`（`card_spec / card_spec_version / card_imported_at` 同存），`character_book` 元数据存 `world_books.source_meta_json`；这些只存 DB、不进提示词/渲染。`group_only_greetings` 另由群聊读取（host 卡第一条，P2-5）。`spec` 的上下文见 `card_spec`；翻译保留 rawCard 原文（§3.3、§4.7）。

落库路径：`createMasterFromCard` → `normalizeCard`（description←backstory、first_mes←self_intro、mes_example←sample_dialogues 等老卡兜底）→ 写入 `masters.persona_json` → `replaceMasterBookFromCharacterBook` 新建一本「<会长名>的世界书」并分配给该会长。

### 2.2 世界书

`src/server/worldbook/core.ts`（纯函数）与 `store.ts`（DB + CC 转换），入口再看 `index.ts`。

**已映射 / 生效**：

| 环节 | 行为 |
| --- | --- |
| 条目字段 | keys、secondary_keys、content、enabled、constant、selective、insertion_order、position、depth、role、priority（现用于组内选择）、case_sensitive、use_regex、scan_depth（来自 extensions）、整份 extensions（含 `cc_index`）；动态字段见下 |
| position 转换 | before_char → before；after_char → after；at_depth / atDepth / 4 → at_depth；其余 → before。优先用 `extensions.position` |
| depth / role | extensions.depth 缺省 4；extensions.role user/assistant，否则 system |
| 命中 | constant 直接命中；否则 keys 任一子串（或 use_regex）命中；selective 且 secondary_keys 非空时按 selectiveLogic 判定（0 ANY / 1 NOT ANY / 2 NOT ALL / 3 ALL）；`@@activate` / `@@dont_activate` 强制开关；`@@additional_keys` / `@@exclude_keys` |
| 扫描深度 | `@@scan_depth` > 条目 `extensions.scan_depth` > **书级 scan_depth** > 默认 2；最终 clamp 0..100（floor）。扫描缓冲是最近 N 条消息的 content 拼接 |
| 位置 | before/after 分别拼成文本；at_depth 按 (depth, role) 分组；同位置按 scope → insertion_order → id 升序 |
| 预算 | 按书分桶：每桶上限 `clamp(bookTokenBudget ?? 1500, 0, 8192)`；未显式传 `opts.budgetTokens` 时全局上限 = min(各桶预算之和, 8192)，显式传入则 clamp 到 0..8192。同时检查桶与全局；`ignore_budget` 绕过两层检查但仍计 tokens；`estimateTokens = ceil(length / 2)` |
| 递归 | 默认开，最多 `MAX_RECURSION_STEPS = 3` 轮；`opts.recursive === false` 全禁；否则仅 `bookRecursiveScanning !== false` 且 `!extensions.prevent_recursion` 的条目才追加递归文本 |
| 装饰器 | `@@depth`、`@@position`、`@@role`、`@@scan_depth`、`@@activate`、`@@dont_activate`、`@@additional_keys`、`@@exclude_keys`；未知装饰器仅在后一条 `@@@name` fallback 时接受 |

**动态语义（P1-2，第三轮已落地）**：`probability` / `group` / `sticky` / `cooldown` / `delay` / `selectiveLogic` / `priority` 从 `entry.extensions` 读取并归一（`readWorldBookDynamics`；`convertCharacterBook` 在 extensions 缺失时把 entry 顶层的 6 个动态字段补进 extensions）。`probability` clamp 0..100、默认 100；sticky/cooldown/delay 0..1000；selectiveLogic 0=ANY / 1=NOT ANY / 2=NOT ALL / 3=ALL；`priority` 仅用于同组候选排序（priority 降序 → insertionOrder 升序 → id 升序），**不改变**全局队列。仍缺：`outlet`、向量/向量化、`automationId`。

**会话级世界书状态（P1-2）**：新表 `worldbook_session_state(session_id,user_id,entry_id,last_trigger_turn,sticky_until_turn,cooldown_until_turn,updated_at)`，PRIMARY KEY(session_id,entry_id)，INDEX(user_id,session_id)；老库由 DDL `CREATE TABLE IF NOT EXISTS` 自动建。`worldbookRuntime.ts` 提供 `countSessionUserTurns`、`loadSessionWorldbookState`、`saveSessionWorldbookState`（事务 upsert + 过期清理 + 每会话 500 条上限）、`clearSessionWorldbookState`。`turn` = 本轮生成前该会话 mode='chat' 的 role='user' 消息数（0-based）；删消息/回滚后按新计数自然重算。`runChatConversation` 生成前 count → load → `activateWorldBook({messages,turn,state,random})` → 立即 save（LLM 失败也不重掷）；空会话落开场白、换开场白成功后、删除会话 / 清会长聊天数据时 clear。单条消息删除不清表，但 turn 自然重算。详细语义见 §4.7。

**书级配置已落地（P1-1，第二轮）**：`world_books` 新增可空列 `scan_depth` / `token_budget` / `recursive_scanning`（DDL + 幂等迁移 + drizzle schema）。`WorldBook.config` 读出 `{scanDepth, tokenBudget, recursiveScanning}`，null=默认；`getWorldBook`、`createBook(..., config?)`、`updateWorldBookConfig`（部分更新、floor/clamp）、`cloneFromMaster` 复制 config；`listBookEntries`/`listWorldBookEntries` 的条目带 `bookId` 与三个书级元数据。

自动导入只读 `character_book.extensions` 的 `scan_depth` / `token_budget` / `recursive_scanning`（否则 null）。**`character_book` 顶层的同名字段只算声明、不自动生效**：SillyTavern 中预算/扫描是全局设置（斗罗卡顶层 `scan_depth=50, token_budget=500, recursive_scanning=false` 而 `extensions={}`）；若把顶层 500 自动当硬上限，激活条数会从默认 3 降到 1，比酒馆更差。用户可在世界书页面「本书配置」手动覆盖（`updateBookConfig` API 仍可设 500 等并生效）；导入报告把顶层声明列为 `book-config-declared`。

注意：显式 `opts.budgetTokens`（如 replyOptions 的 3000）只抬高全局上限，不能自动抬高每本书的桶预算；要提升单书需设书级 `tokenBudget`。

**位置边界**：SillyTavern 的数字位置 2/3（before/after author note）会被归到 before；本项目没有独立的 author-note 槽位。`position: "at_depth"` 的条目在聊天里：role=system 并入系统提示词，user/assistant 插进历史（见 §2.3）。

### 2.3 提示词组装（聊天管线）

`buildChatPrompt`（`src/server/llm/prompts.ts`）的**实际顺序**（空串会被过滤）：

```text
 1. buildCardSystemLayer     卡 system_prompt；{{original}} 展开为角色锚点；没有则只有角色锚点
 2. worldInfoBefore          before 世界书
 3. buildCardBodyLayer       description + 「【场景】」+ scenario
 4. worldInfoAfter           after 世界书
 5. buildPersonaLayer         personality / speech / backstory / mystery_hooks
 6. userPersona              冒险者卡
 7. buildChatStyleLayer      自由 RP 的演出风格层
 8. buildSampleLayer         sample_dialogues（本项目自有格式）
 9. buildExampleDialogueLayer   mes_example（本次；sample_dialogues 非空则整层跳过）
10. buildMemoryLayer         记忆
11. post_history_instructions
12. buildR18PostRules        仅在 R18 开关打开时
 --- chatTurn 追加 ---
13. at_depth 世界书中 role=system 的内容 + depth_prompt 中 role=system 的内容
14. 回复字数规则（传了 1–3 档时；第 4 档「不限制」无规则且不传 maxOutputTokens）
```

消息序列 = 最近 20 条 user/master 历史 → 按 `messages.length - depth` 插入 at_depth / depth_prompt 的 user/assistant 内容 → 追加本轮 userMessage。at_depth 世界里 role=system 与 depth_prompt 的 system 一样被并入 system prompt（AI SDK 的 messages 不允许 system）。这些注入**只对当前请求生效，不写回 chat_log**。

其他事实：

- 聊天模式有独立的 `buildChatPrompt`，任务模式的五层 `buildSystemPrompt` 不参与本兼容层。
- `system_prompt` 含 `{{original}}` 时用 `replaceAll` 替换为角色锚点（含 R18 时是合并层）；不含时把角色锚点放前面、再接卡 system_prompt；之后再做 char/user 宏。
- 提示词侧可展开文本统一走 `expandCardMacros`（char/user）→ `expandTavernMacros`（ST 常用宏）；**不**填状态占位符、不清理未知/非法宏。测试特意断言 `{{char_loc}}` 在 buildChatPrompt 输出中保留。
- 同一次 `buildChatPrompt` 用 Map 以宏字面量为键缓存 ST 宏结果，因此同一个 `{{random::…}}` 在本轮提示词各层只求值一次。`{{original}}` 先替换，再做宏展开。at_depth 世界书 / depth_prompt 用 `expandPromptMacros`（char/user + ST 宏）；`replyOptions.ts` 则对整段激活文本调 `expandReplyMacros`。
- **P1-3 regex_scripts**：提示词发送前，对 system prompt（scope=prompt, target=world, depth=null）和最终 messages 的 user/assistant 副本逐条应用（depth = messages.length-1-i）；只改发送副本，DB 原文、世界书 activation 的扫描输入、字数统计都不变。无有效脚本时逐字节不变。见 §4.7。
- 历史末尾窗口 20 条（`promptContext.ts: HISTORY_LIMIT = 20`），是「消息」不是「轮」。

### 2.4 开场白、会话与旧数据

- 可切换开场白 = `first_mes`（去空后）+ 非空 `alternate_greetings`。`deriveGreeting` 对越界 index **钳到最后一个**；`cycleChatGreeting` 用模运算循环。没有开场白时用一句以会长名写的通用兜底句。
- 空会话自动插入开场白（`ensureChatGreeting`）；只有「用户还没发言」时才能换开场白（`cycleChatGreeting`）。旧版 `chatGreetingOptions` 返回卡面原文与当前 index。
- 首次进入时开场白要填状态占位符、做宏替换；旧版存下的开场白被清掉了占位符，本次会尝试识别并原地修复（§4.3）。
- 开场白的 `{{user}}` 用冒险者名（`getUserPersona(db).name`，空则「你」）；修改名字后，旧的无 userName resolved 与旧版展开文本仍能被识别并升级到当前名字版（三种历史形态见 §4.3）。
- 删除消息直接删 `chat_log` 行；状态快照仍从消息派生（删掉带新状态的那条会回退），P2-1 起另有持久化显式变量表（§3.6、§4.8）。
- 历史消息没有编辑接口（只有删除），所以不存在「编辑后快照失效」的路径。
- **群聊（P2-5）**：`chat_group_participants` 使同一会话有 2–4 位参与者（host + 1–3 名角色）；`chat_sessions.master_id` 是 host。群聊不使用单聊 first_mes，而是 host 的 `group_only_greetings[0]` 经宏展开落首条；会话创建一个确定性轮转发言者，用户每轮得到一位发言者（可显式指定 participant），该轮卡片/世界书/状态/正则/变量作用域都按发言人隔离。单聊行为保持不变。

### 2.5 状态与渲染（本次改动前）

- 没有 StatusSnapshot、没有状态提取、没有占位符填值；`expandReplyMacros` 在 char/user 替换后直接删掉所有 `{{...}}`。
- `MarkdownBody` 只挂 `remark-gfm` + `rehype-sanitize`（GitHub 默认 schema + img/a 少量放行）；**不挂 rehype-raw**。写在正文里的原始 HTML 不会成为元素；缩进 4 空格的 HTML 显示成代码块。
- `ChatText` 在客户端先做一次 `{{...}}` 清理，再 lazy 加载 MarkdownBody。流式：桌面端用纯文本 `<span>` 显示增量，结束后才用 ChatText；Web 端每个增量直接传给 ChatText（每帧都过同一套 sanitize）。

### 2.6 兼容缺口清单

以下按「是否阻断常见卡」排序。P1/P2 路线见 §5。

| 编号 | 状态（第四轮后） | 缺口 / 更新 | 依据 / 影响 |
| --- | --- | --- | --- |
| C01 | 已解决（P1-1） | 书级 scan_depth / token_budget / recursive_scanning 已能存、能改、参与激活；自动导入只认 `character_book.extensions`，顶层声明不自动生效 | `world_books` 新列、store config、core 桶预算/递归 |
| C02 | 已解决（P1-2） | probability / group / sticky / cooldown / delay / selectiveLogic 已生效，priority 仅用于组内选择；outlet / 向量 / automationId 仍未实现；数字 position 2/3 仍归 before | `worldbook/core.ts` + `worldbookRuntime.ts` + 状态表；§4.7 |
| C03 | 已解决（P1-0） | at_depth 世界书与 before/after、depth_prompt 一样做宏展开（含 ST 宏） | `tavernConsistency.test.ts`、`tavernMacros.test.ts` |
| C04 | 已解决（P1-4，子集） | random / pick / roll / time / date / weekday / newline 已实现（含上限、单遍、不递归）；EJS 模板与其它未注册宏仍不支持 | `lib/tavern/macros.ts`；§4.7 |
| C05 | 已解决（P1-3，声明式子集） | regex_scripts 的 prompt/display 两类、placement、depth、trimStrings、$1 模板已实现；**ReDoS 仅保守静态扫描 + 上限，非形式化证明；主线程同步执行**；JS 回调/lookaround/反向引用/嵌套量词/substituteRegex 非 0 拒绝 | `lib/tavern/regexScripts.ts`、`records.ts`、chatTurn；§4.7 |
| C06 | 已解决（P1-6） | 原始卡 opaque 副本（`masters.card_raw_json`）、spec / spec_version / imported_at、`world_books.source_meta_json` 已落库；**旧行 NULL 不自动回填**；这些元数据不进提示词/渲染 | `cardImport.ts`、`masters.ts`、store；§4.7 |
| C07 | 已解决（P2-1） | 变量字段不再只有固定六个：`discoverVariableFields` 扫描卡片文本里的 `{{key}}`，自动注册为 `text` 字段（source=card，≤64）；六个状态仍是内置字段，保留各自标签/抽取规则。动态字段可由用户面板或脚本赋值 | `variables.ts` / `variableService.ts`；§3.6、§4.8 |
| C08 | 已解决（P2-1） | 显式变量持久化在 `chat_session_variables`（PK session_id+scope_master_id+field_key），`chat_sessions.vars_revision` 乐观锁；面板可编辑/重置，模型快照按非空值同步、脚本 patch 经 CAS。边界：resetAll 后下次加载会再从最近状态派生内置字段；revision 是会话级（非 per-speaker） | `variables.ts` / `variableService.ts` / `/api/chat/variables`；§3.6、§4.8 |
| C09 | 已解决（P1-0） | fallback 值用 `isStatusFallbackValue` 过滤；priorSnapshot 只取 `loadLatestStatusSnapshot`，不再 merge index0 种子 | `tavernConsistency.test.ts` |
| C10 | 已解决（P2-4，子集） | `<style>` 块抽取后由 postcss 解析，重写为容器 `[data-tavern-scope=…]` 下的作用域 CSS 与 `tw-…` class；允许 `@media`、主题 CSS 变量与白名单属性；仍拒绝 `@supports/@keyframes/@import`、外部 url、position/z-index/动画/escape；子代 `>` 降级为后代组合器；宽高仍可撑破视口 | `scopedCss.ts` / `MarkdownBody.tsx`；§4.8 |
| C11 | 未解决 | 4 空格缩进恢复只认**首标签带 stci_ id** 且原始 Markdown 为缩进的代码块；外面包普通 div 就恢复不了 | `STCI_HTML_START` / `recoverStciHtml` |
| C12 | 未解决 | 旧会话只修复「尚未发言时的首条 master 开场白」；旧回复中被删掉的状态占位符**不可恢复**；`ChatText` 还会再清一次花括号 | `ensureChatGreeting` 的旧数据分支 |
| C13 | 已解决（P1-5） | 导入预览返回 `support: analyzeCardSupport(rawCard)`；桌面「酒馆兼容检查」面板，网页在翻译对话框展示；只提示不阻断 | 报告已同步第三、四轮能力（C16 已解决） |
| C14 | 部分解决（P2-5） | 确定性 2–4 人群聊、host 的 `group_only_greetings` 首条开场白、轮转/显式 speaker、按发言人的世界书（群全局 4096 token 帽）/状态/变量/记忆、创建/移除/删除 API + 桌面 UI。未支持：每轮多角色接力（每用户轮仍一位发言者）、>4 角色、群聊脚本沙箱 scope、网页端群创建/管理、UI 加回参与者（API 可整表更新）、V3 assets / CHARX | `groupChat.ts`、`groupChat` API、`GroupChatDialog.tsx`；§4.8 |
| C15 | 未解决（风险） | 允许 http(s) 的 `img src`（可跟踪/泄露 IP）；width/height 无尺寸钳制；卡文本整段进提示词；regex ReDoS 残余风险 | P2 之外的安全加固 |
| C16 | 已解决（报告同步） | 导入兼容报告已同步 P1/P2：自定义变量、安全 scoped CSS/class、`tavern-frame` 围栏、受支持脚本声明键、`group_only_greetings` 均列为 supported（不再误报为 unknown/inline-css/unmapped）；危险 CSS 仍 `inline-css`、未知 JS 仍 `js-extensions`、普通 script/on* 仍 `active-html`；unmapped 仅剩 nickname/assets 等，说明已存档不参与提示词/渲染；findings 保持 js-extensions → active-html → inline-css → unknown-macros → book-config-declared → ejs-template → unmapped-card-fields | `cardFeatures.ts` + `cardFeatures.test.ts`（37 条）；真实斗罗卡见 §4.4 |
| C17 | 未解决（P2 其他） | 非第四轮范围：V3 assets / CHARX 解码、流式富文本（桌面端流式仍纯文本）、精确 tokenizer、regex worker/RE2 加固；每轮自动执行卡脚本未做 | §5「仍待做」；§4.8 限制 |
| C18 | 已知边界（字数/流式） | 第 4 档不传 `maxOutputTokens`、无字数规则/校验/截断（模型/接口自身仍可能限制长度）；流式 1–3 档不重试/不 reset，超长仅对最终成品静默 `clampReplyToMax`（delta 拼接仍是收束前原文，done/落库是收束后成品）；非流式内部调用保留原有重试一次 | `chatReplyLength.ts` / `chatTurn.ts` / `prompts.ts`；§4.8 |
| C19 | 已知边界（变量/群聊） | resetAll 后首次加载会重新派生内置状态（不保证永久空）；vars_revision 会话级；群聊每用户轮只一位发言、最多 4、host 固定、群预算 4096、`group_only_greetings` 只取 host 首条；UI 只能移除成员，网页端不能建群/管理；群聊禁用脚本面板且 sandbox API 未接 scope | `variableService.ts` / `groupChat.ts` / UI；§4.8 |
| C20 | 已知边界（CSS/沙箱） | scoped CSS 的 `>` 降级、仅 classic `@media`、无 CSS 复杂度预算/宽高钳制；脚本沙箱只支持同步脚本与受限 `TavernSandbox` API、仅面板手动运行、权限与 patch 非同一事务、无内存限额；iframe 卡片无状态持久化/无 CPU 超时、`location`/meta 自导航可能发生（opaque origin，不能读 host，top/popup 被 sandbox 挡） | `scopedCss.ts` / `scriptSandbox.ts` / `iframeSandbox.ts`；§4.8 |

---

## 3. 分层架构

### 3.1 总览

```text
                        ┌───────────────────────────────────┐
 CC V2/V3 JSON / PNG ──▶│ parseCardBytes → toImportedCard   │
 (tEXt ccv3 / chara)    └────────────────┬──────────────────┘
                                          │ ImportedCard { name, spec, persona, characterBook }
                     ┌────────────────────┴─────────────────────┐
                     ▼                                          ▼
           masters.persona_json                        world_books + world_book_entries
           PersonaJson（extensions 原样存）            convertCharacterBook（条目）
                     │                                          │
        ┌────────────┼──────────────────┐                       │
        ▼            ▼                  ▼                       ▼
  buildChatPrompt  resolveGreetingText  initialStatusSnapshot  activateWorldBook
  槽位 + char/user   mes_example 种子     （index 0）            before / after / at_depth
        │            │                  │                       │
        └────────────┴─────────┬────────┴───────────────────────┘
                               ▼
                        LLM（generateText / streamText）
                               │ 文本中可能带 HTML 与 {{占位符}}
                               ▼
              expandReplyMacros：{{char}}/{{user}} → 填状态 → 清未知宏
                               │
                               ▼
                         chat_log.content（落库）
                               │
                 ┌─────────────┴────────────────┐
                 ▼                              ▼
       extractStatusSnapshot（下一轮）      ChatText → lazy MarkdownBody
       merge 最近 20 条 master 消息         remark-gfm + remarkRecoverStciHtml
                 │                          → rehypeRaw → rehypeSanitize
                 │                          → rehypeSafeInlineStyles → React 元素
                 └──── previous snapshot ──▶ 下一轮 expandReplyMacros（priorSnapshot）
```

> 上图保留第一轮核心链路以便理解；第三轮的 macros / regex / dynamic worldbook、第四轮的显式变量、scoped CSS、iframe 与脚本沙箱、群聊、字数档位是围绕该链路的扩展层（职责见 §3.2，状态/变量见 §3.6，扩展边界见 §3.7，落地见 §4.7/§4.8）。

**依赖方向**（禁止反向）：`src/lib/tavern/status.ts`（纯）← `src/server/llm/prompts.ts`（纯字符串）← `src/server/tavern/statusService.ts`（DB 读取）← `chatTurn.ts`（编排）。`inlineStyle.ts` 同时被客户端 MarkdownBody 引用，不依赖 Node/DOM；`variables.ts`、`scopedCss.ts`、`cardScripts.ts`、`scriptSandbox.ts`、`iframeSandbox.ts` 为纯模块，DB/执行适配在 `variableService.ts`、`scriptService.ts`、`scriptSandboxRunner.ts`、`groupChat.ts`。`cards.ts` 不反向 import 状态服务，避免环。

### 3.2 分层职责与契约

| 层 | 纯核心（无 IO、可单测） | 有状态适配 | 主要文件 | 边界 / 不变量 |
| --- | --- | --- | --- | --- |
| L0 卡数据规范化 | `toImportedCard`、`normalizeCard`、`convertCharacterBook`、`extractCharacterBookConfig`、`deriveGreeting`、`analyzeCardSupport`、`extractCharacterBookMeta`、`serializeCardRawForStorage` | 导入路由/预览、`createMasterFromCard`、DB 落库 | `src/server/cardImport.ts`、`cards.ts`、`worldbook/store.ts`、`lib/tavern/cardFeatures.ts` | 已知字段进 PersonaJson；**未映射字段另存 opaque raw/元数据（DB only，不进提示词/渲染）**；书级配置只从 extensions 自动读；卡文本永远只当数据 |
| L1 提示词适配 | `buildChatPrompt`、`expandCardMacros`、`expandTavernMacros`、`expandPromptMacros`、`expandReplyMacros`、`fillVariablePlaceholders`、`extractDepthPrompt`、`compileRegexScripts`、`applyRegexScripts` | `runChatConversation` 的发言人/注入/排序/正则副本、`resolveGreetingText`、`records.ts` 的 display 正则 | `llm/prompts.ts`、`llm/chatTurn.ts`、`tavern/cardCompat.ts`、`lib/tavern/{macros,regexScripts,variables}.ts` | 顺序固定（§3.4）；世界书与卡文本不进 HTML 渲染；只在最外层清未知宏；regex 只改发送/显示副本；变量在宏之后代入、不递归 |
| L2 安全富文本 | `sanitizeInlineStyle`、`SCHEMA`、`sanitizeTreeStyles`、`extractStyleBlocks`、`makeScopedCss`、`splitTavernFrameBlocks`、`validateFrameAction`、`buildTavernFrameSrcdoc` | `MarkdownBody`（style 块/iframe 段预处理）、`ChatText`（lazy、memo、流式兜底）、`TavernCardFrame` | `lib/tavern/{inlineStyle,scopedCss,iframeSandbox}.ts`、`components/{MarkdownBody,ChatText,TavernCardFrame}.tsx` | raw → sanitize → style filter；scoped `<style>` 剥离后用 React 文本写、不注入 sanitize；iframe 仅围栏段；不得 `dangerouslySetInnerHTML`；无脚本/事件/危险协议 |
| L3 状态 / 变量 | `extractStatusSnapshot`、`mergeStatusSnapshots`、`fillStatusPlaceholders`、`STATUS_FALLBACKS`、`isStatusFallbackValue`、`discoverVariableFields`、`fillVariablePlaceholders`、`validateVariablePatches`、`readWorldBookDynamics`、`normalizeWorldBook*` | `statusService`（最近 20 条 / 开场白）；`variableService`（迁移/读写/乐观锁）；`worldbookRuntime`；`groupChat` | `lib/tavern/{status,variables}.ts`、`server/tavern/{statusService,variableService,worldbookRuntime}.ts`、`worldbook/core.ts`、`groupChat.ts` | 内置六状态 + 自动注册自定义变量；值仅来自用户/脚本/模型快照，非递归宏；变量按 session+scope_master_id 隔离；revision 乐观锁；worldbook 状态按会话、每会话 500 条 |
| L4 隔离扩展执行 | `extractCardScripts`、`buildScriptWorkerSource` / `validateSandboxResult`、`buildTavernFrameSrcdoc` / `validateFrameAction`、`makeScopedCss` | `scriptSandboxRunner`（浏览器隐藏 iframe+blob Worker）、`scriptService` + 权限表、`/api/chat/sandbox`、`TavernCardFrame` | `lib/tavern/{cardScripts,scriptSandbox,scriptSandboxRunner,iframeSandbox,scopedCss}.ts`、`server/tavern/scriptService.ts`、`components/TavernCardFrame.tsx`、`/api/chat/sandbox` | 沙箱 `allow-scripts` 无 same-origin；CSP 禁网络；host 只接受带 nonce 的校验结果；脚本显式启用且仅同步受限 API；非完整 TavernHelper/MVU；普通 raw script/iframe/on* 仍删 |

### 3.3 L0 卡数据规范化层

**当前链路（事实）**：`parseCardBytes` → `toImportedCard` → `createMasterFromCard` → `normalizeCard` → `masters.persona_json`；`character_book` 另走 `convertCharacterBook` → 新建书册 → 分配。

**已落地（P1-1，第二轮）：书级世界书配置**

- `WorldBookConfig = { scanDepth: number | null; tokenBudget: number | null; recursiveScanning: boolean | null }`；null = 默认（2 / 1500 / 开）。`world_books` 加三个可空列（DDL + 幂等迁移 + drizzle schema）。
- store：`getWorldBook`、`createBook(..., config?)`、`updateWorldBookConfig`（部分更新，floor + clamp：scan 0..100、budget 0..8192）、`cloneFromMaster` 复制 config；`listBookEntries/listWorldBookEntries` 的条目带 `bookId` 与 `bookScanDepth/bookTokenBudget/bookRecursiveScanning`；`replaceMasterBookFromCharacterBook` 返回 `{bookId, entries, config}`。
- **自动导入只读 `character_book.extensions`** 的三值；`character_book` 顶层的 `scan_depth/token_budget/recursive_scanning` 只是声明、不自动生效（在导入报告里列为 `book-config-declared`，用户可在世界书「本书配置」手动设置）。理由与真实卡验证见 §2.2、§4.6。
- API：`GET /api/worldbook?bookId=` 与列表 books 带 `config`；`POST action=updateBookConfig {bookId, config}` 校验类型后保存；`cloneFromMaster` 复制 config。UI：桌面与网页世界书详情都有「本书配置」卡（扫描深度 0–100 / Token 预算 0–8192 / 递归扫描 默认-开-关；留空=null=默认；保存/toast/错误提示）。
- 导入预览的 `analyzeCardSupport` 也在这里：纯静态 `CardSupportReport {findings, supported}`（见 §4.6）。

**已落地（P1-6，第三轮）：原始字段 / 书级元数据保真**

- `ImportedCard` 新增 `rawCard?: unknown`、`specVersion?: string`；`toImportedCard` 把原始 JSON 对象记为 `rawCard`，把顶层字符串 `spec_version` 记为 `specVersion`；persona 仍只含已知字段。翻译时用 `{...card, persona, characterBook}` 保留这两个字段，`rawCard` 永远是翻译前原文。
- `masters` 新增 nullable 列 `card_raw_json`、`card_spec`、`card_spec_version`、`card_imported_at`；`createMasterFromCard` 写入 spec / specVersion / importedAt，`serializeCardRawForStorage` 安全 JSON 序列化：缺失或不可序列化 → null；序列化后 > `CARD_RAW_MAX_CHARS = 2,000,000` 字符 → 存省略占位 `{__ngplus_omitted:true, spec, specVersion, bytes}`。
- `world_books.source_meta_json`：`extractCharacterBookMeta` 取 character_book 去掉 entries 的顶层元数据**浅副本**（name / description / 未知字段等）；`getWorldBookSourceMeta` 读取；> 2,000,000 字符存 `{__ngplus_omitted:true, kind:"character_book_meta", bytes}` 占位。列表 API 不返回 raw / meta。
- raw / meta **只存 DB，不进提示词、不参与渲染**。归档是软删、保留行和原始副本；没有硬删除路径；`removeMasterBooks` 连同书 meta 删除。旧已导入会长和世界书的新列是 NULL，不自动回填（需要时重新导入）。
- 仍为规划：多本书逐本转换、未知字段参与提示词/渲染（有意不做），以及读取原始元数据的 UI。`extensions` 继续按命名空间原样保留，不执行其中 JS。

### 3.4 L1 提示词适配层：槽位、宏与顺序

**槽位映射**（与 §2.3 的 1–14 顺序一一对应）：

| 卡数据 | 槽位 | 备注 |
| --- | --- | --- |
| system_prompt | system 提示词最前 | `{{original}}` → 角色锚点；不含则锚点在前、卡 system 在后 |
| description / scenario | 卡正文 | scenario 前加「【场景】」 |
| alternate_greetings / first_mes | 开场白文本（不是 system 槽位） | 走 `resolveGreetingText` |
| mes_example | 角色样例层（sample_dialogues 之后、记忆之前） | 仅当 sample_dialogues 为空才注入 |
| post_history_instructions | 记忆层之后、R18 规则之前 | 无 `{{original}}` 语义 |
| extensions.depth_prompt | system 或历史内 depth 位 | role=system 并入 system；其余按 depth 插入 |
| character_book | before / after / at_depth | 全位置均做 char/user 展开（at_depth 在 chatTurn）；见 §2.2 |
| tags / creator / creator_notes / character_version | **不进提示词** | 元数据 |

**宏处理顺序（固定）**

| 阶段 | 函数 | 做什么 / 不做什么 |
| --- | --- | --- |
| 提示词输入侧 | `expandCardMacros` → `expandTavernMacros` | 先 `{{char}}`→会长名、`{{user}}`→冒险者名（空则「你」），再展开 ST 常用宏（random / pick / roll / time / date / weekday / newline）。**不填状态、不清理未知宏**。所以 mes_example 里的 `{{char_loc}}` 作为模板原样给模型看（已由测试锁定）。`buildChatPrompt` 用共享 Map cache，同字面量宏在本次提示词只求值一次 |
| `{{original}}` | `buildCardSystemLayer` | 仅 system_prompt 里特判：有则 `replaceAll` 为角色锚点，无则把卡 system_prompt 接在锚点后；之后再做 char/user 与 ST 宏 |
| 开场白输出侧 | `resolveGreetingText` | deriveGreeting → 合并快照（初始种子 + opts.snapshot）→ `fillStatusPlaceholders` → `expandReplyMacros`（可传 `macroRuntime`） |
| 回复输出侧 | `expandReplyMacros` | `{{char}}`/`{{user}}` → ST 宏 → `fillStatusPlaceholders(六个状态，缺失走 fallback)` → 删除所有剩余 `{{...}}` |

- `{{original}}` **只在** `system_prompt` 里特判；其他字段不会替换它（提示词里原样保留，若出现在输出侧会按未知宏清掉）。
- char/user 宏名大小写敏感、花括号内不能有空格；`{{CHAR}}` 不识别。ST 常用宏名大小写不敏感，参数两端空白忽略。两者都是单次字符串替换，替换值不会再次递归展开；但最后那一次未知宏清理也会作用到快照值。
- `fillStatusPlaceholders` 用函数式 replacer，快照里的 `$&`、`$1`、`$$` 不会变引用错误。
- 输出侧未知宏清理正则是 `/\{\{[^{}]*\}\}/g`（不跨花括号）。多层的 `{{a{{b}}}}` 只会删掉内层。
- 未注册 / 非法 ST 宏（如参数超限、未知宏名）保留字面量：提示词侧原样给模型，输出侧再由未知宏清理删掉。输入 >200k 时 `expandTavernMacros` 原样返回，每次最多成功展开 64 个宏。详细上限见 §4.7。
- **显式变量（P2-1）**：`ChatPromptContext.variables?`；`createChatMacroExpander` 在 char/user 与 ST 宏之后 `fillVariablePlaceholders(onlyCustom:true)`，所以提示词仅替换自动注册的卡自定义字段（六个内置状态占位符在提示词里仍保留模板）。`expandPromptMacros` 第 5 参、`expandReplyMacros` 第 6 参可传 `VariableContext`；输出侧顺序：char/user → ST 宏 → `fillVariablePlaceholders`（内置+自定义，值优先、否则 fallback）→ `fillStatusPlaceholders(status)` 兜底 → 清未知宏。无 variables 时逐字节保持旧行为。变量替换值进入后不再被当作宏展开。见 §3.6、§4.8。

### 3.5 L2 安全富文本渲染层

**管线**（`MarkdownBody.tsx`）：

```text
chat_log.content（经服务端宏处理）
 → ChatText：客户端再 strip 一次 {{...}}（兜底）；lazy 加载 MarkdownBody
 → react-markdown（remark-gfm + remarkRecoverStciHtml）
 → rehypeRaw：把原始 HTML 解析成 hast
 → rehypeSanitize（本项目 SCHEMA）
 → rehypeSafeInlineStyles：逐元素把 style 交给 sanitizeInlineStyle，空则删属性
 → React components：透传安全 props/style，class 由组件 mergeClassName 拼接
 → DOM
```

**为什么不能 `dangerouslySetInnerHTML`**：卡是第三方文本，模型输出也不能信。应用同源里能读本地会话/设置，Electron 渲染层更敏感；`<img onerror>`、`<script>`、`<svg onload>`、`<a href="javascript:">` 都能在拼字符串时执行。即使先做正则过滤，也绕不过 mutation XSS 和浏览器 HTML 解析差异。React 元素树默认转义文本，配合 hast 白名单可把「标签只能来自白名单、属性只能来自白名单、style 只来自安全属性值」变成结构性保证。**rehype-raw 本身不安全，必须紧跟 rehype-sanitize；插件顺序不能调换，也不能只挂 rehype-raw。**

**标签白名单**（`SCHEMA.tagNames` = GitHub 默认 schema − input/picture/source + 下文附加）：

- 默认常见：`a, blockquote, br, code, dd, del, details, div, dl, dt, em, h1..h6, hr, i, img, ins, kbd, li, ol, p, pre, q, rp, rt, ruby, s, samp, section, span, strike, strong, sub, summary, sup, table, tbody, td, tfoot, th, thead, tr, tt, ul, var`
- 附加：`article, header, footer, aside, figure, figcaption, u, mark, small, abbr, time, font, center`
- `details`/`summary` 来自默认 schema，不用 JS 就有原生折叠；`<details open>` 的 open 属性被放行。
- 危险容器**连内容一起删**（`SCHEMA.strip`）：`script`（默认就有）以及 `style, iframe, object, embed, svg, math, template, noscript, noembed, noframes, xmp, textarea, select, title`。`input`、`picture`、`source` 被从默认 tag 列表移除（input 可承载表单值/焦点；source 的 srcSet 不走 src 协议校验）。**注意**：合法的完整 `<style>` / class 与 `tavern-frame` 围栏在进入 Markdown rehype 前由预处理拆出（§4.8），不会回到此白名单；普通 raw `<style>`/`<iframe>` 仍删。`ChatText`/`MarkdownBody` 的 `scopeId` 由调用方传入并统一容器属性。
- 其他不在 tagNames 里的普通标签：去掉标签、保留子节点（不是 strip）。不会「HTML 语法错误就整段报废」。

**属性白名单**（替换了默认 attributes 表；普通 `className` 不放行，仅允许作用域预处理后的 `SCOPED_CLASS_NAME_PATTERN` / `tw-<scope>-…`）：

| 位置 | 允许 |
| --- | --- |
| 所有元素 | `style`（后过滤）、`title`、`lang`、`dir`、`id`（**必须匹配 `^stci_[a-zA-Z0-9_-]+$`**） |
| a | href, title, target, rel, aria-describedby/label/labelledby, data-footnote-backref/ref；component 强制 target=_blank rel=noopener noreferrer |
| img | src, alt, title, width, height |
| details | open |
| ol | start, type, reversed, aria-* |
| li | value |
| font | color, face, size |
| th / td | colSpan / rowSpan（1–3 位数字）、align（left/center/right/justify）、vAlign（top/middle/bottom/baseline，渲染为小写 valign） |
| blockquote / q / del / ins | cite |

协议：a.href 仅 `http`、`https`、`mailto`；img.src 仅 `http`、`https`（**没有 data:、javascript:、file:、blob:**）。sanitize 的 clobber 列表去掉了 `id`（为了保留 stci_ 选择器），但限制到 `stci_` 前缀以防 DOM clobbering；`name`、`ariaDescribedBy` 等仍会被 clobber 处理重命名。

**内联 style 白名单**（`src/lib/tavern/inlineStyle.ts`，逐声明过滤；纯函数、无 DOM）：

- 白名单属性（约 70 个）：文字/字体/背景/边框/圆角/内外边距/宽高 min-max/display/flex/gap/align/justify/overflow/opacity/vertical-align/box-shadow/box-sizing/cursor 等。**完整名单以代码里的 `ALLOWED_PROPERTIES` 为准**，卡作者版见 §7.4。
- 值规则：拒绝控制字符（含换行、U+2028/U+2029）；长度 >300 拒绝；值里出现反斜杠、尖括号、花括号、分号、冒号、@、叹号、反引号、& 等字符直接拒绝（因此 `url()`、`@import`、CSS 变量钩子、注释、协议都可以堵住）；危险 token（`url(`、`expression(`、`javascript:`、`vbscript:`、`data:`、`var(`、`env(`、`!important`、注释）拒绝；括号/引号须闭合，所有函数名必须在 `SAFE_FUNCTIONS`（rgb/rgba/hsl/hsla/hwb/lab/lch/oklab/oklch/color/color-mix/*gradient/calc/min/max/clamp）。
- 关键词白名单：`display`（block/inline/inline-block/flex/grid/none/... 不含 `contents`、`table-caption` 等）、`white-space`、`cursor`；`list-style-type` 另允许短引号字符串或纯非 ASCII emoji（≤16 码点）。
- 任一属性不合法只丢该声明；没有合法声明就删除 style 属性；同名后者覆盖前者；输出规范化成 `prop: value; prop: value`。
- **被排除的能力**（有意）：position/inset/top/left/right/bottom、z-index、float、transform、transition、animation、filter/backdrop-filter、clip-path、visibility、pointer-events、CSS 变量与 `var()`、`url()` 外部资源。理由：避免覆盖整个应用（固定定位）、劫持点击、加载外部地址、恶意动画。
- **仍存在、需知情的边界**：http(s) 图片仍可能加载（跟踪像素/泄露 IP）；`width`/`height` 可以写很大（仅长度限制，没有布局钳制）；inline style 不能越出本元素，但能靠尺寸撑破视口。后续可加图片代理/域名策略与尺寸钳制。

**流式与旧会话**：

- 导入预览的 `inline-css` / `active-html` 等 finding 只是静态启发式提示，不改变本层边界；实际放行仍以 `SCHEMA` 与 `sanitizeInlineStyle` 为准。报告规则已同步第三/四轮能力（C16 已解决）。
- 显示侧 regex_scripts 在 `records.ts` 的 `queryRecords` 返回前应用（`scope=display`，按 role 取 target，`depth=本页倒序 index` 近似）：只改返回的 `content`，DB 原文与 `q` 搜索仍按原文。流式期间 `streamingReply` 仍为原文，完成后刷新走 queryRecords 的变换。
- 桌面端流式期间只显示纯文本（HomePage 的 `ngd-streamtext`），完成落库后重新用 ChatText 渲染为 HTML；Web 端每个增量都走 ChatText。两种路径都不绕过 sanitize；未闭合标签在流式过程中可能短暂显示为文本或结构不完整，是渐进解析的正常现象，最终以落库文本为准。
- 旧消息在读取时也走同一管线，所以**新的渲染能力对所有旧消息生效**；但旧回复在服务端写入时已被删掉的状态占位符，没有任何源文本可恢复（见 C12）。只有首条开场白有专用修复。
- `ChatText` 的客户端 `{{...}}` strip 是最后一道兜底（不改写 DB），故任何残留花括号（包括原本打算作为字面量显示的）都会被删。

**第四轮进入同一渲染管线的扩展（P2-4 / P2-3，详见 §4.8）**

- **预处理顺序**：`extractStyleBlocks`（提取完整 `<style>` 块）→ `splitTavernFrameBlocks`（拆出完整 fenced `tavern-frame`/`tavern-iframe`）→ 剩余 Markdown 照旧 rehype。无 frame 时走单条 Markdown 路径（不拆段）；无 `<style>` 块时不输出 scoped CSS，但元素 class 仍会被 scope 重写。`MarkdownBody`/`ChatText` 增加可选 `scopeId`；容器固定为 `div.chat-md.break-words[data-tavern-scope]`。scoped CSS 非空时作为 React 文本 `<style>` 放在容器最前（不 `dangerouslySetInnerHTML`）；`rehypeScopeClassNames` 先把元素 class 重写为 `tw-<scope>-…`，`rehypeSanitize` 仅放行该 pattern，再 `rehypeSafeInlineStyles`。context 只接受确定的 scope（页面传入或按内容哈希），SSR 与客户端一致。
- **CSS（`scopedCss.ts`）**：postcss AST 解析；只保留普通 style 规则与 `@media`（classic 括号语法）；选择器每条最外层都必须以 `[data-tavern-scope=<scopeId>]` 开头，拒绝 `:root/html/body/:host/未知伪类/反斜杠 escape`；`.class` 改 `tw-<scope>-class`（含 `:not/:is/:where/:has/nth-child` 内递归）；属性复用内联白名单，`position/inset/z-index/transform/animation/filter/url()/expression/!important` 等仍拒；作用域 CSS 变量 `--x` 与 `var(--x)` 重写带 scope 前缀。子代组合器 `>` 输出时降级为后代组合器（SSR raw-text 安全）。
- **iframe（`iframeSandbox.ts` + `TavernCardFrame.tsx`）**：仅完整闭合 Markdown 围栏、info 为 `tavern-frame`/`tavern-iframe`（可带 title）才拆为 frame；每消息最多 4 个、源码 ≤120000 字符；未闭合/普通代码/第 5+ 块走普通 Markdown 或安全提示。`TavernCardFrameView` 输出 `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc=…>`；`buildTavernFrameSrcdoc` 注入 per-mount 32hex nonce 的静态桥接；host 校验 `event.source === iframe.contentWindow` 与 nonce，只接受 ready/send（文本 trim 1..2000）/setHeight（80..1200）/error 白名单消息，其它丢弃；页面收到校验后的 send 才送入当前聊天。永不传 host secrets。

### 3.6 L3 状态 / 变量层

**数据结构（现状）**：`StatusSnapshot` 是六个可选字段的扁平对象；无嵌套、无类型。两个列表字段值是**HTML 片段**（`<li>…</li>`），因为它们在模板中位于 `<ul>` 内部；others 是 block 级 HTML。

```ts
interface StatusSnapshot {
  char_loc?: string; char_status?: string; system_status?: string;
  user_traits?: string; user_inventory?: string; other_characters_status?: string;
}
```

**链路（现状）**

```text
① 种子：initialStatusSnapshot(card, index) → 仅 index === 0 时读 card.mes_example，extractStatusSnapshot
   （注释：mes_example 的第一组示例状态即开场时状态）
② 最近状态：loadLatestStatusSnapshot(db,userId,sessionId)
   → chat_log where user + mode='chat' + session + role='master'，按 rowid 取最近 20 条
   → 由旧到新逐条 extractStatusSnapshot 并 merge（新的非空值覆盖旧的；等于 STATUS_FALLBACKS 的值在抽取阶段被 isStatusFallbackValue 过滤）
③ 本轮 priorSnapshot = loadLatestStatusSnapshot(...)（第二轮起不再无条件 merge initialStatusSnapshot(persona, 0)）
   → 只用于本轮 expandReplyMacros 的回填；不另存。index0 的种子已填在落库的 greeting 里，由 ② 抽到
④ 开场白：resolveGreetingText = deriveGreeting → merge(initialStatusSnapshot(card,index), opts.snapshot)
   → fillStatusPlaceholders → expandReplyMacros
⑤ 一轮回复写入 chat_log 后，下一轮的 ② 会从它里面抽新快照 —— 状态就这样「滚」下去
```

**设计要点 / 不变量**

- 纯函数核心（`lib/tavern/status.ts`）不依赖 DB/React，永不抛异常（try/catch 返回 `{}`）；DB 相关只在 `statusService.ts`。`cards.ts` 不反向依赖。
- 合并是**扁平、后者非空覆盖前者**（不是深合并）；空串/空格不算值。`mergeStatusSnapshots(...snapshots)` 不修改入参。同名标签/重复字段取「第一组」（每字段 `out[key] !== undefined` 就跳过）。
- `extractStatusSnapshot` 先从文本去 HTML 注释（真实卡末尾的模板注释不能参与匹配），再按同名标签「计数配对」找 `<li>` 块（支持嵌套）；每个 `<li>` 里找第一个 `<strong>` 作为标签，去掉标签/空白/尾部全半角冒号：
  - `地点`、`当前状态`、`系统状态` → 取该 li 中标签后的第一个 `<span>` 内容（空白折叠）；
  - `持有词条` → `user_traits`；`装备/物品`（兼容全角斜杠和 `物品/装备`）→ `user_inventory`：取该 li 中第一个 `<ul>` 的内部 HTML（保留 `<li>`）；
  - `<div id="stci_others_content">` → 取其配对 div 的内部 HTML → `other_characters_status`；
  - 值若只是 `{{...}}` 模板、空白，或等于该键的 `STATUS_FALLBACKS`（`isStatusFallbackValue` 过滤），都不算真实状态；匹配不到返回 `{}`。
- 渲染前**不**对快照做 HTML 消毒：快照可能包含内联 HTML 列表，渲染层统一 sanitize；写进提示词/DB 的是原字符串。extract 用正则扫描而不是 DOM parser，面对畸形 HTML 只保证不抛（测试覆盖），不保证语义完全正确。
- 缺失回填：六个键都有固定 `STATUS_FALLBACKS`（见 §4.2）。回填只发生在**输出侧**（开场白、模型回复）；提示词里的 `{{char_loc}}` 保留。
- `hasStatusData`、`STATUS_PLACEHOLDER_KEYS` 当前主要由测试使用；业务调用点用的是 extract / merge / fill 三件套。

**世界书动态状态（P1-2，第三轮；不是 StatusSnapshot）**

- 新表 `worldbook_session_state(session_id,user_id,entry_id,last_trigger_turn,sticky_until_turn,cooldown_until_turn,updated_at)`，PRIMARY KEY(session_id,entry_id)，INDEX(user_id,session_id)。`worldbookRuntime.ts` 的 `countSessionUserTurns` / `loadSessionWorldbookState` / `saveSessionWorldbookState`（事务 upsert、过期清理、每会话 500 条）/ `clearSessionWorldbookState`。
- `turn` = 本轮生成前该会话 `mode='chat'` 的 `role='user'` 消息数（0-based）；**删消息/回滚后按新计数自然重算**。`runChatConversation` 生成前 count/load → `activateWorldBook({messages,turn,state,random})` → 立即 `saveSessionWorldbookState`（LLM 失败也不重掷）。`ensureChatGreeting` 的空会话分支、`cycleChatGreeting` 成功后、`deleteSession`、`purgeMasterChatData` 都会清状态；单条消息删除不直接清表，靠 turn 重算（已知限制）。
- 只读调用：replyOptions 传当前会话 turn/state（不写回；其 probability 用默认 random）；image/jobs 有 sessionId 时读 turn/state，无 sessionId 走 turn 0 / 空 state。

**显式会话变量（P2-1，第四轮已实现；取代上面的规划草案）**

- **字段注册 / 归一**：`variables.ts` 定义 `VariableFieldDef / VariableContext / VariableKind = text | html-list | html-block`。内置六字段仍取 `STATUS_FALLBACKS`（`char_loc / char_status / system_status` 为 text；`user_traits / user_inventory` 为 html-list；`other_characters_status` 为 html-block）；`discoverVariableFields(card)` 扫描卡片文本字段（description / personality / scenario / first_mes / mes_example / system_prompt / post_history_instructions / creator_notes / alternate_greetings / character_book 条目内容等）中的 `{{key}}`（允许空白），跳过保留字与内置键/重复，新字段按字母序注册为 `source=card`、`kind=text`、`label=key`、fallback 空串，最多 64 字段。key 规则 `/^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/`；保留字（小写比较）`char,user,original,random,pick,roll,time,date,weekday,newline`；值 trim 后 ≤8000 字符；单次 patch ≤64，校验整笔全有或全无。`fillVariablePlaceholders` 单遍函数式替换、不递归；提示词 `onlyCustom:true` 只替换自定义字段（内置六状态仍走原输出侧回填）。
- **存储 / 迁移**：`chat_sessions.vars_revision INTEGER NOT NULL DEFAULT 0`；新表 `chat_session_variables(session_id,user_id,scope_master_id DEFAULT '',field_key,value,source,updated_at, PRIMARY KEY(session_id,scope_master_id,field_key))`；单聊 scope 恒 `""`，群聊为发言者 masterId。旧库 `migrations.ts migrateChatSessionVariablesScope` 检测缺列时事务重建表：保留旧行并补 `scope_master_id=''`，再建索引；DDL/schema 幂等。
- **服务语义（`variableService.ts`）**：`getOrMigrateSessionVariables` 以 `discoverVariableFields(card)` 为基础，并把已存但当前卡未声明的 key 补成 `source=card` 的 text 字段（防丢旧值）；首次为内置六字段补来源（有 chat_log 时取最近状态快照；无消息时取 `initialStatusSnapshot(card,0)`），仅写非空且非 fallback 的 `source='snapshot'`，同一 revision 幂等；`syncVariablesFromSnapshot` 在回复落库后只同步内置字段、不覆盖 `source='user'`，值真正变化才 revision+1；`applyUserVariablePatch` 以 `expectedRevision` CAS（冲突 409/ `conflict`），支持 `resetAll` 与单字段 reset，写入 `source='user'`，整笔校验后再写；`applyScriptVariablePatch` 供沙箱面板（已存 user 字段跳过，不覆盖也不 reset；source='script'；无实际写入不 bump）；`clearSessionVariables` 可按 scope 清或清整个会话全部 scope 并重置 revision。**resetAll 后下次加载若无行会重新派生内置值**（值来源=系统快照；自定义字段清空），这是已知语义。
- **API / UI**：`GET /api/chat/variables?sessionId=[&speakerId=]` 返回 fields/revision/values/sources（单聊 speaker 必须是 host；群聊 speaker 必须是 participant，缺省 host）；`POST` `{sessionId, expectedRevision, action?:'resetAll'|patches}`，冲突 409；`VariablePanel.tsx` 展示字段/来源，保存仅提交改动字段，支持全部重置；群聊可选择 participant 并按角色 scope 读写。
- **聊天集成**：`runChatConversation` 每轮按当前（发言者）scope 读取变量，传入 `buildChatPrompt`（自定义字段）、正则/回复 `expandReplyMacros`（全部字段）；回复落库后把抽取结果 `syncVariablesFromSnapshot`，下一轮生效；会话 / 房间相关清理调用 `clearSessionVariables`。原「最近 20 条快照」保留为迁移与模型同步输入，不再是唯一真源；固定六状态抽取仍存在。

### 3.7 扩展边界：什么可白名单，什么必须沙箱

| 扩展 / 能力 | 例子 | 现在（第四轮） | 边界 / 限制 |
| --- | --- | --- | --- |
| CC 数据字段、世界书条目、depth_prompt、raw 元数据 | description、character_book、extensions.depth_prompt | **已支持**（raw 只存 DB） | 仅数据、有类型校验；未知字段/元数据不进提示词/渲染 |
| 声明式宏 | random/pick/roll/time/date/weekday/newline | **已支持**（P1-4） | 纯字符串展开；无 eval；注入 RNG/时钟；单次展开、上限见 §4.7 |
| 正则脚本 | extensions.regex_scripts | **已支持声明式子集**（P1-3） | 无 JS 回调；保守静态 ReDoS 扫描 + 次数/长度上限；仍主线程同步，非形式化证明 |
| 额外 HTML / 内联 style | 状态栏 | **已支持内联 style 子集**（P1-1） | 仅数据白名单；sanitize 后过滤；无脚本/事件/危险协议 |
| 自定义 CSS（`<style>` + class） | 主题、布局、hover、CSS 变量 | **已支持作用域子集**（P2-4） | 仅提取完整 `<style>`；postcss AST + 属性白名单；只 `@media`；`[data-tavern-scope]` 隔离、class/CSS 变量重写；`>` 降级、无外部 url/position/animation；宽高仍无布局上限 |
| 交互控件 | `tavern-frame` / `tavern-iframe` 围栏块 | **已支持 iframe 沙箱子集**（P2-3） | Markdown 围栏→`TavernCardFrame` iframe：仅 `allow-scripts`、opaque origin、CSP 禁网、nonce + `event.source` 校验；仅 ready/send/setHeight/error；不持久化状态、无 CPU 超时 |
| TavernHelper / JS-Slash-Runner / MVU | 受支持 `extensions` 的卡内脚本 | **已支持受限沙箱**（P2-2，显式启用） | 只提取声明键、同步脚本、每卡 ≤16、源码 ≤100000 字符；hidden iframe→blob Worker，CSP/API 受限；`TavernSandbox` 小 API（getInput/setVariable/setVariables/patch/display/log）；非完整 TavernHelper/MVU，不自动每轮执行 |
| V3 assets / 远端图片 / CHARX | 卡内嵌图、外链 img、zip 卡 | **仍未支持**（仅 PNG 原图头像与 http(s) img） | 远端请求有隐私风险；不执行 SVG；CHARX 不解码；后续资产本地化/尺寸限制 |
| 群聊 / 多角色 | 角色组 / 多个参与者 | **已支持确定性 2–4 人**（P2-5） | 每用户轮一位发言者（自动轮转或显式 speaker）；各自世界书/状态/变量/记忆；host 卡 `group_only_greetings` 首条；群预算 4096；群聊脚本未接 scope，网页端不建群 |

**原则**：白名单只能扩「数据」，绝不因为一张卡需要就把 `script`、`iframe`、`style`、`on*` 加回 rehype-sanitize 的 schema。凡需要 **执行** 的东西，走单独组件 + 隔离环境 + 用户授权；它不能拿应用会话。

---

## 4. 落地清单（四轮合并）

以下为相对分支基线的兼容层改动；代码已提交并推送到 `feat/electron-desktop`（截至 `6812d2e`，文档另成提交）。**首轮（Phase 1）**是状态栏 / 状态 / 提示词接入（§4.1–4.5 的明细）；**第二轮（Phase 2）**见 §4.6；**第三轮（Phase 3）**见 §4.7；**第四轮（夜间）**见 §4.8。

**首轮（Phase 1）文件**

| # | 文件 | 改动 / 导出 | 作用 |
| --- | --- | --- | --- |
| 1 | `src/lib/tavern/inlineStyle.ts`（新） | `sanitizeInlineStyle(style: string): string` | 内联 style 白名单纯函数；逐声明过滤，无 DOM 依赖，SSR/客户端共用 |
| 2 | `src/components/MarkdownBody.tsx`（改） | `remarkRecoverStciHtml`、`rehypeSafeInlineStyles`、扩展的 `SCHEMA`、`Props` 透传 | `rehype-raw` → `rehype-sanitize`（扩展白名单）→ 自定义 style 过滤插件；components 透传 props/style；4 空格缩进状态栏恢复 |
| 3 | `src/lib/tavern/status.ts`（新） | `StatusSnapshot`、`STATUS_PLACEHOLDER_KEYS`、`STATUS_FALLBACKS`、`extractStatusSnapshot`、`mergeStatusSnapshots`、`fillStatusPlaceholders`、`hasStatusData` | 状态快照的抽取 / 合并 / 回填纯逻辑 |
| 4 | `src/server/tavern/statusService.ts`（新） | `loadLatestStatusSnapshot`、`initialStatusSnapshot`、`legacyGreetingText`、`resolveGreetingText` | 状态快照 DB 读取；mes_example 初始种子；旧文本兼容；开场白解析 |
| 5 | `src/server/tavern/cardCompat.ts`（新） | `extractDepthPrompt(card): DepthPrompt \| null` | 读 `extensions.depth_prompt`，归一 role/depth/prompt |
| 6 | `src/server/llm/prompts.ts`（改） | `expandReplyMacros(..., status?)`（第 4 参）；`buildExampleDialogueLayer`；`buildChatPrompt` 新增 mes_example 层 | 输出侧状态填充；mes_example 注入 |
| 7 | `src/server/llm/chatTurn.ts`（改） | 开场白解析/旧会话自动修复/换开场白；回复填充；depth_prompt 注入 | 把上面各层接进聊天管线 |
| 8 | `src/components/ChatText.tsx`（改） | 只改顶部安全注释 | 渲染行为未变（本来就会做 `{{...}}` 兜底清理） |
| 9 | `package.json` / `pnpm-lock.yaml` | 新增 `"rehype-raw": "7.0.0"`（精确版本） | 解析原始 HTML |
| 10 | 测试（新） | `tests/tavern/richHtml.test.ts`、`tests/tavern/status.test.ts`、`tests/llm/tavernCompat.test.ts` | 首轮 3 个专项；第四轮累计见 §6.1（相关专项 26 个 / 525 条；全量 80 文件 / 1114 条） |

### 4.1 安全富文本：落地的具体规则

- `MarkdownBody` 的插件数组顺序是 `remarkGfm, remarkRecoverStciHtml` → `rehypeRaw` → `[rehypeSanitize, SCHEMA]` → `rehypeSafeInlineStyles`。**这是唯一允许的解析路径**，没有 `dangerouslySetInnerHTML`。
- `rehypeSafeInlineStyles`：递归 hast，对每个元素的 `properties.style` 调 `sanitizeInlineStyle`；空串/非字符串 `delete style`。因此 style 过滤发生在 sanitize 之后，任何未被 sanitize 放行的标签不会留下。
- `remarkRecoverStciHtml(source)`：无语言 `code` 节点、value 匹配 `/^\s*<[a-zA-Z][^>]*\s+id\s*=\s*["']?stci_[a-zA-Z0-9_-]+/`（即**首标签**带 stci_ 命名的 id），**且**该节点的 `position` 对应原始 Markdown 片段以「空白 + <」开头（`^[ \t]*<`，确认是缩进代码块而非反引号/波浪线围栏）→ 才换成 `html` 节点，再走 rehypeRaw 与同一套 sanitize。**显式围栏代码块（即使无语言）** 与普通 4 空格缩进代码都不动（有测试锁定）。
- `SCHEMA` 在 GitHub 默认 schema 上：tagNames 去掉 input/picture/source、加入 §3.5 所列附加标签；strip 加入危险容器；`clobber` 去掉 id；`required = {}`；attributes 用**新的显式表**（不再继承默认 attributes）：全元素放行 style/title/lang/dir/stci_ id，a/img/details/ol/li/font/th/td/blockquote/q/del/ins 各有额外属性（详见 §3.5 与 §7.3）；协议 href http/https/mailto、src http/https。
- components：a/img/p/ul/ol/li/blockquote/h1..h6/code/pre/hr/table/th/td 都用 `withoutNode(props)` 去掉 hast 的 `node` 后展开 `{...rest}`，并 `mergeClassName` 保留内置 class —— 修复了旧组件只接 `{children}`、吞掉 `style`/`open`/`align`/`colSpan` 等属性的问题。`h1..h6` 仍然渲染为 `<p>`（不是标题标签，避免体积/层级），但样式与内容保留；`a` 强制 `target=_blank rel=noopener noreferrer`；`img` 缺省 alt=""。`details` 不在 components 覆盖列表里，`open` 原样透传到 DOM；`th/td` 另经 `splitTableCellProps` 把 hast 的 `vAlign` 转成小写 `valign` 并收窄关键字。
- `ChatText` 仍负责 lazy 加载与 memo；它的客户端 `{{...}}` strip 未改。

### 4.2 状态：抽取、合并、回填的落地行为

**六个键与固定 fallback**（`STATUS_FALLBACKS`，只读）：

| key | 含义 | fallback | 模板里的形态 |
| --- | --- | --- | --- |
| `char_loc` | 地点 | `未知` | 纯文本（可含行内标签） |
| `char_status` | 当前状态 | `暂无记录` | 纯文本 |
| `system_status` | 系统状态 | `暂无记录` | 纯文本 |
| `user_traits` | 持有词条列表项 | `<li>暂无词条</li>` | `<li>…</li>`，放在 `<ul>` 内 |
| `user_inventory` | 装备/物品列表项 | `<li>暂无物品</li>` | 同上 |
| `other_characters_status` | 在场其他人物 | `暂无其他人物` | block HTML（如多个 `div.character-entry`） |

**抽取**（`extractStatusSnapshot`，永不抛）：

1. 先去 HTML 注释（`<!-- [...] -->`），再找同名标签的配对块（用 `<tag\b[^>]*>` 计数栈，支持嵌套的 ul/li、div）。
2. 遍历每一个 `<li>`：取第一个 `<strong>`，去标签/压缩空白/去尾部的全角或半角冒号，得到标签。
3. `地点`、`当前状态`、`系统状态` 分别对应三个键：取该 li 中 `<strong>` 后的第一个 `<span>` 的内部 HTML，压缩空白、trim。列表标签 `持有词条` → `user_traits`；`装备/物品` 或 `物品/装备`（全角斜杠归一）→ `user_inventory`：取 `<strong>` 后的第一个 `<ul>` 的内部 HTML。
4. 同名值只取第一次出现的非空值；空串、**仅由 `{{...}}` 占位符构成**的值、以及等于该键 `STATUS_FALLBACKS` 的值（`isStatusFallbackValue`）都不算（模板/兜底不算真实数据）。
5. `other_characters_status` 只认 `id="stci_others_content"`（引号可有可无）的 div，按 div 配对取内部 HTML。没有再走 li 流程。
6. 没有命中返回 `{}`；畸形 HTML 不抛（有测试）。

`mergeStatusSnapshots(...s)`：从左到右、后者覆盖前者，**忽略 null/undefined/空白值**，不修改入参，键顺序固定。
`fillStatusPlaceholders(text, snapshot)`：只匹配六个键（精确、小写、无空格）`{{key}}`；有非空值就用值，否则用 fallback；**未知 `{{...}}` 原样保留**；用函数式 replacer，值中的 `$&`/`$1`/`$$` 按字面量写入。空文本直接返回。
`hasStatusData(snapshot)`：六个键有任一非空字符串即 true（工具函数，当前主要在测试里用）。`isStatusFallbackValue(key, value)`：判断值是否等于该键的兜底（简单字段先压缩空白再比，列表/块按 trim 比）；`extractStatusSnapshot` 在收值前用它过滤。

### 4.3 开场白、旧会话修复、mes_example、depth_prompt 的落地行为

**开场白解析**（`resolveGreetingText(card, masterName, index, { userName?, snapshot? })`）：

```text
deriveGreeting(card, name, index)   // 越界按既有规则钳到最后一个；过滤空串
 → mergeStatusSnapshots(initialStatusSnapshot(card, index), opts.snapshot)   // 调用方 snapshot 覆盖种子
 → fillStatusPlaceholders(greeting, snapshot)
 → expandReplyMacros(filled, name, userName)   // char/user → fill 兜底 → 清未知
```

`initialStatusSnapshot(card, index=0)` 只在 **index === 0** 时读 `card.mes_example` 并抽取；其他 index 返回 `{}`。`legacyGreetingText` 复刻旧版行为（只 `expandCardMacros` 后删 `{{...}}`），用于匹配旧库文本；它和 `resolveGreetingText` 都接受 `userName`（不传就是旧版的「你」）。caller 的 `userName` 来自 `getUserPersona(db).name`。

**旧会话自动修复**（`ensureChatGreeting`）：

- 新会话：`userName = getUserPersona(db).name`，按 index 0 解析开场白并插入：`resolveGreetingText(card, master.name, 0, { userName })`。
- 已有消息：**只有「还没有任何用户消息」** 才试修复。对每条开场白用 `greetingMatchesContent` 依次比三种历史形态：① 当前带 userName 的 resolve；② 上一版不带 userName 的 resolve（`{{user}}`→你，状态已填）；③ 旧版展开（`legacyGreetingText`，状态占位符被清）。取最早 master content 命中的 index i → `resolveGreetingText(..., i, { userName })` → 内容不同就 `UPDATE chat_log SET content`。只改这一条，重复调用幂等。
- 一旦会话有用户发言就不碰（不会改历史对白）。
- `greetingIndexOf`（同样走 `greetingMatchesContent`）识别这三种历史形态，保证旧会话换开场白 index 正确；`cycleChatGreeting` 用当前 userName 调 `resolveGreetingText` 插入下一条。修改冒险者名后旧开场白也能保持 index。
- 旧版 assistant 回复中被删掉的状态占位符**无法恢复**（C12）；`resolveGreetingText` 的 index>0 无初始种子，走 fallback。

**mes_example**（`buildExampleDialogueLayer`）：

- 若 `persona.sample_dialogues?.length` 为真，直接返回空串（`buildSampleLayer` 已负责样例，避免重复注入）。
- `mes_example` trim 后为空返回空串；否则返回 `「【角色样例（对话与叙事范例）】」 + expandCardMacros(example, masterName, userName)`。
- 在 `buildChatPrompt` 中的位置：`buildSampleLayer` 之后、`buildMemoryLayer` 之前（PHI 之前）。8 KB 样例原样注入，不截断；其中 `{{char_loc}}` 等六状态占位符**不填**（测试断言保留），由运行时快照和状态栏约定承担示例作用。

**depth_prompt**（`extractDepthPrompt` + `chatTurn`）：

- 仅读 `card.extensions.depth_prompt`。`prompt` 必须是非空字符串（最终 trim）→ 否则返回 `null`。
- `role` 只接受 `system`/`user`/`assistant`，否则 `system`；`depth` 必须 finite number → floor，再 clamp 到 `0..1000`；缺失/非法 → 默认 `4`。
- 展开 `{{char}}`/`{{user}}`（`expandCardMacros`）后：`system` → 追加进 `depthSystemParts`（最终 `fullSystemPrompt` 里，主 system prompt 之后、回复字数规则之前）；`user`/`assistant` → `inserts.push({ index: max(0, messages.length - depth), role, content })`。与 at_depth 世界书共用排序/插入（按 index 稳定插入）。`depth=0` 落在本轮 userMessage 之前、历史末尾；`depth=1` 落在最后一条历史之前。**仅聊天管线、仅本回合、不写回 DB**。

**回复回填**（`runChatConversation`）：

`priorSnapshot = loadLatestStatusSnapshot(db, userId, sessionId)`，在请求 LLM **之前**算（第二轮起不再 merge `initialStatusSnapshot(ctx.persona, 0)`）。回复文本走 `expandReplyMacros(text, …, priorSnapshot)` 后落库；空回复的占位句也走同一宏处理。新回复若带状态栏 HTML，下一轮 `loadLatestStatusSnapshot` 抽到它并覆盖旧字段（字段级部分更新：没写的字段继续继承）。`loadLatestStatusSnapshot` 查询：同 user、mode='chat'、同 session、role='master'，按 `chat_log.rowid` 倒序 limit 20，再由旧到新合并。**index0 的种子已在 `resolveGreetingText` 时填入并落库成 greeting**，所以下一轮仍能从它抽到；alternate 的 fallback 文本被 `isStatusFallbackValue` 过滤，不会被当快照。

### 4.4 验证记录（截至第四轮）

最终状态（2026-12-26，分支 `feat/electron-desktop` 已推送；代码提交至 `6812d2e`）：

```text
$ pnpm test   # 实际复跑 npx vitest run
 Test Files  80 passed (80)
      Tests  1114 passed (1114)

$ npx tsc --noEmit           → exit 0（本次复跑 TSC_EXIT:0）
$ pnpm build:next            → EXIT=0
Electron 生产构建 + 安装：/Applications/二周目协会.app
版本 2.0.0 (202612260316)；codesign --verify --deep --strict 通过
```

- 测试基线：651 → 696 → 848 → 850 → **1114**（80 测试文件）。第四轮关键文件当前合计 288 条：`tests/server/chatReplyLength.test.ts`（22）、`tests/tavern/scopedCss.test.ts`（43）、`tests/tavern/variables.test.ts`（16）、`tests/server/variableService.test.ts`（20）、`tests/llm/tavernVariables.test.ts`（7）、`tests/tavern/cardScripts.test.ts`（16）、`tests/tavern/scriptSandbox.test.ts`（26）、`tests/server/sandboxApi.test.ts`（22）、`tests/tavern/scriptSandboxBrowser.test.ts`（8）、`tests/tavern/iframeSandbox.test.ts`（45）、`tests/server/groupChat.test.ts`（11）、`tests/llm/tavernGroup.test.ts`（8）、`tests/server/groupApi.test.ts`（7）、`tests/tavern/cardFeatures.test.ts`（37）。全量 **80 文件 / 1114 测试通过**，`npx tsc --noEmit` 退出码 0。
- 第四轮覆盖：字数 1–4 档解析/规则/不传 `maxOutputTokens`、流式不 reset/不重试/最终静默 clamp；scoped CSS 选择器/class/变量/at-rule/拒绝与 SSR 安全；显式变量发现/回填/校验/持久化/revision/冲突/群 scope 迁移；脚本提取/沙箱协议/权限/执行/恶意探针；iframe 围栏解析/动作校验/CSP 文档与组件；群聊 2–4 人/轮转/显式 speaker/预算 4096/变量隔离/清理；报告同步 37 条与真实卡缩样。
- **真实 DB / 浏览器验收（第四轮记录）**：真实库临时副本迁移 `chat_group_participants`、`chat_session_variables.scope_master_id` 重建（旧行保留）与本轮相关新表/列；Chrome 真实沙箱脚本 8/8（合法 patch 落库、恶意探针被拒、`while(true)` 300ms 超时后 iframe/worker 清除、再次运行成功、权限关闭不执行）；真实浏览器 iframe 卡片验证 ready/send/setHeight/错误 nonce/伪造来源/未知动作拒绝与外链/父页访问失败；群聊临时 DB + Next 服务 + Playwright Chromium 33/33（创建/切换/徽标/发言控件/显式 speaker/VariablePanel scope/移除/删除/脚本禁用）；真实 DB 本体未改。
- **真实斗罗形态 fixture 最终 `analyzeCardSupport`**：findings 仅 `book-config-declared`（partial，count 3：scan_depth / token_budget / recursive_scanning 顶层声明）；supported = HTML 状态栏（安全渲染）、状态占位符（6 个）、作用域自定义 CSS（class / style 安全子集）、mes_example 样例注入、depth_prompt 深度指令、动态世界书（probability / 分组 / sticky / cooldown / delay）、备选开场白、system_prompt `{{original}}`。`extractCharacterBookConfig` 仍返回 `{scanDepth:null, tokenBudget:null, recursiveScanning:null}`（顶层只是声明，不自动套用）。
- 需要说明：以上最终数字来自第四轮提交后的本地复跑与构建/验收记录；真实 DB / 真实浏览器数据均为临时副本或独立测试服务，未改用户库。第三轮及以前的真实卡/迁移结论仍成立，行为以第四轮代码与 §4.8 为准。


### 4.5 仍未实现 / 已知边界（截至第四轮）

P1、P2 项均已有实现。尚未做（§5）与已知边界（§2.6 C17–C20）：V3 assets / CHARX；流式富文本；精确 token；regex worker/RE2 加固；每轮自动执行脚本。第四轮仔细边界：字数第 4 档仍受模型/接口输出上限；流式 1–3 档超长只静默收束最终成品（delta 不重发）；变量 resetAll 会回退派生内置值、revision 会话级；群聊每用户轮仅一位发言者、最多 4 人、UI 只能移除、网页端不建群、群聊脚本未接 scope；scoped CSS 子代 `>` 降级、无 `@supports/@keyframes`、无尺寸钳制；脚本沙箱仅手动运行、同步受限 API、非完整 MVU/TavernHelper、权限与 patch 非同一事务；iframe 无跨刷新状态/无 CPU 超时、自身可被 location/meta 导航出外链但 opaque origin 不能读 host。


### 4.6 第二轮（Phase 2）落地

> 历史阶段记录；其中报告顺序/字段为第二轮当时口径。最终口径已由第四轮同步（§4.8G、§7.16），全量验证见 §4.4。

| 区域 | 文件 | 内容 |
| --- | --- | --- |
| 世界书模型 / 激活 | `server/worldbook/core.ts` | `WorldBookConfig`；`WorldBookEntry` 新可选字段 `bookId / bookScanDepth / bookTokenBudget / bookRecursiveScanning`；`MAX_SCAN_DEPTH=100`、`MAX_TOKEN_BUDGET=8192`、`MAX_TOTAL_BUDGET=8192`、`clampScanDepth`、`clampTokenBudget`；扫描深度优先级与书桶预算 / 全局上限；递归三态；注释修正 |
| 持久化 / 迁移 | `server/worldbook/store.ts`、`server/db/{schema,ddl,migrations}.ts` | `world_books` 增可空列 `scan_depth / token_budget / recursive_scanning`；DDL + 幂等 ADD COLUMN；`WorldBook.config`；`getWorldBook`；`createBook(..., config?)`；`updateWorldBookConfig`；`extractCharacterBookConfig`；`replaceMasterBookFromCharacterBook` 返回 `{bookId, entries, config}`；list* 条目带书级元数据；`cloneFromMaster` 复制 config |
| 世界书 API / UI | `app/api/worldbook/route.ts`、`desktop/WorldbookPage.tsx`（+css）、`worldbook/worldbook.tsx` | GET `?bookId` / books 列表带 `config`；POST `updateBookConfig` 校验类型并返回；两套 UI 的「本书配置」卡：扫描深度 0–100、Token 预算 0–8192、递归扫描（默认/开/关 → null/true/false）、留空=默认、保存 / toast / 错误 |
| 导入兼容报告 | `lib/tavern/cardFeatures.ts`（新） | `analyzeCardSupport(rawCard): CardSupportReport {findings, supported}` 纯静态、不执行；`CardSupportSeverity = "partial" / "unsupported"`，`CardSupportFinding` 含 id/label/severity/count/detail/examples?；findings 固定顺序：regex-scripts → js-extensions → active-html → inline-css → unknown-macros → worldbook-dynamic → **book-config-declared** → ejs-template → unmapped-card-fields；supported 固定顺序：HTML 状态栏（安全渲染）→ 状态占位符（6 个）→ mes_example 样例注入 → depth_prompt 深度指令 → 世界书书级配置 → 备选开场白 → system_prompt `{{original}}`；examples ≤3 条、每条 ≤40 字 |
| 导入 API / UI | `app/api/masters/import/route.ts`、`ImportCardDialog.tsx`、`masters-desk/shared.tsx`、`masters/select.tsx`、`ImportTranslateDialog.tsx` | preview 保留 `rawCard` 并加 `support: analyzeCardSupport(rawCard)`（commit/旧字段不变）；桌面预览加「酒馆兼容检查」面板（通过绿提示 / findings 列 severity·label·count·detail·examples / 已适配）；网页 PendingImport 带 support 并传给翻译弹窗，无翻译路径保持原流程 |
| 一致性修复 | `server/llm/chatTurn.ts`、`lib/tavern/status.ts` | at_depth 世界书也 `expandCardMacros`；`runChatConversation` priorSnapshot 只取 `loadLatestStatusSnapshot`；新增 `isStatusFallbackValue`，`extractStatusSnapshot` 过滤等于 fallback 的值；`core.ts` 注释修正 |

**P1-1 口径**

- 自动读取**只**从 `character_book.extensions`；`character_book` 顶层的同名 spec 只是声明，不自动生效（真实斗罗卡顶层 50 / 500 / false，extensions 为空 → 导入 config 全 null）。原因：酒馆里 scan/预算实际是全局设置；若把顶层 500 当硬上限，默认能激活的 3 条会降到 1 条，比酒馆更差。
- 用户仍可在世界书「本书配置」手动设置任意合法覆盖（如 50/500/false；API `updateBookConfig` 同样生效）。
- 生效扫描深度：`@@scan_depth` > 条目 `extensions.scan_depth` > 书级 scan_depth > 默认 2。范围 0..100，floor；非有限数视为未设置。
- 预算：每书一个桶，桶上限 = `clamp(bookTokenBudget ?? 1500, 0, 8192)`；未传 `opts.budgetTokens` 时全局上限 = `min(桶预算之和, 8192)`，显式传入则 clamp(opts,0,8192)。显式 `budgetTokens` 只抬高全局上限，**不会**自动抬高单书桶（要更大单书预算需设书级 tokenBudget）。`ignore_budget` 绕过两层检查但仍计数。
- 递归：`opts.recursive === false` 全局禁用；否则 `bookRecursiveScanning !== false` 且未 prevent_recursion 才追加递归文本（最多 3 轮）。
- 导入报告把顶层声明列成 `book-config-declared`（partial）；`supported` 里的「世界书书级配置」只在 extensions 中确有三值之一时出现。

**P1-5 / P1-0 口径**：报告是静态提示、不阻断导入；检测器把 extensions 中的 config 记为 supported，把顶层声明记为 partial。新增报告字段通过 preview 返回，旧 commit 请求不变。fallback 值不再被抽取为快照，`priorSnapshot` 不再无条件合并 index0 种子；at_depth 世界书与 before/after、depth_prompt 同样展开 char/user 宏。

### 4.7 第三轮（Phase 3）落地

第三轮把剩余 P1 全部落地（历史阶段记录；卡片报告最终口径见 §4.8G/§7.16，最终验证见 §4.4）。代码位置 / 入口：

| 区域 | 文件 | 内容 |
| --- | --- | --- |
| 动态世界书模型 | `server/worldbook/core.ts` | `WorldBookEntryState`、`WorldBookEntryDynamics`、`readWorldBookDynamics`、`normalizeWorldBook{Probability,Duration,SelectiveLogic,Group,Priority}`、`DEFAULT_WORLD_BOOK_PROBABILITY=100`、`MAX_WORLD_BOOK_DURATION=1000`；`ActivateOptions.turn/state/random`；`ActivatedWorldBook.state` |
| 世界书会话状态 | `server/tavern/worldbookRuntime.ts`、`server/db/{schema,ddl}.ts` | `worldbook_session_state`（PK session_id+entry_id，INDEX user_id+session_id）；`countSessionUserTurns`、`loadSessionWorldbookState`、`saveSessionWorldbookState`（事务 upsert + 过期清理 + 每会话 500 条上限）、`clearSessionWorldbookState`；老库由 DDL `CREATE TABLE IF NOT EXISTS` 自动建 |
| 世界书编排 | `server/llm/chatTurn.ts` | 生成前 `countSessionUserTurns` + `loadSessionWorldbookState` → `activateWorldBook({...,turn,state,random: opts.worldbookRandom})` → 立即 `saveSessionWorldbookState`；`ChatConversationOptions extends ConversationOptions { worldbookRandom? }`；空会话开场白 / 换开场白成功 / 删会话 / 清会长聊天数据时 clear state |
| 正则脚本 | `lib/tavern/regexScripts.ts`（新）、`server/llm/chatTurn.ts`、`server/records.ts` | `extractRegexScripts`、`compileRegexScripts`、`applyRegexScripts`、`safeRegex`；`CardRegexScript` / `CompiledRegexScript` / `RegexScriptError`；prompt 侧作用在发送副本，display 侧只改 queryRecords 返回的 `content` |
| 常用宏 | `lib/tavern/macros.ts`（新）、`server/llm/prompts.ts`、`server/llm/chatTurn.ts`、`server/tavern/statusService.ts` | `MacroRuntime`、`expandTavernMacros`；`expandPromptMacros`；`expandReplyMacros` 第 5 参 `macroRuntime`；`ChatPromptContext.macroRuntime`；`buildCardSystemLayer` / `buildExampleDialogueLayer` 可选 runtime；`resolveGreetingText opts.macroRuntime`；`legacyGreetingText` **有意保持旧语义**（不展开 ST 宏） |
| 原始字段 / 元数据 | `server/cardImport.ts`、`server/masters.ts`、`server/worldbook/store.ts`、`server/translate.ts`、`server/db/{schema,ddl,migrations}.ts` | `ImportedCard.rawCard` / `specVersion`；`masters.card_raw_json`、`card_spec`、`card_spec_version`、`card_imported_at`；`world_books.source_meta_json`；`serializeCardRawForStorage`、`extractCharacterBookMeta`、`getWorldBookSourceMeta`；上限 2,000,000 字符（占位对象），旧行 NULL 不回填 |
| 测试（第三轮） | `tests/server/worldbookDynamic.test.ts` 47、`tests/llm/tavernDynamic.test.ts` 7、`tests/tavern/macros.test.ts` 27、`tests/llm/tavernMacros.test.ts` 15、`tests/tavern/regexScripts.test.ts` 35、`tests/llm/tavernRegex.test.ts` 7、`tests/server/cardMetaFidelity.test.ts` 14 | 新增 7 个专项 / 152 条；当时全量 68 文件 / 850 条（最终见 §4.4/§6.1） |

**P1-2 动态世界书语义（已实现；§2.2 为入口）**

- `turn` = 本轮生成前该会话 `mode='chat'` 的 `role='user'` 消息数（0-based，绝对回合号）；删消息 / 回滚后按新计数自然重算。`WorldBookEntryState = {lastTriggerTurn, stickyUntilTurn, cooldownUntilTurn}`。
- 普通触发写入：`lastTriggerTurn=turn, stickyUntilTurn=turn+sticky, cooldownUntilTurn=turn+sticky+cooldown`。
- **sticky**：`stickyUntilTurn >= turn` 直接激活（不看 key / 不掷概率，仍需 enabled 与预算，占组名额）；**不改写 state**（不延长 sticky、不重进 cooldown）。**cooldown**：sticky 结束后（`turn > stickyUntilTurn` 且 `turn <= cooldownUntilTurn`）不能再普通触发。**delay**：只有从未触发过（无 state）且 `turn < delay` 才跳过（constant 也不激活）。
- **probability**：默认 100，clamp 0..100；0 恒不过、100 恒过且**不调用** random；仅普通触发掷一次，各递归轮复用结果。`normalizeWorldBookDuration` 把 sticky/cooldown/delay 设为 0..1000 整数，非法值 0。**group**：通过筛选的候选按 priority 降序 → insertionOrder 升序 → id 升序，取第一个满足预算的（首选超预算 fallback 下一候选），同组每回合最多一个、跨递归轮保持。priority **仅**用于组内选择，不改变全局 insertion_order 顺序。
- **selectiveLogic**：只在 `selective` 且 secondaryKeys 非空时用：0 ANY / 1 NOT ANY / 2 NOT ALL / 3 ALL（默认 0，旧行为）。动态路径全部仍受桶预算 + 全局上限 + `ignore_budget` 约束，递归仍受原约束。`convertCharacterBook` 会在 extensions 缺失时把 entry 顶层的 6 个 dynamic 字段补进 extensions（extensions 已有值优先）。仍未实现：outlet / 向量化 / automationId。
- 持久化：`activateWorldBook` 返回完整 `state`；`saveSessionWorldbookState` 在同步事务里删掉不在 next 的旧条目、删除过期状态（`stickyUntil<=turn && cooldownUntil<=turn && lastTriggerTurn!==turn`）、upsert，并按最近触发保留每会话最多 500 条。`runChatConversation` 在激活后**立即**保存（LLM 失败也不重掷）。清状态位置：`ensureChatGreeting` 空会话分支、`cycleChatGreeting` 成功后、`deleteSession`、`purgeMasterChatData`；**单条消息删除不直接清表**，turn 按剩余 user 消息数重算（已知限制）。replyOptions / image/jobs 只读 state、turn（不写）；其 probability 用默认 `Math.random`，无 sessionId 的 darkScenes 走默认。

**P1-3 regex_scripts（声明式子集；已实现）**

- 只读 `extensions.regex_scripts`，最多 50 条。findRegex 支持 `/pattern/flags` 或裸 pattern（裸的非全局，只替换首次）；flags 仅 `g i m s u`。拒绝空 pattern、>200 字符 pattern、反向引用、lookaround、明显嵌套量词、`substituteRegex` 非 0、replaceString >20000、trimStrings >20 项 / 单项 >50 字符、无效正则；错误记入 `errors` 不抛。
- placement：1=user、2/6=assistant、5=world；缺失/空默认 [1,2]；system→world。范围：`markdownOnly` 仅 display、`promptOnly` 仅 prompt；两者同 true 时 markdownOnly 优先。`minDepth`/`maxDepth` 闭区间要求传数字 depth，否则该受限脚本跳过。`trimStrings` 对匹配与捕获组做**字面量**删除；替换模板手写支持 `$1..$99`、`$&`、`$$`，不执行 JS（未知捕获引用为空）。
- 上限：单次输入 >200k 直接跳过；单脚本最多 1000 处替换；输出总长 >500k 截断并停后续。`compileRegexScripts` 只编过校验的脚本；`applyRegexScripts` 按数组顺序执行。
- **提示词侧**：对 `fullSystemPrompt`（含 depthSystemParts 与字数规则）以 `scope=prompt,target=world,depth=null` 应用；对最终 messages（已插入 at_depth / depth_prompt、已 push 本轮 user）的 user/assistant 逐条应用，`target` 按 role、`depth = messages.length-1-i`（当前 user depth 0）。**只改发送副本**——DB 原文、activation 扫描输入、字数统计都不变；无有效脚本时逐字节不变（有测试）。
- **显示侧**：`records.ts queryRecords` 只变换返回的 `RecordItem.content`；DB 不改、`q` 搜索仍按原文。chat 模式按 `sessionId → masterId` 缓存编译脚本，quest 按行 masterId；`target` user/assistant；`depth = 本页 rows 倒序 index`（分页 / 轮询只有页内近似）；所有加载 `try/catch`，失败用原文。流式期间 `streamingReply` 仍是原文，完成后刷新经 queryRecords 变换。
- **残余风险（要明说）**：ReDoS 防护是保守静态扫描 + 长度 / 次数 / 输出上限，**不是形式化证明**（如 `(a|aa)+` 可能未覆盖）；正则仍在**主线程同步执行**，未引入 worker / RE2。

**P1-4 酒馆常用宏（已实现）**

- `expandTavernMacros(text, runtime?, cache?)` 支持：`{{random::a,b}}` / `{{random:a,b}}`（≤50 候选，注入 random，越界回退首候选）、`{{pick::…}}`（有 seed 时 FNV-1a 32bit(seed+"\0"+args) % n 确定性选择，无 seed 用 random）、`{{roll:1d6}}` / `{{roll:2d4+3}}` / `{{roll:1d20-2}}`（1..100 颗、2..1000 面、±1000；每颗调用一次 random）、`{{time}}`（HH:MM）、`{{date}}`（YYYY-MM-DD）、`{{weekday}}`（英文 Monday..Sunday）、`{{newline}}`（（输出换行符 `\n`）。宏名大小写不敏感，参数两端空白忽略。
- 上限与容错：单遍扫描，替换值不再解析；每次调用最多成功展开 64 个宏；输入 >200k 原样返回；非字符串返回空串；非法 / 超限保留原字面量不抛。`timeZone` 用 `Intl.DateTimeFormat('en-US',{...,hourCycle:'h23',weekday:'long'})`，非法时区 / 非法 now 回退本地时间或 `new Date()`。`{{trim}}` 等其它 ST 宏、EJS 仍未实现。
- 集成：`ChatPromptContext.macroRuntime?`；`createChatMacroExpander` 先 char/user 再 ST 宏，并在一次 `buildChatPrompt` 内用 `Map` 按宏字面量共享结果（同次提示词 random/roll 只求值一次）；所有层走它，`{{original}}` 先替换再展开。`expandPromptMacros(text,charName,userName?,runtime?)` 导出；`expandReplyMacros` 第 5 参追加 runtime（char/user → ST 宏 → status fill → 清未知）。`chatTurn` 的 at_depth 世界书与 depth_prompt 改用 `expandPromptMacros`；`statusService.resolveGreetingText opts.macroRuntime` 传入。`legacyGreetingText` 仍只做旧语义，用于识别旧开场白。

**P1-6 原始字段 / 元数据（已实现；§3.3 有字段清单）**

- `rawCard` / `specVersion` 随 preview 的 card 原样经前端回传 commit；`translateImportedCard` 用 `{...card, persona, characterBook}` 保留 `rawCard` / `specVersion`，`rawCard` 永远翻译前原文。oversize / 不可序列化按 §3.3 占位或 null，不抛。
- 只存 DB，不进 persona / 提示词 / 渲染。导入报告把这类字段列为「未参与提示词/渲染的 CC 字段」并说明已存档；旧已导入行 NULL，不自动回填。软删保留原始副本；无硬删路径；删除书会删书级 meta。
- **导入兼容报告已同步**：regex_scripts → supported「正则脚本（声明式子集）」、动态世界书 → supported；KNOWN_MACROS 加入 7 个常用宏（带参数按 head 识别）；unmapped-card-fields 标签改为「未参与提示词/渲染的 CC 字段」；findings 不再含 regex-scripts / worldbook-dynamic。

### 4.8 第四轮（夜间）：字数不限、流式修复与 P2 全量

提交 `6fd5a4e`（字数+scoped CSS+变量）、`e87e93c`（iframe+脚本沙箱）、`21b5cd7`（群聊+报告同步）、`6812d2e`（尾空行清理）。以下按模块记录最终行为；验证见 §4.4，限制见 §2.6 C17–C20。

#### A. 回复字数第 4 档「不限制」+ 流式不再从头重写

| 档 | key / name | rangeText | min–max | maxOutputTokens | unlimited |
| --- | --- | --- | --- | --- | --- |
| 1 | short / 轻聊 | 100–1000 字 | 100–1000 | 2048 | false |
| 2（默认） | medium / 标准 | 1000–2000 字 | 1000–2000 | 4096 | false |
| 3 | long / 长篇 | 2000–5000 字 | 2000–5000 | 8000 | false |
| 4 | unlimited / 不限制 | 不限字数 | 0–Infinity | null | true |

- `src/lib/chatReplyLength.ts`：`ReplyLengthTier = 1 | 2 | 3 | 4`；`ReplyLengthSpec` 新增 `unlimited: boolean`，`maxOutputTokens: number | null`；第 4 档 `{tier:4,key:'unlimited',label:'不限制',name:'不限制',rangeText:'不限字数',min:0,max:Infinity,targetMin:0,targetMax:0,maxOutputTokens:null,unlimited:true,hint:'不设字数上限，长短由剧情自然决定'}`。`parseReplyLengthTier` 接受 1/2/3/4 与带空白数字字符串，其它返回 null；新增 `isUnlimitedReplyLength`；`isReplyLengthInRange(4)` 恒 true；`buildReplyLengthRule(4)` / `buildReplyLengthRetryRule(4,n)` 返回空串。
- `chatTurn.ts`：1–3 档沿用 maxOutputTokens；第 4 档为 null，调用 `streamText/generateText` 时**完全不传** `maxOutputTokens` 字段（无应用层输出 token 上限，长度由模型/接口自身决定）；无 tier 的旧调用默认 8000 保持。第 4 档不追加字数规则、跳过全部字数校验/重试/clamp，长短均按原文落库；空回复仍走既有兜底占位句，绝不发 reset。
- `prompts.ts`：`buildR18PostRules(4)` 把旧的固定 2k–5k 长度建议替换为中性句「In-character reply length is unrestricted ... short or very long as the story demands」；第 4 档提示词不含固定 2,000 to 5,000、不含「【本轮回复字数】」规则/follow 旧规则；1–3 档与旧行为保持；chatTurn 仅规则非空才插入。
- **流式修复**：根因是此前越界/太短/超时自动重试会先 emit `reset` 清空已显示草稿再重推，最终 clamp 也 reset+重发。现在 `chatTurn.ts` **不发射任何 `reset`**（任务管线的 `conversation.ts` 在工具调用时 reset 的路径与聊天无关，未动）。有 `onEvent` 的流式聊天：1–3 档不再自动重试、不 reset；最终成品非空且超上限只对其静默按句末 `clampReplyToMax`（console.warn，不补 delta；已显示的早期 delta 可能仍是收束前原文，done.reply/返回/落库为收束后成品，前端 completion 用 data.reply 刷新落库消息）；太短/空接受原文（空走旧兜底）。无 `onEvent` 的非流式内部调用保留 1–3 档一次重试与最终 clamp 旧行为；第 4 档两者都跳过。
- UI / API：`ReplyControls.tsx` slider `max=4`、`aria-valuemax=4`、`REPLY_LENGTH_TIERS` 自动渲染 4 个 mark；`HomePage.css` 字数 mark 改 2×2 网格并允许换行，显示「不限制 · 不限字数」；Web 端无字数控件保持。`/api/chat/sessions` 校验错误文案与 `chat/types.ts` 注释更新为支持 1/2/3/4 档。

#### B. P2-4 scoped 自定义 CSS（已完成）

- 依赖：`postcss`（^8.4.49，实际 8.5.28）与 `postcss-selector-parser`（^6.1.4）加入 dependencies。
- 新 `src/lib/tavern/scopedCss.ts`：`CSS_SCOPE_ATTR='data-tavern-scope'`；`extractStyleBlocks`（保护三反引号/波浪线围栏、行内代码、HTML 注释/属性；大小写/多块；未闭合不抽取；单块或总计 >100k 丢弃并记 errors）、`hashScopeKey`（FNV-1a 32-bit，`tw`+8hex）、`makeScopedCss(rawCss, scopeId)`、`prefixClassToken/rewriteClassValue/scopeClassPrefix`、`SCOPED_CLASS_NAME_PATTERN=/^tw-[a-z0-9]{4,12}-[A-Za-z0-9_-]+$/`、`isValidScopeId`。常量：输入 100k、输出 200k、规则 500、每规则选择器 50、每规则声明 200、CSS 变量 fallback 300。
- 解析/清洗：postcss AST，语法错误整块丢弃；仅允许 `@media`（params 保守字符检查、嵌套规则同样 scope）；`@supports/@import/@font-face/@keyframes/@page/@charset/@namespace/@property/@layer/@scope` 等及 CSS nesting 规则拒/丢弃。声明属性复用内联 style 白名单（position/inset/z-index/transform/animation/transition/filter/background-image/pointer-events/behavior/content/url()/expression/!important/注释/控制字符等拒绝）。选择器用 selector-parser：`:root/html/body/:host/:global/未知伪类/反斜杠 escape` 丢弃；每个合法最外层选择器前缀 `[data-tavern-scope=<scope>]`（无引号 SSR-safe）；class 与 `:not/:is/:where/:has/nth-child(of)` 递归改 `.tw-<scope>-class`；允许的常见伪类/::before/::after 保留；作用域 CSS 变量 `--x` 与 `var(--x[,fallback])` 同步改 `--tw-<scope>-x`（fallback 递归 ≤4 层，无法引用宿主变量）。`makeScopedCss` try/catch 永不抛。
- SSR 安全：React 文本子节点渲染 `<style>` 会转义引号/尖括号成 HTML 实体而 `<style>` 是 raw-text 元素，故输出无引号属性选择器、CSS 字符串/带引号 attr 用 CSS 转义；子代组合器 `>` 降级为后代组合器（语义略宽，仍在 scope 内）。样式作为 React 文本放容器最前的 `<style>`，无 `dangerouslySetInnerHTML`。
- 集成：`MarkdownBody/ChatText` 新增可选 `scopeId`；容器固定为 `div.chat-md.break-words[data-tavern-scope]`；流程 extractStyleBlocks →（P2-3）splitTavernFrameBlocks → rehypeRaw → `rehypeScopeClassNames(scope)`（元素 className 只留合法并加前缀）→ rehypeSanitize（全局 className 仅允许 `SCOPED_CLASS_NAME_PATTERN`）→ rehypeSafeInlineStyles。未传 scopeId 按 strippedText+blocks 哈希稳定默认，传入则按 scopeId 哈希（SSR/客户端一致、无随机）。调用方给稳定 scope：桌面 HomePage master+sender、Web chat-home root+sender、RecordsPage master 映射，MasterCard 内容哈希。
- 已知限制：`>` 降级；`@media` 仅 classic；`@supports` 等拒绝；宽高仍可撑破容器；`:has` 等复杂选择器有性能成本（有数量上限、无单选择器复杂度预算）；FNV-1a 32-bit 极小碰撞可能；无外部资源通道（url 全拒）。

#### C. P2-1 显式会话变量 / 自动注册 / 变量面板（已完成）

- 核心 `src/lib/tavern/variables.ts`：`VariableKind=text|html-list|html-block`、`VariableFieldDef{key,label,kind,fallback,source:'builtin'|'card'}`、`VariableContext{fields,values}`、`BUILTIN_VARIABLE_FIELDS`（六键）、`RESERVED_VARIABLE_KEYS`（char/user/original/random/pick/roll/time/date/weekday/newline）、`normalizeVariableKey/Value`、`discoverVariableFields`、`validateVariablePatches`、`fillVariablePlaceholders`。上限：字段 64、key 32、value 8000、patches 64。
- 存储：`chat_sessions.vars_revision INTEGER NOT NULL DEFAULT 0`；新表 `chat_session_variables(session_id,user_id,scope_master_id DEFAULT '',field_key,value,source,updated_at, PK(session_id,scope_master_id,field_key))`；DDL/schema/迁移幂等。`migrateChatSessionVariablesScope` 在缺列时事务重建表并保留旧行（旧行 scope=''）。
- 服务 `server/tavern/variableService.ts` 与 API `/api/chat/variables`：见 §3.6 的字段/来源/乐观锁/迁移/冲突细节；`GET` 返回 revision/fields/values/sources；`POST` 支持整笔 patches 或 `resetAll`，409 `{code:'conflict',revision,state:{values,sources}}`；`VariablePanel.tsx` 展示/编辑/重置，保存只提交改动字段；桌面 composer「变量」按钮打开，群聊可按 participant 切换 scope。
- 集成：`ChatPromptContext.variables`、`createChatMacroExpander` 的 onlyCustom 替换、`expandPromptMacros` 第 5 参、`expandReplyMacros` 第 6 参；`runChatConversation` 每轮读取当前 scope 变量传入 prompt/reply，回复落库后 `syncVariablesFromSnapshot`；旧会话迁移由 `loadLatestStatusSnapshot` 或 `initialStatusSnapshot` 兜底。边界见 §3.6 / C19（resetAll 后内置可再派生、revision 会话级）。

#### D. P2-2 MVU / TavernHelper / JS-Slash-Runner 受限脚本沙箱（已完成，非完整 API）

- `src/lib/tavern/cardScripts.ts`：`extractCardScripts(rawCard)` 只读 extensions 明确声明键：`TavernHelper_characterScripts、TavernHelper_globalScripts、tavern_helper_scripts、character_scripts、scripts、tavern_helper.scripts`（data.extensions 与顶层 extensions 合并、镜像去重）；项可为 string 或 `{name?,content|script|code}`，enabled 等运行时标记被忽略（只 DB 权限决定）；不读普通文本/世界书/正则里的 script。上限单项 `MAX_CARD_SCRIPT_CHARS=100000`、每卡 `MAX_CARD_SCRIPTS=16`；`id='scr_'+fnv1a32(sourcePath+\0+name+\0+content)`（重复加后缀），`hash=fnv1a32(content)`。坏结构/循环/抛异常跳过不抛。
- `src/lib/tavern/scriptSandbox.ts`（纯协议）：`SANDBOX_CHANNEL='ngplus-script-sandbox'`、`VERSION=1`、32hex nonce。输入 `buildSandboxInput` 只带 charName、最近 ≤12 条 user/assistant（每条 ≤2000 字符）、字段表 keys、变量值（≤8000），总 JSON ≤60000；不含 userId/sessionId/apiKey/路径，超限时先丢旧消息再截 value/fallback/标签/字段。`buildScriptSandboxSrcdoc(nonce)` 用静态桥接 + CSP（`default-src 'none'`；`script-src 'unsafe-inline' blob:`；`worker-src blob:`；`connect-src 'none'`；`img-src 'none'`；`style-src 'unsafe-inline'`；`base-uri/form-action/frame-src/object-src 'none'`）。`buildScriptWorkerSource` 生成带随机 marker 的 Worker 源码，遮蔽/删除 fetch、XMLHttpRequest、WebSocket、EventSource、importScripts、indexedDB、caches、navigator、localStorage、sessionStorage、Function/eval、window/document/parent/top/self/globalThis/postMessage 等宿主面；用户脚本包 try/catch。
- 沙箱 API `TavernSandbox`（Object.freeze）：`getInput()`（深冻结只读，含 `messages`、`fields`、`values`、`charName`）、`setVariable(key,value)`、`setVariables(obj)`、`patch`、`display(≤2000)`、`log(≤20×500)`；string/number/boolean 转字符串截 8000，其它类型拒绝。仅同步执行，不等待 Promise/定时器；`validateSandboxResult` 校验 channel/version/nonce/type/ok、patches ≤16、key ≤64、value ≤8000、display ≤2000、logs ≤20×500、总 ≤60000、error ≤500，额外字段忽略，非法返回 null。
- `src/lib/tavern/scriptSandboxRunner.ts`（浏览器）：`runSandboxScript` 建 0×0 隐藏 iframe `sandbox='allow-scripts'`（绝无 allow-same-origin）、`referrerPolicy='no-referrer'`、srcdoc 静态桥接；只接受 `event.source===iframe.contentWindow` 且 nonce 匹配的结果；ready 后发 start（脚本/输入）；超时默认 2000ms、上限 5000ms；完成/超时/错误都移除 iframe（销毁 Worker）；返回 `{ok:false,error}` 不抛；非浏览器/非法长度立即失败；不传 host secrets。
- 服务 / 权限 / API：`scriptService.ts` 仅本人卡或官方卡（owner_id null）可见；新表 `tavern_script_permissions(user_id,master_id,script_id,enabled INTEGER DEFAULT 0,updated_at, PK(user_id,master_id,script_id))`，无行=关，默认关；`/api/chat/sandbox` GET `?masterId=&sessionId=` 返回脚本元数据（preview 前 200 字符，content 仅归属通过时给本机沙箱）与可选会话上下文；POST `setEnabled` 校验 scriptId 属于当前提取结果后写权限；POST `applyPatches` 校验 master/session/scriptId/显式 enabled/归属 + `expectedRevision` → 服务端 `applyScriptVariablePatch`（校验 ≤16 patches；已存 `source='user'` 字段跳过；实际写入才 revision+1；409 conflict；服务端**从不执行脚本**）。
- UI：`SandboxPanel.tsx`；HomePage「脚本」按钮与变量并排；面板显示每个脚本名称/来源路径/字符数/hash/预览、启用 checkbox、运行按钮和结果（patches/display/logs/耗时/跳过/错误，全部 React 文本）。运行前重新 GET 最新权限/会话 revision；未启用或变更则取消；只有 `result.ok` 且 patches 非空才 POST applyPatches；成功后下一轮生效；全部 skipped 显示提示；群聊时按钮 disabled 并说明暂不支持。
- 已知限制：**不做每轮自动执行**（只在面板显式运行，结果下一轮生效）；仅同步脚本；不是完整 TavernHelper/MVU API；权限检查与 patch 写入不在同一事务（存在极窄的并发关开关窗口）；无内存限额/运行历史；只在 Chrome 实测；群聊脚本 scope 未接线；服务端不执行 JS。测试环境注意：headless Chrome 在 about:blank setContent 创建 sandboxed srcdoc iframe 会触发 Chromium 的 FATAL site_instance 问题，测试改用本地 http 页面；应用自身为 http/Electron 源不受影响。

#### E. P2-3 沙箱 iframe 前端卡（`tavern-frame` 围栏，已完成受限子集）

- 新 `src/lib/tavern/iframeSandbox.ts`：`TAVERN_FRAME_CHANNEL='ngplus-tavern-frame'`、`VERSION=1`、nonce `/^[a-f0-9]{32}$/`、`MAX_FRAMES_PER_MESSAGE=4`、`MAX_FRAME_SOURCE_CHARS=120000`、高度 80–1200（默认 160）、`MAX_SEND_TEXT=2000`、`MAX_ERROR=200`、`MAX_TITLE=80`、`TAVERN_FRAME_ACTION_EVENT='ngplus:tavern-frame-action'`。`splitTavernFrameBlocks(text)` 只识别完整闭合的 Markdown 围栏块（行首 ≤3 空格 + 三反引号或波浪线，info 首 token 大小写不敏感 `tavern-frame` / `tavern-iframe`）；未闭合/普通代码/行内代码/4 空格缩进不识别；超长源码或第 5+ 块不渲染并原位显示安全提示（errors 记因）；无 frame 返回单段原文，不抛。
- `validateFrameAction(raw, expectedNonce)`：plain object；channel/version/nonce 严格等；`type` 或同义 `kind`；白名单动作 `ready / send / setHeight / error`；send.text trim 后 1..2000；setHeight 有限数、round、clamp 80..1200；error.message ≤200；未知字段忽略；非法 null。
- `buildTavernFrameSrcdoc({source,nonce,title?})`：非法 nonce/source 返回静态错误文档不回显；正常文档 head 第一项 CSP：`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'; manifest-src 'none'`。静态桥在用户 source 前，只暴露 frozen `window.TavernFrame={send(text≤2000), setHeight(round 80..1200)}`；桥先发 ready（含 channel/version/nonce/type）；只接受 `event.source===window.parent` 且 channel/version/nonce 正确、type hostReady 的消息；捕获 error/unhandledrejection 发 error；拦截 click 的非 # 链接、submit、meta refresh（常规覆盖，见限制）；用户 source 原样放 body（仍受 sandbox+CSP），不把 source/input 插入桥脚本。
- 新 `src/components/TavernCardFrame.tsx`：SSR-safe `TavernCardFrameView({source,nonce,title,height,onAction?,iframeRef?})` 只有合法 nonce 才输出 iframe，`sandbox='allow-scripts'`（仅此 token，绝无 allow-same-origin/allow-top-navigation/allow-popups/allow-forms/allow-modals/allow-downloads）、`referrerPolicy='no-referrer'`、srcDoc、title 截断、宽度 100%/边框 0/高度 clamp。默认 `TavernCardFrame` 在 SSR/首帧渲染 data-tavern-frame-placeholder，挂载后 useEffect 用 `crypto.getRandomValues` 生成 32hex nonce 才渲染 iframe；每次挂载/source 变更新 nonce；window message 只认 `event.source===iframe.contentWindow` 且 nonce 正确（不按 origin='null' 放行）；ready 更新状态，setHeight 更新高度，error 记录；只有合法 send/error 交 onAction 并派发 window CustomEvent；卸载清理；不传 host secrets。
- MarkdownBody 集成：extractStyleBlocks → splitTavernFrameBlocks → 剩余 Markdown 原管线；frame 段渲染 `TavernCardFrame`，源码不进入 markdown/sanitize；`ChatText` 新增可选 onFrameAction 透传；桌面 HomePage 与 Web chat-home 订阅 ngplus:tavern-frame-action，只会接受已校验的 `kind='send'` 字符串并调用当前聊天 send。
- **已知限制**：iframe 内不做跨刷新/切会话状态持久化（由 host/变量自行处理）；无 CPU/执行超时（卡住的 frame 仅自身卡）；setHeight 无频率限制；不认原始 `<iframe>`/script HTML（仍 strip）；CSP `navigate-to` Chromium 不支持，卡片脚本直接 `location.href` 或解析期 meta refresh 可能让 iframe 自身导航到外链（但 opaque origin 读不到 host，top 跳转/popup 被 sandbox 挡，无 host 数据泄露）；click/submit/meta 拦截仅覆盖常规；图片/字体允许 `data:`（有意）。Chrome 159 实测：ready/send/setHeight/错 nonce/伪造来源/未知动作拒绝，parent.document/localStorage/eval/window.open/top.location/alert/fetch/Worker/外链 img、script、css、frame 失败；inline script/style/data img 正常。

#### F. P2-5 多角色群聊（确定性版本，已完成）

- DB：新表 `chat_group_participants(session_id,user_id,master_id,position,created_at, PK(session_id,master_id))` + INDEX(user_id,session_id)（DDL/schema 幂等）；只有群会话有行，`chat_sessions.master_id` 是 host 发起者。`chat_session_variables` 新增 `scope_master_id TEXT NOT NULL DEFAULT ''` 并把 PK 改为 (session_id,scope_master_id,field_key)，迁移重建并保留旧行（见 §4.8C / §3.6）。
- 新 `src/server/tavern/groupChat.ts`：`MIN_GROUP_PARTICIPANTS=2`、`MAX_GROUP_PARTICIPANTS=4`、`GROUP_WORLDBOOK_BUDGET_TOKENS=4096`；`isGroupSession / listGroupParticipants / createGroupSession / updateGroupParticipants / pickGroupSpeaker` 等。创建：host 必须为当前 chat master 且本人角色未归档，参与者 = host + 1..3 名其它本人 masters（去重、总数 2..4），默认标题「群聊」截 40；不落 host 的 first_mes，若 host 卡有 `group_only_greetings` 则用第一条经 `expandReplyMacros` 生成首条 master 消息（role=master、masterId=host）；无则无消息。`pickGroupSpeaker` 按 position 轮转：取本会话最近一条 master 消息的 masterId，在其后找下一位 participant，否则首位；显式 speakerId 优先。
- 更新/移除参与者：整笔校验（新表必须含 host 且 2..4），事务重排 position；移除者清其 scope 变量、该 session 该 master 私有记忆、其专属世界书条目的 `worldbook_session_state`；历史消息保留；共享世界书条目保留。`deleteSession`/相关清理清参与者、全部 scope 变量（重置 varsRevision）、世界书/记忆；`purgeMasterChatData` 还移除该 master 在别的 host 群中的参与行与 scope。群聊 greeting 与单人互斥：`ensureChatGreeting` 群聊直接 return；`cycleChatGreeting` 群聊拒绝；`chatGreetingOptions` 群聊为空。
- `chatTurn` 发言隔离：`ChatConversationResult.speakerId/speakerName`（单聊=host）；`ChatConversationOptions.speakerId?`；群聊先定 speaker（显式必须是 participant，否则写库前抛 `GroupSpeakerError` → 400「未知发言人」）；`loadChatPromptContext(db,user,session,speakerId)` 取该发言者卡片/名字/记忆，`listWorldBookEntries(user,speakerId)` 只用其世界书；群聊才传 `budgetTokens=4096`（群世界书全局帽，单聊旧语义）；`loadLatestStatusSnapshot(...,{masterId:speakerId})` 按发言者过滤；变量 `getOrMigrateSessionVariables` 用 speaker scope；提示词/正则/回复宏 `charName`/persona 均取 speaker；回复落库 `masterId=speakerId`、记忆与状态同步归 speaker；单聊 speaker=session.masterId、scope=''、行为不变。records 显示 regex 优先用记录 `masterId`（发言人），无则回退 session host；sender 名按记录 masterId 解析。
- API / UI：`/api/chat/group` GET `?sessionId=` 返回 title/masterId(host)/isGroup/participants；POST `create`（hostMasterId+participantIds+title?，host 必须当前 chat master，2..4）、`updateParticipants`（整表、含 host、2..4）、`delete`；未知 action/越权/不存在返回 400/404 中文 error。`/api/chat` POST 支持可选 `speakerId`（群聊必须 participant，单聊必须 host，否则在 pending/LLM 前 400）；done/结果带 speakerId/speakerName。`/api/chat/variables` 支持 speakerId，未传默认 host；沙箱 API 未接群 speaker scope。`GroupChatDialog.tsx` 支持创建群（选 1–3 人、标题、搜索、host 固定不可取消）及管理（显示 host Badge、移除成员、剩余 <2 时禁用、删除二次确认）；HomePage 聊天区「群聊」按钮、会话列表 isGroup 徽标/参与者、composer 上方「本轮发言」选择（自动轮转/指定参与者/成功后复位）、群聊隐藏换开场白并禁用脚本按钮；`VariablePanel` 群聊显示参与者选择并按 scope 重载（防过期响应）、标明正在编辑的角色；Web chat-home 仅 done 用 speakerName 显示发送者，不提供群聊创建/管理。
- **已知限制**：群会话归属 host 当前 chat master 的列表；每用户轮只有一位发言者（不是多角色自动接力）；最多 4；`group_only_greetings` 只取 host 第一条；移除者历史消息保留展示但不能发言，UI 不能加回（API updateParticipants 可整表）；网页端无群创建/管理；群聊脚本沙箱/自动变量作用域未接；vars_revision 仍是 session 级；所有角色共享用户 persona，群世界书全局 4096 token；世界书动态状态表仍按 entryId 全局，移除角色时清其专属条目状态。

#### G. 导入兼容报告同步（cardFeatures，第四轮）

- `src/lib/tavern/cardFeatures.ts`：合法自定义 `{{key}}` 不再计 unknown-macros，supported 加「自定义会话变量（自动注册）」；安全的 class/style/作用域 `<style>` 不再误报 inline-css，supported 加「作用域自定义 CSS（class / style 安全子集）」（仅危险 CSS 形态保留 inline-css partial，detail/上限按代码）；`tavern-frame/tavern-iframe` 围栏进 supported「沙箱 iframe 前端卡（tavern-frame 代码块）」且围栏内不误算 HTML/CSS/EJS；受支持 extensions 脚本声明键 → supported「隔离脚本沙箱（需显式启用，受限协议）」，其它未知 JS/普通 script/on* 仍 js-extensions/active-html；`group_only_greetings` 不再 unmapped，存在时 supported「群聊专用开场白」；真正未映射只 nickname/assets/未知顶层字段，说明已存档但不进提示词/渲染。
- supported 顺序固定：HTML 状态栏（安全渲染）→ 状态占位符（6 个）→ 自定义会话变量（自动注册）→ 作用域自定义 CSS（class / style 安全子集）→ 沙箱 iframe 前端卡（tavern-frame 代码块）→ mes_example 样例注入 → depth_prompt 深度指令 → 世界书书级配置 → 动态世界书（probability / 分组 / sticky / cooldown / delay）→ 正则脚本（声明式子集）→ 隔离脚本沙箱（需显式启用，受限协议）→ 酒馆常用宏（random / pick / roll / time 等）→ 备选开场白 → 群聊专用开场白 → system_prompt `{{original}}`。
- findings 顺序固定：js-extensions → active-html → inline-css → unknown-macros → book-config-declared → ejs-template → unmapped-card-fields。新增了 P2 相关用例，`tests/tavern/cardFeatures.test.ts` 最终 **37 条**。

---





## 5. 路线图：已完成的 P1/P2 与仍待做

原则：**先修数据契约缺陷与可见性，再补声明式语义，最后才做沙箱。** 不要把「执行卡内 JS」当作兼容普通卡的捷径。

**截至第四轮（2026-12-26）：P1 全部完成（§4.6/§4.7），P2-1 显式变量 / P2-2 受限脚本沙箱 / P2-3 iframe 前端卡 / P2-4 scoped CSS / P2-5 确定性群聊全部落地（§4.8）。** 这些已移出未完成路线图；已有实现的边界在 §2.6 C17–C20 与 §4.8。

### 仍待做 / 后续加固（P2 其他，按需）

- **V3 assets / CHARX**：zip / 内嵌素材安全解码（zip 炸弹上限、MIME 白名单、SVG 不 inline、尺寸/磁盘配额、头像/背景走 saveAsset）；CHARX 仍不支持，V3 assets 仍未导入。
- **流式富文本**：桌面端流式仍显示纯文本，完成落库后再 ChatText 渲染；若做逐帧富文本需容忍未闭合 HTML 且每帧 sanitize，带断流回滚验收。
- **token 精确计算**：预算仍用 `ceil(chars/2)` 粗估；若要严格预算，引入 tokenizer 并保留粗估兜底。
- **regex 安全加固**：P1-3 仍是保守静态 ReDoS 扫描 + 长度/次数/输出上限，主线程同步执行；后续用 worker 超时或 RE2 兼容引擎消除残余风险。
- **脚本沙箱自动化 / 完整 API**：当前仅桌面 SandboxPanel 手动运行、同步脚本、受限 TavernSandbox API，不自动每轮执行，非完整 TavernHelper/MVU；群聊脚本 scope 未接、权限与 patch 非同一事务、无内存限额/运行历史。
- **群聊增强**：当前确定性 2–4 人、每用户轮一位发言者、UI 仅移除成员（API 可整表更新）、网页端不建群；可后续做加入/管理 UI、更多参与者、多角色接力与 group scope revision。
- **iframe / CSS 加固**：frame 无状态持久化/CPU 超时；自身 location/meta 导航未完全拦（opaque origin）；scoped CSS 可进一步保留 `>` 精确语义、支持 `@supports`、加布局/复杂度预算；宽高仍无钳制。
- **其他长期**：网络图片代理/域名策略、尺寸钳制、状态抽取更泛化的标签（当前六内置标签仍写死）、旧回复缺失占位符恢复。

---


## 6. 测试与验收策略

### 6.1 当前已有的自动化覆盖

| 文件 | 数量 | 方式 | 覆盖 |
| --- | --- | --- | --- |
| `tests/tavern/richHtml.test.ts` | 18 | vitest；`renderToStaticMarkup` 做 **SSR** | style 白名单/拒绝面；真实形态多行状态栏（details + 内联 style）；4 空格恢复；普通/围栏代码回归；script/事件/协议/表单/className/id 限制；安全属性透传；常规 Markdown 回归 |
| `tests/tavern/status.test.ts` | 17 | 纯函数 | 六键提取（嵌套 li/ul、CRLF、属性顺序、全半角冒号、标签在 strong 外、首组优先、纯占位符不算、畸形 HTML）；merge last-wins；fallback；`$&` 字面量；真实 first_mes 填完无 `{{` 残留；**fallback 过滤（isStatusFallbackValue）** |
| `tests/llm/tavernCompat.test.ts` | 17 | DB + `ScriptedModel` 的集成测试 | 首条开场白用 mes_example 种子填满；alternate fallback；旧版文本修复与 index；回复占位符填充/继承；mes_example 注入与优先级；depth_prompt 边界值 + 各 role 注入；opts.snapshot 覆盖；越界 index；userName 进入开场白/修复/index（含上一版无 userName 的 resolved） |
| `tests/server/worldbookConfig.test.ts` | 29 | DB + 纯函数 + API | 常量/clamp、extensions/顶层区分、createBook/更新/条目元数据、迁移、扫描深度优先级、桶预算 + 全局上限 + ignore_budget、递归三态、GET config / updateBookConfig / cloneFromMaster 复制 |
| `tests/tavern/cardFeatures.test.ts` | 37 | 纯函数 | findings/supported 固定顺序与计数、P2 同步（自定义变量、scoped CSS、iframe 围栏、受支持脚本、group_only）、KNOWN_MACROS 带参宏名识别、危险 CSS/未知 JS 仍报、V1/V2 兼容、真实斗罗缩样/book-config-declared |
| `tests/server/chatReplyLength.test.ts` | 22 | 纯函数 | 1–4 档规格/解析/范围、不限档、规则与重试文案、maxOutputTokens |
| `tests/tavern/scopedCss.test.ts` | 43 | 纯函数 + SSR | style 块提取/围栏保护、选择器/class/CSS 变量重写、@media 与拒绝 at-rule、危险声明/escape、输入/输出/数量上限、SSR 字符安全 |
| `tests/tavern/variables.test.ts` | 16 | 纯函数 | 内置六字段、自动发现/保留字/排序上限、key/value 归一、整笔 patch 校验、占位符替换（onlyCustom/all） |
| `tests/server/variableService.test.ts` | 20 | DB | getOrMigrate、snapshot→model 同步、user/script 来源、revision CAS/409、resetAll、群 scope 迁移/清理 |
| `tests/llm/tavernVariables.test.ts` | 7 | DB + `ScriptedModel` | ChatPromptContext 变量、prompt 仅自定义替换、reply 全字段、greeting 变量、无 variables 旧行为 |
| `tests/tavern/cardScripts.test.ts` | 16 | 纯函数 | 声明式脚本键提取/合并/去重、格式/id/hash、单项/数量上限、坏输入不抛 |
| `tests/tavern/scriptSandbox.test.ts` | 26 | 纯函数 | 沙箱输入裁剪/敏感信息剔除、CSP 文档/Worker 源码遮蔽、结果与动作校验、nonce、API 限制 |
| `tests/server/sandboxApi.test.ts` | 22 | DB + API | 权限默认关/启用、归属/官方卡、脚本存在校验、applyPatches 整笔校验/CAS/409/user 字段跳过、上下文 |
| `tests/tavern/scriptSandboxBrowser.test.ts` | 8 | 浏览器（真实 iframe/Worker） | 合法 patch 落库、恶意探针拒绝、同步死循环超时清理、再次运行、权限关闭不执行、规模/伪造消息拒绝 |
| `tests/tavern/iframeSandbox.test.ts` | 45 | 纯函数 + SSR | 围栏提取/未闭合/数量/大小、action 与 nonce 校验、srcdoc CSP/桥接、XSS/转义、TavernCardFrame 输出 |
| `tests/server/groupChat.test.ts` | 11 | DB | 创建校验/参与者、group_only greeting、轮转/显式 speaker、移除清理/history 保留、预算常量、删除/清数据 |
| `tests/llm/tavernGroup.test.ts` | 8 | DB + `ScriptedModel` | 群聊 speaker 卡片/世界书/状态/变量/记忆隔离、群预算、group greeting、单聊回归 |
| `tests/server/groupApi.test.ts` | 7 | DB + API | group GET/create/update/delete、speakerId 校验与持久化、变量 speaker 切换/越权 |
| `tests/llm/tavernConsistency.test.ts` | 4 | DB + `ScriptedModel` | at_depth 宏一致；fallback 不再回灌、alternate 不串 index0 种子；index0 种子仍能续用；新真实状态覆盖旧字段 |
| `tests/server/worldbookDynamic.test.ts` | 47 | 纯函数 + DB | 动态字段归一、sticky/cooldown/delay/probability/group/selectiveLogic 语义、预算/递归交互、会话状态与清理 |
| `tests/llm/tavernDynamic.test.ts` | 7 | DB + `ScriptedModel` | 会话 turn 计数、状态落库、LLM 失败不重掷、开场白/换开场白清状态、只读调用方 |
| `tests/tavern/macros.test.ts` | 27 | 纯函数 | random / pick / roll / time / date / weekday / newline、上限、非法字面量、seed / timeZone 注入 |
| `tests/llm/tavernMacros.test.ts` | 15 | 集成 | expandPromptMacros、一次提示词内缓存、prompt / reply / greeting 集成 |
| `tests/tavern/regexScripts.test.ts` | 35 | 纯函数 | 提取/编译/安全校验/颗粒度、placement、promptOnly/markdownOnly、depth、trim、替换模板、上限 |
| `tests/llm/tavernRegex.test.ts` | 7 | DB + `ScriptedModel` | prompt 侧 system/messages 副本变换、原 DB/扫描不变；display 侧 records 变换、q 搜原文、流式原文 |
| `tests/server/cardMetaFidelity.test.ts` | 14 | DB | rawCard / specVersion 原样保留、大卡占位、不可序列化 null、翻译保留、source_meta_json、旧行为 |

本表兼容/第四轮相关专项合计 **26 个 / 525 条**（第三轮 13 个 / 247 条中 cardFeatures 由 10→37，第四轮新增 13 个文件 / 251 条：22+43+16+20+7+16+26+22+8+45+11+8+7；不含其它 54 个非本表既有文件）。全量 **80 文件 / 1114 测试通过**（2026-12-26 复跑）；`npx tsc --noEmit` 退出码 0，`pnpm build:next` EXIT 0（§4.4）。这些测试覆盖截至第四轮的已落地能力。

### 6.2 测试分层（以后每项都用这一套）

| 层 | 目的 | 做法 / 工具 |
| --- | --- | --- |
| 纯函数单测 | 规则可枚举、无 IO、快 | `sanitizeInlineStyle`、`extractStatusSnapshot`、`fillStatusPlaceholders`、`extractDepthPrompt`、`parseDecorators`、`activateWorldBook`、`extractCharacterBookConfig`、`analyzeCardSupport`、`expandTavernMacros`、`compileRegexScripts` / `applyRegexScripts`、`readWorldBookDynamics`、`discoverVariableFields` / `fillVariablePlaceholders`、`makeScopedCss` / `extractStyleBlocks`、`extractCardScripts`、`buildSandboxInput` / `validateSandboxResult`、`splitTavernFrameBlocks` / `validateFrameAction`、`buildReplyLengthRule` 都是纯函数。表驱动写合法/边界/非法三列；断言不抛、不修改输入 |
| SSR 安全 | 确认「字符串最终没变成可执行 HTML」 | `renderToStaticMarkup(<MarkdownBody text=…>)`（Node，不需要 DOM）。对输出再解析/断言：无 `<script`/`on*=`/`javascript:`/`style="position`；同时断言该留的元素还在（避免「全删光」被误认为安全）。当前 richHtml 用的就是这个模式 |
| DB / 集成 | 跨层行为、种子、会话隔离 | 现有 `createTestDb` + `ScriptedModel`（`tests/llm/helpers.ts`）；真实 SQLite in-memory；断言 DB 文书与 LLM 收到的 system/messages。**不要 mock 掉 sanitize 或宏替换** |
| E2E / 视觉 | 真浏览器里的排版、折叠、流式 | 按仓库现有 Playwright/Electron QA 方式（`scripts/qa-*.mjs` + mock OpenAI 模型）：导入缩样卡 → 看状态栏折叠展开 → 发送 → 新状态出现 → 换开场白 → 刷新旧会话；第四轮补充真实 Chrome 沙箱脚本/iframe 与 Playwright 群聊场景（临时 DB + Next 服务） |
| 静态 / 构建 | 类型、依赖、打包 | `npx tsc --noEmit`；`pnpm test`；`pnpm build:next`（或项目发布的构建链）。依赖升级后确认 SSR/客户端两种 bundle 都能解析 `rehype-raw` 与纯函数模块 |
| 性能 / 预算 | 大卡不拖慢/不撑爆 | 285 条 worldbook 的 `activateWorldBook` 计时；一次 `buildChatPrompt` 后统计字节/token 估算；固定输入建基线，CI 阈值（回归 >2× 或超上限即失败）。不要只看「测试通过」 |
| 迁移 | 老 DB / 老会话 | 如果 P1/P2 加列/表：schema + 幂等 DDL + 迁移测试；旧数据按默认配置继续可用；不得清空既有会话 |

**安全负例语料**（加入表驱动，永远断言不出现在输出里；同时断言无害兄弟节点保留）：

```text
<script>alert(1)</script>                 <img src=x onerror=alert(1)>
<svg onload=alert(1)>                      <iframe src=…>
<style>body{display:none}</style>          <a href="javascript:alert(1)">
<a href="data:text/html,…">                 <img src="data:image/svg+xml,…">
<div style="position:fixed;inset:0">        <div style="z-index:99999">
<div style="background:url(https://evil)">  <div style="width:calc(1px + 2px)">
<div style="--x:red;color:var(--x)">        <div style="width:expression(alert(1))">
<div style="color:red!important">           <div id="body" class="fixed">
<form><input value=x></form>                <meta http-equiv=refresh …>
```

### 6.3 真实卡 fixture 与回归

- 仓库里不要放未授权的整卡全文。当前单测使用的是**结构等价缩样**（状态栏结构与样式相同，字段文案缩量）。保留这条路：优先提交「最小复现结构」的 fixture，并标注来源（哪张卡、哪段结构、为何最小）。
- 若要拿整卡当回归：放 `tests/fixtures/tavern/` 前先确认授权/许可；否则放本机 `data/` 或脚本参数，只作为本地手测，不提交。要断言的是结构、数量、宏和最终 DOM 语义，而不是抄录全文。
- 建议 fixture 至少 4 类：
  1. **斗罗卡缩样**：真实状态栏层级 + 内联 style + 6 占位符 + 4 空格缩进；mes_example 第一组是真实值。
  2. **无状态栏/普通 Markdown 卡**：确认回归不受影响；含代码块、表格、任务列表、链接。
  3. **恶意/畸形卡**：所有 §6.2 负例 + 未闭合标签 + 超长 style + 只在注释中的模板 + 仅 `{{...}}` 的值。
  4. **ST 进阶特性卡**：有 character_book 书级配置、probability/group/sticky、regex_scripts、random/roll、`<style>`/class、`tavern-frame` 围栏、受支持脚本声明、group_only_greetings；用于 P1/P2 的功能报告与逐步验收。
5. **第四轮边界卡**：恶意 CSS（position/动画/@import/外部 url/escape）、伪造 frame 消息/nonce、超长脚本/死循环探针、越权 patch/未知 key，用来回归各沙箱拒绝面。
- 手测剧本（无自动化也可跑）：导入 → 预览（是否报告未支持）→ 打开会话看状态栏折叠且样式在 → 发一句让模型输出新的状态栏 → 旧字段是否被新值覆盖、未出现的字段是否继承 → 换一条开场白（种子/ fallback 是否符合新口径）→ 刷新页面 → 旧会话修复（旧版开场白）→ 普通 Markdown 任务模式无回归。

### 6.4 扩展点 / 适配器注册（规划）

截至第四轮仍是分模块的固定函数（变量发现、宏 runtime、兼容报告已分别落地，见 §3.6、§4.7、§4.8G）；**统一的声明式注册表仍是规划**，用于以后让新宏/字段不改主流程。不做动态加载第三方 JS 的插件系统。

> 注：P1-5 已先落地简化版报告接口——`analyzeCardSupport(rawCard): CardSupportReport`（`findings`/`supported`，最终口径见 §4.8G/§7.16）在 `lib/tavern/cardFeatures.ts`；下面 `FeatureReport` / `TavernCapability` 的通用草案仍是规划，不是当前 API。

```ts
// 规划；不在当前代码中。只表达边界，不是可直接复制的 API。
export type MacroScope = "prompt" | "output" | "both";
export interface MacroRuntime {            // 由调用方注入，provider 不许自己取时间/随机
  rng(seed: string): number;
  now(): Date;
  timeZone: string;
}
export interface MacroProvider {
  id: string;                              // 唯一；冲突在启动/测试期失败
  scope: MacroScope;
  pattern: RegExp;                         // 必须是线性、无回溯炸弹的有限模式
  expand(match: RegExpExecArray, ctx: MacroRuntime): string;
}
export interface StatusFieldDef {
  key: string;                             // ^[a-z][a-z0-9_]{0,31}$；与保留字冲突则拒绝
  kind: "text" | "html-list" | "html-block";
  fallback: string;
  labels?: string[];                       // 用于 HTML 抽取（如 ["持有词条"]）
  anchorId?: string;                       // 如 stci_others_content
}
export interface FeatureReport {
  id: string; label: string;
  level: "supported" | "partial" | "unsupported" | "sandbox-only";
  count?: number; examples?: string[];     // 截断
}
export interface TavernCapability {
  id: string; version: number;
  detect(card: ImportedCard): FeatureReport[];
  fields?: StatusFieldDef[];
  macros?: MacroProvider[];
  // 注意：没有 run()/eval()。可执行扩展另走 §4.8D 隔离脚本沙箱（显式启用）
}
```

约束：

- **注册顺序显式**：同一阶段按 `order`（或数组顺序）执行；宏名/字段 key 不允许重复。内置六字段与 `char/user/original` 一旦扩展，旧测试要能证明没改变语义。
- **provider 必须纯**：不读文件/网络/DB，不写全局变量；随机、时钟、locale 由 `MacroRuntime` 传入；每个 provider 是表驱动测试的目标。
- **新 tag/attribute/style 属性**只能在 `SCHEMA` / `ALLOWED_PROPERTIES` 加**数据**并配拒绝用例；样式值仍须经过同一个 sanitize；不得给 provider 开「直接写 HTML」的口子。
- **feature detector** 与能力定义同源：报告里写 supported 的能力，必须有真实实现和测试；不支持就写 unsupported / sandbox-only。P1-5 的 `CardSupportReport` 已先用这套口径。
- 版本：`version` 用于导入报告与迁移；改语义（比如默认预算）升级版本，并在文档写明。无运行时下载/代码加载。

### 6.5 每个功能项的完成定义（DoD）

- 单测（合法/边界/非法）+ 一条跨层/集成 + 一条负例（能证明没引入 XSS/越界/无限循环）。
- import preview 能说出该特性是 supported / partial / unsupported；文档 §7 更新。
- 无功能时不改变既有输出（hash/快照对比）；旧会话有迁移或保留路径。
- 性能可用（有上限、有拒绝路径），并且测试不依赖真实时间/真实网络。

---

## 7. 给卡作者的兼容说明与限制

> 本节是「按现状能怎么写卡」的速查。未实现/受限的项会明确写「限制」或指向 §5。当前已支持：**普通 CC V2/V3 卡 + 内联样式状态栏 + 六状态占位符 + 第三/四轮的宏、regex、动态世界书、原始元数据、字数档位、作用域 CSS、显式变量、iframe 围栏、受限脚本沙箱、2–4 人群聊（均见对应小节与 §4.8）**。

### 7.1 会被读取的字段

- V1 平铺与 V2/V3 的 `data` 都支持；PNG 用 `chara`/`ccv3` tEXt chunk（ccv3 优先）。CHARX（zip）不支持。
- 参与提示词的字段：`description`、`scenario`、`personality`、`first_mes`、`alternate_greetings`、`mes_example`、`system_prompt`、`post_history_instructions`、`extensions.depth_prompt`、`character_book`（→ 世界书）、`extensions` 中受支持的声明式字段（regex_scripts、脚本沙箱脚本键等）。群聊时 host 的 `group_only_greetings[0]` 作为开场白（仅群聊，默认不进单人 first_mes 列表）。
- 只存/只翻译、**不进提示词**：`creator_notes`、`tags`、`creator`、`character_version`。
- 未映射字段（`nickname`、`assets`、`creation_date`、`modification_date` 及根级未知字段）**不再丢**：整张原始 JSON 存为 opaque `rawCard` → `masters.card_raw_json`（另有 `card_spec / card_spec_version / card_imported_at`）；`character_book` 去掉 entries 的元数据存 `world_books.source_meta_json`。**只存 DB，不进 persona / 提示词 / 渲染**；旧导入行这些列为 NULL，不自动回填。`group_only_greetings` 仍保存在 rawCard，同时由群聊逻辑读取 host 第一条。导入报告把未映射字段列成「未参与提示词/渲染的 CC 字段」并说明已存档。
- `personality` 可以是数组；若写成字符串，会按换行 / `、` / `,` / `，` 自动切。`tags`、`alternate_greetings` 同样宽松。
- `character_book` 的**条目**会导入为世界书。**书级配置**（scan_depth / token_budget / recursive_scanning）只从 `character_book.extensions` 自动读取并生效（范围 0–100 / 0–8192 / bool；缺省 2 / 1500 / 开）；`character_book` **顶层**的同名字段只是声明、不自动生效，可在「世界书 → 本书配置」手动设置覆盖。
- 导入预览会显示「酒馆兼容检查」：findings 逐项列 severity / count / detail / 最多 3 条 ≤40 字的例子，supported 列已适配项；只是静态提示，不阻断导入。顶层书级配置声明会成为 `book-config-declared`（partial），`character_book.extensions` 中有效配置才算 supported「世界书书级配置」。（报告已同步第三/四轮能力，C16 已解决；四轮新增的 supported / findings 见 §7.16 与 §4.8G。）

### 7.2 占位符语义（当前可用）

| 占位符 | 含义 | 无值时 |
| --- | --- | --- |
| `{{char}}` | 会长/角色名 | — 总是替换 |
| `{{user}}` | 冒险者名；没填时用「你」 | — |
| `{{original}}` | **仅 `system_prompt`**：替换为角色锚点层 | 不出现的 system_prompt 会接在锚点后 |
| `{{char_loc}}` | 地点 | `未知` |
| `{{char_status}}` | 当前状态 | `暂无记录` |
| `{{system_status}}` | 系统状态 | `暂无记录` |
| `{{user_traits}}` | 持有词条列表项（HTML `<li>…</li>`） | `<li>暂无词条</li>` |
| `{{user_inventory}}` | 装备/物品列表项（HTML `<li>…</li>`） | `<li>暂无物品</li>` |
| `{{other_characters_status}}` | 在场其他人物（block HTML） | `暂无其他人物` |

- 六个**内置状态**字段仍有固定 fallback / 专用抽取规则；此外卡片文本中被扫描到的 `{{my_field}}` 会**自动注册为自定义 text 变量**（source=card，默认 fallback 空串，最多 64 个），可在变量面板编辑或由脚本沙箱 patch（§7.12）。变量名精确匹配且区分大小写，花括号内允许空白；保留字（char/user/original/random/pick/roll/time/date/weekday/newline）不能作自定义变量。未注册的 `{{foo}}` 在输出（开场白/回复）删除、提示词保留；无值的已注册变量输出时用 fallback。
- `{{char}}`/`{{user}}` 在聊天提示词的主要字段中替换（system_prompt / 卡正文 / 世界书 before-after **与 at_depth** / depth_prompt / mes_example / PHI 等）；P1-0 后 at_depth 也已一致。`{{original}}` 只认 system_prompt。
- **ST 宏（P1-4，已支持）**：`{{random::a,b}}` / `{{random:a,b}}`（≤50 候选）、`{{pick::…}}`、`{{roll:1d6}}`（`2d4+3`、`1d20-2` 也可；1..100 颗、2..1000 面、±1000）、`{{time}}`（HH:MM）、`{{date}}`（YYYY-MM-DD）、`{{weekday}}`（英文）、`{{newline}}`。宏名大小写不敏感，参数两端空白忽略；单遍不递归，每次最多 64 个成功展开，输入 >200k 原样；未注册 / 非法 / 超限宏原样保留（提示词保留，输出侧清）。仍未支持：`{{trim}}`、其它 ST 宏、EJS 模板、MVU 变量。
- char/user 宏仍是精确匹配、大小写敏感；替换是单遍的（替换值不会再次展开；最终清理未知宏仍会删掉快照值里的 `{{...}}` 字面量）。ST 宏与 `{{char}}/{{user}}` 在 `expandReplyMacros` 中按 char/user → ST 宏 → 变量填充（有 VariableContext 时）→ 状态填充 → 清未知的顺序执行；变量替换值不会再次当宏展开。

**状态抽取契约（写状态栏时请遵守）**

- 三个简单字段：`<li><strong>地点:</strong> <span>…</span></li>`（标签可以是 `当前状态`、`系统状态`，冒号可有可无/全角或半角，可在 strong 内或外）。取该 li 中标签后的**第一个 span**；值会压缩空白。标签还会去掉首尾空白与尾部冒号再比对。
- 两个列表：`<li><strong>持有词条:</strong> <ul><li>…</li></ul></li>`（`装备/物品` 或 `物品/装备`）。取该 li 中标签后的**第一个 `<ul>` 的内部 HTML**；请把整个 `<li>` 片段的形式（`{{user_traits}}`）放在 `<ul>` 内。
- 其他人物：必须有 **`id="stci_others_content"`** 的容器（一个 div），其内部 HTML 就是值。`{{other_characters_status}}` 放在里面即可。
- 只认第一个同名标签、第一组示例；HTML 注释会被先删掉（不要依赖注释里的模板参与状态抽取）。值如果只有 `{{...}}` 会被当作模板不当状态。
- **种子**：仅**第一条开场白**（index 0）在开场时从 `mes_example` 抽取初始状态。第 2 条起 alternate 没有种子，占位符走 fallback「未知/暂无记录」；需要真实初始值就先写字面值。第二轮已修：`isStatusFallbackValue` 过滤等于 fallback 的值，`runChatConversation` 的 priorSnapshot 只取最近 master 消息，不再 merge index0 种子 —— fallback 不再回灌、也不串 index0 种子（index0 种子来自已落库的 greeting）。P2-1 起旧会话首次打开会迁移到显式变量表，之后用户编辑/脚本更新以表为准；resetAll 后仍可能由最近状态重新派生内置值。
- 所有值在显示时走同一套 sanitize；普通文本里允许安全的内联标签；不要塞 script。

### 7.3 支持的 HTML 标签与属性

**完整标签白名单**

```text
a b blockquote br code dd del details div dl dt em figcaption figure font footer
h1 h2 h3 h4 h5 h6 header hr i img ins kbd li mark ol p pre q rp rt ruby s samp
section small span strike strong sub summary sup table tbody td tfoot th thead
time tr tt u ul var article aside center abbr
```

（不分大小写；实际来自 GitHub 默认 schema + 新增项。）

- 允许的全局属性：`style`（后过滤）、`title`、`lang`、`dir`、`id`（**只能是 `stci_` 开头的名字**；`id="body"` 之类会被删）。
- 特定标签：`a[href,title,target,rel]`、`img[src,alt,title,width,height]`、`details[open]`、`ol[start,type,reversed]`、`li[value]`、`font[color,face,size]`、`th/td[colSpan,rowSpan,align,vAlign]`（vAlign 只收 top/middle/bottom/baseline，组件换成 DOM 接受的 `valign`）、`blockquote/q/del/ins[cite]`、a 的 footnote/aria 属性。
- `img` 与 `a.href` 只允许 **http/https**（a 另允许 mailto）；`data:`、`javascript:`、`file:`、`blob:` 都不行。a 会被强制新窗口 + `noopener noreferrer`。
- 普通裸 `class`、`on*`、`srcdoc`、`name` 等不放行。**例外（P2-4）**：消息中有合法 scoped `<style>` 时，预处理把元素的 `class` token 重写为 `tw-<scope>-…` 并按 `SCOPED_CLASS_NAME_PATTERN` 放行，因此作者可直接写 `class="foo"` + `.foo {…}`（只在容器作用域内命中）；未通过 scoped 预处理/不合法的 class 仍删。`h1..h6` 在聊天消息里会渲染成 `<p>`（样式、内容保留），因为聊天 UI 不采用文档标题层级。
- Markdown（表格、删除线、任务列表等 GFM）与 HTML 可混写。
- **缩进**：状态栏建议直接写，不要缩进 4 个空格；若被缩进（被 Markdown 当代码块），只有**代码块首标签带 `id="stci_…"`** 才会被恢复为 HTML（仍走 sanitize）。围栏代码块不会恢复，保持代码。

### 7.4 内联 style 白名单

允许的属性（按源码顺序）：

```text
color, background, background-color, border, border-top, border-right, border-bottom,
border-left, border-color, border-style, border-width, border-top-color,
border-right-color, border-bottom-color, border-left-color, border-top-style,
border-right-style, border-bottom-style, border-left-style, border-top-width,
border-right-width, border-bottom-width, border-left-width, border-radius,
border-top-left-radius, border-top-right-radius, border-bottom-right-radius,
border-bottom-left-radius, border-collapse, border-spacing, margin, margin-top,
margin-right, margin-bottom, margin-left, padding, padding-top, padding-right,
padding-bottom, padding-left, font, font-size, font-weight, font-style,
font-family, line-height, letter-spacing, text-align, text-decoration,
text-shadow, text-transform, white-space, word-break, overflow-wrap, list-style,
list-style-type, list-style-position, display, gap, row-gap, column-gap, flex,
flex-direction, flex-wrap, align-items, justify-content, width, min-width,
max-width, height, min-height, max-height, opacity, vertical-align, overflow,
overflow-x, overflow-y, box-shadow, box-sizing, cursor
```

- 值里出现以下字符会被正常拒绝：控制字符/换行、反斜杠、尖括号、花括号、分号、冒号、`@`、`!`、反引号、`&`；字符串长度上限 **300** 字符。`url(...)`、`expression(...)`、`javascript:`、`vbscript:`、`data:`、`var(...)`、`env(...)`、`!important`、注释都不行。
- 允许的颜色/数学函数：`rgb/rgba/hsl/hsla/hwb/lab/lch/oklab/oklch/color/color-mix`、`linear/radial/conic-gradient`（含 repeating）、`calc/min/max/clamp`。其它函数拒绝。
- `display` 只接受 block / inline / inline-block / flex / inline-flex / grid / inline-grid / none / list-item / table / table-cell / table-row / flow-root；`white-space` 只接受 normal/nowrap/pre/pre-wrap/pre-line/break-spaces；`cursor` 走安全常用值；`list-style-type` 还接受常见关键字、短引号字符串与 ≤16 码点的非 ASCII 符号（如 `'🌟'`）。
- 逐声明丢弃：某个属性非法只丢该属性；全非法 style 属性被移除；同名后者覆盖前者。输出会被规范成 `prop: value` 形式。
- **内联 style 不支持**（会丢）：`position` 系列、`inset/top/left/right/bottom`、`z-index`、`float`、`transform`、`transition`、`animation`、`filter/backdrop-filter`、`clip-path`、`visibility`、`pointer-events`、CSS 变量/`var()`、`url()`、`@import`。
- **合法的 `<style>` / class（P2-4，§7.11）** 走独立作用域管线：支持常用伪类（`:hover` 等）、`@media`（classic）、作用域 CSS 变量 `--x`/`var(--x)`、白名单属性；仍拒绝 `position/z-index/transform/animation/filter/外部 url/expression/important/@import/@supports/@keyframes` 等；子代 `>` 降级为后代，宽高无布局钳制。普通内联 style 仍不使用上述 `<style>` 能力。

### 7.5 会被剥离的内容与原因

| 被剥离 / 被拒绝 | 结果 | 原因 |
| --- | --- | --- |
| raw `<script>`、`<iframe>`、`<object>`、`<embed>`、`<svg>`、`<math>`、`<template>`、`<noscript>`、`<noembed>`、`<noframes>`、`<xmp>`、`<textarea>`、`<select>`、`<title>`（以及不合法/不完整的 `<style>`） | **连内容一起删** | 可执行、可嵌入、可读取宿主或 CSS；不能靠白名单放行；合法完整 `<style>` 块另走 scoped CSS 预处理，`tavern-frame` 完整围栏另走 iframe 沙箱 |
| `<input>`、`<picture>`、`<source>` | 从默认标签去掉（input 原本用于 GFM 任务列表） | 表单/焦点值、srcSet 绕过协议过滤 |
| 所有 `on*`、`srcdoc`、`javascript:`、`data:` | 删除属性/链接 | 事件执行 / 危险协议 |
| 裸 `class`、非 `stci_` 的 id、`name` | 裸 class 重写为 `tw-<scope>-…` 后才可放行，其余删除 | 全局 CSS 污染、DOM clobbering；重写把样式限制在 `[data-tavern-scope]` 内 |
| `position:fixed/absolute`、`z-index`、动画、`url()` 等 | 删对应声明或整段 style 属性 | 覆盖整个应用、劫持点击、加载外部 URL；CSS 变量仅在 scoped `<style>` 内可用 |
| `<style>` 块 | 完整合法块由 scoped CSS 预处理（P2-4）编译；未闭合/解析失败/超限块丢弃，raw `<style>` 仍不进 rehype | 仅允许白名单属性、`:hover` 等常见伪类与 classic `@media`；`@import/@supports/@keyframes` 等仍丢 |
| 普通 `<script>` / onclick 交互、表单控件、raw `<iframe>` | 不工作 / strip | 允许的替代：受支持声明键→受权限开关控制的受限脚本沙箱；`tavern-frame`/`tavern-iframe` 完整围栏→iframe 沙箱。两者都不进 HTML 白名单；见 §4.8D/E |
| 未知 / 非法 `{{宏}}`（输出侧） | 删除（提示词侧保留原文） | 防止把内部/未知宏漏给用户；已支持的 ST 宏走专门替换，未注册 / 非法 / 超限的宏最终被清理 |
| 注释（状态抽取前） | 注释中的「模板」不参与状态抽取 | 真实卡末尾有模板注释，不能把它当状态 |

**还能可能给你带来麻烦的（不是漏洞，但需要知道）**：`<img src="https://…">` 会由浏览器/Electron 直接请求外链（可能被跟踪、暴露 IP）；`width/height` 可以写得很大（只有 300 字符上限，没有数值钳制）；整张卡的提示词文本（8 KB mes_example、285 条世界书）都会按预算/不按预算进入上下文。请自己控制体积。

### 7.6 写卡最小示例与提交前自检

```html
<div id="stci_user_container" style="background-color:#4a5463; color:#fff; border-radius:10px; padding:10px;">
  <details open>
    <summary style="cursor:pointer; font-weight:bold;">状态</summary>
    <ul>
      <li><strong>地点:</strong> <span>{{char_loc}}</span></li>
      <li><strong>当前状态:</strong> <span>{{char_status}}</span></li>
      <li><strong>系统状态:</strong> <span>{{system_status}}</span></li>
      <li><strong>持有词条:</strong>
        <ul>{{user_traits}}</ul>
      </li>
      <li><strong>装备/物品:</strong>
        <ul>{{user_inventory}}</ul>
      </li>
    </ul>
  </details>
</div>
<div id="stci_others_container">
  <div id="stci_others_content">{{other_characters_status}}</div>
</div>
```

提交前自检：

1. 六个内置状态占位符拼写/大小写正确；自定义占位符 `{{my_field}}` 写在卡片文本里会自动注册（§7.12），误拼且未声明的 `{{reputation}}` 之类在输出会被删；保留字不能作自定义变量。
2. `mes_example` 的**第一组**示例里放了同结构的状态栏、完整标签与 `stci_others_content`，并把真实值写进去（不要全写占位符）；否则首条开场白只能是 fallback。
3. 状态栏不要缩进 4 空格；不要用围栏代码；首选 `<div id="stci_…">` 开头。
4. 内联 style 只用白名单属性；需要主题可写完整 `<style>` 块 + `class`（P2-4，只 `@media`/常见伪类/作用域 CSS 变量，`>` 会降级），不要依赖 position/动画/外部 url/@supports；不要写普通 onclick/script/iframe（交互用 `tavern-frame` 围栏，脚本用受支持声明键并由用户显式开启）。
5. `{{original}}` 只放在 system_prompt；PHI 里不会特判它。
6. alternate greetings 用占位符时没有种子 → 先直接写分支的真实状态，或接受 fallback（fallback 不会再回灌成状态，index0 种子也不会串入）。
7. 常规消息的图片写 http(s)（`data:` 在 inline img 上仍不支持；`tavern-frame` 沙箱内允许 `data:` 图片/字体）。大 mes_example / 世界书会吃上下文；先用导入预览/人工估算体积。
8. 第四轮已支持：字数 1–4 档（4=不限制）、scoped `<style>`/class（§7.11）、自动变量（§7.12）、`tavern-frame` iframe（§7.13）、受限脚本沙箱（§7.14）、2–4 人群聊与 host `group_only_greetings`（§7.15）；限制以对应小节为准。仍未支持：V3 assets / CHARX、完整 TavernHelper/MVU API、每轮自动脚本、群聊脚本 scope、其他 ST 宏（trim 等）。

### 7.7 `extensions.regex_scripts`（声明式子集，P1-3）

- 只读 `extensions.regex_scripts`，最多 50 条。字段：`scriptName`、`findRegex`、`replaceString`、`placement`、`disabled`、`promptOnly`、`markdownOnly`、`minDepth` / `maxDepth`、`trimStrings`。不支持 JS 回调 / 函数式 replace；`substituteRegex` 非 0 会整条拒绝。
- `findRegex` 可写 `/pattern/flags` 或裸 pattern；flags 仅 `g i m s u`，裸 pattern 无 flags（非全局，只替换首次）。拒绝空 pattern、>200 字符、反向引用、lookaround、明显嵌套量词、无效正则。
- placement：1=user、2/6=assistant、5=world；缺失/空默认 [1,2]。`promptOnly` 仅提示词、`markdownOnly` 仅显示（两者都 true 时 markdownOnly 优先），都不设则两者应用。`minDepth` / `maxDepth` 是闭区间，且只在调用方提供数字 depth 时生效（0=最新；受限脚本在无 depth 时跳过）。
- 替换模板只支持 `$1..$99`、`$&`、`$$`；未知捕获/命名组替换为空。`trimStrings` 对匹配与捕获组做字面量删除。
- 上限：单次输入 >200k 跳过；单脚本最多 1000 处替换；输出 >500k 截断并停止后续脚本。**提示词侧**只改发送 system / messages 的副本（DB 原文、activation 扫描、字数统计不变）；**显示侧** records 只改返回的 content（DB / 搜索 q 不变；流式期间原文，完成后刷新）。
- **限制**：ReDoS 防护是保守静态扫描 + 长度 / 次数 / 输出上限，不是形式化保证（`(a|aa)+` 等可能未覆盖）；正则仍在主线程同步执行，未引入 worker / RE2。

### 7.8 世界书动态字段（P1-2）

- 从条目的 `extensions` 读取：`probability`（0–100，缺省 100；0 恒不过、100 恒过）、`group`、`sticky` / `cooldown` / `delay`（0–1000 整数）、`selectiveLogic`（0 ANY / 1 NOT ANY / 2 NOT ALL / 3 ALL，默认 0）。`convertCharacterBook` 会在 extensions 缺失时把**条目顶层**的同名 6 个字段补进 extensions（extensions 已有值优先）。`priority` 取 entry.priority 再 extensions.priority，**只用于同组选择**（降序→insertionOrder→id）。
- `sticky`：到 `stickyUntilTurn`（含）前不看 key / 不掷概率自动激活，不续期且占组名额；`cooldown` 在 sticky 结束后生效；`delay` 只在从未触发过时按 turn 延迟。普通触发才写状态：`lastTriggerTurn=turn, stickyUntilTurn=turn+sticky, cooldownUntilTurn=turn+sticky+cooldown`。同组每回合最多一个；概率只对普通触发掷一次（递归轮复用）。
- turn = 生成前该会话的 user 消息数（0-based）；状态按会话存 `worldbook_session_state`（每会话最多 500 条），删消息靠 turn 重算；删会话、换开场白、空会话重落开场白会清。`replyOptions` / image 只读不写（其 probability 用默认随机；无 sessionId 的暗面走默认）。
- 仍未实现：`outlet`、向量 / 向量化、`automationId`；没有世界书动态状态的手动面板。

### 7.9 原始字段 / 书级元数据与导入报告

- `masters.card_raw_json` 保存整张原始卡（含 nickname / assets / group_only_greetings 等）；`card_spec / card_spec_version / card_imported_at` 也落库。`world_books.source_meta_json` 保存 `character_book` 去掉 entries 的顶层元数据（name / description / 未知字段）。两者**只存 DB**，不进 persona / 提示词 / 渲染；翻译保留 rawCard 原文。序列化 >2,000,000 字符存 `__ngplus_omitted` 占位；旧已导入行是 NULL、不自动回填（重新导入才写）。
- 导入报告是静态提示（不执行卡），以 `findings` / `supported` 展示；P2 能力同步后的完整口径见 §7.16。

---

### 7.10 回复字数档位（含第 4 档「不限制」）

- 档位由用户界面选择，**卡不能强制设置**：1 档短（100–1000 字）、2 档标准（1000–2000 字，默认）、3 档长篇（2000–5000 字）、4 档「不限制」（不限字数）。
- 第 4 档不给模型固定长度建议，不传应用层 `maxOutputTokens`，不校验/重试/收束；空回复仍走兜底句。它不保证模型或上游 API 一定允许无限长，只是应用不额外加码。
- 1–3 档流式生成不自动重试、不发 reset 清空已显示内容；若最终成品超出该档上限，只对最终成品按句末静默收束，已显示的早期片段可能仍是收束前文本，done 后以落库版本为准。非流式内部调用保留旧的一次重试。
- 文案提示：字数档位是给模型的软硬约束组合，不是逐字截断保证；卡文本本身不要让读者误以为 4 档会强制长或短。Web 端无字数控件。

### 7.11 作用域自定义 CSS（P2-4：`<style>` + class）

- 在消息/回复/开场白文本里写完整的 `<style>…</style>` 块，或依靠 markdown 元素上的 `class`，预处理会把它限制在**本条消息容器**（`[data-tavern-scope]`）内；不要写在围栏代码块里，不要靠 raw HTML 的 `style` 标签绕过 sanitizer。
- 支持：普通 CSS 规则（`.foo { color: #fff; background-color: #123; }`）与 `@media`（classic 括号语法）；`:hover / :focus / :active / :not / :is / :where / :has / :nth-child` 等常见伪类与 `::before/::after`；作用域 CSS 变量 `--x` 与 `var(--x[,fallback])`（自动加 scope 前缀，不能引用宿主变量）。元素可直接写 `class="foo"`，内部会重写为 `tw-<scope>-foo`；`.foo` 规则同步改。
- 不能做：`position/inset/z-index/float/transform/transition/animation/filter/clip-path`、外部 `url()/@import/@font-face/@keyframes/@supports/@scope`、`expression()`、`!important`、`:root/html/body/:host`、反斜杠 escape 等；声明属性沿用内联 style 白名单。**子代组合器 `>` 会降级为后代组合器**（仍不会越出 scope）；宽高可撑大布局（无尺寸钳制）；输入 >100k、整段输出 >200k、规则 >500 等超限丢弃并可能记 errors。
- 选择器不能跨出消息作用域；第三方/外部资源通道完全拒绝。没有合法 `<style>` 块时不生成作用域 CSS；没有 frame 围栏时仍走单条 Markdown 路径（元素 class 仍按 scope 重写）。具体实现见 §4.8B。

### 7.12 显式会话变量（P2-1）

- 在卡片文本里写自定义占位符 `{{my_field}}`（花括号内可带空白：`{{ my_field }}`），首次加载时扫描的字段会自动注册（无需改代码），最多 64 个，键须匹配 `[A-Za-z_][A-Za-z0-9_]{0,31}`；保留字 `char/user/original/random/pick/roll/time/date/weekday/newline` 不能作变量名。六个内置状态变量仍照旧。
- 值按会话存储（群聊按发言人 scope），可在桌面「变量」面板编辑/保存/重置；空值或未设置时使用 fallback（自定义字段默认空串）。值最长 8000 字符；校验整笔原子，保存带版本号，冲突会提示刷新。
- 在**提示词**里只替换自定义变量（内置状态占位符仍保留模板，由输出侧填入）；在**开场白/回复输出**里内置与自定义都填：char/user → ST 宏 → 变量值/fallback → 六状态兜底 → 删除剩余未知宏。代入值不会被再次当宏展开。
- 旧会话首次访问会从最近状态快照迁移内置值；`resetAll` 后下次加载可能重新派生内置状态（不保证永久空），自定义字段会被清掉。用户主动设置的值不会被模型快照同步覆盖；卡片不再声明但 DB 已有行的 key 仍会作为 `source=card` 的 text 字段保留（防丢值）；该类旧行随清理/重置删除。实现见 §3.6、§4.8C。

### 7.13 `tavern-frame` / `tavern-iframe` iframe 卡片（P2-3）

- 在消息里写一个**完整闭合的 Markdown 围栏**（三反引号或波浪线，起始行 ≤3 空格），info 首词为 `tavern-frame` 或 `tavern-iframe`，可带标题；围栏内为你自己的 HTML/JS/内联 CSS。未闭合、缩进 4 空格、普通代码块不当 frame；每消息最多 4 个，单个源码 ≤120000 字符，第 5 个起/超长只显示安全提示。
- frame 在独立 iframe 里运行：`sandbox="allow-scripts"`（无 same-origin）、`referrerPolicy=no-referrer`、CSP `default-src 'none'`（禁 connect/frame/object/base/forms；允许内联 script/style 与 data: 图片/字体）；不能访问父页面 DOM、localStorage、top 导航、弹窗；不能发网络请求。
- 可用宿主 API：`TavernFrame.send(text)`（trim 后 1..2000 字符，由 host 校验后送入当前聊天）与 `TavernFrame.setHeight(px)`（80–1200，clamp）；宿主只接受带正确 nonce 的 ready / send / setHeight / error 消息且 `event.source` 必须是该 iframe。普通按钮/交互请用这些 API 把结果送回 host，不要尝试打开链接或提交表单。
- 限制：frame 状态不跨刷新/切会话持久化（需自己存在变量/外部）；无 CPU/执行超时，死循环只卡住该 iframe；`location` / meta 自导航/常规 click、submit 拦截有边界；没有 host secrets。实现/安全测试见 §4.8E。

### 7.14 受限脚本沙箱（P2-2：声明键 + 显式启用）

- 卡可在 `extensions` 声明脚本键：`TavernHelper_characterScripts、TavernHelper_globalScripts、tavern_helper_scripts、character_scripts、scripts、tavern_helper.scripts`；项可为字符串或 `{ name, content | script | code }`。每卡最多 16 个、单个源码 ≤100000 字符；普通文本里的 `<script>` 不会被当作脚本执行。
- 脚本默认**关闭**，不是每轮自动执行：桌面聊天页点「脚本」打开 SandboxPanel，逐个勾选启用并点击运行；每次运行前重新读取权限与会话 revision，在隐藏 iframe 的 blob Worker 中执行（CSP 禁网、屏蔽 fetch/XHR/WebSocket/storage/parent/globalThis 等），超时默认 2s（最大 5s），结束即销毁。
- 可用 API 只有冻结的 `TavernSandbox`：`getInput()`（返回 `charName`、`messages`、`fields`、`values` 的只读快照）、`setVariable(key, value)`、`setVariables(obj)`、`patch(...)`、`display(text ≤2000)`、`log(... ≤20 条×500)`；不支持异步/Promise/定时器，脚本必须同步返回。
- 输出仅接受结构化 patch（≤16，key 必须已在字段表，值 ≤8000）；host 校验后按 `expectedRevision` 写入 `source='script'` 的变量，已由用户设置的字段会被跳过，不覆盖用户值；成功后变量下一轮生效。结果面板只显示校验过的文本，不执行返回的 HTML。
- 限制：这不是完整 TavernHelper/MVU（仅上述受限 API）；只手动运行、仅同步、无内存限额/运行历史；权限开关与 patch 并非同一事务；群聊暂禁用脚本面板（API 未接 speaker scope）；服务端从不执行 JS。示例：`const s = TavernSandbox.getInput(); TavernSandbox.setVariable("mood", "平静"); TavernSandbox.display("已更新心情");`。

### 7.15 多角色群聊（P2-5）

- 桌面聊天区「群聊」创建：主持人 host 必须是当前聊天会长，另选 1–3 名自己的角色（共 2–4 人，host 固定）；群首条消息取 host 卡的 `group_only_greetings[0]`（若存在，经 char/user、ST 宏与状态填充展开；不读取变量表），不使用单人 `first_mes`。单聊的 `first_mes`/alternate 保持原样。
- 每轮用户发言后默认按参与者的确定性轮转自动选择一位发言者，也可在输入框上方「本轮发言」手动指定；**每用户轮仍只有一位角色回复**（不是多角色连续接力）。`{{char}}`、正则/prompt 卡片、世界书、状态快照、变量 scope、记忆、回复 masterId 都按该发言者隔离；历史消息共享显示，sender 名称由消息 masterId 解析；单聊行为不变。
- 群聊世界书全局预算上限 4096 tokens；所有角色共享用户 persona；`/api/chat` 可传 `speakerId`（必须是参与者，否则 400「未知发言人」）；变量可带 `speakerId` 指定 scope。成员管理在「群聊」弹窗：可移除成员（剩余必须 ≥2）或删除群；UI 暂不支持加回已移除成员（API `updateParticipants` 可整表更新）。网页端可看群聊回复但无创建/管理 UI；群聊中「换开场白」隐藏、脚本按钮禁用。
- 已知限制：最多 4 人、仅 host 当前 chat master 的会话列表可见、移除者的历史仍保留但不可再发言、群脚本 scope 未接、`vars_revision` 为会话级；host `group_only_greetings` 只取第一条。实现见 §4.8F。

### 7.16 导入兼容报告（P2 同步，最终口径）

- 纯静态 `analyzeCardSupport(rawCard)` 不执行卡，只是提示、不阻断导入。findings 固定顺序：js-extensions → active-html → inline-css → unknown-macros → book-config-declared → ejs-template → unmapped-card-fields；supported 固定顺序见下。
- 已列为 supported：HTML 状态栏（安全渲染）、状态占位符（6 个）、自定义会话变量（自动注册）、作用域自定义 CSS（class / style 安全子集）、沙箱 iframe 前端卡（tavern-frame 代码块）、mes_example 样例注入、depth_prompt 深度指令、世界书书级配置（仅 extensions 有效配置）、动态世界书、正则脚本（声明式子集）、隔离脚本沙箱（需显式启用，受限协议）、酒馆常用宏、备选开场白、群聊专用开场白、system_prompt `{{original}}`。
- 不再误报：合法自定义 `{{key}}` 不算 unknown-macros；安全的 class / scoped `<style>` 不算 inline-css；`tavern-frame` 围栏内不算 HTML/CSS/EJS；受支持脚本声明键不算 js-extensions；`group_only_greetings` 不算 unmapped。仍会报：真正的未知 JS/普通 script/on*（js-extensions / active-html）、危险/逃逸 CSS（inline-css partial）、未知宏、顶层书级声明（book-config-declared partial）、EJS 模板、nickname/assets 等未映射字段（说明已存档、不进提示词/渲染）。
- 真实斗罗形态 fixture 当前 findings 仅 `book-config-declared`（partial，count 3）；supported 见 §4.4。测试 `cardFeatures.test.ts` 37 条。报告只是静态分析，运行期仍以 sanitizer / scoped CSS / 沙箱校验为准。

---

## 附录 A：文件索引（按层）

| 文件 | 角色 |
| --- | --- |
| `src/server/cardImport.ts` | JSON/PNG 解析、V1/V2/V3 判定、toImportedCard |
| `src/server/cards.ts` | normalizeCard、parseCard、deriveGreeting、allGreetings、关系阶段默认 |
| `src/server/worldbook/core.ts` | 装饰器解析、关键词匹配、activateWorldBook（纯）；WorldBookConfig、书级扫描/预算/递归；动态字段归一、sticky/cooldown/delay/probability/group/selectiveLogic、turn/state/random |
| `src/server/worldbook/store.ts` | 书册/条目 CRUD、分配、书级 config 读写、source meta、convertCharacterBook / parseLorebook / extractCharacterBookConfig / extractCharacterBookMeta |
| `src/server/tavern/worldbookRuntime.ts` | worldbook_session_state 的 count/load/save/clear；500 条上限 |
| `src/server/tavern/variableService.ts` | 会话变量迁移/同步/用户与脚本 patch/CAS/冲突/清理（含群 scope） |
| `src/server/tavern/scriptService.ts` | 可见卡脚本列表、逐脚本权限表读写、默认关闭 |
| `src/server/tavern/groupChat.ts` | 群聊参与者 CRUD、round-robin 发言、group_only greeting、清理、预算 4096 |
| `src/server/llm/prompts.ts` | buildChatPrompt 层序、expandCardMacros、expandPromptMacros、expandReplyMacros（ST 宏/变量可选参）、buildExampleDialogueLayer、depth 字段解析 |
| `src/server/llm/chatTurn.ts` | 开场白解析/修复/切换、priorSnapshot、depth_prompt/at_depth 注入、世界书动态状态编排、regex 副本、回复落库 |
| `src/lib/tavern/macros.ts` | expandTavernMacros / MacroRuntime（random/pick/roll/time/date/weekday/newline） |
| `src/lib/tavern/regexScripts.ts` | extract/compile/applyRegexScripts、safeRegex、声明式 regex 子集 |
| `src/lib/tavern/scopedCss.ts` | 作用域自定义 CSS：extractStyleBlocks/makeScopedCss、class/CSS 变量重写、@media、限制 |
| `src/lib/tavern/variables.ts` | 显式变量核心：字段发现/保留字/归一/整笔校验/占位符回填 |
| `src/lib/tavern/cardScripts.ts` | 声明式卡脚本提取（keys/上限/id/hash） |
| `src/lib/tavern/scriptSandbox.ts` | 脚本沙箱输入、CSP/Worker 源码、结果校验协议 |
| `src/lib/tavern/scriptSandboxRunner.ts` | 浏览器脚本沙箱执行（隐藏 iframe + blob Worker + 超时清理） |
| `src/lib/tavern/iframeSandbox.ts` | tavern-frame 围栏拆分、动作校验、srcdoc/CSP 桥接 |
| `src/server/records.ts` | queryRecords 的 display regex 变换（只改返回 content） |
| `src/server/masters.ts` | rawCard 存储卡字段、CARD_RAW_MAX_CHARS、serializeCardRawForStorage |
| `src/server/tavern/cardCompat.ts` | extractDepthPrompt（depth/role 归一） |
| `src/server/tavern/statusService.ts` | DB 读取最近 20 条、mes_example 种子、legacy 比较、resolveGreetingText |
| `src/lib/tavern/status.ts` | StatusSnapshot、抽取/合并/回填、fallback、isStatusFallbackValue（纯） |
| `src/lib/tavern/inlineStyle.ts` | sanitizeInlineStyle（纯） |
| `src/lib/tavern/cardFeatures.ts` | analyzeCardSupport / CardSupportReport（纯静态导入兼容报告） |
| `src/app/api/worldbook/route.ts`、`src/app/desktop/WorldbookPage.tsx`、`src/app/worldbook/worldbook.tsx` | 书级配置 API 与「本书配置」UI |
| `src/app/api/masters/import/route.ts`、`ImportCardDialog.tsx`、`ImportTranslateDialog.tsx` | 导入预览 support 与兼容检查展示 |
| `src/app/api/chat/variables/route.ts`、`src/app/desktop/VariablePanel.tsx` | 变量 GET/POST、乐观锁 409、面板编辑/重置、群 speaker scope |
| `src/app/api/chat/sandbox/route.ts`、`src/app/desktop/SandboxPanel.tsx` | 脚本权限/上下文 GET、setEnabled/applyPatches、手动运行面板 |
| `src/app/api/chat/group/route.ts`、`src/app/desktop/GroupChatDialog.tsx`、`/api/chat/route.ts`、`src/server/llm/chatTurn.ts` | 群创建/更新/删除 API、群管理 UI、聊天 speakerId 与按发言者隔离/群预算 |
| `src/components/MarkdownBody.tsx` | remarkRecoverStciHtml、SCHEMA、rehypeSafeInlineStyles、components 透传 |
| `src/components/ChatText.tsx` | lazy/memo、客户端 `{{...}}` 兜底、流式与旧消息入口；scopeId/onFrameAction |
| `src/components/TavernCardFrame.tsx` | TavernCardFrameView / TavernCardFrame：sandbox allow-scripts iframe、nonce、动作校验 |
| `src/lib/chatReplyLength.ts`、`src/app/desktop/ReplyControls.tsx` | 字数 1–4 档（第 4 档不限制）、规则文案；字数控件 max=4 |
| tests（见 §6.1 明细） | 最终：相关专项 26 个 / 525 条；全量 80 文件 / 1114 条 |

## 附录 B：一眼看懂「什么已有、什么没有」

- **已有**：CC V1/V2/V3 JSON+PNG tEXt 导入；CC 常用字段；character_book 条目 + 书级配置→世界书；动态世界书（probability / 分组 / sticky / cooldown / delay / selectiveLogic，会话状态）；首/备选开场白与切换；system_prompt `{{original}}`；PHI；mes_example；depth_prompt；char/user 宏与 ST 常用宏；六状态占位符；内联 style 安全 HTML 状态栏；旧首条开场白修复；声明式 regex_scripts 子集；rawCard / source_meta_json 元数据保真；导入预览兼容报告；**字数 1–4 档（不限制）与流式不重置修复；作用域 CSS（<style>/class）；显式会话变量（自动注册/面板/乐观锁）；受限脚本沙箱（显式启用）；tavern-frame iframe 沙箱；确定性 2–4 人群聊与群专用开场白**。
- **没有 / 待做（P2 其他与边界）**：V3 assets、CHARX；桌面流式富文本；精确 tokenizer；regex worker/RE2；脚本每轮自动执行与完整 TavernHelper/MVU API；群聊脚本 scope、网页端建群、GUI 加回成员、每轮多角色接力；frame 状态持久化/CPU 超时；scoped CSS 的子代 `>` 精确语义/@supports；宽高/网络图片加固。

> 读这份文档的人请遵守一个底线：**任何「让卡直接跑起来」的捷径，都不能把 `dangerouslySetInnerHTML`、`eval` 或把 `script/style/iframe/on*` 加回 HTML 白名单当作方案。** 后续方向是 §5 的剩余加固/增强（P2 其他），而不是给这张斗罗卡写特判。
