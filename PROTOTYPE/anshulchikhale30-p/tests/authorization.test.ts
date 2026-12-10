import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { AuthorizationError } from "../src/auth/authorization.ts";
import type { createAuth } from "../src/auth/auth.ts";
import type { Database } from "../src/db/client.ts";
import { createManagementHandler, readJson } from "../src/management/http.ts";

const baseURL = "http://localhost:3000";
const origin = new URL(baseURL).origin;

type Session = { userId: string; verified: boolean } | null;

function harness(session: Session = { userId: "user-a", verified: true }) {
  let calls = 0;
  const auth = {
    api: {
      getSession: async () => {
        calls += 1;
        return session ? { user: { id: session.userId, emailVerified: session.verified } } : null;
      },
    },
  } as unknown as ReturnType<typeof createAuth>;
  return {
    handler: createManagementHandler(auth, {} as Database, baseURL),
    sessionCalls: () => calls,
  };
}

function stateChange(headers: Record<string, string> = {}) {
  return new Request(baseURL + "/api/v1/tenants", {
    method: "POST",
    headers: new Headers({ "content-type": "application/json", ...headers }),
    body: JSON.stringify({ name: "CI tenant" }),
  });
}

test("state-changing management requests require the configured Origin", async () => {
  const { handler, sessionCalls } = harness();
  const response = await handler(stateChange(), async () => ({ updated: true }));
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Request origin is not authorized" });
  assert.equal(sessionCalls(), 0);
});

test("mismatched or malformed Origin values are rejected before authentication", async () => {
  for (const value of [
    "https://other.example.invalid",
    "http://localhost:3001",
    origin + "/",
    "null",
  ]) {
    const { handler, sessionCalls } = harness();
    const response = await handler(stateChange({ origin: value }), async () => ({ updated: true }));
    assert.equal(response.status, 403, value);
    assert.equal(sessionCalls(), 0, value);
  }
});

test("a verified session with the configured Origin may change state", async () => {
  const { handler, sessionCalls } = harness();
  const response = await handler(stateChange({ origin }), async () => ({ updated: true }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { updated: true });
  assert.equal(sessionCalls(), 1);
});

test("management rejects missing or unverified sessions", async () => {
  for (const session of [null, { userId: "user-a", verified: false }]) {
    const { handler } = harness(session);
    const response = await handler(stateChange({ origin }), async () => ({ updated: true }));
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "Verified session unavailable" });
  }
});

test("read-only management requests need no Origin but still require a session", async () => {
  const request = new Request(baseURL + "/api/v1/tenants");
  const allowed = await harness().handler(request, async () => []);
  assert.equal(allowed.status, 200);
  assert.deepEqual(await allowed.json(), []);
  const denied = await harness(null).handler(request, async () => []);
  assert.equal(denied.status, 401);
});

test("authorization failures are reported as forbidden without leaking details", async () => {
  const { handler } = harness();
  const response = await handler(stateChange({ origin }), async () => {
    throw new AuthorizationError("Role is not authorized");
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Operation not authorized" });
});

test("invalid request bodies fail closed with a generic client error", async () => {
  const { handler } = harness();
  const request = new Request(baseURL + "/api/v1/tenants", {
    method: "POST",
    headers: new Headers({ origin, "content-type": "text/plain" }),
    body: "not json",
  });
  const response = await handler(request, async () => {
    await readJson(request);
    return { updated: true };
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Invalid request" });
});
