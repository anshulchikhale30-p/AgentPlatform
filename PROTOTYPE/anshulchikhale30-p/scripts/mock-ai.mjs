import http from "node:http";

const PORT = Number(process.env.MOCK_AI_PORT ?? 18080);

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function completion(text, model = "mock-model") {
  return {
    id: `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: text },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 32, completion_tokens: 24, total_tokens: 56 },
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  if (url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
    const raw = await readBody(req);
    let body = {};
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {}
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const textOf = (message) =>
      typeof message?.content === "string"
        ? message.content
        : Array.isArray(message?.content)
          ? message.content.map((part) => part?.text ?? "").join(" ")
          : "";
    const allText = messages.map(textOf).join("\n");
    const last = messages.at(-1);
    const userText = textOf(last);
    const lower = userText.toLowerCase();
    const knowledge = allText.match(/KB-[A-Z0-9-]+/)?.[0];
    let reply = "Local test model reply: I received your message and I am ready to help.";
    if (knowledge) {
      reply = `Knowledge answer: ${knowledge}. This answer used the shared bot knowledge.`;
    } else if (lower.includes("refund") || lower.includes("knowledge")) {
      reply =
        "Knowledge answer: KB-REFUND-30D. Refunds are available within 30 days of purchase. This answer used the shared bot knowledge.";
    } else if (lower.includes("hello") || lower.includes("hi")) {
      reply = "Hello! This is a real end-to-end reply through the EVE Chat SDK web channel.";
    } else if (userText.trim()) {
      reply = `Local test model reply to: ${userText.slice(0, 200)}`;
    }
    console.log(`[mock-ai] chat ${body.model ?? "?"} <- ${userText.slice(0, 120)}`);
    if (body.stream === true) {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const id = `chatcmpl-${Date.now()}`;
      const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
      send({
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: body.model ?? "mock-model",
        choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
      });
      send({
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: body.model ?? "mock-model",
        choices: [{ index: 0, delta: { content: reply }, finish_reason: null }],
      });
      send({
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: body.model ?? "mock-model",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      });
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(completion(reply, body.model)));
    return;
  }
  if (url.pathname === "/v1/audio/transcriptions" && req.method === "POST") {
    const raw = await readBody(req);
    console.log(`[mock-ai] transcription ${raw.byteLength} bytes`);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        text: "I would like a refund for my last order",
        language: "en",
      }),
    );
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`mock AI listening on http://127.0.0.1:${PORT}`);
});
