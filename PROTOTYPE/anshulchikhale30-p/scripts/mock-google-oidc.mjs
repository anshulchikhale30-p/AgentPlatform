#!/usr/bin/env node
/**
 * Local OpenID Connect provider for #25 validation.
 *
 * It implements the OIDC discovery, authorization-code + PKCE, token, JWKS and
 * userinfo endpoints well enough to exercise the real Better Auth OAuth flow in
 * a browser. It is not a Google emulator and it is never used in production:
 * production keeps the built-in Google provider unless an operator explicitly
 * sets GOOGLE_OIDC_DISCOVERY_URL.
 *
 * Identity and verified-email state can be changed at runtime so the same
 * server can prove both the accepted and the rejected identity paths:
 *   POST /control/user {"emailVerified": false}
 */
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import process from "node:process";

const PORT = positiveInt(process.env.MOCK_OIDC_PORT, 18_081);
const ISSUER = (process.env.MOCK_OIDC_ISSUER || `http://127.0.0.1:${PORT}`).replace(/\/+$/u, "");
const CLIENT_ID = process.env.MOCK_OIDC_CLIENT_ID || "local-oidc-client";
const CLIENT_SECRET = process.env.MOCK_OIDC_CLIENT_SECRET || "local-oidc-secret";

function positiveInt(raw, fallback) {
  const value = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const identity = {
  sub: process.env.MOCK_OIDC_SUBJECT || "local-oidc-owner",
  email: process.env.MOCK_OIDC_EMAIL || "oidc.owner@example.com",
  emailVerified: process.env.MOCK_OIDC_EMAIL_VERIFIED !== "false",
  name: process.env.MOCK_OIDC_NAME || "OIDC Owner",
};

const pending = new Map();
const codes = new Map();
const tokens = new Map();
let issuedCodes = 0;
let issuedTokens = 0;

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2_048 });
const keyId = "local-oidc-key-1";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: keyId, alg: "RS256", use: "sig" };

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function idToken({ clientId, nonce }) {
  const now = Math.floor(Date.now() / 1_000);
  const header = { alg: "RS256", typ: "JWT", kid: keyId };
  const payload = {
    iss: ISSUER,
    aud: clientId,
    sub: identity.sub,
    email: identity.email,
    email_verified: identity.emailVerified,
    name: identity.name,
    picture: "https://example.invalid/local-oidc-avatar.png",
    iat: now,
    exp: now + 600,
    ...(nonce ? { nonce } : {}),
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const signature = sign("RSA-SHA256", Buffer.from(signingInput), privateKey).toString("base64url");
  return `${signingInput}.${signature}`;
}

function json(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

function html(res, status, body) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Local OIDC sign-in</title>
  <style>
    :root { color-scheme: light; font-family: ui-sans-serif, system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #eef2f7; color: #17202a; }
    main { width: min(560px, 92vw); background: #fff; border: 1px solid #d5dbe3; border-radius: 14px; padding: 32px; box-shadow: 0 12px 40px rgba(23, 32, 42, .08); }
    h1 { margin: 0 0 4px; font-size: 24px; }
    .provider { color: #5b6b7c; margin: 0 0 24px; }
    .identity { display: flex; gap: 14px; align-items: center; padding: 16px; border: 1px solid #d5dbe3; border-radius: 10px; background: #f8fafc; }
    .avatar { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: #1a73e8; color: #fff; font-weight: 700; }
    .email { font-weight: 600; }
    .meta { color: #5b6b7c; font-size: 14px; }
    ul { color: #33475b; font-size: 14px; padding-left: 20px; }
    .actions { display: flex; gap: 12px; justify-content: flex-end; margin-top: 28px; }
    button { font: inherit; border-radius: 8px; padding: 10px 18px; cursor: pointer; border: 1px solid #c7d0da; background: #fff; }
    button.primary { border-color: #1a73e8; background: #1a73e8; color: #fff; font-weight: 600; }
    .badge { display: inline-block; margin-top: 10px; padding: 2px 8px; border-radius: 999px; font-size: 12px; background: #e8f0fe; color: #174ea6; }
  </style>
</head>
<body><main>${body}</main></body></html>`);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1_024) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(raw));
    req.on("error", reject);
  });
}

function clientCredentials(req, body) {
  const header = req.headers.authorization;
  if (header?.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const [clientId, clientSecret] = decoded.split(":");
    return { clientId, clientSecret };
  }
  return { clientId: body.get("client_id"), clientSecret: body.get("client_secret") };
}

// This provider is for local validation only; never redirect anywhere but the
// loopback interface, even if a caller supplies an arbitrary redirect_uri.
function loopbackRedirect(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", ISSUER);

  try {
    if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
      return json(res, 200, {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        userinfo_endpoint: `${ISSUER}/userinfo`,
        jwks_uri: `${ISSUER}/jwks`,
        end_session_endpoint: `${ISSUER}/logout`,
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        scopes_supported: ["openid", "email", "profile"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
      });
    }

    if (req.method === "GET" && url.pathname === "/jwks") {
      return json(res, 200, { keys: [jwk] });
    }

    if (req.method === "GET" && url.pathname === "/authorize") {
      const clientId = url.searchParams.get("client_id");
      const redirectUri = url.searchParams.get("redirect_uri");
      if (clientId !== CLIENT_ID || !redirectUri || !loopbackRedirect(redirectUri)) {
        return json(res, 400, { error: "invalid_request" });
      }
      const requestId = randomUUID();
      pending.set(requestId, {
        clientId,
        redirectUri,
        state: url.searchParams.get("state") ?? "",
        challenge: url.searchParams.get("code_challenge") ?? "",
        nonce: url.searchParams.get("nonce") ?? "",
        scope: url.searchParams.get("scope") ?? "openid email profile",
        createdAt: Date.now(),
      });
      return html(
        res,
        200,
        `<h1>Sign in with Google</h1>
         <p class="provider">Local OIDC test provider · ${escapeHtml(ISSUER)}</p>
         <div class="identity">
           <div class="avatar">${escapeHtml(identity.name.slice(0, 1))}</div>
           <div>
             <div class="email">${escapeHtml(identity.email)}</div>
             <div class="meta">${identity.emailVerified ? "Verified email" : "Email not verified"}</div>
             <span class="badge">${identity.emailVerified ? "verified identity" : "unverified identity"}</span>
           </div>
         </div>
         <p class="meta">The application will receive the identity above and the scopes below.</p>
         <ul><li>openid</li><li>email</li><li>profile</li></ul>
         <form method="post" action="/approve">
           <input type="hidden" name="request_id" value="${requestId}">
           <div class="actions">
             <button type="submit" name="decision" value="deny">Deny</button>
             <button class="primary" type="submit" name="decision" value="allow">Continue as ${escapeHtml(identity.email)}</button>
           </div>
         </form>`,
      );
    }

    if (req.method === "POST" && url.pathname === "/approve") {
      const form = new URLSearchParams(await readBody(req));
      const request = pending.get(form.get("request_id") || "");
      if (!request) return html(res, 400, "<h1>Sign-in request expired</h1>");
      pending.delete(form.get("request_id"));
      const target = new URL(request.redirectUri);
      if (form.get("decision") !== "allow") {
        target.searchParams.set("error", "access_denied");
        target.searchParams.set("state", request.state);
        res.writeHead(302, { location: target.toString(), "cache-control": "no-store" });
        return res.end();
      }
      const code = randomUUID();
      codes.set(code, request);
      issuedCodes += 1;
      target.searchParams.set("code", code);
      target.searchParams.set("state", request.state);
      res.writeHead(302, { location: target.toString(), "cache-control": "no-store" });
      return res.end();
    }

    if (req.method === "POST" && url.pathname === "/token") {
      const body = new URLSearchParams(await readBody(req));
      const { clientId, clientSecret } = clientCredentials(req, body);
      if (clientId !== CLIENT_ID || clientSecret !== CLIENT_SECRET) {
        return json(res, 401, { error: "invalid_client" });
      }
      if (body.get("grant_type") !== "authorization_code") {
        return json(res, 400, { error: "unsupported_grant_type" });
      }
      const code = codes.get(body.get("code") || "");
      if (!code) return json(res, 400, { error: "invalid_grant" });
      codes.delete(body.get("code"));
      if (code.redirectUri !== body.get("redirect_uri")) {
        return json(res, 400, { error: "invalid_grant", error_description: "redirect mismatch" });
      }
      if (code.challenge) {
        const verifier = body.get("code_verifier") || "";
        const computed = createHash("sha256").update(verifier).digest("base64url");
        if (computed !== code.challenge) {
          return json(res, 400, { error: "invalid_grant", error_description: "PKCE mismatch" });
        }
      }
      const accessToken = randomUUID();
      const token = {
        accessToken,
        clientId,
        scope: code.scope,
        nonce: code.nonce,
      };
      tokens.set(accessToken, token);
      issuedTokens += 1;
      return json(res, 200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 3_600,
        scope: code.scope,
        id_token: idToken({ clientId, nonce: code.nonce }),
      });
    }

    if (req.method === "GET" && url.pathname === "/userinfo") {
      const header = req.headers.authorization || "";
      const accessToken = header.startsWith("Bearer ") ? header.slice(7) : "";
      if (!tokens.has(accessToken)) return json(res, 401, { error: "invalid_token" });
      return json(res, 200, {
        sub: identity.sub,
        email: identity.email,
        email_verified: identity.emailVerified,
        name: identity.name,
        picture: "https://example.invalid/local-oidc-avatar.png",
      });
    }

    if (req.method === "GET" && url.pathname === "/logout") {
      const target = url.searchParams.get("post_logout_redirect_uri") || `${ISSUER}/`;
      res.writeHead(302, { location: target, "cache-control": "no-store" });
      return res.end();
    }

    if (req.method === "GET" && url.pathname === "/control/state") {
      return json(res, 200, {
        identity,
        pending: pending.size,
        codes: codes.size,
        tokens: tokens.size,
        issuedCodes,
        issuedTokens,
      });
    }

    if (req.method === "POST" && url.pathname === "/control/user") {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (typeof body.email === "string" && body.email) identity.email = body.email;
      if (typeof body.name === "string" && body.name) identity.name = body.name;
      if (typeof body.sub === "string" && body.sub) identity.sub = body.sub;
      if (typeof body.emailVerified === "boolean") identity.emailVerified = body.emailVerified;
      return json(res, 200, { identity });
    }

    if (req.method === "POST" && url.pathname === "/control/reset") {
      pending.clear();
      codes.clear();
      tokens.clear();
      issuedCodes = 0;
      issuedTokens = 0;
      return json(res, 200, { reset: true, identity });
    }

    if (req.method === "GET" && url.pathname === "/") {
      return html(
        res,
        200,
        `<h1>Local OIDC provider</h1>
         <p class="provider">${escapeHtml(ISSUER)}</p>
         <p class="meta">Discovery, authorization-code + PKCE, token, JWKS and userinfo endpoints are active.</p>
         <p class="meta">Current identity: ${escapeHtml(identity.email)} (${identity.emailVerified ? "verified" : "unverified"})</p>`,
      );
    }

    return json(res, 404, { error: "not_found" });
  } catch (error) {
    return json(res, 500, { error: "server_error", error_description: String(error) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(JSON.stringify({ source: "mock-oidc", issuer: ISSUER, port: PORT }));
});
