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
const REPLY_OPTIONS_JSON = JSON.stringify({
  options: [
    { style: "正常", text: "（放下杯子，认真看着你）我确实还没想走，想再坐一会儿，听你把今晚的话慢慢说完。" },
    { style: "搞怪", text: "（夸张地捂住胸口往后一靠）被你这句话命中，我当场倒地，连手里的茶都差点洒出来。" },
    { style: "幽默", text: "路过？我明明是专程来蹭你这杯茶的，顺便看看某人会不会假客气地留我住一晚。" },
    { style: "神人", text: "（严肃地掏出小本子）请问，舍不得走这个症状挂哪个科？挂号费能走协会账本报销吗？" },
    { style: "调情", text: "（凑近一点，压低声音）那我要是真舍不得走，你打算怎么留我？先说好，光一杯茶可不够。" },
    { style: "流氓", text: "（把杯子推回去，笑得不太正经）茶先放着，先说说你打算怎么陪我，别光顾着给我续杯。" },
    { style: "主动", text: "（伸手按住你的杯沿）别忙着收杯子，看着我把话说完再走——今晚我想多坐一会儿，就坐你旁边。" },
    { style: "温柔", text: "（轻声，把茶又续上）你累了的话就靠着坐会儿，我陪你到你想走为止，不催你，也不赶你。" },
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
    let replyKind = "default";
    let replyText = REPLY;
    if (isReplyOptions) {
      replyKind = "reply-options";
      replyText = REPLY_OPTIONS_JSON;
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
      worldRule: promptBlob.includes("本轮特意提高世界书设定的参与比例"),
      contextFirst: promptBlob.includes("【最高权重 · 最近对话（以上文为主）】"),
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
