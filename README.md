中文 | [English](./README.en.md)

# 二周目协会 · NG+ Guild

一间只有一个人的小协会。你和 AI「会长」对话，把想做却一直没做成的事锻造成委托；完成后结算经验与金币，升级、晋段、维持连击。也可以切到酒馆模式，单纯和角色待一会儿。

单用户、本机运行。技术栈：Next.js 14 · React 18 · SQLite（drizzle + better-sqlite3）· 任意 OpenAI 兼容模型。桌面端是 **Electron + 独立桌面渲染层**；手机/浏览器可继续使用原来的 Web 页面。

## macOS 桌面版（Electron）

2026-12 起，macOS 桌面端整体更换引擎：**Electron 45 + 全新 React/CSS 桌面渲染层**（`/desktop`），同包携带 Node runtime 与 Next.js standalone 后端。业务、提示词、SQLite 存档与全部 API 和旧版共用，但界面、布局、交互是新的「夜航会馆」——不是把旧的移动 Web 页面套壳。

<a href="./docs/DESKTOP-APP.md"><img src="./docs/screenshots/desktop/01-home-quest.jpg" width="820" alt="macOS 桌面版主厅 · 任务模式" /></a>

- 构建 / 安装：`scripts/build-electron.sh --install`（安装到 `/Applications/二周目协会.app`；成功后自动移除 `dist/二周目协会.app` 同名副本，避免 Finder/Spotlight 搜出两个；需要分发产物时不带 `--install` 构建。脚本会生成干净种子库，不碰真实数据）
- 架构、设计系统、功能版图、数据、API Key 与 QA：**[docs/DESKTOP-APP.md](./docs/DESKTOP-APP.md)**；Bug 巡检记录：[docs/BUG-TEST.md](./docs/BUG-TEST.md)
- 首次启动走「推门 → 择主」；模型 Key 可在「设置 → 模型与渠道」里直接填，写入本机 `env.local`（0600）并自动重启后端
- 会长形象：**夜航肖像**——主厅与会长卡用大幅立绘 + 金线星象牌兜底；「肖像」可上传常服 / 暗面（`avatar_alt`，仅 R18 开启时显示）
- 界面字号：默认 118%，「设置 → 协会 → 界面字号」100%–140%；`⌘ =` / `⌘ −` / `⌘ 0`
- 桌面手感：原生 CSS 滚动 + GPU 合成 + 消息行 memo + 输入框状态隔离；安装版实测（空闲 / 滚动 / 连续输入）rAF 间隔中位数 6.1ms、p95 ≤ 6.7ms，无 long task
- 原生菜单：⌘1…9 前往、⌘, 设置、⌘W 关闭窗口、⌘K 命令面板、撤销/剪切/复制/粘贴、系统文件对话框
- 旧 SwiftUI 桌面实现及相关源码 / 文档 / 截图已清理；当前桌面端只维护 Electron 实现

> 桌面版截图使用 QA 演示档；首次打开是空档。原有 `~/Library/Application Support/NgPlusGuild/` 的存档与 `env.local` 会被直接继承。

## 桌面版界面预览

<table>
  <tr>
    <td align="center"><img src="./docs/screenshots/desktop/01-home-quest.jpg" width="300" /><br /><sub>主厅 · 任务</sub></td>
    <td align="center"><img src="./docs/screenshots/desktop/02-home-chat.jpg" width="300" /><br /><sub>主厅 · 酒馆</sub></td>
    <td align="center"><img src="./docs/screenshots/desktop/10-masters.jpg" width="300" /><br /><sub>会长们</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="./docs/screenshots/desktop/03-quests.jpg" width="300" /><br /><sub>委托告示板</sub></td>
    <td align="center"><img src="./docs/screenshots/desktop/04-character.jpg" width="300" /><br /><sub>冒险者档案</sub></td>
    <td align="center"><img src="./docs/screenshots/desktop/05-shop.jpg" width="300" /><br /><sub>协会商店</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="./docs/screenshots/desktop/06-skills.jpg" width="300" /><br /><sub>技能星图</sub></td>
    <td align="center"><img src="./docs/screenshots/desktop/07-worldbook.jpg" width="300" /><br /><sub>世界书</sub></td>
    <td align="center"><img src="./docs/screenshots/desktop/08-memory.jpg" width="300" /><br /><sub>记忆书</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="./docs/screenshots/desktop/09-records.jpg" width="300" /><br /><sub>聊天记录</sub></td>
    <td align="center"><img src="./docs/screenshots/desktop/11-settings-general.jpg" width="300" /><br /><sub>设置 · 协会与字号</sub></td>
    <td align="center"><img src="./docs/screenshots/desktop/12-settings-model.jpg" width="300" /><br /><sub>设置 · 模型与渠道</sub></td>
  </tr>
</table>

> 全部 27 张桌面截图（含推门、择主、四个设置页签）在 [`docs/screenshots/desktop/`](./docs/screenshots/desktop/)。推门/择主截图见 [00-gate.jpg](./docs/screenshots/desktop/00-gate.jpg)、[00-onboarding.jpg](./docs/screenshots/desktop/00-onboarding.jpg)。

## Web 版界面预览

<details>
<summary>旧版移动优先 Web / PWA 页面（仍保留在 `/`）</summary>

<table>
  <tr>
    <td align="center"><img src="./docs/screenshots/01-gate.jpg" width="200" /><br /><sub>推门</sub></td>
    <td align="center"><img src="./docs/screenshots/02-masters.jpg" width="200" /><br /><sub>选择会长</sub></td>
    <td align="center"><img src="./docs/screenshots/03-chat.jpg" width="200" /><br /><sub>对话 / 任务</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="./docs/screenshots/04-panel.jpg" width="200" /><br /><sub>角色面板</sub></td>
    <td align="center"><img src="./docs/screenshots/05-shop.jpg" width="200" /><br /><sub>协会商店</sub></td>
    <td align="center"><img src="./docs/screenshots/06-skills.jpg" width="200" /><br /><sub>技能树</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="./docs/screenshots/07-worldbook.jpg" width="200" /><br /><sub>世界书</sub></td>
    <td align="center"><img src="./docs/screenshots/08-model.jpg" width="200" /><br /><sub>模型与渠道</sub></td>
    <td align="center"><img src="./docs/screenshots/09-image.jpg" width="200" /><br /><sub>生图设置</sub></td>
  </tr>
</table>

</details>

> 截图来自全新的初始档，不含任何个人数据。

## 许可与内容

- 非商业许可：[PolyForm Noncommercial 1.0.0](./LICENSE)。可以自由使用、修改、分发，**不能商用**。
- 含 R18 内容开关，默认关闭，**18+**。
- 单用户、没有登录与鉴权，**不要部署到公网**。
- `public/sprites/lpc/` 的像素素材按各自许可分发，署名见 [docs/CREDITS-lpc.md](./docs/CREDITS-lpc.md)。

## 分支

- `main`：Web / PWA 基线（Next.js 移动优先页面）。
- `feat/electron-desktop`：Electron 桌面版（全新 `/desktop` 渲染层；本分支），基于 `main`。
- `android`：Android 端归档（Expo / React Native，最后版本 0.1.2），仅作备份，不再维护。
- `web`：旧的 Web 归档分支，内容与 `main` 相同。

## 环境要求

- Node.js **22+**
- pnpm（`npm i -g pnpm`）或 npm
- 一个 OpenAI 兼容的 API（DeepSeek / OpenCode Go / 你自己的服务）
- 生图：本地 FLUX.2 klein 4B Q4 + NSFW LoRA（mflux，16GB 可跑）、**Venice 云端 R18 API（按张付费，约 6–10 秒）**，或自定义 OpenAI 兼容生图接口
- macOS 桌面版构建：macOS 14+ / arm64（Electron 45 作为 devDependency 安装）

## 安装与启动（Web / PWA）

```bash
git clone https://github.com/wlhpange/ngplus-tavern.git
cd ngplus-tavern
pnpm install
cp .env.example .env.local
pnpm db:migrate
pnpm dev
```

打开 `http://localhost:3000`。停止服务：在本窗口按 **Control + C**。

也可以双击对应平台的脚本，同样是前台运行（Ctrl+C 停止）：

| 平台 | 双击这个 | 说明 |
|---|---|---|
| **macOS** | `start-mac.command` | 前台运行；加 `--background` 才后台，停止用 `stop-mac.command` |
| **Windows** | `start.bat` | 前台运行 |
| Linux / macOS 终端 / Windows Git Bash | `./start.sh` | 前台运行 |
| Android · Termux | `./start-termux.sh` | Termux 环境用 |

## 先配模型

第一次进来，去「设置 → 模型与渠道」：

- **自定义 API**：填你自己的 OpenAI 兼容地址、模型名和 Key（本机服务 Key 可留空）。
- **DeepSeek 官方 / OpenCode Go**：在 `.env.local` 里填对应 Key（见 `.env.example`）。
- 填完点「测试连接」。

生图在「设置 → 配图与暗面」：后端选「本地 mflux」「Venice API」或「自定义 API」，按需填地址 / 模型 / Key。**生图不需要开端口**，mflux 是本机命令；Venice 是按张计费的第三方 R18 API。

## 使用指南

**第一次**：推门 → 选会长（第五扇门可以按你的描述让 AI 造一位）→ 说一件想做的事 → 生成第一份委托 → 接受。

**任务模式**：用来汇报和结算。做完一件委托，进来说一句，会长判定后结算经验、金币和属性。升级、晋段、连击都在这里。

**聊天模式**：纯角色扮演，没有数值。可以开多段会话，每段有自己的开场白和记忆。

**回复字数与回复选项**：酒馆输入框下方 hint 行右侧有一个小胶囊「字数 二档 · 1000–2000 字」，点开后在输入框上方弹出字数浮层：拖滑块或点一档 / 二档 / 三档刻度——一档 100–1000 字（轻聊）、二档 1000–2000 字（标准，默认）、三档 2000–5000 字（长篇）——立即生效并按每段会话分别记住，刷新 / 重启仍在（点档位、按 Esc 或点外面可关闭浮层）；任务模式不显示。

**回复选项 v4（2026-12-21）**：不再自动出——每一轮（含开场白、真实回复、刷新 / 切会话后）只要最后一条是会长回复、且当前还没有选项，输入框上方就只显示「生成回复选项」小按钮（提示「不自动生成 · 点一下按上文 + 世界书来写」）；点一下才生成，可「换一批」、收起 / 展开（展开态完整显示全部选项，极长文案 / 矮窗口才在选项区内滚动；收起后是一条窄条），点一条直接发送并沿用当前字数档位。

- **条数与顺序**：**R18 开启恰好 5 条**，固定顺序 正常 → 幽默 → 反驳/嘲讽/训斥 → 神人 → R18；**R18 关闭恰好 4 条**（前 4 种，没有 R18，也绝无色情 / 性俚语）。
- **五种风格**：正常 = 中式口语、像微信回熟人；幽默 = 接具体点 → 换算具体小账 / 小麻烦 → 包袱压最后 4–12 字 → 说完就收；反驳 / 嘲讽 / 训斥 = 贴吧味在句法不在词库、抓原话漏洞、3 句内短句连击、语气助词少；神人 = 弱智吧式自洽荒诞 / 超级迷惑行为（能用一句话复述荒诞逻辑，不是烂梗 / 发癫）；R18 = 成人露骨口语 + 俚语词库，按玩家性别选词，必须显式标 R18、足够露骨（露骨性行为动词 + 直白身体词 / 性俚语）。
- **去鱼八股 / 去 AI 腔**：系统规避单字硬切、认错官腔、总结癖、穿帮自述、复读固定短语、固定句式，以及万能接话、言情 / 日式轻小说腔、批内差异配额等；每条 8–110 字且至少 2 条 ≤35 字。
- **上下文**：生成以最近对话为主、世界书加权，并带上会长性格 / 说话方式、玩家冒险者设定与当前关系阶段。

详见 [回复选项提示词设计](./docs/REPLY-OPTIONS-PROMPT.md)。

**其他页面**：

- 委托板：按状态看所有委托，完成的可以一键重挂。
- 面板：等级、六维、评级、称号、图鉴、月账单。
- 商店：休整卷轴（断签时保连击）与礼物；送礼推进好感，按会长各记一份。
- 技能树：金币 + 等级解锁，效果在结算/签到时生效。
- 世界书：给会长加设定，按关键词或常驻注入，可挂给多位会长。
- 记忆书：会长在对话里自动记下的事，分「永久记忆」和每段酒馆对话的私有记忆，可改可删。
- 冒险者卡：关于你自己的设定，任务和聊天都会带上。

**R18 开关**：桌面版在 设置 → 协会 → R18 内容；Web 版默认隐藏，在设置页连点标题区 5 下出现，旁边可以「收起」。

开启 R18 后，聊天右栏的会长肖像下方会出现 **明面 / 暗面** 切换；切到暗面还能看到该会长的「暗面时刻」相册。

## 生图（可选）

### Venice 云端 R18 API（2026-12-19，推荐）

设置 →「配图与暗面」→ 生图后端选 **Venice API**，填 API Key（存本机，只在请求时发到 `api.venice.ai`）。API 支持成人内容；按张预付，不用订阅。实测 6–9 秒/张，比本机 mflux 快 15 倍以上：

| 模型（每次生成前可临时换） | 用途 | 价格 | 实测 |
|---|---|---|---|
| `wai-Illustrious` | 二次元 / 动漫 | $0.01/张 | 5–8 秒 |
| `lustify-v8` | 写实 | $0.01/张 | 5–8 秒 |
| `qwen-image-3` | 高画质（中英文皆可，无 Venice 水印） | $0.04/张 | 7–10 秒 |
| `qwen-edit-uncensored` | **以明面肖像为参考图锁脸**、按当前场景重绘 | $0.04/次 | 7–10 秒 |

**API 模式的核心：点生图不会立刻发送。** 点暗面「生成当前暗面场景」会先弹出 **可编辑请求框**（就是发给 API 的内容）：

- 可改模型、英文 Prompt、宽高 / 画幅（`aspect_ratio`）、负面提示词、`safe_mode`；参考图编辑会显示明面肖像缩略图。
- 框内可展开「查看将发送的 API JSON」；**这时还没发送、不会扣费**。
- 再次点 **「确认发送 · 生成」** 才真正调 API（按钮上会显示约 $0.01–$0.04）；点 **「改用本地生成」** 则用当前 prompt 走本机 mflux。
- 暗面默认 `qwen-edit-uncensored` 锁脸；换成 WAI/Lustify/Qwen Image 3 会改走文生图（不发送参考图、不再锁脸）。
- R18 开启时默认 `safe_mode:false`；关闭 R18 时会强制 `safe_mode:true`（打码）。
- `wai-Illustrious` / `lustify-v8` 对中文提示词理解差（会跑偏），API 预览框里的提示词默认已生成为**英文**；`qwen-image-3` 中英文都可以。WAI/Lustify 输出左下角带小 `Venice` 水印，Qwen 系列实测无水印。Flux 3.1 实测会 422 拒绝显式 R18，未列入选项。
- 失败会显示原因：402 余额 / 额度不足、422 内容政策（通常不扣费）、429/503 可重试。余额在 `venice.ai/settings/api` 充值。
- **网络 / 代理**：app 后端会自动读取 macOS 系统代理（`scutil --proxy`）并注入给 Node（启动时 backend.log 会记录一行 `outbound proxy: system 127.0.0.1:7897` 之类），所以从 Finder 打开也能连 Venice。若你没开系统代理或想手动指定，可在 `~/Library/Application Support/NgPlusGuild/env.local` 加 `NGPLUS_PROXY=http://127.0.0.1:7897`（`off` = 强制直连），重启 app 生效。本地 mflux 不走代理。

详细选型与实测见 [docs/IMAGE-MODULE.md](./docs/IMAGE-MODULE.md)。

### 本机模型（离线 / 免费备选）

**本地只有一套配图模型（2026-12-18）**：FLUX.2 klein 4B · Q4（mflux 预量化，4 步）＋ 内置两枚 LoRA：

- **NSFW LoRA**：Party Time – Female Nudity · Klein 4B v2.1，权重 0.65；**只在 R18 开启（或暗面场景图）时挂载**。
- **Anatomy Fixer**：Klein Anatomy / Quality Fixer · 4B，权重 2.0；始终挂载，修肢体与细节。
- 旧的两个占位模型已移除；设置页也去掉了模型下拉与手动 LoRA/LoRA 权重输入，不再需要配。
- 模型放 `~/Library/Application Support/NgPlusGuild/models/`（4.62GB + LoRA）。换机 / 重装运行 `scripts/setup-image-models.sh` 即可下载并校验；**模型不进 Git**。
- 首次加载约 2–5 分钟（实测 111–275 秒，随内存波动）；`--low-ram` 适配 16GB 内存。本地生图和文字模型会抢内存，别同时猛跑；自定义 API 请求 `{地址}/images/generations`，兼容 b64 和 url 返回。

### 消息级「为这一幕配图」已移除（2026-12-20）

酒馆/任务消息泡下的「为这一幕配图」按钮、消息配图显示、轮询与「开启情景配图」设置开关已全部移除——现在生图只走 **暗面时刻**。旧的消息配图（`data/scenes/`）与相关接口仍保留在本机（不删文件、不丢历史），只是不再显示；设置页「配图与暗面」现在只负责暗面场景图。

### 暗面场景图（独立功能）

- 先开启 R18，并在「会长」里为该会长设好 **暗面肖像**；聊天右栏 hero 下方切到 **暗面**。
- 右栏出现「暗面时刻 · SIDE B」：点「生成当前暗面场景」→ 文字模型把**当前最新一幕**改写成严格的一帧画面描述（R18 如实写、不审查；不写固定外貌，发色/脸以**明面肖像**为准）→ API 后端会先弹可编辑请求框（默认 Qwen Edit 锁脸）；确认后出图（本地后端直接 mflux edit）→ 永久保存进该会长的暗面相册。
- **每点一次生成一张**；「查看全部 N 张」可看网格、大图与当时的场景描述。图库按会长跨会话聚合，**不属于某一段对话**：删掉一段对话不会删暗面图（生成仍依据点按钮时的当前这一幕）。
- **图库管理**：每张左上角可勾选，支持 **全选 / 取消全选**、**多选删除**（底部显示已选 N 张、删除选中 (N)）以及大图页 **删除这张**；删除前都有确认，会同时删记录与 `data/dark-scenes/` 文件，不可找回。右栏张数与相册实时更新。
- **删会长卡**：删除时如果 ta 有暗面时刻，会弹窗显示 **N 张** 并询问——可 **取消** / **仅删会长，保留暗面图** / **删除会长并删 N 张暗面图**。选「保留」时图片记录与文件留在本机（当前版本没有已删除会长的查看入口）；选「并删」时记录与文件一并永久删除。
- 最新一条不是会长回复时会拒绝（先等这一轮回复落定）；R18 关闭时暗面开关禁用、API 拒绝。
- 耗时：Venice 参考图编辑约 8 秒；本机 M4 16GB 实测 111–275 秒。详细选型/实测/限制见 [docs/IMAGE-MODULE.md](./docs/IMAGE-MODULE.md)。

## 数据与备份

- **桌面版**：`~/Library/Application Support/NgPlusGuild/data/`（`ngplus.db` 与 `avatars/`、`scenes/`（旧消息配图）、`dark-scenes/`、`backgrounds/`），同级还有 `env.local`。备份整个目录；设置 →「数据与备份」可直接打开。
- 配图模型与 LoRA 在同级的 `NgPlusGuild/models/`（约 5GB，不在 `data/` 里）；备份后可在新机运行 `scripts/setup-image-models.sh` 重新下载。
- API Key（Venice / 自定义生图接口）保存在 `data/ngplus.db` 的本机设置里；备份 DB 会包含这些密钥，请妥善保管。
- **Web 版**：`data/` 目录，结构相同。

新上传的头像 / 背景 / 配图会自动压到合适尺寸并转 WebP；老图可以跑一次
`pnpm assets:optimize`（先备份 `data/`，`--dry-run` 可预览）瘦身。

## 常见问题

- **会长不说话**：模型没配好或 Key 没填，去「设置 → 模型与渠道」测试连接。
- **测试连接超时 / 显存不足**：本地模型可能还在加载，或和生图抢显存；稍等、调小上下文/分辨率再试。
- **生图没反应**：API 模式先看有没有弹出可编辑请求框——要点「确认发送 · 生成」才会真正调用 API；「改用本地生成」才会走 mflux。本地模式确认模型已就位（`scripts/setup-image-models.sh`）；mflux 首次加载慢，等数分钟；别重复点，可以点「停止」。
- **Venice 报错**：`402` 余额 / Key 消费上限不足 → 到 venice.ai/settings/api 充值或调高限额；`422` 是模型内容政策拒绝（通常会退回本次费用），换模型（如 Qwen Image 3）或改 prompt；`401` 检查 API Key。
- **Venice 显示「连接 Venice 失败：fetch failed」**：网络没通到 `api.venice.ai`。确认代理/梯子已开（系统代理可被 app 自动读取）；也可以手动在 `env.local` 设置 `NGPLUS_PROXY=http://127.0.0.1:7897` 后重启 app。
- **暗面按钮是灰的**：需要先在「设置 → 协会」开启 R18，并在「会长 → 肖像」给该会长上传暗面肖像。
- **删了对话，暗面时刻会没吗？** 不会。暗面图库按会长跨会话保存，删除会话/消息不动暗面时刻；要清图请到「查看全部」里勾选删除。删会长卡时才会询问是否一并删除 ta 的暗面图。
- **「为这一幕配图」去哪了？** 2026-12-20 起已移除消息级配图；现在统一用聊天右栏暗面的「生成当前暗面场景」。旧消息配图文件仍在 `data/scenes/`，但不再显示。
- **R18 开关找不到**：桌面版在 设置 → 协会 → R18 内容；Web 版在设置页连点标题区 5 下。
- **回复字数怎么调？** 点酒馆输入框下方 hint 行右侧的小胶囊「字数 二档 · 1000–2000 字」，在弹出浮层里拖滑块或点一档 / 二档 / 三档刻度：一档 100–1000 字（轻聊）、二档 1000–2000 字（标准，默认）、三档 2000–5000 字（长篇）。点档位、按 Esc 或点外面会关闭浮层；档位按每段会话记住，刷新 / 重启仍在；任务模式不显示。
- **回复选项什么时候出现？** 不会自动出现。每一轮（开场白、正常回复、刷新 / 切会话后）只要最后一条是会长回复，输入框上方都会显示「生成回复选项」小按钮；点一下才会按「上文为主 + 世界书加强」生成 **5 条（R18 开启：正常 → 幽默 → 反驳/嘲讽/训斥 → 神人 → R18）或 4 条（R18 关闭：前 4 种，无 R18）** 选项（点一条直接发送，并沿用当前字数档位）。发送后下一轮会长回复落地时旧选项清除、按钮再次出现。最后一条还是你的消息或正在发送时不会显示；加载失败可点「重试」，「换一批」可重新生成；面板右上「收起」可收成一条窄条，点窄条再展开；展开时全部选项会完整显示，只有极长文案或矮窗口才在选项区内滚动。
- **R18 关掉后还有 R18 选项吗？** 没有。R18 关闭时只生成 4 条：正常、幽默、反驳/嘲讽/训斥、神人，并校验确认绝无色情 / 性俚语；R18 开启时才多出第 5 条 R18，而且这条必须显式标 R18、足够露骨（同时有露骨性行为动词 + 直白身体词 / 性俚语）。切换 R18 开关后，同一轮消息也会按新开关重新生成。
- **换机/换环境**：桌面版复制 `~/Library/Application Support/NgPlusGuild/`（至少 `data/` 与 `env.local`）；Web 版 `pnpm install && pnpm db:migrate`，把 `data/` 带过去即可。

## 版本

当前 **v2.0.0**（Electron 桌面版）。完整变更记录见 [CHANGELOG.md](./CHANGELOG.md)。

## 开发

```bash
pnpm test              # 单元测试（LLM 走 mock，不需要真实 Key）
pnpm exec tsc --noEmit # 类型检查
pnpm build             # 生产构建（不要并行跑多个 build）
```
