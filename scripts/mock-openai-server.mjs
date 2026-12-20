import http from "node:http";
import fs from "node:fs";

const PORT = Number(process.env.MOCK_LLM_PORT || 39321);
const LOG = "/tmp/ngd-mock-llm.log";
const REPLY = "夜风把窗纱吹起一角。\n她抬眼看你，把声音放轻：\n「路上的灯，我替你留着。慢慢说，今晚不赶时间。」";
// 暗面场景图的分镜提炼请求：只回一帧纯画面描述（无台词、无引号），方便 E2E 出干净成图。
const DARK_SCENE_REPLY = "薇拉倚在窗边回眸望向你，夜风掀起窗纱，暖黄灯光映着她的侧脸，指尖停在调暗的灯芯旁，室内夜色温柔。";
// API 模式要求英文提示词（WAI / Lustify 对中文理解差）；mock 也按请求语言回英文场景。
const DARK_SCENE_REPLY_EN = "A young woman leans by an open window at night, looking back over her shoulder, wind lifting the sheer curtain, warm lamp light on her face, city lights outside, quiet intimate mood.";
const SCENE_REPLY_EN = "A young woman with long blue hair and a white nightgown leans by an open window at night, looking back over her shoulder, wind lifting the sheer curtain, warm lamp light, city lights outside, cinematic lighting.";
// 回复选项（2026122006 新契约）：R18 开 = 恰好 5 条（正常 / 幽默 / 反驳/嘲讽/训斥 / 神人 / R18），
// R18 关 = 恰好 4 条（无 R18）。文案 45–70 字/条（两列约 2 行卡；5 条时 R18 跨两列），
// 两套文案故意不同，便于 E2E 验证「同一消息上 R18 开关切换 → 缓存指纹失效、真的重写成 4 条」。
const REPLY_OPTIONS_R18_JSON = JSON.stringify({
  options: [
    { style: "正常", text: "（把茶杯往你那边推了推）那就不急。今晚我不问那封信了，就陪你坐一会儿，等你想说的时候再说。" },
    { style: "幽默", text: "你这话说的，好像我以前很赶时间似的。要不今晚这杯茶算我赊账，利息就用你多陪我坐半个小时来抵，怎么样？" },
    { style: "反驳/嘲讽/训斥", text: "少来这套。刚才还拿不赶时间劝我，转头就把灯调暗赶人？真不想听就把话挑明，别拿温柔当挡箭牌，省省吧。" },
    { style: "神人", text: "（认真掏手机看了眼时间）你先等一下，我先问问家里那盏台灯，今晚同不同意我在这张椅子上坐到天亮，顺便加个班。" },
    { style: "R18", text: "行啊，那就别光坐着。过来坐我腿上，把裙子撩起来让我摸，等会儿我他妈非把你按着操到流水腿软、求饶叫爽不可，看你还怎么端着。" },
  ],
});
const REPLY_OPTIONS_JSON = JSON.stringify({
  options: [
    { style: "正常", text: "（把茶杯捧在手里）不急就不急。那封信的事先放着，我就安静陪你坐会儿，等茶凉了我再给你续上，你别急着赶我。" },
    { style: "幽默", text: "不赶时间的是以前的你，现在的我可说不准。万一我坐久了赖着不走，你可别真拿扫帚来赶我，我说真的。" },
    { style: "反驳/嘲讽/训斥", text: "说得倒轻巧。真不急你怎么不敢把信拿出来？别拿这种话糊弄我，我看你就是还没想好怎么认怂，少装糊涂。" },
    { style: "神人", text: "（低头认真数了数茶桌上的杯垫）等等，你这里只有四个杯垫，那第五个座位是不是得先问问空气？它要是不同意呢？" },
  ],
});
// 字数档位 E2E：按 system prompt 的硬性区间生成一段精确落区间的中文回复。
const LENGTH_UNIT = "她把杯盏轻轻搁在桌沿，抬眼看你，灯光落在睫毛上，笑意藏在眼底。";
function makeLengthReply(min, max) {
  const target = Math.floor((min + max) / 2);
  let out = "";
  while (out.length < target) out += LENGTH_UNIT;
  return out.slice(0, Math.max(1, target - 1)) + "。";
}
function log(obj) { try { fs.appendFileSync(LOG, JSON.stringify(obj) + "\n"); } catch {} }

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.method === "GET" && req.url?.includes("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }] }));
      return;
    }
    if (req.method !== "POST" || !req.url?.includes("chat/completions")) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "not found" } }));
      return;
    }
    let parsed = {};
    try { parsed = JSON.parse(body); } catch {}
    log({ url: req.url, stream: parsed.stream, model: parsed.model, messages: (parsed.messages || []).length, tools: (parsed.tools || []).length, last: (parsed.messages || []).slice(-1)[0]?.content?.toString().slice(0, 80) });
    const id = "chatcmpl-mock-" + Date.now();
    const created = Math.floor(Date.now() / 1000);
    const promptBlob = (parsed.messages || []).map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n");
    const isDarkScene = promptBlob.includes("暗面场景图");
    const isReplyOptions = promptBlob.includes("回复选项编剧");
    const wantsEnglish = promptBlob.includes("Write the final output in English");
    const lengthMatch = promptBlob.match(/严格控制在\s*(\d+)[–-]\s*(\d+)\s*字/);
    // R18 开启特征：系统提示词同时含「本轮 R18 已开启」与风格规格里的「R18」。
    // （关闭提示词里也会出现「不要提「R18」」，所以不能只看「R18」字样。）
    const r18RuleOn = promptBlob.includes("本轮 R18 已开启");
    const r18On = r18RuleOn && promptBlob.includes("「R18」");
    // 同一条回复选项链路里的首次 / 换一批 / 解析失败重试，用用户提示词里的标签区分。
    const optionRequest = promptBlob.includes("【上次输出不合格 · 必须重写】")
      ? "retry"
      : promptBlob.includes("【换一批】")
        ? "refresh"
        : "initial";
    let replyKind = "default";
    let replyText = REPLY;
    if (isReplyOptions) {
      replyKind = "reply-options";
      replyText = r18On ? REPLY_OPTIONS_R18_JSON : REPLY_OPTIONS_JSON;
    } else if (wantsEnglish) {
      replyKind = "scene-en";
      replyText = isDarkScene ? DARK_SCENE_REPLY_EN : SCENE_REPLY_EN;
    } else if (isDarkScene) {
      replyKind = "dark-scene";
      replyText = DARK_SCENE_REPLY;
    } else if (lengthMatch) {
      replyKind = "tier-" + (lengthMatch[1] + "-" + lengthMatch[2]);
      replyText = makeLengthReply(Number(lengthMatch[1]), Number(lengthMatch[2]));
    }
    log({
      event: "reply",
      kind: replyKind,
      replyLen: replyText.length,
      stream: Boolean(parsed.stream),
      worldHit: promptBlob.includes("二周目协会是一间只为"),
      worldRule: promptBlob.includes("本轮特意提高世界书参与比例"),
      contextFirst: promptBlob.includes("【最高权重 · 最近对话（以上文为主）】"),
      ...(isReplyOptions
        ? {
            r18Options: r18On,
            optionCount: r18On ? 5 : 4,
            r18RuleOn,
            r18SlangPrompt: promptBlob.includes("俚语提示词"),
            fishbaguPrompt: promptBlob.includes("去鱼八股"),
            shenrenPrompt: promptBlob.includes("弱智吧神人素材"),
            optionRequest,
            optionAttempt: optionRequest === "retry" ? 2 : 1,
            optionForce: promptBlob.includes("【换一批】"),
          }
        : {}),
    });
    if (parsed.stream) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      const send = (obj) => res.write("data: " + JSON.stringify(obj) + "\n\n");
      send({ id, object: "chat.completion.chunk", created, model: parsed.model || "mock-model", choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
      const chunkSize = replyText.length > 500 ? 80 : 18;
      const pieces = [];
      for (let p = 0; p < replyText.length; p += chunkSize) pieces.push(replyText.slice(p, p + chunkSize));
      if (pieces.length === 0) pieces.push("");
      const pieceDelay = replyText.length > 500 ? 40 : 150;
      let i = 0;
      const timer = setInterval(() => {
        if (i < pieces.length) {
          send({ id, object: "chat.completion.chunk", created, model: parsed.model || "mock-model", choices: [{ index: 0, delta: { content: pieces[i] }, finish_reason: null }] });
          i++;
        } else {
          clearInterval(timer);
          send({ id, object: "chat.completion.chunk", created, model: parsed.model || "mock-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 42, completion_tokens: 30, total_tokens: 72 } });
          res.write("data: [DONE]\n\n");
          res.end();
        }
      }, pieceDelay);
    } else {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id, object: "chat.completion", created, model: parsed.model || "mock-model", choices: [{ index: 0, message: { role: "assistant", content: replyText }, finish_reason: "stop" }], usage: { prompt_tokens: 42, completion_tokens: 30, total_tokens: 72 } }));
    }
  });
});
server.listen(PORT, "127.0.0.1", () => { try { fs.writeFileSync("/tmp/ngd-mock-llm.pid", String(process.pid)); } catch {} log({ event: "listening", port: PORT }); });
