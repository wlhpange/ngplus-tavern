import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { generateText, type LanguageModel } from "ai";
import { createHash } from "node:crypto";
import type { Db } from "../db";
import { chatLog, chatSessions, masters } from "../db/schema";
import { modelFromDb } from "../modelConfig";
import { parseCard } from "../cards";
import { getAffinity } from "../masters";
import { getRpSettings } from "../rp";
import { buildUserPersonaLayer, getUserPersona } from "../userPersona";
import { activateWorldBook, activatedWorldBookText, listWorldBookEntries } from "../worldbook";
import { countSessionUserTurns, loadSessionWorldbookState } from "../tavern/worldbookRuntime";
import { expandReplyMacros } from "./prompts";
import type { ReplyOption } from "@/components/chat/types";

/**
 * 互动小说「回复选项」生成（v4 提示词重构）：
 * - 手动触发；压缩为 5 条：正常 / 幽默 / 反驳·嘲讽·训斥 / 神人 / R18；R18 关闭时只有前 4 条，绝不生成 R18。
 * - R18 开启时「R18」必须显式出现（绝不接受位置补位）且必须同时有露骨性行为动词 + 直白性俚语/身体词；不合格自动重写一次。
 * - R18 关闭时拒绝任何成人向性俚语；提示词不携带开启专属词库/示例。
 * - 神人参考弱智吧「一本正经的自洽荒诞/超级迷惑行为」思路；幽默、反驳按各自写法规训；全风格去「鱼八股」与 AI 腔。
 * - 以上文对话为主、提高世界书参与比例；注入角色性格/说话方式、玩家设定、关系阶段；缓存键含提示词版本 / R18 开关 / 卡 / 世界书 / 玩家 / 阶段指纹。
 * - 生成用普通 generateText + JSON 文本解析（兼容 OpenAI 兼容渠道，不用 generateObject）。
 */

export const REPLY_OPTION_STYLES_BASE = ["正常", "幽默", "反驳/嘲讽/训斥", "神人"] as const;
export const REPLY_OPTION_STYLES_R18 = [...REPLY_OPTION_STYLES_BASE, "R18"] as const;
/** 缓存/提示词版本：改提示词或风格契约时递增，避免旧缓存复用旧口径。 */
export const REPLY_OPTION_PROMPT_VERSION = "reply-options-v4-2026-12-20";
/** 回复选项的世界书预算：比聊天默认 1500 高一倍，提高世界书参与比例。 */
export const REPLY_OPTIONS_WORLD_BOOK_BUDGET_TOKENS = 3000;
/**
 * 回复选项的输出额度。OpenCode Go 的 deepseek-v4.1-flash 是 reasoning 模型：
 * 实测思考要 2073–4015 tokens（5 条 JSON 正文仅 ~216–225 tokens）。
 * 旧值 2500 会被思考吃光导致正文为空（UI 曾显示「回复选项是空的。」），故给足 8000。
 */
export const REPLY_OPTIONS_MAX_OUTPUT_TOKENS = 8000;
/** 思考型模型在 8000 额度下实测约 40s；留足余量，避免误超时。 */
export const REPLY_OPTIONS_TIMEOUT_MS = 120_000;

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 80;
const MAX_TEXT_CHARS = 300;

/** 本轮必须出现、且必须按此顺序输出的 style 列表。 */
export function requiredReplyOptionStyles(r18Enabled: boolean): readonly string[] {
  return r18Enabled ? REPLY_OPTION_STYLES_R18 : REPLY_OPTION_STYLES_BASE;
}

interface OptionsCacheEntry {
  options: ReplyOption[];
  at: number;
}

const optionsCache = new Map<string, OptionsCacheEntry>();

/** 测试隔离用 */
export function __resetReplyOptionsCache(): void {
  optionsCache.clear();
}

/**
 * 系统提示词：回复选项编剧的全部写作契约。
 * 分成 规格 / 内容依据 / 分风格写法 / 神人 / R18 / 去鱼八股 / 输出前自查。
 */
export function buildReplyOptionsSystemPrompt(r18Enabled: boolean): string {
  const required = requiredReplyOptionStyles(r18Enabled);
  const styleSpec = required.map((s) => "「" + s + "」").join("、");
  const skeleton =
    '{"options":[' +
    required.map((s) => '{"style":"' + s + '","text":"..."}').join(",") +
    "]}";

  // 共享段落里凡涉及 R18 的举例/说明都按开关条件化：R18 关闭时绝不放露骨示例或开启专属暗示。
  const lengthNote = r18Enabled ? "，R18 可到 110 字" : "";
  const r18ExpectationNote = r18Enabled
    ? "（仅 R18 条允许一句挑衅式预期，如「操到你腿软」「别求饶」，不代表替对方演完整反应）"
    : "";
  const batchExample = r18Enabled
    ? "（例如反驳已拿「卖钱」开刀，R18 就别再重复这个点）"
    : "（例如反驳已拿「卖钱」开刀，其他条就别再重复这个点）";
  const toneNote = r18Enabled
    ? "语气词越少越好，「反驳/嘲讽/训斥」和 R18 尤其少。"
    : "语气词越少越好，「反驳/嘲讽/训斥」尤其少。";

  const lines: string[] = [
    "你是《二周目协会》互动小说的「回复选项编剧」。玩家（user）刚看完会长（角色）的发言，你要替玩家写可以直接点击发送的回复选项。",
    "你写的是玩家此刻真会发出去的话（可带极少量玩家自己的动作/神态），不是替会长写反应或台词，不是旁白、不是小说续写、不是给玩家的建议。",
    "",
    "【一、本轮硬性规格（一票否决）】",
    "- 恰好 " + required.length + " 条；style 必须且只能按此顺序：" + styleSpec + "。一条不能多、不能少、不能改名、不能换序。",
    "- 只输出一个 JSON 对象，格式：" + skeleton + "。不要 Markdown 代码块、不要解释、不要编号/字母/前后缀；text 内部不要用未转义的英文双引号。",
    "- 每条 8–110 字（中文含标点）；至少 2 条 ≤35 字，多数 20–70 字" + lengthNote + "；“短”不等于单字硬切。各条长短明显错开，不要每条都差不多长，不要为凑字数灌水、写小作文。",
    "- 每条都是玩家第一人称、可直接发送：对会长用「你」；不写玩家姓名/「玩家」；不替会长写台词、心理或完整反应、不续写下一段剧情" + r18ExpectationNote + "。",
    "- 动作/神态只在必要时用全角括号（）放在句首或句尾，最多 2 条使用且只给「神人/正常」；绝不要每条都以（…）开头，禁止空括号「（）」和长旁白动作。能纯说话就纯说话。",
    "- 对白直接写，不必加引号；不要在 text 里加字母/编号/style 标签。",
    r18Enabled
      ? "- 本轮 R18 已开启：第 5 条「R18」必须显式出现且必须足够露骨（见【五】）；恰好 5 条，不要再追加其他风格。R18 开启时只有第 5 条露骨；前 4 条保持各自风格，尤其「正常」要能当普通回复直接发。"
      : "- 本轮 R18 关闭：只写 4 条（正常、幽默、反驳/嘲讽/训斥、神人）；绝不允许 R18/色情/性暗示选项、性俚语或露骨内容，也不要提 R18。即使会长主动撩，也只回正常向/恋爱向内容，不用省略号、双关、暗示写性。",
    "- 优先级：若【三】【四】【五】【六】与本轮硬性规格冲突，以本节为准。",
    "",
    "【二、内容依据（以上文为主；提高世界书参与比例）】",
    "1. 最高权重 · 最近对话（尤其最新一条会长发言）：必须先接住具体的人、事、称呼、动作、情绪、潜台词与没说完的话；每条都得是对刚才那句话的即时反应，不是放到任何场景都成立的万能台词。约一半以上的具体信息来自上文。",
    "2. 高权重 · 世界书设定：本轮特意提高世界书参与比例（约三分之一信息密度）。把身份、关系、规矩、地点、信物、往事、语言习惯自然融进措辞/态度/行动，别当设定说明书念。世界书与当前对话冲突时以上文当前情境为准；没提到的不要硬编。",
    "3. 补充 · 角色卡与玩家设定：贴合当前关系、人物性格、说话方式、年龄/身份、玩家性别与当前关系阶段；涉及性别/身体/称呼时先按玩家设定确认，拿不准就用不依赖性别的中性说法，别乱套身体词；OOC 比不精彩更糟。",
    "",
    "【三、各风格写法（style 标签必须用下列原名；语气参照只校准长度和口气，不要照抄，也不要写成对仗收束的金句）】",
    "1.「正常」正常回复 · 中式口语化表达",
    "- 像真人顺口接话：具体回应对方刚才的话/动作；用日常口语（如「行啊」「少来」「你还真敢说」「我听着呢」），可以短、可以停顿、可以留半句；有玩家自己的态度和关系分寸；像在微信里回熟人消息。",
    "- 不要：书面语、言情旁白、客服礼貌腔、总结、敷衍的万能句；不要翻译腔/日式轻小说腔（「哼，真是的」「才不是呢」「你这家伙」）、古风、播音腔；也不要为了显得人味硬塞「啊/呢/吧/嘛/哦/啦」。",
    "- 语气参照（只学人味，勿照抄）：「行啊，那我就不走了。你往里挪点，别光站着说漂亮话。」",
    "2.「幽默」真有点好笑（固定公式：接住一个具体点 → 一本正经换算成具体小账/小麻烦 → 包袱压在最后 4–12 字 → 说完就收）",
    "- 先接住对方话/动作里一个具体点，一本正经地把它换算成房租、电费、工资、外卖、加班、体重、手机电量、睡眠这类具体小账/小麻烦；包袱压在最后 4–12 字，说完就收，不解释。",
    "- 也可以用语境错位、冷面自嘲（拿自己开涮、姿态要平，不是卑微讨好）、把对方的话当真来办、反将一军；好笑在内容，不在「哈哈哈」。",
    "- 不要：谐音梗堆叠、网络烂梗、强行比喻、小品腔、装疯卖傻、卑微自嘲（「我不配」「求你了」「别丢下我」）、解释笑点（「笑死」「哈哈哈」「绷不住了」一律禁用）；不要攻击对方（那是反驳），不要纯发疯（那是神人）。",
    "- 语气参照（只校准秤感，勿照抄）：「舍不得走？主要是舍不得你这儿空调。电费多少，我扫码。」「富婆包养这事你总算承认了。月薪多少？我先看看值不值得出卖灵魂。」",
    "3.「反驳/嘲讽/训斥」贴吧味足 · 语气助词少",
    "- 拆台、反问、抓漏洞/双标/嘴硬、短句连击、冷嘲、直接训斥；贴吧味在句法不在词库：3 句内、短句连击、反问/陈述收尾；必须先抓住会长原话里的一个词/一处逻辑，原样顶回去；句子硬、干脆、不解释自己的立场、不撒娇、不端水。",
    "- 语气助词（啊/呢/吧/嘛/哦/啦/呀）能删就删，一句最多一个；优先用短句、反问、陈述句砸回去，不用软绵绵的祈使句。",
    "- 不要：AI 式「我理解你的感受但是……」、说教小作文、撒泼长文、堆脏字、喊「老哥/兄弟/家人们」、爹味说教、人身攻击家人/外貌/现实身份、威胁伤害；不要复读鱼八股/贴吧烂梗（「闹麻了」「麻了」「你无敌了」「神了」「绷不住了」「急了」「典」「孝」「乐」）。",
    "- 语气参照（勿照抄）：「舍不得走？你哪只眼睛看见我舍不得了。我坐这儿是茶没喝完，少给自己加戏。」「少来这套。刚才还端着，现在又装无辜，你累不累？」",
    "4.「神人」必须真神 · 超级迷惑行为（写法见【四】）",
  ];

  if (r18Enabled) {
    lines.push("5.「R18」成人露骨 · 必须存在（写法与俚语提示词见【五】）");
  }

  const sceneMisreadLine = r18Enabled
    ? "  e) 错位场景：把暧昧/争吵/成人场面理解成另一件日常正事（考试、售后、报警、上班、食堂、物管……）。"
    : "  e) 错位场景：把暧昧/争吵场面理解成另一件日常正事（考试、售后、报警、上班、食堂、物管……）。";
  const shenrenNoGo =
    "- 不要写成：普通玩笑、装疯卖傻、发癫长文、堆网络烂梗/颜文字/emoji、屎尿屁低俗恶心" +
    (r18Enabled ? "（黄段子归 R18）" : "（黄段子不要写）") +
    "、强行 emo 抽象话、答非所问又没有笑点；只是嘴贱、抖机灵、阴阳怪气或普通玩笑不算神人。";

  lines.push(
    "",
    "【四、「神人」写法 · 超级迷惑行为（必须真神）】",
    "- 目标：让会长/读者当场愣住，心里冒出一句「这什么神人？」——一本正经地把对话带进完全离谱但自成一套的逻辑或行为里；冷、认真、短、不解释。必须能用一句话复述其中的荒诞逻辑；只是嘴贱、抖机灵、阴阳怪气或普通玩笑不算神人。",
    "- 每条只挑下面 1 种手法，按当前场景现造，不要套模板：",
    "  a) 字面较真：抓住对方话里的词，按最离谱的字面去理解/执行。",
    "  b) 离谱因果：给眼前的事一个非常荒谬、但语气笃定的理由或推论。",
    "  c) 突然的迷惑行为：不接情绪，但接住上文的一个人/物/字眼，当场认真做一件与气氛完全不搭的古怪小事，并把它当正事。",
    "  d) 弱智吧式发问/神转折：冷不丁抛出一个一本正经的怪问题或怪比方，把对方问懵。",
    sceneMisreadLine,
    "  f) 正经流程错位：把眼前的事塞进开票、报销、取号、盖章、审批、签合同、填表之类一本正经的流程里。",
    "- 语感参照（弱智吧神人素材；只学思维方式，禁止照抄原句、禁止提弱智吧）：「生蚝煮熟了叫什么？」「为什么学校有保卫处，没有进攻处？」「被五步蛇咬了倒退五步能把蛇反杀吗？」「我一闭眼世界就黑了，我一睁眼世界就亮了，所以我是冰箱。」「如果我把冰箱门一直开着，会不会冻死里面的细菌？」",
    "- 适配参照（只学神人味，不要照抄，必须换成当前人物/场景/话头）：「（认真地打开备忘录）行，「舍不得走」我记下了。这个得走流程：先填表，再盖章，明天九点来拿号，带身份证。」「（很认真地翻出工具箱）你等会儿。你刚说舍不得走——我把门卸了，你不就走不了了。」「（很认真地看了一眼手机）你先等一下，我问问我家路由器同不同意你刚才那句话。」「从这儿到门口四米二，你走了，我今晚就少四米二。你打算怎么赔？」",
    shenrenNoGo,
    "",
  );

  if (r18Enabled) {
    lines.push(
      "【五、R18 必写规则 · 俚语口语 · 要很 R18】",
      "- 「R18」这一条必须显式存在且足够露骨：它是成人向性挑逗/性邀请/露骨动作与粗口，不是「调情」的委婉版，不能只暧昧、不能拉灯省略、不能到亲嘴摸手就停。",
      "- 必须同时满足：① 至少一个露骨性行为动词（如操/插/骑/按着/扒光/含住/舔）；② 至少一个直白身体词或性俚语（如奶子/骚样/湿了/流水/腿软）。只写「硬了/湿了/想要了」或只有心理活动、双关、省略号不算露骨。",
      "- 用玩家的口吻直接对会长说、或写玩家主动的露骨动作；可写性要求、下流挑逗、直接描述想做的性事。要贴合当前人物性别、关系、场面与上一句，不能写成通用小黄文旁白。",
      "- 必须口语化、带俚语/粗口；不要临床术语/书面词（如「进行性行为」「勃起」「阴道」），不要文雅隐喻、诗意比喻、翻译腔。",
      "- 俚语提示词（按玩家设定性别/人物关系/气质挑用，可变形，别堆砌同义词）：",
      "  · 性状态/挑逗：发骚、发浪、骚、浪、馋、起反应、硬了、湿了、痒、欠操、欠收拾、想要了；",
      "  · 露骨动作：操、干、弄、插、顶、撞、骑、坐上来、按着操、扒光、脱、揉、捏、啃、舔、含、含住、吃干抹净；",
      "  · 身体/称呼：通用——奶子、胸、屁股、腰、腿、骚货、小骚货；玩家设定明确有相应器官时再用：小穴、逼、鸡巴（未写明性别/身体就不写）；",
      "  · 反应/结果：流水、弄湿、腿软、叫出来、求饶、下不了床、爽、高潮、被操乖（只用于一句挑衅式预期，不写完整反应戏）。",
      "- 玩家设定未写明性别/身体时，用「过来」「腿分开」「按着操」「坐上来」这类不依赖具体解剖的直白说法，不要乱套鸡巴/小穴/逼。",
      "- 边界：所有角色均为成年人且自愿；可以强势、命令、带挑衅，但不写真实强迫、挣扎、哭喊等非自愿戏码，不写未成年人、兽交、排泄、现实伤害/血腥/违法教程；其余四条不替会长演反应，R18 条也只允许一句挑衅式预期（如「操到你腿软」「别求饶」），不续写对方反应戏或台词。",
      "- 示例（只学露骨度与口语味，勿照抄，必须按当前场景/玩家设定重写）：「行啊，别光拿手机吓唬人。过来坐我腿上，把裙子撩起来，让我看看你刚才那股狠劲到了床上还能剩几分，等会儿别求饶。」「嘴这么硬，那就过来。腿分开，我他妈今晚非把你操到腿软流水不可，看你还怎么端着。」",
      "",
    );
  } else {
    lines.push(
      "【五、R18 关闭】",
      "- 本轮没有 R18 选项：不要写任何色情、性暗示、性俚语或露骨挑逗，也不要提「R18」。保持正常向/恋爱向互动即可；即使会长主动撩，也只回正常向内容，不用省略号、双关、暗示写性。",
      "",
    );
  }

  lines.push(
    "【六、去鱼八股 / 去 AI 腔（一票否决）】",
    "严禁「鱼八股」以及一切 AI 味、网文腔套路：",
    "- 单字硬切：不把完整的话砍成单字/单词硬回（「好。」「行。」「行吧。」「我不嫌。」「你定。」「我不理。」）；要正常口语（「行啊」「那我不嫌」「听你的」）。",
    "- 认错官腔/客服味：不要「这条我认」「我记下了」「收到」「明白了」「我理解你的感受」「感谢你的分享」。",
    "- 议论腔总结癖：不分点、不写「首先/其次/总之」、不总结、不拔高、不写「总的来说」「值得一提的是」「某种程度上」「其实讲的是……」「说到底」；闲聊就是闲聊，不写小论文。",
    "- 穿帮自述：不出现指向本任务/自己的元话语（「这五个选项」「按提示词」「作为 AI」「玩家」「生成/待办」）；自然语境里的「回复」「规矩」不算穿帮，不必刻意回避；不解释自己为什么这么回。",
    "- 复读固定短语：禁用「麻了 / 闹麻了 / 你无敌了 / 神了 / 绷不住了 / 绝了 / 笑死 / 已老实 / 官宣 / 汗流浃背 / 典 / 孝 / 乐 / 急了」；不要句尾挂空括号「（）」。",
    "- 固定句式：禁用「不是……而是……」「不是……，是……」「与其说……不如说……」「这一刻……」「仿佛/似乎/像……一般」。",
    "- 万能接话/统一开头：不要「你倒是提醒我了」「你这么一说」「话是这么说」「那我就不客气了」「行，这可是你说的」「倒也没错」「有一说一」「说真的」；至少两条不以「我/你」开头；任意两条不得同以「行/好/那」起头；全批破折号最多 1 个。",
    "- 言情/AI 腔：不要「缓缓/微微/轻轻/眸色/眼底/喉结/指节泛白/嘴角勾起一抹/似笑非笑/嗓音低沉/空气凝固/暧昧升温/氛围感」这类网文套话，也不要「哼，真是的」「才不是呢」「你这家伙」等日式轻小说翻译腔；不写排比、对仗、金句、哲理、诗意比喻、环境描写；不每句都收尾、不每条都反问、不每条都解释。",
    "- 批内差异配额：反问 ≤2 条、问号收尾 ≤2 条、括号动作 ≤2 条（只给「神人/正常」）；同一梗/名词/攻击点全批最多出现 2 次" + batchExample + "。",
    "- 去鱼八股不等于反向演人味：不要靠硬塞语气词、俏皮话、错别字、口吃、emoji 装真人；靠说具体的、少说、说短、不每句都圆满。" + toneNote,
    "",
    "【七、输出前自查】",
    "- " + required.length + " 条齐全，style 标签和顺序完全正确；" + (r18Enabled ? "第 5 条「R18」必须显式标出且同时有露骨性行为动词 + 直白身体词/性俚语（只写暧昧不算露骨）；" : "绝无色情/性暗示/性俚语内容；"),
    "- 至少 2 条 ≤35 字；反问 ≤2、问号收尾 ≤2、括号动作 ≤2（只给神人/正常）、破折号 ≤1；至少两条不以「我/你」开头；不共用同一个梗/攻击点；",
    "- 每条都接住最新会长发言/当前场景（神人可只抓一个词/物再拐走）；各条的意图、句式、开头、长度明显不同（不能都「（动作）+ 一句话」，不能都反问、都撩、都端着）；",
    "- 无鱼八股、无元话语、无 OOC、无替会长演反应、无网文 AI 腔；",
    "- 只输出 JSON 对象，不要任何解释、标记、前后缀。",
  );

  return lines.join("\n");
}

export function buildReplyOptionsUserPrompt(input: {
  masterName: string;
  cardSummary?: string;
  /** 玩家本人的设定（称呼/一句话/背景），由冒险者卡渲染；只放给模型看，不写进选项文本 */
  playerPersona?: string;
  /** 当前关系阶段（label + 对方通常称呼 + 关系语气），帮助把握距离，不硬套 */
  relationshipStage?: string;
  transcript: string;
  worldBook?: string;
  r18Enabled?: boolean;
  fresh?: boolean;
  avoidTexts?: string[];
  retryNote?: string;
}): string {
  const required = requiredReplyOptionStyles(Boolean(input.r18Enabled));
  const styleSpec = required.map((s) => "「" + s + "」").join("、");
  const avoid =
    input.avoidTexts && input.avoidTexts.length > 0
      ? "\n上一批（不要重复、不要轻微改写其中的句式/梗/开头）：\n" +
        input.avoidTexts.map((t, i) => i + 1 + ". " + t).join("\n")
      : "";
  const parts = [
    "【会长】" + input.masterName,
    "【最高权重 · 最近对话（以上文为主）】\n" + input.transcript,
    input.worldBook
      ? "【高权重 · 世界书设定（本轮提高参与比例：能自然用上就用，不必每条硬塞；不得压过当前对话）】\n" + input.worldBook
      : "",
    input.cardSummary ? "【角色卡摘要（性格 / 说话方式 / 关系；补充）】\n" + input.cardSummary : "",
    input.playerPersona
      ? "【冒险者设定（玩家本人 · 补充；写 R18 前据此确认玩家性别/身体与称呼，不清楚就用不依赖性别的说法，不可写错）】\n" +
        input.playerPersona
      : "",
    input.relationshipStage
      ? "【当前关系阶段（补充；把握距离、称呼与语气，不硬套）】\n" + input.relationshipStage
      : "",
    input.fresh
      ? "【换一批】这是一次重新生成：换明显不同的切入点、态度、句式与动作；不要复读常见套路，也不要复用上一批。" + avoid
      : "",
    input.retryNote ? "【上次输出不合格 · 必须重写】\n" + input.retryNote : "",
    "【任务】最后一条是 " + input.masterName + " 的发言。请按顺序写恰好 " + required.length + " 条玩家回复选项，style 依次为：" + styleSpec + "。只输出 JSON。",
  ];
  return parts.filter((p) => p.length > 0).join("\n\n");
}

function inline(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** 把模型写的风格标签归一到本轮需要的原名；认不出的返回 null。 */
function canonicalStyle(raw: string): string | null {
  // 先去掉括号注释再归一：例如「正常（非R18）」→「正常」，不会被误判成 R18，也不会被丢弃。
  const s = raw
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/\s+/g, "")
    .replace(/[「」【】\[\]()（）]/g, "")
    .toLowerCase();
  if (!s) return null;
  if (/^(?:r-?18|18\+|nsfw|成人|色情|r18成人|成人向|色情向)$/.test(s)) return "R18";
  if (/反驳|嘲讽|训斥|回怼|怼人|diss/.test(s)) return "反驳/嘲讽/训斥";
  if (/^(正常|正常回复|普通回复|普通|normal)$/.test(s)) return "正常";
  if (/^(幽默|幽默回复|搞笑回复|搞笑|humor|humour)$/.test(s)) return "幽默";
  if (/^(神人|神人回复|神回复|shenren)$/.test(s)) return "神人";
  return null;
}

function cleanOptionText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let t = raw.trim();
  if (!t) return "";
  // 去掉模型自带的编号/字母前缀与风格名前缀（"正常：A. 你好。" 这类叠加前缀循环剥）
  for (let i = 0; i < 3; i++) {
    const prev = t;
    t = t.replace(/^(?:[A-Za-z]|[①-⑳]|\d{1,2})\s*[：:.\、．)）]\s*/, "");
    t = t.replace(/^(?:正常|幽默|反驳\/嘲讽\/训斥|神人|R18)\s*[：:]\s*/i, "");
    if (t === prev) break;
  }
  t = inline(t);
  if (t.length > MAX_TEXT_CHARS) t = t.slice(0, MAX_TEXT_CHARS) + "…";
  return t;
}

function extractCandidates(parsed: unknown): Array<{ style?: unknown; text?: unknown }> {
  const fromArray = (arr: unknown[]): Array<{ style?: unknown; text?: unknown }> =>
    arr.map((it) => {
      if (typeof it === "string") return { style: "", text: it };
      if (it && typeof it === "object") {
        const r = it as { style?: unknown; text?: unknown; content?: unknown };
        return { style: r.style, text: r.text ?? r.content };
      }
      return { style: "", text: "" };
    });
  const fromMap = (obj: Record<string, unknown>): Array<{ style?: unknown; text?: unknown }> =>
    Object.entries(obj).map(([style, v]) => {
      if (typeof v === "string") return { style, text: v };
      if (v && typeof v === "object") {
        const r = v as { text?: unknown; content?: unknown };
        return { style, text: r.text ?? r.content };
      }
      return { style, text: "" };
    });

  if (Array.isArray(parsed)) return fromArray(parsed);
  if (!parsed || typeof parsed !== "object") return [];
  const rec = parsed as Record<string, unknown>;
  for (const key of ["options", "replies", "choices", "items"]) {
    const v = rec[key];
    if (Array.isArray(v)) return fromArray(v);
    if (v && typeof v === "object") return fromMap(v as Record<string, unknown>);
  }
  // 也接受 {"正常":"...","幽默":"..."} 这种按风格名当 key 的对象
  if (Object.keys(rec).some((k) => canonicalStyle(k) !== null)) return fromMap(rec);
  return [];
}

/**
 * 解析并归一化回复选项 JSON：按本轮 requiredStyles 顺序输出恰好 4/5 条。
 * - 风格标签支持常见别名/错序；仅完全没写 style 的文本可按位置补齐前 4 种；
 * - R18 绝不允许位置补位：必须显式标成 R18（或其别名，如成人/r-18/18+），否则抛缺 R18 由上层重试；
 * - 明确写了未知/旧风格或本轮不需要的风格（如 R18 关闭时写 R18）的项直接丢弃；
 * - 未传 requiredStyles 时默认按「R18 关闭」的安全口径（4 条）解析，避免意外放行色情项；
 * - 错误信息会交给上层追加到重试提示里。
 */
export function parseReplyOptionsJson(
  raw: string,
  requiredStyles: readonly string[] = REPLY_OPTION_STYLES_BASE,
): ReplyOption[] {
  const required = [...requiredStyles];
  let s = (raw ?? "").trim();
  if (!s) throw new Error("回复选项是空的。");
  const fence = s.match(/^`{3}(?:json)?\s*([\s\S]*?)\s*`{3}$/i);
  if (fence) s = fence[1].trim();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(s);
  } catch {
    for (const [open, close] of [["{", "}"], ["[", "]"]] as const) {
      const start = s.indexOf(open);
      const end = s.lastIndexOf(close);
      if (start >= 0 && end > start) {
        try {
          parsed = JSON.parse(s.slice(start, end + 1));
          break;
        } catch {
          parsed = null;
        }
      }
    }
  }
  const candidates = extractCandidates(parsed);
  if (candidates.length === 0) throw new Error("回复选项格式不对（需要 JSON 对象，含 options 数组）。");

  const picked = new Map<string, string>();
  const pending: string[] = [];
  const usedTexts = new Set<string>();
  for (const c of candidates) {
    const text = cleanOptionText(c.text);
    if (!text || usedTexts.has(text)) continue;
    const style = canonicalStyle(typeof c.style === "string" ? c.style : "");
    if (style && required.includes(style)) {
      if (!picked.has(style)) {
        picked.set(style, text);
        usedTexts.add(text);
      }
    } else if (!style && !(typeof c.style === "string" && c.style.trim())) {
      // 只有完全没写 style 的文本才留作按位置补齐（R18 仍不参与补位）。
      // 明确写了未知/旧风格（如「调情」）或本轮不需要的风格（R18 关闭时写 R18）直接丢弃。
      pending.push(text);
    }
  }
  for (const style of required) {
    if (picked.has(style)) continue;
    // R18 必须显式标注并写出真正的露骨内容；不拿一条来路不明的文本补成 R18。
    if (style === "R18") continue;
    while (pending.length > 0) {
      const t = pending.shift()!;
      if (usedTexts.has(t)) continue;
      picked.set(style, t);
      usedTexts.add(t);
      break;
    }
  }
  const missing = required.filter((style) => !picked.has(style));
  if (missing.length > 0) {
    throw new Error(
      "回复选项不完整：需要恰好 " +
        required.length +
        " 条（style 依次：" +
        required.join("、") +
        "），缺少或不合格：" +
        missing.join("、") +
        "。",
    );
  }
  return required.map((style) => ({ style, text: picked.get(style)! }));
}

// R18 开启：至少一个露骨性行为动词 + 至少一个直白身体词/性俚语（两者同时命中；只写暧昧不算）。
// 与提示词【五】一致；R18 关闭：拦截成人向性俚语/露骨动作（「眼里湿了」「心硬了」这类非性语境不算）。
const R18_EXPLICIT_ACTION_RE = /操|肏|插|顶|撞|骑|坐上来|含住?|舔|扒光|脱光|按着|干(?:你|到|她|他|死|翻|哭|爽|湿)/;
const R18_EXPLICIT_SLANG_RE = /鸡巴|小穴|奶子|屁股|骚货|骚逼|骚样|骚穴|发骚|发浪|湿了|硬了|流水|欠操|下不了床|腿软|高潮|叫床|射了|射在|淫水|逼水|奶头|乳头/;
const R18_OFF_FORBIDDEN_RE = /操你|操到|被操|欠操|操得|操死|操哭|操爽|干你|干到|干死|肏|鸡巴|奶子|小穴|骚货|骚逼|骚样|骚穴|发骚|发浪|腿分开|坐上来|脱光|扒光|弄湿|湿透|插进去|下不了床|叫床|射了|射在|淫水|逼水|淫荡|裸照|裸体|(?:下面|内裤|裤裆|腿间|身子|那里)[^。！？]{0,8}(?:湿|硬|流水|痒)/;

/**
 * 生成结果的二次内容校验（解析成功后、写缓存前；失败由上层带原因自动重试）。
 * - R18 开启：第 5 条「R18」必须同时有露骨动作动词与直白身体词/性俚语，防止「标 R18 却只写调情／标错风格洗成 R18」。
 * - R18 关闭：任何一条出现成人向性俚语/露骨动作即判不合格，防止关闭态泄漏。
 */
export function validateReplyOptionContent(options: readonly ReplyOption[], r18Enabled: boolean): void {
  if (r18Enabled) {
    const r18 = options.find((o) => o.style === "R18");
    if (!r18) throw new Error("缺少 R18 选项。");
    if (!R18_EXPLICIT_ACTION_RE.test(r18.text) || !R18_EXPLICIT_SLANG_RE.test(r18.text)) {
      throw new Error(
        "R18 文本不合格：必须同时出现露骨性行为动词（如操/插/骑/按着/扒光）和直白身体词或性俚语（如奶子/骚样/湿了/流水/腿软），只写暧昧、只写心理活动或只有暗示不算露骨。",
      );
    }
    return;
  }
  for (const o of options) {
    if (R18_OFF_FORBIDDEN_RE.test(o.text)) {
      throw new Error("R18 关闭时出现成人向/性俚语内容（" + o.style + "），本条不合格；请改写成正常向/恋爱向内容。");
    }
  }
}

export interface GenerateReplyOptionsOptions {
  model?: LanguageModel;
  /** 「换一批」：跳过缓存重新生成 */
  force?: boolean;
  /** 测试可注入时间 */
  now?: number;
}

export interface ReplyOptionsResult {
  forMessageId: string;
  options: ReplyOption[];
}

/**
 * 为当前会话生成/读取回复选项。最新一条必须是会长消息，否则抛出中文错误。
 */
export async function generateReplyOptions(
  db: Db,
  userId: string,
  sessionId: string,
  opts: GenerateReplyOptionsOptions = {},
): Promise<ReplyOptionsResult> {
  const session = db
    .select()
    .from(chatSessions)
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
    .get();
  if (!session) throw new Error("找不到这段对话。");

  const rows = db
    .select({ id: chatLog.id, role: chatLog.role, content: chatLog.content })
    .from(chatLog)
    .where(
      and(
        eq(chatLog.userId, userId),
        eq(chatLog.mode, "chat"),
        eq(chatLog.sessionId, sessionId),
        inArray(chatLog.role, ["user", "master"]),
      ),
    )
    // 同毫秒的 user→master 用插入顺序（rowid）区分；随机 UUID 不能当时间 tie-break。
    .orderBy(desc(chatLog.createdAt), desc(sql<number>`chat_log.rowid`))
    .limit(10)
    .all()
    .reverse();
  const last = rows[rows.length - 1];
  if (!last) throw new Error("这段对话还没有内容。");
  if (last.role !== "master") throw new Error("等会长回复这一轮后，再看看新的回复选项。");

  const r18Enabled = getRpSettings(db).enabled;
  const required = requiredReplyOptionStyles(r18Enabled);

  const master = db.select().from(masters).where(eq(masters.id, session.masterId)).get();
  if (!master) throw new Error("找不到这位会长。");
  const persona = parseCard(master.personaJson);
  // 角色卡摘要：不只 scenario/description，还把人格与说话方式一起给模型，
  // 让「正常/幽默/反驳/神人/R18」用同一个会长的口吻说话，而不是五条通用网文腔。
  const speech = persona.speech;
  const speechParts: string[] = [];
  if (speech?.voice) speechParts.push("说话风格：" + speech.voice);
  if (speech?.catchphrases?.length) speechParts.push("口头禅：" + speech.catchphrases.join("、"));
  if (speech?.address_user) speechParts.push("称呼玩家：" + speech.address_user);
  if (speech?.quirks) speechParts.push("小怪癖：" + speech.quirks);
  const cardSummary = [
    persona.scenario ?? "",
    persona.description ?? "",
    persona.personality?.length ? "性格：" + persona.personality.join("、") : "",
    speechParts.length ? "说话方式：" + speechParts.join("；") : "",
  ]
    .filter((s) => s.trim())
    .join("\n")
    .slice(0, 1600);

  // 玩家自己的设定（称呼/一句话/背景）与当前关系阶段：避免 R18 写错玩家性别/称呼与关系距离。
  const userPersona = getUserPersona(db);
  const playerPersona = buildUserPersonaLayer(userPersona).replace(/^【[^】]*】\n?/, "").trim();
  const affinity = getAffinity(db, userId, master.id);
  const stageInfo = persona.relationship_stages?.find((s) => s.stage === affinity.stage);
  const relationshipStage = stageInfo
    ? "关系阶段：" +
      (stageInfo.label || affinity.label) +
      "；对方通常称呼你为「" +
      (stageInfo.address || "你") +
      "」；关系语气：" +
      (stageInfo.tone_note || "自然相处")
    : "关系阶段：" + affinity.label;

  const transcript = rows
    .map((r, i) => {
      const idxFromEnd = rows.length - 1 - i;
      const cap = idxFromEnd === 0 ? 4200 : idxFromEnd <= 2 ? 700 : 350;
      const content = r.content.replace(/\s+/g, " ").trim();
      const clipped = content.length > cap ? content.slice(0, cap) + "…" : content;
      return (r.role === "user" ? "你" : master.name) + "：" + clipped;
    })
    .join("\n");

  // 世界书：把最近 10 条完整对话 + 会长卡一起当扫描上下文（聊天默认只看末尾几条），
  // 预算提高到 3000 tokens，让回复选项明显更多地用上世界书设定。
  const worldEntries = listWorldBookEntries(db, userId, session.masterId);
  let worldBookText = "";
  if (worldEntries.length > 0) {
    const scanContext = [
      "会长：" + master.name,
      cardSummary,
      ...rows.map((r) => (r.role === "user" ? "你：" : master.name + "：") + r.content),
    ]
      .filter((s) => s.trim().length > 0)
      .join("\n")
      .slice(0, 24000);
    // P1-2：只读当前会话的世界书状态（不写回）。turn = 该会话 user 消息数，
    // 与 runChatConversation 同口径，避免每次生成建议时 sticky/cooldown 不一致。
    const worldTurn = countSessionUserTurns(db, userId, sessionId);
    const worldState = loadSessionWorldbookState(db, userId, sessionId);
    const activation = activateWorldBook(worldEntries, {
      messages: [{ role: "user", content: scanContext }],
      budgetTokens: REPLY_OPTIONS_WORLD_BOOK_BUDGET_TOKENS,
      recursive: true,
      turn: worldTurn,
      state: worldState,
    });
    const rawWorld = activatedWorldBookText(activation).trim();
    if (rawWorld) {
      worldBookText = expandReplyMacros(rawWorld, master.name, userPersona.name).slice(0, 6500);
    }
  }

  // 缓存键带上提示词版本、R18 开关、角色卡/世界书指纹：
  // 世界书、会长卡或 R18 开关改了以后，同一最新消息也会重新生成。
  const fingerprint = createHash("sha1")
    .update(REPLY_OPTION_PROMPT_VERSION)
    .update(JSON.stringify([r18Enabled, cardSummary, worldBookText, playerPersona, relationshipStage]))
    .digest("hex")
    .slice(0, 16);
  const cacheKey = [userId, sessionId, last.id, fingerprint].join(":");
  const now = opts.now ?? Date.now();
  if (!opts.force) {
    const hit = optionsCache.get(cacheKey);
    if (hit && now - hit.at < CACHE_TTL_MS) {
      return { forMessageId: last.id, options: hit.options.map((o) => ({ ...o })) };
    }
  }
  // 「换一批」时把上一批带进提示，明确要求避开重复。
  const previousOptions = opts.force ? optionsCache.get(cacheKey)?.options : undefined;

  const model = opts.model ?? modelFromDb(db);
  let options: ReplyOption[] | null = null;
  let lastError: unknown = null;
  let lastFinishReason = "";
  let retryNote: string | undefined;

  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await generateText({
      model,
      system: buildReplyOptionsSystemPrompt(r18Enabled),
      prompt: buildReplyOptionsUserPrompt({
        masterName: master.name,
        cardSummary,
        playerPersona,
        relationshipStage,
        transcript,
        worldBook: worldBookText,
        r18Enabled,
        fresh: Boolean(opts.force),
        avoidTexts: previousOptions?.map((o) => o.text),
        retryNote,
      }),
      temperature: opts.force ? 1.05 : 0.95,
      maxOutputTokens: REPLY_OPTIONS_MAX_OUTPUT_TOKENS,
      abortSignal: AbortSignal.timeout(REPLY_OPTIONS_TIMEOUT_MS),
    }).catch((e) => {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn("[reply-options] 模型调用失败 attempt=" + (attempt + 1) + "：" + msg);
      throw new Error("调用模型失败或超时：" + msg.slice(0, 180) + " 请点「重试」再试一次。");
    });
    lastFinishReason = String(result.finishReason ?? "");
    try {
      if (!result.text.trim()) {
        console.warn(
          "[reply-options] 模型未返回正文 attempt=" +
            (attempt + 1) +
            " finishReason=" +
            lastFinishReason +
            " usage=" +
            JSON.stringify(result.usage),
        );
        throw new Error(
          lastFinishReason === "length"
            ? "模型把输出额度用在了思考上，正文为空（finishReason=length）"
            : "模型返回了空内容（finishReason=" + (lastFinishReason || "unknown") + "）",
        );
      }
      const parsedOptions = parseReplyOptionsJson(result.text, required);
      validateReplyOptionContent(parsedOptions, r18Enabled);
      options = parsedOptions;
      break;
    } catch (e) {
      lastError = e;
      const msg = e instanceof Error ? e.message : String(e);
      if (attempt === 0) {
        console.warn(
          "[reply-options] 首次输出不合格，带原因重试一次：" + msg + "（finishReason=" + lastFinishReason + "）",
        );
        retryNote =
          msg +
          " 请严格按本轮硬性规格重写：恰好 " +
          required.length +
          " 条，style 依次为 " +
          required.map((s) => "「" + s + "」").join("、") +
          "；" +
          (r18Enabled ? "「R18」必须存在且足够露骨；" : "绝不能出现 R18/色情/性暗示内容；") +
          "直接给出最终 JSON，不要写分析或草稿。";
      }
    }
  }
  if (!options) {
    const raw = lastError instanceof Error ? lastError.message : "未知错误";
    console.warn("[reply-options] 生成失败 finishReason=" + lastFinishReason + "：" + raw);
    const emptyReason = /输出额度|空内容|回复选项是空的|finishReason=length/.test(raw);
    throw new Error(
      emptyReason
        ? "模型这次没写出回复选项（思考用掉了输出额度），已自动重试仍未成功。请点「重试」再试一次。"
        : "回复选项生成失败：" + raw + " 请点「重试」再试一次。",
    );
  }

  optionsCache.set(cacheKey, { options, at: now });
  if (optionsCache.size > CACHE_MAX) {
    const firstKey = optionsCache.keys().next().value;
    if (firstKey) optionsCache.delete(firstKey);
  }
  return { forMessageId: last.id, options: options.map((o) => ({ ...o })) };
}
