// A stand-in OpenAI-compatible model for tests: replies "Mock reply to: <message>" (streamed or not).
// Never used in a deployment.
import http from "node:http";
http.createServer(async (req, res) => {
  let body = ""; for await (const c of req) body += c;
  const j = body ? JSON.parse(body) : {};
  const last = [...(j.messages ?? [])].reverse().find((m) => m.role === "user");
  const lastText = typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "");
  const text = /Answer with exactly YES or NO/.test(lastText) ? "YES" : `Mock reply to: ${lastText.slice(-80)}`;
  if (j.stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: "mock" };
    for (const part of text.match(/.{1,12}/gs)) res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: part } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  } else {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "c1", object: "chat.completion", created: 0, model: "mock", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
  }
}).listen(4010, () => console.log("mock llm :4010"));
