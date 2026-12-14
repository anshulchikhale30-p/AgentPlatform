#!/usr/bin/env node
/**
 * Local WhatsApp Cloud API simulator for issue #9.
 *
 * It does three jobs:
 *  1. Mocks the versioned Meta Graph endpoints the official
 *     `@chat-adapter/whatsapp` adapter calls (`/{version}/{phoneNumberId}/messages`
 *     and `/{version}/{mediaId}`), so outbound replies are posted with the
 *     tenant connection's own encrypted credentials.
 *  2. Signs and injects Meta webhook payloads into the public
 *     `/api/v1/whatsapp/webhook` bridge, exactly like Meta would.
 *  3. Exposes a control page that shows the conversation and the verification,
 *     signature-isolation and credential-rotation results.
 *
 * The adapter code path is identical to production; only `WHATSAPP_API_URL` and
 * the per-connection credentials point at this process. Real Meta credentials
 * need no code changes.
 *
 * Open http://127.0.0.1:19091/ to drive the conversation.
 */
import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const PORT = Number.parseInt(process.env.MOCK_WHATSAPP_PORT ?? "", 10) || 19_091;
const FORWARD_URL =
  process.env.WHATSAPP_FORWARD_URL ??
  "http://127.0.0.1:13000/api/v1/whatsapp/webhook";
const ACCOUNTS_FILE =
  process.env.WHATSAPP_ACCOUNTS_FILE ??
  path.join(os.tmpdir(), "issue9-whatsapp-accounts.json");
const DEFAULT_API_VERSION = process.env.WHATSAPP_API_VERSION ?? "v22.0";

const state = {
  outbound: [],
  inbound: [],
  checks: [],
  calls: [],
  media: new Map(),
  sequence: 0,
};
let lastAccountsMtime = 0;
let cachedAccounts = [];

function accounts() {
  try {
    const stat = fs.statSync(ACCOUNTS_FILE);
    if (stat.mtimeMs !== lastAccountsMtime) {
      const parsed = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, "utf8"));
      cachedAccounts = Array.isArray(parsed?.accounts) ? parsed.accounts : [];
      lastAccountsMtime = stat.mtimeMs;
    }
  } catch {
    // The seed script writes the file before the simulator starts. An empty
    // list fails closed instead of inventing credentials.
  }
  return cachedAccounts;
}

function accountFor(phoneNumberId) {
  return accounts().find((account) => String(account.phoneNumberId) === String(phoneNumberId));
}

function customer() {
  return { waId: "15551234567", name: "Customer" };
}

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

async function readBody(req, limit = 4_000_000) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw new Error("request too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  const body = raw.toString("utf8");
  return body ? JSON.parse(body) : {};
}

function sign(body, secret) {
  return `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
}

function mask(value) {
  if (typeof value !== "string" || value.length === 0) return "";
  if (value.length <= 6) return "*".repeat(value.length);
  return `${value.slice(0, 3)}…${value.slice(-3)}`;
}

function recordCheck(kind, status, detail) {
  const item = { at: new Date().toISOString(), kind, status, detail };
  state.checks.unshift(item);
  state.checks = state.checks.slice(0, 30);
  return item;
}

function recordCall(method, pathname, phoneNumberId, status) {
  const item = { at: new Date().toISOString(), method, path: pathname, phoneNumberId, status };
  state.calls.unshift(item);
  state.calls = state.calls.slice(0, 40);
  return item;
}

function buildPayload({ phoneNumberId, from, name, text: bodyText, kind = "text" }) {
  const account = accountFor(phoneNumberId);
  const contacts = [{ profile: { name: name || "Customer" }, wa_id: from }];
  let message;
  if (kind === "image") {
    message = {
      from,
      id: `wamid.in.${randomUUID()}`,
      timestamp: String(Math.floor(Date.now() / 1000)),
      type: "image",
      image: { id: "media-local-1", mime_type: "image/png", caption: bodyText },
    };
  } else {
    message = {
      from,
      id: `wamid.in.${randomUUID()}`,
      timestamp: String(Math.floor(Date.now() / 1000)),
      type: "text",
      text: { body: bodyText },
    };
  }
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba-local",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: account?.displayPhoneNumber ?? "+1 555 000 0000",
                phone_number_id: String(phoneNumberId),
              },
              contacts,
              messages: [message],
            },
          },
        ],
      },
    ],
  };
}

async function postWebhook(body, signature) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const response = await fetch(FORWARD_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": signature },
      body,
      signal: controller.signal,
    });
    const responseBody = await response.text();
    return { status: response.status, body: responseBody.slice(0, 2_000) };
  } catch (cause) {
    return { status: 0, body: cause instanceof Error ? cause.message : String(cause) };
  } finally {
    clearTimeout(timer);
  }
}

async function sendInbound({
  phoneNumberId,
  from,
  name,
  text: bodyText,
  kind,
  secretOverride,
  record = true,
}) {
  const account = accountFor(phoneNumberId);
  const signer = secretOverride ?? account?.appSecret ?? accounts()[0]?.appSecret ?? "unknown";
  const payload = buildPayload({ phoneNumberId, from, name, text: bodyText, kind });
  const body = JSON.stringify(payload);
  const signature = sign(body, signer);
  const bridge = await postWebhook(body, signature);
  if (record) {
    state.inbound.push({
      at: new Date().toISOString(),
      phoneNumberId: String(phoneNumberId),
      from,
      name: name || "Customer",
      content: bodyText,
      kind: kind ?? "text",
      bridgeStatus: bridge.status,
      bridgeBody: bridge.body,
    });
  }
  return bridge;
}

async function verifyWebhook({ phoneNumberId, token, challenge }) {
  const account = accountFor(phoneNumberId) ?? accounts()[0];
  const url = new URL(FORWARD_URL);
  url.searchParams.set("hub.mode", "subscribe");
  url.searchParams.set("hub.verify_token", token ?? account?.verifyToken ?? "");
  url.searchParams.set("hub.challenge", challenge ?? `challenge-${Date.now()}`);
  const response = await fetch(url, { method: "GET" });
  const body = await response.text();
  return { status: response.status, body: body.slice(0, 500) };
}

function controlPage() {
  const list = accounts();
  const defaultAccount = list[0];
  const defaultCustomer = customer();
  const destinations = list
    .map((account) => `whatsapp:${account.phoneNumberId}:${defaultCustomer.waId}`)
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>WhatsApp Cloud API simulator</title>
<style>
  :root { color-scheme: light; --bg:#e5ddd5; --panel:#ffffff; --panel-2:#f0f2f5; --line:#d8dde3; --ink:#111b21; --muted:#667781; --green:#128c7e; --green-2:#25d366; --bubble:#dcf8c6; --amber:#b45309; --red:#b91c1c; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; background:linear-gradient(180deg,#075e54 0 132px,var(--bg) 132px); color:var(--ink); font:15px/1.5 "Segoe UI", system-ui, sans-serif; }
  header { display:flex; align-items:center; gap:14px; padding:20px 26px; color:#fff; }
  .logo { width:42px; height:42px; border-radius:50%; background:var(--green-2); display:grid; place-items:center; font-size:22px; }
  header h1 { font-size:19px; margin:0; }
  header p { margin:0; color:#d1fae5; font-size:13px; }
  main { display:grid; grid-template-columns:minmax(330px,.85fr) minmax(420px,1.15fr); gap:18px; padding:8px 24px 32px; max-width:1320px; margin:0 auto; }
  section { background:var(--panel); border:1px solid var(--line); border-radius:16px; padding:18px; box-shadow:0 8px 24px rgba(15,23,42,.06); }
  h2 { margin:0 0 12px; font-size:12px; text-transform:uppercase; letter-spacing:.09em; color:var(--muted); }
  label { display:block; font-size:13px; color:var(--muted); margin:12px 0 6px; }
  select, textarea, input { width:100%; background:var(--panel-2); color:var(--ink); border:1px solid var(--line); border-radius:10px; padding:10px 12px; font:inherit; }
  textarea { min-height:92px; resize:vertical; }
  .row { display:flex; gap:9px; align-items:center; margin-top:14px; flex-wrap:wrap; }
  button { border:0; border-radius:10px; padding:10px 15px; font:inherit; font-weight:650; cursor:pointer; color:#fff; background:var(--green); }
  button.secondary { background:#fff; border:1px solid var(--line); color:#374151; }
  button.danger { background:var(--red); }
  button:disabled { opacity:.55; cursor:not-allowed; }
  .hint { margin-top:14px; font-size:12px; color:var(--muted); line-height:1.7; }
  .hint code { color:#065f46; word-break:break-all; }
  .status { font-size:12.5px; color:var(--muted); margin-top:12px; min-height:18px; }
  .status.ok { color:#047857; font-weight:600; }
  .status.err { color:var(--red); font-weight:600; }
  .feed { display:flex; flex-direction:column; gap:10px; max-height:56vh; overflow:auto; padding:6px 4px; background:var(--bg); border-radius:12px; }
  .msg { max-width:84%; border-radius:12px; padding:9px 12px; border:1px solid rgba(0,0,0,.05); }
  .msg.in { align-self:flex-start; background:#fff; border-top-left-radius:3px; }
  .msg.out { align-self:flex-end; background:var(--bubble); border-top-right-radius:3px; }
  .msg .meta { display:flex; gap:8px; align-items:center; font-size:11.5px; color:var(--muted); margin-bottom:3px; }
  .msg p { margin:0; white-space:pre-wrap; }
  .tag { border-radius:999px; padding:1px 8px; font-size:10.5px; font-weight:800; text-transform:uppercase; letter-spacing:.04em; }
  .tag.in { background:#e0f2fe; color:#075985; }
  .tag.out { background:#bbf7d0; color:#065f46; }
  .empty { color:var(--muted); font-size:13px; padding:10px; }
  ul { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:6px; max-height:180px; overflow:auto; }
  li { font-size:12px; color:var(--muted); border-bottom:1px dashed var(--line); padding-bottom:6px; }
  li strong { color:var(--ink); }
  .ok { color:#047857; font-weight:700; }
  .err { color:var(--red); font-weight:700; }
  .mono { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11.5px; }
  .accounts { display:flex; gap:8px; flex-wrap:wrap; }
  .pill { background:#ecfdf5; color:#065f46; border:1px solid #a7f3d0; border-radius:999px; padding:3px 9px; font-size:11.5px; font-weight:700; }
</style>
</head>
<body>
<header>
  <div class="logo">✆</div>
  <div>
    <h1>WhatsApp Cloud API simulator</h1>
    <p>Signed Meta webhooks in, tenant-scoped Graph API replies out.</p>
  </div>
</header>
<main>
  <section>
    <h2>Send a customer message</h2>
    <div class="accounts" id="accounts">${list.map((account) => `<span class="pill">${escapeHtml(account.label ?? account.phoneNumberId)} · ${escapeHtml(account.phoneNumberId)}</span>`).join("") || "<span class=\"pill\">no active connection</span>"}</div>
    <label for="account">Business phone number id</label>
    <select id="account">${list.map((account) => `<option value="${escapeHtml(account.phoneNumberId)}">${escapeHtml(account.label ?? account.phoneNumberId)} — ${escapeHtml(account.phoneNumberId)}</option>`).join("") || `<option value="${escapeHtml(defaultAccount?.phoneNumberId ?? "")}">none</option>`}</select>
    <label for="from">Customer WhatsApp id</label>
    <input id="from" value="${escapeHtml(defaultCustomer.waId)}" />
    <label for="name">Customer name</label>
    <input id="name" value="${escapeHtml(defaultCustomer.name)}" />
    <label for="content">Message</label>
    <textarea id="content">Hello, what is the refund window?</textarea>
    <div class="row">
      <button id="send">Send to agent</button>
      <button id="verify" class="secondary">Verify webhook</button>
      <button id="badSig" class="secondary">Bad signature</button>
      <button id="unknown" class="secondary">Unknown number</button>
      <button id="reset" class="secondary">Reset</button>
    </div>
    <div id="status" class="status"></div>
    <div class="hint">
      Forwarding to <code>${escapeHtml(FORWARD_URL)}</code><br />
      Graph API <code>http://127.0.0.1:${PORT}/${escapeHtml(DEFAULT_API_VERSION)}</code><br />
      Destinations<br /><code>${escapeHtml(destinations || "—")}</code>
    </div>
  </section>
  <section>
    <h2>Conversation</h2>
    <div id="feed" class="feed"><div class="empty">No messages yet.</div></div>
    <h2 style="margin-top:18px">Checks</h2>
    <ul id="checks"><li class="empty">—</li></ul>
    <h2 style="margin-top:16px">Graph API calls</h2>
    <ul id="calls"><li class="empty">—</li></ul>
  </section>
</main>
<script>
  const feed = document.getElementById("feed");
  const checks = document.getElementById("checks");
  const calls = document.getElementById("calls");
  const status = document.getElementById("status");
  const account = document.getElementById("account");
  const from = document.getElementById("from");
  const name = document.getElementById("name");
  const content = document.getElementById("content");

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[ch]));
  }

  function setStatus(message, kind) {
    status.textContent = message;
    status.className = "status" + (kind ? " " + kind : "");
  }

  function render(state) {
    const rows = [];
    for (const item of state.inbound) rows.push({ kind: "in", at: item.at, content: item.content, author: item.name || "Customer", tag: "customer", meta: item.phoneNumberId });
    for (const item of state.outbound) rows.push({ kind: "out", at: item.at, content: item.content, author: "Support Bot", tag: "bot reply", meta: item.to });
    rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    feed.innerHTML = rows.length === 0 ? '<div class="empty">No messages yet.</div>' : rows.map((row) =>
      '<div class="msg ' + row.kind + '">' +
        '<div class="meta"><span class="tag ' + row.kind + '">' + escapeHtml(row.tag) + '</span><strong>' + escapeHtml(row.author) + '</strong><span>' + escapeHtml(new Date(row.at).toLocaleTimeString()) + '</span><span class="mono">' + escapeHtml(row.meta || "") + '</span></div>' +
        '<p>' + escapeHtml(row.content || "") + '</p>' +
      '</div>').join("");
    checks.innerHTML = state.checks.length === 0 ? '<li class="empty">—</li>' : state.checks.map((item) => {
      const ok = item.status >= 200 && item.status < 300;
      return '<li><strong>' + escapeHtml(item.kind) + '</strong> · <span class="' + (ok ? "ok" : "err") + '">HTTP ' + escapeHtml(item.status) + '</span> · ' + escapeHtml(item.detail || "") + '</li>';
    }).join("");
    calls.innerHTML = state.calls.length === 0 ? '<li class="empty">—</li>' : state.calls.slice(0, 12).map((item) => '<li class="mono">' + escapeHtml(item.method) + ' ' + escapeHtml(item.path) + ' · <span class="' + (item.status >= 200 && item.status < 300 ? "ok" : "err") + '">' + escapeHtml(item.status) + '</span></li>').join("");
  }

  async function refresh() {
    try {
      const response = await fetch("/control/state");
      render(await response.json());
    } catch (error) {
      setStatus(String(error), "err");
    }
  }

  async function post(pathname, body) {
    const response = await fetch(pathname, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return response.json();
  }

  document.getElementById("send").addEventListener("click", async () => {
    setStatus("Forwarding signed webhook…");
    try {
      const result = await post("/control/incoming", {
        phoneNumberId: account.value, from: from.value, name: name.value, text: content.value,
      });
      setStatus(result.ok ? "Bridge returned " + result.bridgeStatus + " — waiting for the agent reply" : "Bridge returned " + result.bridgeStatus + ": " + result.bridgeBody, result.ok ? "ok" : "err");
      await refresh();
    } catch (error) {
      setStatus(String(error), "err");
    }
  });

  document.getElementById("verify").addEventListener("click", async () => {
    try {
      const result = await post("/control/verify", { phoneNumberId: account.value });
      setStatus(result.ok ? "Verification challenge returned " + result.status + ": " + result.body : "Verification failed " + result.status, result.ok ? "ok" : "err");
      await refresh();
    } catch (error) {
      setStatus(String(error), "err");
    }
  });

  document.getElementById("badSig").addEventListener("click", async () => {
    try {
      const result = await post("/control/bad-signature", { phoneNumberId: account.value, from: from.value, name: name.value, text: "Signature isolation check" });
      setStatus(result.rejected ? "Bad signature rejected with HTTP " + result.bridgeStatus : "Bad signature was accepted", result.rejected ? "ok" : "err");
      await refresh();
    } catch (error) {
      setStatus(String(error), "err");
    }
  });

  document.getElementById("unknown").addEventListener("click", async () => {
    try {
      const result = await post("/control/unknown-number", { from: from.value, name: name.value, text: "Unknown number check" });
      setStatus(result.rejected ? "Unknown number rejected with HTTP " + result.bridgeStatus : "Unknown number was accepted", result.rejected ? "ok" : "err");
      await refresh();
    } catch (error) {
      setStatus(String(error), "err");
    }
  });

  document.getElementById("reset").addEventListener("click", async () => {
    await post("/control/reset", {});
    setStatus("Cleared.");
    await refresh();
  });

  refresh();
  setInterval(refresh, 1_500);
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
      const list = accounts();
      return json(res, 200, {
        accounts: list.map((account) => ({
          phoneNumberId: account.phoneNumberId,
          label: account.label,
          displayPhoneNumber: account.displayPhoneNumber,
          verifyTokenMasked: mask(account.verifyToken),
          hasSecret: Boolean(account.appSecret),
        })),
        inbound: state.inbound,
        outbound: state.outbound,
        checks: state.checks,
        calls: state.calls,
        forwardUrl: FORWARD_URL,
        destinations: list.map((account) => `whatsapp:${account.phoneNumberId}:${customer().waId}`),
      });
    }
    if (req.method === "POST" && url.pathname === "/control/reset") {
      state.outbound = [];
      state.inbound = [];
      state.checks = [];
      state.calls = [];
      state.media.clear();
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/control/incoming") {
      const body = await readJsonBody(req);
      const bridge = await sendInbound({
        phoneNumberId: String(body.phoneNumberId ?? ""),
        from: String(body.from ?? customer().waId),
        name: String(body.name ?? customer().name),
        text: String(body.text ?? ""),
        kind: body.kind === "image" ? "image" : "text",
        secretOverride: typeof body.secret === "string" ? body.secret : undefined,
        record: body.record !== false,
      });
      return json(res, 200, {
        ok: bridge.status >= 200 && bridge.status < 300,
        bridgeStatus: bridge.status,
        bridgeBody: bridge.body,
      });
    }
    if (req.method === "POST" && url.pathname === "/control/verify") {
      const body = await readJsonBody(req);
      const result = await verifyWebhook({
        phoneNumberId: String(body.phoneNumberId ?? ""),
        token: typeof body.token === "string" ? body.token : undefined,
        challenge: typeof body.challenge === "string" ? body.challenge : undefined,
      });
      recordCheck("verification", result.status, result.status === 200 ? "challenge echoed" : "rejected");
      return json(res, 200, { ok: result.status === 200, ...result });
    }
    if (req.method === "POST" && url.pathname === "/control/bad-signature") {
      const body = await readJsonBody(req);
      const result = await sendInbound({
        phoneNumberId: String(body.phoneNumberId ?? ""),
        from: String(body.from ?? customer().waId),
        name: String(body.name ?? customer().name),
        text: String(body.text ?? "Signature isolation check"),
        secretOverride: "wrong-secret",
        record: false,
      });
      const rejected = result.status === 401;
      recordCheck("signature isolation", result.status, rejected ? "wrong tenant secret rejected" : "unexpected response");
      return json(res, 200, { rejected, bridgeStatus: result.status, bridgeBody: result.body });
    }
    if (req.method === "POST" && url.pathname === "/control/unknown-number") {
      const body = await readJsonBody(req);
      const result = await sendInbound({
        phoneNumberId: "999999",
        from: String(body.from ?? customer().waId),
        name: String(body.name ?? customer().name),
        text: String(body.text ?? "Unknown number check"),
        record: false,
      });
      const rejected = result.status === 401;
      recordCheck("unknown number", result.status, rejected ? "unmapped phone number rejected" : "unexpected response");
      return json(res, 200, { rejected, bridgeStatus: result.status, bridgeBody: result.body });
    }

    // ---- Mocked versioned WhatsApp Graph API ----
    if (parts.length >= 3 && /^v\d+(?:\.\d+)?$/u.test(parts[0] ?? "")) {
      const version = parts[0];
      const phoneNumberId = parts[1];
      const token = req.headers.authorization?.startsWith("Bearer ")
        ? req.headers.authorization.slice(7)
        : null;
      const account = accountFor(phoneNumberId);
      const authorized = Boolean(account && token && token === account.accessToken);

      if (req.method === "GET" && parts[2] === "content") {
        const media = state.media.get(decodeURIComponent(phoneNumberId));
        if (!media) return json(res, 404, { error: { message: "Unknown media", type: "OAuthException", code: 100 } });
        res.writeHead(200, { "content-type": media.mimeType, "content-length": media.data.length, "cache-control": "no-store" });
        return res.end(media.data);
      }

      if (!authorized) {
        recordCall(req.method ?? "?", url.pathname, phoneNumberId, 401);
        return json(res, 401, {
          error: {
            message: "Invalid OAuth access token for this phone number id",
            type: "OAuthException",
            code: 190,
          },
        });
      }

      if (req.method === "GET" && parts.length === 3) {
        const media = state.media.get(decodeURIComponent(parts[2]));
        if (!media) {
          recordCall("GET", url.pathname, phoneNumberId, 404);
          return json(res, 404, { error: { message: "Unknown media", type: "OAuthException", code: 100 } });
        }
        recordCall("GET", url.pathname, phoneNumberId, 200);
        return json(res, 200, {
          messaging_product: "whatsapp",
          url: `http://${req.headers.host ?? `127.0.0.1:${PORT}`}/${version}/${encodeURIComponent(media.id)}/content`,
          mime_type: media.mimeType,
          file_size: media.data.length,
          id: media.id,
        });
      }

      if (req.method === "POST" && parts[2] === "media") {
        const raw = await readBody(req);
        const id = `media.${++state.sequence}`;
        state.media.set(id, { id, mimeType: req.headers["content-type"] ?? "application/octet-stream", data: raw });
        recordCall("POST", url.pathname, phoneNumberId, 200);
        return json(res, 200, { id });
      }

      if (req.method === "POST" && parts[2] === "messages") {
        const body = await readJsonBody(req);
        const id = `wamid.out.${++state.sequence}`;
        // Typing indicators are read receipts, not conversation replies. The
        // official adapter requires `success: true` for them; record the Graph
        // call but keep the visible conversation to real messages only.
        if (!body.typing_indicator) {
          state.outbound.push({
            id,
            at: new Date().toISOString(),
            phoneNumberId,
            to: String(body.to ?? ""),
            type: String(body.type ?? "text"),
            content: describeMessage(body),
          });
        }
        recordCall("POST", url.pathname, phoneNumberId, 200);
        return json(res, 200, {
          messaging_product: "whatsapp",
          success: true,
          contacts: [{ input: String(body.to ?? ""), wa_id: String(body.to ?? "") }],
          messages: [{ id }],
        });
      }

      recordCall(req.method ?? "?", url.pathname, phoneNumberId, 404);
      return json(res, 404, {
        error: { message: "Unknown mocked Graph route", type: "OAuthException", code: 100, path: url.pathname },
      });
    }

    return json(res, 404, { error: "Not found" });
  } catch (cause) {
    return json(res, 500, { error: cause instanceof Error ? cause.message : String(cause) });
  }
});

function describeMessage(body) {
  switch (body.type) {
    case "text":
      return body.text?.body ?? "";
    case "interactive":
      return body.interactive?.body?.text ?? body.interactive?.header?.text ?? "[interactive message]";
    case "reaction":
      return body.reaction?.emoji ?? "[reaction]";
    case "template":
      return `[template ${body.template?.name ?? "?"}]`;
    case "image":
      return body.image?.caption ?? "[image]";
    case "document":
      return body.document?.caption ?? body.document?.filename ?? "[document]";
    case "audio":
      return "[audio]";
    case "video":
      return body.video?.caption ?? "[video]";
    default:
      return `[${body.type ?? "message"}]`;
  }
}

server.listen(PORT, "127.0.0.1", () => {
  console.log(
    JSON.stringify({
      at: new Date().toISOString(),
      source: "mock-whatsapp",
      listening: `http://127.0.0.1:${PORT}`,
      forwarding: FORWARD_URL,
      accountsFile: ACCOUNTS_FILE,
      accounts: accounts().map((account) => account.phoneNumberId),
    }),
  );
});
