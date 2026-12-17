import http from "node:http";
import fs from "node:fs";

const PORT = Number(process.env.MOCK_LLM_PORT || 39321);
const LOG = "/tmp/ngd-mock-llm.log";
const REPLY = "夜风把窗纱吹起一角。\n她抬眼看你，把声音放轻：\n「路上的灯，我替你留着。慢慢说，今晚不赶时间。」";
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
    if (parsed.stream) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      const send = (obj) => res.write("data: " + JSON.stringify(obj) + "\n\n");
      send({ id, object: "chat.completion.chunk", created, model: parsed.model || "mock-model", choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
      const pieces = [REPLY.slice(0, 10), REPLY.slice(10, 28), REPLY.slice(28, 48), REPLY.slice(48)];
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
      }, 150);
    } else {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id, object: "chat.completion", created, model: parsed.model || "mock-model", choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }], usage: { prompt_tokens: 42, completion_tokens: 30, total_tokens: 72 } }));
    }
  });
});
server.listen(PORT, "127.0.0.1", () => { try { fs.writeFileSync("/tmp/ngd-mock-llm.pid", String(process.pid)); } catch {} log({ event: "listening", port: PORT }); });
