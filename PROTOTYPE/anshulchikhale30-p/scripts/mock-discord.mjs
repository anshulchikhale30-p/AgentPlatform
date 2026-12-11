#!/usr/bin/env node
/**
 * Local Discord simulator for issue #15.
 *
 * It does two jobs:
 *  1. Mocks the Discord REST API (`/api/v10/...`) so the official Chat SDK
 *     adapter can create threads, send replies and start typing without a real
 *     bot token.
 *  2. Injects forwarded Gateway `MESSAGE_CREATE` events into the public
 *     `/api/v1/discord/webhook` bridge, exactly like `runGatewayListener`.
 *
 * Open http://127.0.0.1:19090/ to drive the conversation and watch replies.
 */
import http from "node:http";
import process from "node:process";

const PORT = Number.parseInt(process.env.MOCK_DISCORD_PORT ?? "", 10) || 19_090;
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN ?? "local-discord-token";
const APPLICATION_ID = process.env.DISCORD_APPLICATION_ID ?? "local-discord-app";
const FORWARD_URL =
  process.env.DISCORD_FORWARD_URL ?? "http://127.0.0.1:13000/api/v1/discord/webhook";
const GUILD_ID = process.env.MOCK_DISCORD_GUILD_ID ?? "guild-local";
const CHANNEL_ID = process.env.MOCK_DISCORD_CHANNEL_ID ?? "channel-support";
const DM_CHANNEL_ID = process.env.MOCK_DISCORD_DM_CHANNEL_ID ?? "dm-owner";
const DM_USER_ID = process.env.MOCK_DISCORD_DM_USER_ID ?? "user-owner";

const state = {
  outbound: [],
  inbound: [],
  sequence: 0,
  restSequence: 0,
  threadParents: new Map(),
};

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function text(res, status, body, contentType = "text/plain; charset=utf-8") {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store" });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 2_000_000) throw new Error("request too large");
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  return body ? JSON.parse(body) : {};
}

function discordMessage({ id, channelId, content, author }) {
  return {
    id,
    channel_id: channelId,
    guild_id: channelId.startsWith("dm-") ? undefined : GUILD_ID,
    content,
    timestamp: new Date().toISOString(),
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    reactions: [],
    type: 0,
    pinned: false,
    flags: 0,
    author,
  };
}

function botAuthor() {
  return {
    id: APPLICATION_ID,
    username: "support-bot",
    global_name: "Support Bot",
    bot: true,
  };
}

function recordOutbound(channelId, content) {
  const message = discordMessage({
    id: `rest-${++state.restSequence}`,
    channelId,
    content,
    author: botAuthor(),
  });
  state.outbound.push({
    id: message.id,
    channelId,
    content,
    at: message.timestamp,
    humanChannel: channelId.startsWith("dm-")
      ? "Direct message"
      : channelId.startsWith("thread-")
        ? "Thread"
        : "Channel",
  });
  return message;
}

function forwardedEvent({ mode, content, authorName }) {
  state.sequence += 1;
  // Durable chat state deduplicates by message ID, so IDs must stay unique
  // across simulator restarts.
  const messageId = `in-${Date.now()}-${state.sequence}`;
  const isDM = mode === "dm";
  // A DM never carries a bot mention; the adapter classifies it from the
  // channel/guild shape. Only channel mentions populate `mentions`.
  const mention = mode === "channel-mention";
  const channelId = isDM ? DM_CHANNEL_ID : CHANNEL_ID;
  const data = {
    id: messageId,
    channel_id: channelId,
    guild_id: isDM ? undefined : GUILD_ID,
    author: {
      id: isDM ? DM_USER_ID : `user-${state.sequence}`,
      username: authorName || (isDM ? "owner" : "teammate"),
      global_name: authorName || (isDM ? "Owner" : "Teammate"),
      bot: false,
    },
    content,
    timestamp: new Date().toISOString(),
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: mention
      ? [{ id: APPLICATION_ID, username: "support-bot", global_name: "Support Bot", bot: true }]
      : [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    reactions: [],
    type: 0,
    pinned: false,
    flags: 0,
  };
  return { type: "GATEWAY_MESSAGE_CREATE", timestamp: Date.now(), data };
}

async function forwardIncoming(event) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const response = await fetch(FORWARD_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-discord-gateway-token": BOT_TOKEN,
      },
      body: JSON.stringify(event),
      signal: controller.signal,
    });
    const body = await response.text();
    return { status: response.status, body: body.slice(0, 2_000) };
  } catch (cause) {
    return { status: 0, body: cause instanceof Error ? cause.message : String(cause) };
  } finally {
    clearTimeout(timer);
  }
}

function controlPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Discord local simulator</title>
<style>
  :root { color-scheme: dark; --bg:#1e1f22; --panel:#2b2d31; --panel-2:#313338; --line:#3f4147; --ink:#f2f3f5; --muted:#b5bac1; --blurple:#5865f2; --green:#23a55a; --amber:#f0b232; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; background:var(--bg); color:var(--ink); font:15px/1.5 "Segoe UI", system-ui, sans-serif; }
  header { display:flex; align-items:center; gap:14px; padding:18px 24px; background:var(--panel); border-bottom:1px solid var(--line); }
  .logo { width:38px; height:38px; border-radius:12px; background:linear-gradient(135deg,#5865f2,#8b5cf6); display:grid; place-items:center; font-weight:800; }
  header h1 { font-size:18px; margin:0; }
  header p { margin:0; color:var(--muted); font-size:13px; }
  main { display:grid; grid-template-columns: minmax(320px, 0.9fr) minmax(380px, 1.1fr); gap:18px; padding:18px 24px 32px; max-width:1280px; margin:0 auto; }
  section { background:var(--panel); border:1px solid var(--line); border-radius:14px; padding:18px; }
  h2 { margin:0 0 12px; font-size:13px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted); }
  label { display:block; font-size:13px; color:var(--muted); margin:12px 0 6px; }
  select, textarea, input { width:100%; background:var(--panel-2); color:var(--ink); border:1px solid var(--line); border-radius:9px; padding:10px 12px; font:inherit; }
  textarea { min-height:92px; resize:vertical; }
  .row { display:flex; gap:10px; align-items:center; margin-top:14px; }
  button { border:0; border-radius:9px; padding:10px 16px; font:inherit; font-weight:600; cursor:pointer; color:#fff; background:var(--blurple); }
  button.secondary { background:var(--panel-2); border:1px solid var(--line); color:var(--muted); }
  button:disabled { opacity:.55; cursor:not-allowed; }
  .hint { margin-top:12px; font-size:12px; color:var(--muted); }
  .hint code { color:#c7d2fe; }
  .feed { display:flex; flex-direction:column; gap:10px; max-height:62vh; overflow:auto; padding-right:4px; }
  .msg { border:1px solid var(--line); border-radius:11px; padding:10px 12px; background:var(--panel-2); }
  .msg .meta { display:flex; gap:8px; align-items:center; font-size:12px; color:var(--muted); margin-bottom:4px; }
  .tag { border-radius:999px; padding:1px 8px; font-size:11px; font-weight:700; }
  .tag.dm { background:rgba(88,101,242,.2); color:#c7d2fe; }
  .tag.channel { background:rgba(35,165,90,.18); color:#9ae6b4; }
  .tag.bot { background:rgba(240,178,50,.18); color:#fbd38d; }
  .msg p { margin:0; white-space:pre-wrap; }
  .empty { color:var(--muted); font-size:13px; }
  .status { font-size:12px; color:var(--muted); margin-top:10px; min-height:18px; }
  .status.ok { color:#9ae6b4; }
  .status.err { color:#fca5a5; }
  #inbound li { margin:6px 0; font-size:12px; color:var(--muted); }
</style>
</head>
<body>
<header>
  <div class="logo">D</div>
  <div>
    <h1>Discord local simulator</h1>
    <p>Forwards Gateway events into the public bridge and captures the bot's REST replies.</p>
  </div>
</header>
<main>
  <section>
    <h2>Send an event</h2>
    <label for="mode">Surface</label>
    <select id="mode">
      <option value="dm">Direct message (DM)</option>
      <option value="channel-mention">Channel message that mentions the bot</option>
      <option value="channel-message">Channel message without a mention</option>
    </select>
    <label for="author">Author</label>
    <input id="author" value="Owner" />
    <label for="content">Message</label>
    <textarea id="content">Hello, what is our refund policy?</textarea>
    <div class="row">
      <button id="send">Send to agent</button>
      <button id="refresh" class="secondary">Refresh feed</button>
      <button id="reset" class="secondary">Reset</button>
    </div>
    <div id="status" class="status"></div>
    <div class="hint">
      DM channel <code>${escapeHtml(DM_CHANNEL_ID)}</code><br />
      Channel <code>${escapeHtml(GUILD_ID)} / ${escapeHtml(CHANNEL_ID)}</code><br />
      Forwarding to <code>${escapeHtml(FORWARD_URL)}</code>
    </div>
  </section>
  <section>
    <h2>Conversation</h2>
    <div id="feed" class="feed"><div class="empty">No messages yet.</div></div>
    <h2 style="margin-top:18px">Forwarded events</h2>
    <ul id="inbound"><li class="empty">—</li></ul>
  </section>
</main>
<script>
  const feed = document.getElementById("feed");
  const inbound = document.getElementById("inbound");
  const status = document.getElementById("status");
  const send = document.getElementById("send");
  const mode = document.getElementById("mode");
  const author = document.getElementById("author");
  const content = document.getElementById("content");

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[ch]));
  }

  function render(state) {
    const rows = [];
    for (const item of state.inbound) {
      rows.push({ kind: "in", at: item.at, content: item.content, mode: item.mode, author: item.author });
    }
    for (const item of state.outbound) {
      rows.push({ kind: "out", at: item.at, content: item.content, mode: item.humanChannel, author: "Support Bot" });
    }
    rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    feed.innerHTML = rows.length === 0 ? '<div class="empty">No messages yet.</div>' : rows.map((row) => {
      const tag = row.kind === "out" ? '<span class="tag bot">bot reply</span>' : (row.mode === "dm" ? '<span class="tag dm">DM</span>' : '<span class="tag channel">channel</span>');
      return '<div class="msg"><div class="meta">' + tag + '<strong>' + escapeHtml(row.author || (row.kind === "out" ? "Support Bot" : "User")) + '</strong><span>' + escapeHtml(new Date(row.at).toLocaleTimeString()) + '</span></div><p>' + escapeHtml(row.content || "") + '</p></div>';
    }).join("");
    inbound.innerHTML = state.inbound.length === 0 ? '<li class="empty">—</li>' : state.inbound.map((item) => '<li><strong>' + escapeHtml(item.mode) + '</strong> · ' + escapeHtml(item.content) + ' · bridge ' + escapeHtml(item.bridgeStatus) + '</li>').join("");
  }

  async function refresh() {
    try {
      const response = await fetch("/control/state");
      render(await response.json());
    } catch (error) {
      status.textContent = String(error);
      status.className = "status err";
    }
  }

  send.addEventListener("click", async () => {
    send.disabled = true;
    status.textContent = "Forwarding event to the bridge…";
    status.className = "status";
    try {
      const response = await fetch("/control/incoming", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: mode.value, author: author.value, content: content.value }),
      });
      const body = await response.json();
      status.textContent = body.ok ? "Bridge returned " + body.bridgeStatus : "Bridge error " + body.bridgeStatus + ": " + body.bridgeBody;
      status.className = body.ok ? "status ok" : "status err";
      await refresh();
    } catch (error) {
      status.textContent = String(error);
      status.className = "status err";
    } finally {
      send.disabled = false;
    }
  });

  document.getElementById("refresh").addEventListener("click", refresh);
  document.getElementById("reset").addEventListener("click", async () => {
    await fetch("/control/reset", { method: "POST" });
    await refresh();
    status.textContent = "Cleared.";
    status.className = "status";
  });

  refresh();
  setInterval(refresh, 2_000);
</script>
</body>
</html>`;
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/gu,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch],
  );
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
  const parts = url.pathname.split("/").filter(Boolean);

  try {
    if (req.method === "GET" && url.pathname === "/") {
      return text(res, 200, controlPage(), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && url.pathname === "/control/state") {
      return json(res, 200, {
        outbound: state.outbound,
        inbound: state.inbound,
        destinations: {
          dm: `discord:@me:${DM_CHANNEL_ID}`,
          channel: `discord:${GUILD_ID}:${CHANNEL_ID}`,
          thread: `discord:${GUILD_ID}:${CHANNEL_ID}:thread-${CHANNEL_ID}`,
        },
      });
    }
    if (req.method === "POST" && url.pathname === "/control/reset") {
      state.outbound = [];
      state.inbound = [];
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/control/incoming") {
      const body = await readJsonBody(req);
      const event = forwardedEvent({
        mode: String(body.mode ?? "dm"),
        content: String(body.content ?? ""),
        authorName: String(body.author ?? ""),
      });
      const forward = await forwardIncoming(event);
      state.inbound.push({
        at: new Date().toISOString(),
        mode: String(body.mode ?? "dm"),
        author: String(body.author ?? ""),
        content: String(body.content ?? ""),
        bridgeStatus: forward.status,
      });
      return json(res, 200, {
        ok: forward.status >= 200 && forward.status < 300,
        bridgeStatus: forward.status,
        bridgeBody: forward.body,
      });
    }

    // ---- Mocked Discord REST API ----
    if (parts[0] === "api" && parts[1] === "v10") {
      if (process.env.MOCK_DISCORD_TRACE) {
        console.log(JSON.stringify({ rest: req.method, path: url.pathname }));
      }
      if (
        req.method === "GET" &&
        parts[2] === "users" &&
        parts[3] === "@me" &&
        parts.length === 4
      ) {
        return json(res, 200, botAuthor());
      }
      if (
        req.method === "POST" &&
        parts[2] === "users" &&
        parts[3] === "@me" &&
        parts[4] === "channels"
      ) {
        return json(res, 200, { id: DM_CHANNEL_ID, type: 1 });
      }
      if (parts[2] === "channels" && parts[3]) {
        const channelId = decodeURIComponent(parts[3]);
        if (req.method === "GET" && parts.length === 4) {
          return json(res, 200, {
            id: channelId,
            type: channelId.startsWith("thread-") ? 11 : 0,
            parent_id: state.threadParents.get(channelId) ?? null,
          });
        }
        if (req.method === "POST" && parts[4] === "typing") {
          res.writeHead(204);
          return res.end();
        }
        if (req.method === "GET" && parts[4] === "messages") {
          const limit = Number.parseInt(url.searchParams.get("limit") ?? "50", 10) || 50;
          return json(
            res,
            200,
            state.outbound
              .filter((item) => item.channelId === channelId)
              .slice(-limit)
              .map((item) =>
                discordMessage({
                  id: item.id,
                  channelId: item.channelId,
                  content: item.content,
                  author: botAuthor(),
                }),
              ),
          );
        }
        if (req.method === "POST" && parts[4] === "messages" && parts.length === 5) {
          const body = await readJsonBody(req);
          return json(res, 200, recordOutbound(channelId, String(body.content ?? "")));
        }
        if (req.method === "PATCH" && parts[4] === "messages" && parts[5]) {
          const body = await readJsonBody(req);
          const messageId = decodeURIComponent(parts[5]);
          const existing = state.outbound.find((item) => item.id === messageId);
          if (!existing) return json(res, 404, { message: "Unknown message" });
          if (typeof body.content === "string") existing.content = body.content;
          existing.at = new Date().toISOString();
          return json(
            res,
            200,
            discordMessage({
              id: existing.id,
              channelId: existing.channelId,
              content: existing.content,
              author: botAuthor(),
            }),
          );
        }
        if (
          req.method === "POST" &&
          parts[4] === "messages" &&
          parts[5] &&
          parts[6] === "threads"
        ) {
          const threadId = `thread-${channelId}`;
          state.threadParents.set(threadId, channelId);
          return json(res, 200, {
            id: threadId,
            name: `Thread ${channelId}`,
            parent_id: channelId,
            type: 11,
          });
        }
      }
      return json(res, 404, { message: "Unknown mocked Discord route", path: url.pathname });
    }

    return json(res, 404, { error: "Not found" });
  } catch (cause) {
    return json(res, 500, { error: cause instanceof Error ? cause.message : String(cause) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(
    JSON.stringify({
      at: new Date().toISOString(),
      source: "mock-discord",
      listening: `http://127.0.0.1:${PORT}`,
      forwarding: FORWARD_URL,
      dmDestination: `discord:@me:${DM_CHANNEL_ID}`,
      threadDestination: `discord:${GUILD_ID}:${CHANNEL_ID}:thread-${CHANNEL_ID}`,
    }),
  );
});
