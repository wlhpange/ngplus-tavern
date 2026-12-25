# 酒馆（SillyTavern）角色卡兼容层：架构设计与路线图

> 仓库：ngplus-tavern（Next.js 14 · React 18 · TypeScript · SQLite）
> 分支：feat/electron-desktop　　文档日期：2026-12-25
> 依据：当前工作区代码（含未提交的兼容层改动）。本文覆盖三轮：**首轮**状态栏/状态/提示词接入（§4.1–4.5）；**第二轮** P1-1 书级世界书配置 + P1-5 导入兼容报告 + P1-0 一致性修复（§4.6）；**第三轮** P1-2 动态世界书 + P1-3 正则脚本 + P1-4 常用宏 + P1-6 原始字段/元数据保真（§4.7）。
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
- 仍缺的是 P2：显式/可编辑的会话变量与字段注册、iframe / JS / MVU 沙箱、scoped CSS、群聊、V3 assets 等。P1 的已知限制：regex 在主线程同步执行且 ReDoS 防护是保守静态扫描（非形式化证明）；状态快照字段仍固定六个。详见 §2.6、§5。
- 需要执行 JS 的卡（TavernHelper / JS-Slash-Runner / MVU）以及自定义 CSS、交互控件的卡，**不能靠扩大 HTML 白名单解决**，必须进入隔离沙箱（§3.7、§5 的 P2）。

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
| G1 | 数据成为数据 | 代码里没有按卡名/角色文案写的分支；换一张同构卡，只改导入数据。当前 `stci_` 前缀与中文标签是状态栏的**通用约定**，不是按卡特判；它们应继续收进字段注册表（§5）。 |
| G2 | 默认不信任 | 卡文本与模型输出都是不可信输入；富文本先按标签/属性/style 白名单过滤再交给 React，绝不把字符串拼进 HTML。 |
| G3 | 顺序固定 | 宏替换、状态填充、未知宏清理的次序固定并有单测；提示词侧与输出侧不混用。 |
| G4 | 可降级、可见 | 缺字段用固定 fallback；不支持的能力必须能说明（导入预览、文档），不静默吞掉。 |
| G5 | 老数据不破坏 | 旧会话可识别；首条开场白可原地修复；不删除历史。 |
| G6 | 扩展有边界 | 声明式能力进白名单；可执行代码、任意 CSS、交互控件只能进隔离沙箱。 |

**非目标**：复刻 SillyTavern 的完整功能（所有宏、角色组、TavernHelper API）；在应用同源环境执行卡内 JS；做可被卡篡改的提示词管理器；多角色群聊是 P2 之后的事。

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

**未映射而直接丢弃的字段**：V3 的 `nickname`、`assets`、`group_only_greetings`、`creation_date`、`modification_date`（以及根级未知字段）。`toImportedCard` 的注释写着「未识别的字段原样保留」，实际**只有 `extensions` 被保留**；顶层是重新构造的对象。`ImportedCard.spec` 只在预览/提交的临时响应里，落库后没有 spec 可查。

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
14. 回复字数硬规则（传了 replyLengthTier 时）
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
- 删除消息直接删 `chat_log` 行；因为状态是从消息派生的，删掉带新状态的那条后，下一轮会自然回退到更早状态 —— 这是派生式状态的唯一好处。
- 历史消息没有编辑接口（只有删除），所以不存在「编辑后快照失效」的路径。
- **没有**多角色、角色组（`group_only_greetings` 未映射）、群聊发言者字段。

### 2.5 状态与渲染（本次改动前）

- 没有 StatusSnapshot、没有状态提取、没有占位符填值；`expandReplyMacros` 在 char/user 替换后直接删掉所有 `{{...}}`。
- `MarkdownBody` 只挂 `remark-gfm` + `rehype-sanitize`（GitHub 默认 schema + img/a 少量放行）；**不挂 rehype-raw**。写在正文里的原始 HTML 不会成为元素；缩进 4 空格的 HTML 显示成代码块。
- `ChatText` 在客户端先做一次 `{{...}}` 清理，再 lazy 加载 MarkdownBody。流式：桌面端用纯文本 `<span>` 显示增量，结束后才用 ChatText；Web 端每个增量直接传给 ChatText（每帧都过同一套 sanitize）。

### 2.6 兼容缺口清单

以下按「是否阻断常见卡」排序。P1/P2 路线见 §5。

| 编号 | 状态（第三轮后） | 缺口 / 更新 | 依据 / 影响 |
| --- | --- | --- | --- |
| C01 | 已解决（P1-1） | 书级 scan_depth / token_budget / recursive_scanning 已能存、能改、参与激活；自动导入只认 `character_book.extensions`，顶层声明不自动生效 | `world_books` 新列、store config、core 桶预算/递归 |
| C02 | 已解决（P1-2） | probability / group / sticky / cooldown / delay / selectiveLogic 已生效，priority 仅用于组内选择；outlet / 向量 / automationId 仍未实现；数字 position 2/3 仍归 before | `worldbook/core.ts` + `worldbookRuntime.ts` + 状态表；§4.7 |
| C03 | 已解决（P1-0） | at_depth 世界书与 before/after、depth_prompt 一样做宏展开（含 ST 宏） | `tavernConsistency.test.ts`、`tavernMacros.test.ts` |
| C04 | 已解决（P1-4，子集） | random / pick / roll / time / date / weekday / newline 已实现（含上限、单遍、不递归）；EJS 模板与其它未注册宏仍不支持 | `lib/tavern/macros.ts`；§4.7 |
| C05 | 已解决（P1-3，声明式子集） | regex_scripts 的 prompt/display 两类、placement、depth、trimStrings、$1 模板已实现；**ReDoS 仅保守静态扫描 + 上限，非形式化证明；主线程同步执行**；JS 回调/lookaround/反向引用/嵌套量词/substituteRegex 非 0 拒绝 | `lib/tavern/regexScripts.ts`、`records.ts`、chatTurn；§4.7 |
| C06 | 已解决（P1-6） | 原始卡 opaque 副本（`masters.card_raw_json`）、spec / spec_version / imported_at、`world_books.source_meta_json` 已落库；**旧行 NULL 不自动回填**；这些元数据不进提示词/渲染 | `cardImport.ts`、`masters.ts`、store；§4.7 |
| C07 | 未解决 | 状态字段**固定六个**：标签写死为地点/当前状态/系统状态/持有词条/装备/物品；others 依赖 `id="stci_others_content"`；无字段注册表 | 其他卡的 `{{location}}` 占位符不会注册 → 被清掉 |
| C08 | 未解决 | 状态**只从最近 20 条 master 消息派生**，无独立存储/编辑/版本/重置；最新值覆盖旧值；20 条外丢失 | `loadLatestStatusSnapshot`；与 P2-1 对应 |
| C09 | 已解决（P1-0） | fallback 值用 `isStatusFallbackValue` 过滤；priorSnapshot 只取 `loadLatestStatusSnapshot`，不再 merge index0 种子 | `tavernConsistency.test.ts` |
| C10 | 未解决 | **样式能力仅内联 style**：`<style>`、class、@import、CSS 变量、position/z-index/动画/transform 等都会被剥；不支持 scoped CSS | `MarkdownBody.tsx` / `inlineStyle.ts`；P2-4 |
| C11 | 未解决 | 4 空格缩进恢复只认**首标签带 stci_ id** 且原始 Markdown 为缩进的代码块；外面包普通 div 就恢复不了 | `STCI_HTML_START` / `recoverStciHtml` |
| C12 | 未解决 | 旧会话只修复「尚未发言时的首条 master 开场白」；旧回复中被删掉的状态占位符**不可恢复**；`ChatText` 还会再清一次花括号 | `ensureChatGreeting` 的旧数据分支 |
| C13 | 已解决（P1-5） | 导入预览返回 `support: analyzeCardSupport(rawCard)`；桌面「酒馆兼容检查」面板，网页在翻译对话框展示；只提示不阻断 | 报告已同步第三轮能力（C16 已解决） |
| C14 | 未解决 | 多角色群聊 / group_only_greetings / 角色组未支持；V3 assets 不导入；仅 PNG 原图当头像 | schema 无参与者；P2-5 |
| C15 | 未解决（风险） | 允许 http(s) 的 `img src`（可跟踪/泄露 IP）；width/height 无尺寸钳制；卡文本整段进提示词；regex ReDoS 残余风险 | P2 之外的安全加固 |
| C16 | 已解决（报告同步） | **导入兼容报告已同步第三轮能力**：regex_scripts → supported「正则脚本（声明式子集）」、动态世界书 → supported；KNOWN_MACROS 加入 random/pick/roll/time/date/weekday/newline（带参数宏按 head 识别）；unmapped 项改称「未参与提示词/渲染的 CC 字段」并说明已存档；findings 顺序：js-extensions → active-html → inline-css → unknown-macros → book-config-declared → ejs-template → unmapped-card-fields | `cardFeatures.ts` + tests（10 条）；真实斗罗卡见 §4.4 |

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

**依赖方向**（禁止反向）：`src/lib/tavern/status.ts`（纯）← `src/server/llm/prompts.ts`（纯字符串）← `src/server/tavern/statusService.ts`（DB 读取）← `chatTurn.ts`（编排）。`inlineStyle.ts` 同时被客户端 MarkdownBody 引用，不依赖 Node/DOM。`cards.ts` 不反向 import 状态服务，避免环。

### 3.2 分层职责与契约

| 层 | 纯核心（无 IO、可单测） | 有状态适配 | 主要文件 | 边界 / 不变量 |
| --- | --- | --- | --- | --- |
| L0 卡数据规范化 | `toImportedCard`、`normalizeCard`、`convertCharacterBook`、`extractCharacterBookConfig`、`deriveGreeting`、`analyzeCardSupport`、`extractCharacterBookMeta`、`serializeCardRawForStorage` | 导入路由/预览、`createMasterFromCard`、DB 落库 | `src/server/cardImport.ts`、`cards.ts`、`worldbook/store.ts`、`lib/tavern/cardFeatures.ts` | 已知字段进 PersonaJson；**未映射字段另存 opaque raw/元数据（DB only，不进提示词/渲染）**；书级配置只从 extensions 自动读；卡文本永远只当数据 |
| L1 提示词适配 | `buildChatPrompt`、`expandCardMacros`、`expandTavernMacros`、`expandReplyMacros`、`buildExampleDialogueLayer`、`extractDepthPrompt`、`compileRegexScripts`、`applyRegexScripts` | `runChatConversation` 的注入/排序/正则副本、`resolveGreetingText`、`records.ts` 的 display 正则 | `llm/prompts.ts`、`llm/chatTurn.ts`、`tavern/cardCompat.ts`、`lib/tavern/{macros,regexScripts}.ts` | 顺序固定（§3.4）；世界书与卡文本不进 HTML 渲染；只在最外层清未知宏；regex 只改发送/显示副本 |
| L2 安全富文本 | `sanitizeInlineStyle`、`SCHEMA`、`sanitizeTreeStyles` | `ChatText`（lazy、memo、流式兜底） | `lib/tavern/inlineStyle.ts`、`components/MarkdownBody.tsx` | 必须 raw → sanitize → style filter；不得 `dangerouslySetInnerHTML`；无脚本/事件/危险协议 |
| L3 状态 / 变量 | `extractStatusSnapshot`、`mergeStatusSnapshots`、`fillStatusPlaceholders`、`STATUS_FALLBACKS`、`isStatusFallbackValue`、`readWorldBookDynamics`、`normalizeWorldBook*` | `statusService`（读最近 20 条 / mes_example 种子 / 旧开场白展开）；`worldbookRuntime`（会话内动态世界书状态） | `lib/tavern/status.ts`、`server/tavern/statusService.ts`、`server/tavern/worldbookRuntime.ts`、`worldbook/core.ts` | 状态快照纯函数不抛；fallback 不算真实状态；世界书状态按会话隔离、按 turn 重算、每会话 500 条上限；将来的显式状态变量是唯一真源 |
| L4 扩展边界 | — | — | —（**规划**） | 声明式可进白名单；可执行 JS/CSS/交互只能进隔离沙箱 |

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
- 危险容器**连内容一起删**（`SCHEMA.strip`）：`script`（默认就有）以及 `style, iframe, object, embed, svg, math, template, noscript, noembed, noframes, xmp, textarea, select, title`。`input`、`picture`、`source` 被从默认 tag 列表移除（input 可承载表单值/焦点；source 的 srcSet 不走 src 协议校验）。
- 其他不在 tagNames 里的普通标签：去掉标签、保留子节点（不是 strip）。不会「HTML 语法错误就整段报废」。

**属性白名单**（替换了默认 attributes 表，**className 一律不放行**）：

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

- 导入预览的 `inline-css` / `active-html` 等 finding 只是静态启发式提示，不改变本层边界；实际放行仍以 `SCHEMA` 与 `sanitizeInlineStyle` 为准。报告规则已同步第三轮能力（C16 已解决）。
- 显示侧 regex_scripts 在 `records.ts` 的 `queryRecords` 返回前应用（`scope=display`，按 role 取 target，`depth=本页倒序 index` 近似）：只改返回的 `content`，DB 原文与 `q` 搜索仍按原文。流式期间 `streamingReply` 仍为原文，完成后刷新走 queryRecords 的变换。
- 桌面端流式期间只显示纯文本（HomePage 的 `ngd-streamtext`），完成落库后重新用 ChatText 渲染为 HTML；Web 端每个增量都走 ChatText。两种路径都不绕过 sanitize；未闭合标签在流式过程中可能短暂显示为文本或结构不完整，是渐进解析的正常现象，最终以落库文本为准。
- 旧消息在读取时也走同一管线，所以**新的渲染能力对所有旧消息生效**；但旧回复在服务端写入时已被删掉的状态占位符，没有任何源文本可恢复（见 C12）。只有首条开场白有专用修复。
- `ChatText` 的客户端 `{{...}}` strip 是最后一道兜底（不改写 DB），故任何残留花括号（包括原本打算作为字面量显示的）都会被删。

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

**规划：从「消息里回推」升级为「显式会话变量」**

问题：状态只靠模型在回复里重抄 HTML，重抄就丢；20 条后过期；用户不能改。建议按以下顺序演进，但不改已有会话的派生兜底：

1. **字段注册表**：`StatusFieldDef { key, kind: "text" | "html-list" | "html-block", fallback, labels?, anchorId? }`。六个内置字段只是默认注册；从卡文本（first_mes / alternate_greetings / mes_example / 世界书）中扫描 `{{name}}`（正则 `/\{\{([a-z][a-z0-9_]{0,31})\}\}/g`）得到候选字段，排除 char/user/original 与已知 ST 宏（white-list），自动注册为 text 并给通用 fallback 或空串；重名与保留字拒绝。**运行时不再写死六个键** —— 新卡的新占位符不需要改代码。
2. **会话级持久化**：建议一表 `chat_session_vars`（`sessionId, key, valueJson, revision, source('seed'|'model'|'user'|'import'), updatedAt`）或 `chat_sessions.vars_json` + revision。初值来自 mes_example 的抽取；之后以它为唯一真源。`loadLatestStatusSnapshot` 降为「迁移旧会话 / 无变量时兜底」。
3. **写回协议**：不再要求模型重抄状态栏 HTML；优先从模型输出中解析结构化块（如 fenced json / JSON Patch）→ 校验 → 合并 → 提升 revision。只允许注册表中的 key / path；运营上限制 ops 数、字符串长度、嵌套深度；JSON parse 失败就保留旧状态，不半途写入。回填的 fallback 值已由 `isStatusFallbackValue` 过滤（C09 已修）；旧 HTML 抽快照只作迁移兜底，显式变量优先。
4. **用户可编辑**：变量面板读取/编辑/重置；`source='user'` 的值优先于 seed（除非用户清除）；展示走同一 sanitize；编辑变更写 revision，避免并发回合用旧值覆盖新值。
5. **字段自动注册 / 自动发现**：与第 1 点同一份注册表；导入报告的 `unknown-macros` 已能提示未注册占位符（P1-5）。**删除/改名要有迁移**。
6. **MVU 类 JSON patch**：等 P2 沙箱能跑可信边界后，再支持卡声明的变量更新脚本；核心仍只接收校验后的 JSON patch，绝不让脚本直接改提示词/system。

### 3.7 扩展边界：什么可白名单，什么必须沙箱

| 扩展 / 能力 | 例子 | 现在 / 建议级别 | 边界 |
| --- | --- | --- | --- |
| CC 数据字段、世界书条目、depth_prompt | description、character_book、extensions.depth_prompt | **直接支持**（depth_prompt 本次） | 仅数据、有类型校验；不改 code |
| 声明式宏 | random/pick/roll/time | **P1 可实现** | 纯字符串展开；无 eval；注入 RNG/时钟；单次展开，禁止链式展开炸弹 |
| 正则脚本 | extensions.regex_scripts 的 find/replace | **P1 可支持子集** | 声明式正则 + 字符串替换；无 JS 回调；超时/RE2 防 ReDoS；替换结果仍走 sanitize |
| 额外 HTML / 样式 | 状态栏 | **已支持内联 style 子集** | 只加数据白名单；禁止新脚本面 |
| 自定义 CSS（`<style>`、class 选择器） | 卡内全局主题、复杂布局 | **P2：沙箱 / scoped CSS** | 当前 `<style>` 直接连内容删；未来解析后仅作用在 card 作用域；禁止可逃逸对所有 UI 生效的选择器 |
| 交互控件 | button onclick、表单、依赖 JS 的 tabs | **P2：iframe 沙箱** | 不进 HTML 白名单；独立 origin；postMessage 白名单消息 |
| TavernHelper / JS-Slash-Runner / MVU | 执行卡内 JS、变量更新、DOM 脚本 | **P2：隔离执行器** | 沙箱无 host DOM/网络；只允许 JSON 进出；需用户显式开启 |
| V3 assets / 远端图片 | 卡内嵌图、外链 img | 部分（仅 http(s) img） | 远端请求有隐私风险；不执行 SVG；后续资产做本地化/尺寸限制 |
| 群聊 / 多角色 | 角色组 | **P2** | 发言者路由、预算隔离、每个角色独立世界书 |

**原则**：白名单只能扩「数据」，绝不因为一张卡需要就把 `script`、`iframe`、`style`、`on*` 加回 rehype-sanitize 的 schema。凡需要 **执行** 的东西，走单独组件 + 隔离环境 + 用户授权；它不能拿应用会话。

---

## 4. 本次落地清单（三轮合并）

以下为当前工作区相对分支基线的兼容层改动，均未提交。**首轮（Phase 1）**是状态栏 / 状态 / 提示词接入（§4.1–4.5 的明细）；**第二轮（Phase 2）**见 §4.6：P1-1 书级世界书配置、P1-5 导入兼容报告、P1-0 一致性修复；**第三轮（Phase 3）**见 §4.7：P1-2/3/4/6。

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
| 10 | 测试（新） | `tests/tavern/richHtml.test.ts`、`tests/tavern/status.test.ts`、`tests/llm/tavernCompat.test.ts` | 首轮 3 个专项；最终共 13 个专项 / 247 条，见 §6.1 |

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

### 4.4 验证记录（截至第三轮）

最终状态（2026-12-25）：

```text
$ pnpm test
 Test Files  68 passed (68)
      Tests  850 passed (850)

$ npx tsc --noEmit           → exit 0
$ pnpm build:next            → EXIT=0
Electron 生产构建 + 安装：/Applications/二周目协会.app
版本 2.0.0 (202612260021)；codesign verify ok
```

- 测试基线：651 → 696 → 848 → **850**。第三轮新增 7 个专项 / 152 条：`tests/server/worldbookDynamic.test.ts`（47）、`tests/llm/tavernDynamic.test.ts`（7）、`tests/tavern/macros.test.ts`（27）、`tests/llm/tavernMacros.test.ts`（15）、`tests/tavern/regexScripts.test.ts`（35）、`tests/llm/tavernRegex.test.ts`（7）、`tests/server/cardMetaFidelity.test.ts`（14）；最终报告同步使 cardFeatures 8 → 10 条（+2）。全量 68 文件 / 850 测试通过，`tsc --noEmit` 0。
- 第三轮覆盖：动态字段的归一/预算/递归交互、sticky / cooldown / delay / probability / group / selectiveLogic 回合表、会话状态持久化与清理；regex 的 prompt/display 两个入口、placement/depth/trim/替换模板/拒绝规则；7 个宏、上限与注入 runtime；rawCard/spec/source_meta_json 的写入/上限/翻译保留/旧行为。
- **真实 DB 临时副本迁移验收**：`masters` 新列 `card_raw_json / card_spec / card_spec_version / card_imported_at`、`world_books.source_meta_json`、`worldbook_session_state` 表均自动创建；旧 285 条斗罗书条目加载正常（书级 meta 默认 null）；`ensureChatGreeting` / `cycleChatGreeting` 正常且 state 为空；真实 DB 本体未改。
- **真实斗罗卡最终 `analyzeCardSupport`**：findings = `inline-css`（partial，count 12）、`book-config-declared`（partial，count 3）；supported = HTML 状态栏（安全渲染）、状态占位符（6 个）、mes_example 样例注入、depth_prompt 深度指令、**动态世界书（probability / 分组 / sticky / cooldown / delay）**、备选开场白。`extractCharacterBookConfig` 返回 `{scanDepth:null, tokenBudget:null, recursiveScanning:null}`（顶层只是声明）。
- 第二轮的真实卡 SSR、旧会话开场白修复、书级配置手动 50/500/false 后 3→1 条验证仍成立；本轮未改真实 DB / 安装版（验收用副本）。


### 4.5 仍未实现（截至第三轮）

P1-0 到 P1-6 已全部完成；剩余是 P2 与限制：**P2-1** 显式会话变量 / 字段注册 / 变量面板、**P2-2** MVU / TavernHelper 沙箱、**P2-3** iframe 前端卡、**P2-4** scoped CSS、**P2-5** 多角色群聊，以及 P2 其他（V3 assets、流式富文本、精确 token、regex worker/RE2）。另见 §2.6 的 C07 / C08 / C10 / C11 / C12 / C14 / C15。§5 只保留这些未完成项。

### 4.6 第二轮（Phase 2）落地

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

第三轮把剩余 P1 全部落地。代码位置 / 入口：

| 区域 | 文件 | 内容 |
| --- | --- | --- |
| 动态世界书模型 | `server/worldbook/core.ts` | `WorldBookEntryState`、`WorldBookEntryDynamics`、`readWorldBookDynamics`、`normalizeWorldBook{Probability,Duration,SelectiveLogic,Group,Priority}`、`DEFAULT_WORLD_BOOK_PROBABILITY=100`、`MAX_WORLD_BOOK_DURATION=1000`；`ActivateOptions.turn/state/random`；`ActivatedWorldBook.state` |
| 世界书会话状态 | `server/tavern/worldbookRuntime.ts`、`server/db/{schema,ddl}.ts` | `worldbook_session_state`（PK session_id+entry_id，INDEX user_id+session_id）；`countSessionUserTurns`、`loadSessionWorldbookState`、`saveSessionWorldbookState`（事务 upsert + 过期清理 + 每会话 500 条上限）、`clearSessionWorldbookState`；老库由 DDL `CREATE TABLE IF NOT EXISTS` 自动建 |
| 世界书编排 | `server/llm/chatTurn.ts` | 生成前 `countSessionUserTurns` + `loadSessionWorldbookState` → `activateWorldBook({...,turn,state,random: opts.worldbookRandom})` → 立即 `saveSessionWorldbookState`；`ChatConversationOptions extends ConversationOptions { worldbookRandom? }`；空会话开场白 / 换开场白成功 / 删会话 / 清会长聊天数据时 clear state |
| 正则脚本 | `lib/tavern/regexScripts.ts`（新）、`server/llm/chatTurn.ts`、`server/records.ts` | `extractRegexScripts`、`compileRegexScripts`、`applyRegexScripts`、`safeRegex`；`CardRegexScript` / `CompiledRegexScript` / `RegexScriptError`；prompt 侧作用在发送副本，display 侧只改 queryRecords 返回的 `content` |
| 常用宏 | `lib/tavern/macros.ts`（新）、`server/llm/prompts.ts`、`server/llm/chatTurn.ts`、`server/tavern/statusService.ts` | `MacroRuntime`、`expandTavernMacros`；`expandPromptMacros`；`expandReplyMacros` 第 5 参 `macroRuntime`；`ChatPromptContext.macroRuntime`；`buildCardSystemLayer` / `buildExampleDialogueLayer` 可选 runtime；`resolveGreetingText opts.macroRuntime`；`legacyGreetingText` **有意保持旧语义**（不展开 ST 宏） |
| 原始字段 / 元数据 | `server/cardImport.ts`、`server/masters.ts`、`server/worldbook/store.ts`、`server/translate.ts`、`server/db/{schema,ddl,migrations}.ts` | `ImportedCard.rawCard` / `specVersion`；`masters.card_raw_json`、`card_spec`、`card_spec_version`、`card_imported_at`；`world_books.source_meta_json`；`serializeCardRawForStorage`、`extractCharacterBookMeta`、`getWorldBookSourceMeta`；上限 2,000,000 字符（占位对象），旧行 NULL 不回填 |
| 测试（第三轮） | `tests/server/worldbookDynamic.test.ts` 47、`tests/llm/tavernDynamic.test.ts` 7、`tests/tavern/macros.test.ts` 27、`tests/llm/tavernMacros.test.ts` 15、`tests/tavern/regexScripts.test.ts` 35、`tests/llm/tavernRegex.test.ts` 7、`tests/server/cardMetaFidelity.test.ts` 14 | 新增 7 个专项 / 152 条；全量 68 文件 / 850 条（§4.4） |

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

---




## 5. 路线图：P1 常见卡即插即用 → P2 程序化卡

原则：**先修数据契约缺陷与可见性，再补声明式语义，最后才做沙箱。** 不要把「执行卡内 JS」当作兼容普通卡的捷径。

**P1 已全部完成并移出路线图（第三轮，2026-12-25）**：P1-0（at_depth 宏、fallback、priorSnapshot）、P1-1（书级世界书配置）、P1-2（动态世界书）、P1-3（regex 子集）、P1-4（常用宏）、P1-5（导入兼容报告）、P1-6（原始字段 / 元数据保真）。实施与口径见 §4.6、§4.7；regex 的 ReDoS / 主线程限制见 §4.7。

下面只列**未完成**的 P2 与后续加固。


### P2-1 显式会话变量 / 字段自动注册 / 变量面板

见 §3.6「规划」的 1–5。先做只读面板 + 字段注册表，再做可编辑与 patch。

- **风险 / 安全边界**：变量值展示必须 sanitize；patch 只接受注册表 key/路径、长度/数量上限、原子写；用户编辑与模型回合并发用 revision 防覆盖；不要把任意 JSON 直接塞进 system prompt（提示词注入来源）；变量名过滤保留字（char/user/original 等）；有变更审计/重置。
- **验收**：新卡新增 `{{my_field}}` 后无需改 `STATUS_PLACEHOLDER_KEYS` 即注册并可用；用户改值只影响本会话，刷新仍在；非法 patch 整笔拒绝；旧会话由现有抽取迁移且结果一致；删除会话时清理状态。

### P2-2 MVU / TavernHelper / JS-Slash-Runner 类卡（沙箱）

**目标**：给「需要执行 JS 才能跑的卡」一个隔离执行器：输入只读快照/最近消息，输出结构化 JSON（变量 patch + 可选显示文本）；**不**给它宿主 DOM、网络、文件、Cookie。

- 环境：Web 端用 `<iframe sandbox="allow-scripts">`（**不能** `allow-same-origin`）或 worker 隔离执行卡脚本；Electron 用独立 `WebContentsView`（`nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`）或 utility process。CSP `default-src 'none'`，禁 fetch/WebSocket、禁 top navigation、禁弹窗；唯一通道是带 nonce 的 `postMessage` 结构化消息。
- 调用协议：JSON in → JSON out；host 侧校验 patch（白名单 key、最大 ops、字符串长度、原子应用）；超时、内存、脚本长度有上限；沙箱崩溃只丢弃本轮 patch，不拖垮会话；每个卡首次执行要用户显式开启并展示来源/权限。
- **风险 / 安全边界**：沙箱必须真隔离（不要用 `allow-scripts allow-same-origin` 的 iframe、不要在渲染进程里 `eval`）；脚本不能改 system prompt、不能读 DB/其他会话；不要把 API Key/路径传给沙箱；允许的 API 面越小越好、按能力声明给（不自动全开）。
- **验收**：恶意脚本尝试 `window.parent`、`fetch`、`localStorage`、无限循环、超长 patch → 全部被挡且会话还能继续；合法 MVU 脚本的变量更新能下一轮回填；版本握手与错误显示；关掉开关完全无执行；评审检查没有 host 对象泄漏。

### P2-3 沙箱 iframe 前端卡（交互控件）

**目标**：用 iframe 承载依赖 JS 的交互控件（按钮/tab/骰子等），不再是 `rehype-sanitize` 白名单的一部分。

- 独立 `TavernCardFrame` 组件：`sandbox="allow-scripts"`（无 allow-same-origin）、srcdoc/本地 blob、每次挂载新 nonce、CSP 禁外部网络；高度可自适应但尺寸来自消息白名单；交互结果经 postMessage 交 host，host 验证后才改状态/发送消息。
- **风险 / 安全边界**：不能把 iframe 加回 Markdown 的 allowed tags 直接渲染；无 allow-top-navigation、无 allow-popups、无 allow-forms（除非显式）；不要把 host 的 localStorage 暴露；父页面不能 `postMessage` 任意 origin（校验 origin + nonce）。
- **验收**：恶意 iframe 的 top 跳转/弹窗/外联请求都失败；合法控件的点击发出消息但必须经由 host 校验；刷新/切会话后状态按约定恢复；无 iframe 的普通消息路径零影响。

### P2-4 scoped 自定义 CSS

**目标**：支持卡的 `<style>`/class（当前被剥），但不影响宿主与其它卡。

- 用 CSS parser（AST）过滤 at-rule（禁 `@import`、外部 `url()`、`@font-face` 外链等），把每条选择器限定在卡作用域（例如包一层 `[data-tavern-card="<id>"]`，或使用 `@scope`），属性复用 §3.5 的安全子集并去掉 position:fixed/pointer 劫持等；CSS 变量可限定作用域使用。
- **风险 / 安全边界**：CSS 能泄露信息/覆盖界面/劫持点击 → 必须真正 scope；解析失败整块丢弃，不要半应用；不能逃逸到 `:root`、全局选择器、`body`/`html`；不能禁用宿主交互。
- **验收**：两张卡各自 class 互不影响；`body{display:none}` 或全局选择器被 scope/丢弃；外链 url、@import、animation 等被移除；样式切换后清除旧 CSS；恶意 CSS 回归。

### P2-5 多角色群聊 / 角色组

**目标**：同一会话有多个角色；各自世界书/状态/开场白/发言者；`{{char}}` 在每条发言上下文中指当前发言者（或由协议显式指定）。管理 `group_only_greetings`。

- 数据：session participants + message speaker；每个角色自己的 mes_example 种子/变量；群聊**预算**有全局上限；发言路由（规则 or 选择器）先做确定性版本。
- **风险 / 安全边界**：角色卡之间的提示词串扰、worldbook 作用域、每个角色都可能 prompt-injection（不主权）；`{{char}}` 语义歧义必须在文档/测试一致；隐私隔离（每角色记忆）；上下文超限。
- **验收**：2–3 角色轮流发言、各自状态/世界书不串、发起者与消息 author 对应、群聊开场白与单人开场白互斥、未知发言人被拒；预算/轮数上限；退出/删除角色清理。

### P2 其他（按需）

- **V3 assets 与卡内嵌媒体**：安全解码（zip 炸弹上限）、MIME 白名单、SVG 不 inline；尺寸/磁盘配额；头像/背景统一走 `saveAsset`。
- **流式富文本**：若要把桌面端也改成逐步渲染状态栏，需要容忍未闭合 HTML，仍每帧 sanitize；验收断流回滚。当前“纯文本增量，完成后再富文本”是安全且可接受的。
- **token 精确计算**：现在 `ceil(chars/2)` 是预算近似；若要做严格预算，可引入 tokenizer，并保留粗估兜底。
- **regex 安全加固**：把 P1-3 的静态防线升级为 worker 超时或 RE2 兼容引擎，消除主线程同步 ReDoS 残余风险（当前 `(a|aa)+` 等可能未覆盖）。

---

## 6. 测试与验收策略

### 6.1 当前已有的自动化覆盖

| 文件 | 数量 | 方式 | 覆盖 |
| --- | --- | --- | --- |
| `tests/tavern/richHtml.test.ts` | 18 | vitest；`renderToStaticMarkup` 做 **SSR** | style 白名单/拒绝面；真实形态多行状态栏（details + 内联 style）；4 空格恢复；普通/围栏代码回归；script/事件/协议/表单/className/id 限制；安全属性透传；常规 Markdown 回归 |
| `tests/tavern/status.test.ts` | 17 | 纯函数 | 六键提取（嵌套 li/ul、CRLF、属性顺序、全半角冒号、标签在 strong 外、首组优先、纯占位符不算、畸形 HTML）；merge last-wins；fallback；`$&` 字面量；真实 first_mes 填完无 `{{` 残留；**fallback 过滤（isStatusFallbackValue）** |
| `tests/llm/tavernCompat.test.ts` | 17 | DB + `ScriptedModel` 的集成测试 | 首条开场白用 mes_example 种子填满；alternate fallback；旧版文本修复与 index；回复占位符填充/继承；mes_example 注入与优先级；depth_prompt 边界值 + 各 role 注入；opts.snapshot 覆盖；越界 index；userName 进入开场白/修复/index（含上一版无 userName 的 resolved） |
| `tests/server/worldbookConfig.test.ts` | 29 | DB + 纯函数 + API | 常量/clamp、extensions/顶层区分、createBook/更新/条目元数据、迁移、扫描深度优先级、桶预算 + 全局上限 + ignore_budget、递归三态、GET config / updateBookConfig / cloneFromMaster 复制 |
| `tests/tavern/cardFeatures.test.ts` | 10 | 纯函数 | 固定 findings 顺序与计数、supported 顺序（含动态世界书 / 正则 / 宏）、KNOWN_MACROS 带参宏名识别、V1/V2 兼容、真实斗罗缩样、book-config-declared（extensions vs 顶层）、unmapped 新文案 |
| `tests/llm/tavernConsistency.test.ts` | 4 | DB + `ScriptedModel` | at_depth 宏一致；fallback 不再回灌、alternate 不串 index0 种子；index0 种子仍能续用；新真实状态覆盖旧字段 |
| `tests/server/worldbookDynamic.test.ts` | 47 | 纯函数 + DB | 动态字段归一、sticky/cooldown/delay/probability/group/selectiveLogic 语义、预算/递归交互、会话状态与清理 |
| `tests/llm/tavernDynamic.test.ts` | 7 | DB + `ScriptedModel` | 会话 turn 计数、状态落库、LLM 失败不重掷、开场白/换开场白清状态、只读调用方 |
| `tests/tavern/macros.test.ts` | 27 | 纯函数 | random / pick / roll / time / date / weekday / newline、上限、非法字面量、seed / timeZone 注入 |
| `tests/llm/tavernMacros.test.ts` | 15 | 集成 | expandPromptMacros、一次提示词内缓存、prompt / reply / greeting 集成 |
| `tests/tavern/regexScripts.test.ts` | 35 | 纯函数 | 提取/编译/安全校验/颗粒度、placement、promptOnly/markdownOnly、depth、trim、替换模板、上限 |
| `tests/llm/tavernRegex.test.ts` | 7 | DB + `ScriptedModel` | prompt 侧 system/messages 副本变换、原 DB/扫描不变；display 侧 records 变换、q 搜原文、流式原文 |
| `tests/server/cardMetaFidelity.test.ts` | 14 | DB | rawCard / specVersion 原样保留、大卡占位、不可序列化 null、翻译保留、source_meta_json、旧行为 |

专项文件合计 **13 个 / 247 条**（前两轮 6 个 / 93 条 + 第三轮 7 个 / 152 条 + 最终报告同步 +2 条）。全量 **68 文件 / 850 测试通过**（2026-12-26 最终）；`npx tsc --noEmit` 退出码 0，`pnpm build:next` EXIT 0（§4.4）。这些测试覆盖截至第三轮的已落地能力；P2 仍需新验收。

### 6.2 测试分层（以后每项都用这一套）

| 层 | 目的 | 做法 / 工具 |
| --- | --- | --- |
| 纯函数单测 | 规则可枚举、无 IO、快 | `sanitizeInlineStyle`、`extractStatusSnapshot`、`fillStatusPlaceholders`、`extractDepthPrompt`、`parseDecorators`、`activateWorldBook`、`extractCharacterBookConfig`、`analyzeCardSupport`、`expandTavernMacros`、`compileRegexScripts` / `applyRegexScripts`、`readWorldBookDynamics` 都是纯函数。表驱动写合法/边界/非法三列；断言不抛、不修改输入 |
| SSR 安全 | 确认「字符串最终没变成可执行 HTML」 | `renderToStaticMarkup(<MarkdownBody text=…>)`（Node，不需要 DOM）。对输出再解析/断言：无 `<script`/`on*=`/`javascript:`/`style="position`；同时断言该留的元素还在（避免「全删光」被误认为安全）。当前 richHtml 用的就是这个模式 |
| DB / 集成 | 跨层行为、种子、会话隔离 | 现有 `createTestDb` + `ScriptedModel`（`tests/llm/helpers.ts`）；真实 SQLite in-memory；断言 DB 文书与 LLM 收到的 system/messages。**不要 mock 掉 sanitize 或宏替换** |
| E2E / 视觉 | 真浏览器里的排版、折叠、流式 | 按仓库现有 Playwright/Electron QA 方式（`scripts/qa-*.mjs` + mock OpenAI 模型）新增一批：导入缩样卡 → 看状态栏折叠展开 → 发送 → 新状态出现 → 换开场白 → 刷新旧会话 |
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
  4. **ST 进阶特性卡**：有 character_book 书级配置、probability/group/sticky、regex_scripts、random/roll、`<style>`、TavernHelper 标记；用于 P1/P2 的功能报告与逐步验收。
- 手测剧本（无自动化也可跑）：导入 → 预览（是否报告未支持）→ 打开会话看状态栏折叠且样式在 → 发一句让模型输出新的状态栏 → 旧字段是否被新值覆盖、未出现的字段是否继承 → 换一条开场白（种子/ fallback 是否符合新口径）→ 刷新页面 → 旧会话修复（旧版开场白）→ 普通 Markdown 任务模式无回归。

### 6.4 扩展点 / 适配器注册（规划）

当前是固定函数直接调用。P1 起建议抽「声明式注册表」，让新宏/新状态字段不改主流程；**不**做动态加载第三方 JS 的插件系统。

> 注：P1-5 已先落地简化版报告接口——`analyzeCardSupport(rawCard): CardSupportReport`（`findings`/`supported`，见 §4.6）在 `lib/tavern/cardFeatures.ts`；下面 `FeatureReport` / `TavernCapability` 的通用草案仍是规划，不是当前 API。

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
  // 注意：没有 run()/eval()。可执行扩展另走 §5 P2 沙箱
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

> 本节是「按现状能怎么写卡」的速查。标注「规划」的尚未生效。当前实现的目标是：**普通 CC V2/V3 卡 + 内联样式的静态状态栏 + 六个状态占位符**可以直接用。

### 7.1 会被读取的字段

- V1 平铺与 V2/V3 的 `data` 都支持；PNG 用 `chara`/`ccv3` tEXt chunk（ccv3 优先）。CHARX（zip）不支持。
- 参与提示词的字段：`description`、`scenario`、`personality`、`first_mes`、`alternate_greetings`、`mes_example`、`system_prompt`、`post_history_instructions`、`extensions.depth_prompt`、`character_book`（→ 世界书）、`extensions` 中后续支持的声明式字段。
- 只存/只翻译、**不进提示词**：`creator_notes`、`tags`、`creator`、`character_version`。
- 未映射字段（`nickname`、`assets`、`group_only_greetings`、`creation_date`、`modification_date` 等）**不再丢**：整张原始 JSON 存为 opaque `rawCard` → `masters.card_raw_json`（另有 `card_spec / card_spec_version / card_imported_at`）；`character_book` 去掉 entries 的元数据存 `world_books.source_meta_json`。**只存 DB，不进 persona / 提示词 / 渲染**；旧导入行这些列为 NULL，不自动回填。导入报告把这类字段列成「未参与提示词/渲染的 CC 字段」并说明已存档。
- `personality` 可以是数组；若写成字符串，会按换行 / `、` / `,` / `，` 自动切。`tags`、`alternate_greetings` 同样宽松。
- `character_book` 的**条目**会导入为世界书。**书级配置**（scan_depth / token_budget / recursive_scanning）只从 `character_book.extensions` 自动读取并生效（范围 0–100 / 0–8192 / bool；缺省 2 / 1500 / 开）；`character_book` **顶层**的同名字段只是声明、不自动生效，可在「世界书 → 本书配置」手动设置覆盖。
- 导入预览会显示「酒馆兼容检查」：findings 逐项列 severity / count / detail / 最多 3 条 ≤40 字的例子，supported 列已适配项；只是静态提示，不阻断导入。顶层书级配置声明会成为 `book-config-declared`（partial），`character_book.extensions` 中有效配置才算 supported「世界书书级配置」。（报告现已同步第三轮能力，C16 已解决。）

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

- 只有这六个**状态**键会被填值（当前实现写死六个）；**精确、小写、花括号内无空格**。其他 `{{foo}}` 在输出（开场白/回复）会被删除；在提示词里则原样保留。
- `{{char}}`/`{{user}}` 在聊天提示词的主要字段中替换（system_prompt / 卡正文 / 世界书 before-after **与 at_depth** / depth_prompt / mes_example / PHI 等）；P1-0 后 at_depth 也已一致。`{{original}}` 只认 system_prompt。
- **ST 宏（P1-4，已支持）**：`{{random::a,b}}` / `{{random:a,b}}`（≤50 候选）、`{{pick::…}}`、`{{roll:1d6}}`（`2d4+3`、`1d20-2` 也可；1..100 颗、2..1000 面、±1000）、`{{time}}`（HH:MM）、`{{date}}`（YYYY-MM-DD）、`{{weekday}}`（英文）、`{{newline}}`。宏名大小写不敏感，参数两端空白忽略；单遍不递归，每次最多 64 个成功展开，输入 >200k 原样；未注册 / 非法 / 超限宏原样保留（提示词保留，输出侧清）。仍未支持：`{{trim}}`、其它 ST 宏、EJS 模板、MVU 变量。
- char/user 宏仍是精确匹配、大小写敏感；替换是单遍的（替换值不会再次展开；最终清理未知宏仍会删掉快照值里的 `{{...}}` 字面量）。ST 宏与 `{{char}}/{{user}}` 在 `expandReplyMacros` 中按 char/user → ST 宏 → 状态填充 → 清未知的顺序执行。

**状态抽取契约（写状态栏时请遵守）**

- 三个简单字段：`<li><strong>地点:</strong> <span>…</span></li>`（标签可以是 `当前状态`、`系统状态`，冒号可有可无/全角或半角，可在 strong 内或外）。取该 li 中标签后的**第一个 span**；值会压缩空白。标签还会去掉首尾空白与尾部冒号再比对。
- 两个列表：`<li><strong>持有词条:</strong> <ul><li>…</li></ul></li>`（`装备/物品` 或 `物品/装备`）。取该 li 中标签后的**第一个 `<ul>` 的内部 HTML**；请把整个 `<li>` 片段的形式（`{{user_traits}}`）放在 `<ul>` 内。
- 其他人物：必须有 **`id="stci_others_content"`** 的容器（一个 div），其内部 HTML 就是值。`{{other_characters_status}}` 放在里面即可。
- 只认第一个同名标签、第一组示例；HTML 注释会被先删掉（不要依赖注释里的模板参与状态抽取）。值如果只有 `{{...}}` 会被当作模板不当状态。
- **种子**：仅**第一条开场白**（index 0）在开场时从 `mes_example` 抽取初始状态。第 2 条起 alternate 没有种子，占位符走 fallback「未知/暂无记录」；需要真实初始值就先写字面值。第二轮已修：`isStatusFallbackValue` 过滤等于 fallback 的值，`runChatConversation` 的 priorSnapshot 只取最近 master 消息，不再 merge index0 种子 —— fallback 不再回灌、也不串 index0 种子（index0 种子来自已落库的 greeting）。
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
- `class`、`on*`、`srcdoc`、`name` 等一律不放行。`h1..h6` 在聊天消息里会渲染成 `<p>`（样式、内容保留），因为聊天 UI 不采用文档标题层级。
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
- **不支持**（会丢）：`position` 系列、`inset/top/left/right/bottom`、`z-index`、`float`、`transform`、`transition`、`animation`、`filter/backdrop-filter`、`clip-path`、`visibility`、`pointer-events`、CSS 变量/`var()`、`url()`、`@import`。用 `<style>`/`class` 做主题、布局定位、动画、hover（伪类也不支持）的卡看不到预期效果（C10）。

### 7.5 会被剥离的内容与原因

| 被剥离 / 被拒绝 | 结果 | 原因 |
| --- | --- | --- |
| `<script>`、`<style>`、`<iframe>`、`<object>`、`<embed>`、`<svg>`、`<math>`、`<template>`、`<noscript>`、`<noembed>`、`<noframes>`、`<xmp>`、`<textarea>`、`<select>`、`<title>` | **连内容一起删** | 可执行、可嵌入、可读取宿主或 CSS；不能靠白名单放行 |
| `<input>`、`<picture>`、`<source>` | 从默认标签去掉（input 原本用于 GFM 任务列表） | 表单/焦点值、srcSet 绕过协议过滤 |
| 所有 `on*`、`srcdoc`、`javascript:`、`data:` | 删除属性/链接 | 事件执行 / 危险协议 |
| `class`、非 `stci_` 的 id、`name` | 删除 | 全局 CSS 污染、DOM clobbering |
| `position:fixed/absolute`、`z-index`、动画、`url()`、`var()`、`@import` 等 | 删对应声明或整段 style 属性 | 覆盖整个应用、劫持点击、加载外部 URL、变量逃逸 |
| `<style>` 里的一切全局 CSS | 不生效 | 当前没有作用域化的 CSS；规划 P2-4 |
| 任何 `<script>` / onclick 交互、表单控件、iframe 控件 | 不工作 | 需沙箱，见 §3.7 / §5 P2 |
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

1. 六个状态占位符拼写/大小写正确；没有自创的 `{{reputation}}` 之类（当前会被删）。要用新字段，等字段注册表（P2-1）。
2. `mes_example` 的**第一组**示例里放了同结构的状态栏、完整标签与 `stci_others_content`，并把真实值写进去（不要全写占位符）；否则首条开场白只能是 fallback。
3. 状态栏不要缩进 4 空格；不要用围栏代码；首选 `<div id="stci_…">` 开头。
4. 只用内联 style；不要依赖 `<style>`、`class`、`:hover`、`position`、动画；不要写 onclick/script/iframe。
5. `{{original}}` 只放在 system_prompt；PHI 里不会特判它。
6. alternate greetings 用占位符时没有种子 → 先直接写分支的真实状态，或接受 fallback（fallback 不会再回灌成状态，index0 种子也不会串入）。
7. 图片只放 http(s)；`data:` 不支持（当前）。大 mes_example / 世界书会吃上下文；先用导入预览/人工估算体积。
8. `regex_scripts`（声明式子集，≤50 条）、`random/pick/roll/time/weekday/date/newline` 宏、世界书动态字段（probability/group/sticky/cooldown/delay/selectiveLogic）第三轮已支持；限制见 §7.7、§7.8。仍未支持：MVU/TavernHelper、`<style>` 主题、多角色 group_only_greetings 等 P2。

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
- 导入报告是静态提示（不执行卡），以 `findings` / `supported` 展示。**报告已同步第三轮**：不再把 regex_scripts / 动态世界书列为 finding，分别列为 supported「正则脚本（声明式子集）」「动态世界书（probability / 分组 / sticky / cooldown / delay）」；KNOWN_MACROS 加入 random/pick/roll/time/date/weekday/newline 并识别带参数的宏；`unmapped-card-fields` 改称「未参与提示词/渲染的 CC 字段」并说明已存档；findings 顺序为 js-extensions → active-html → inline-css → unknown-macros → book-config-declared → ejs-template → unmapped-card-fields。

---

## 附录 A：文件索引（按层）

| 文件 | 角色 |
| --- | --- |
| `src/server/cardImport.ts` | JSON/PNG 解析、V1/V2/V3 判定、toImportedCard |
| `src/server/cards.ts` | normalizeCard、parseCard、deriveGreeting、allGreetings、关系阶段默认 |
| `src/server/worldbook/core.ts` | 装饰器解析、关键词匹配、activateWorldBook（纯）；WorldBookConfig、书级扫描/预算/递归；动态字段归一、sticky/cooldown/delay/probability/group/selectiveLogic、turn/state/random |
| `src/server/worldbook/store.ts` | 书册/条目 CRUD、分配、书级 config 读写、source meta、convertCharacterBook / parseLorebook / extractCharacterBookConfig / extractCharacterBookMeta |
| `src/server/tavern/worldbookRuntime.ts` | worldbook_session_state 的 count/load/save/clear；500 条上限 |
| `src/server/llm/prompts.ts` | buildChatPrompt 层序、expandCardMacros、expandPromptMacros、expandReplyMacros（ST 宏第 5 参）、buildExampleDialogueLayer、depth 字段解析 |
| `src/server/llm/chatTurn.ts` | 开场白解析/修复/切换、priorSnapshot、depth_prompt/at_depth 注入、世界书动态状态编排、regex 副本、回复落库 |
| `src/lib/tavern/macros.ts` | expandTavernMacros / MacroRuntime（random/pick/roll/time/date/weekday/newline） |
| `src/lib/tavern/regexScripts.ts` | extract/compile/applyRegexScripts、safeRegex、声明式 regex 子集 |
| `src/server/records.ts` | queryRecords 的 display regex 变换（只改返回 content） |
| `src/server/masters.ts` | rawCard 存储卡字段、CARD_RAW_MAX_CHARS、serializeCardRawForStorage |
| `src/server/tavern/cardCompat.ts` | extractDepthPrompt（depth/role 归一） |
| `src/server/tavern/statusService.ts` | DB 读取最近 20 条、mes_example 种子、legacy 比较、resolveGreetingText |
| `src/lib/tavern/status.ts` | StatusSnapshot、抽取/合并/回填、fallback、isStatusFallbackValue（纯） |
| `src/lib/tavern/inlineStyle.ts` | sanitizeInlineStyle（纯） |
| `src/lib/tavern/cardFeatures.ts` | analyzeCardSupport / CardSupportReport（纯静态导入兼容报告） |
| `src/app/api/worldbook/route.ts`、`src/app/desktop/WorldbookPage.tsx`、`src/app/worldbook/worldbook.tsx` | 书级配置 API 与「本书配置」UI |
| `src/app/api/masters/import/route.ts`、`ImportCardDialog.tsx`、`ImportTranslateDialog.tsx` | 导入预览 support 与兼容检查展示 |
| `src/components/MarkdownBody.tsx` | remarkRecoverStciHtml、SCHEMA、rehypeSafeInlineStyles、components 透传 |
| `src/components/ChatText.tsx` | lazy/memo、客户端 `{{...}}` 兜底、流式与旧消息入口 |
| tests（见 §6.1 明细） | 最终：13 个专项 / 247 条；全量 68 文件 / 850 条 |

## 附录 B：一眼看懂「什么已有、什么没有」

- **已有**：CC V1/V2/V3 JSON+PNG tEXt 导入；CC 常用字段；character_book 条目 + 书级配置→世界书；动态世界书（probability / 分组 / sticky / cooldown / delay / selectiveLogic，会话状态）；首/备选开场白与切换；system_prompt `{{original}}`；PHI；mes_example；depth_prompt；char/user 宏与 ST 常用宏；六状态占位符；内联 style 安全 HTML 状态栏；旧首条开场白修复；声明式 regex_scripts 子集；rawCard / source_meta_json 元数据保真；导入预览兼容报告。
- **没有（P2）**：状态变量持久化/编辑/字段注册；`<style>`/class/scoped CSS；iframe/JS/TavernHelper/MVU 沙箱；多角色群聊；V3 assets / CHARX；流式富文本；regex worker/RE2 加固。

> 读这份文档的人请遵守一个底线：**任何「让卡直接跑起来」的捷径，都不能把 `dangerouslySetInnerHTML`、`eval` 或把 `script/style/iframe/on*` 加回 HTML 白名单当作方案。** 下一步的正确方向是 §5 的声明式能力 + 可见性报告 + 隔离沙箱，而不是给这张斗罗卡写特判。
