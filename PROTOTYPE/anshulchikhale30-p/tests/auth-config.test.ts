import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { authOptions } from "../src/auth/auth.ts";
import type { Database } from "../src/db/client.ts";

const base = {
  baseURL: "https://app.example.com",
  secret: "s".repeat(32),
  googleClientId: "client-id",
  googleClientSecret: "client-secret",
};

type OptionShape = {
  socialProviders?: { google?: { clientId: string } };
  plugins?: Array<{
    id: string;
    options: { config: Array<Record<string, unknown>> };
  }>;
  session: { expiresIn: number; updateAge: number };
  trustedOrigins: string[];
};

function options(overrides: Partial<typeof base> & { googleDiscoveryUrl?: string } = {}) {
  return authOptions({} as Database, { ...base, ...overrides }) as unknown as OptionShape;
}

test("production keeps the built-in Google provider and no extra plugin", () => {
  const parsed = options();
  assert.equal(parsed.socialProviders?.google?.clientId, "client-id");
  assert.equal(parsed.plugins, undefined);
  assert.deepEqual(parsed.trustedOrigins, ["https://app.example.com"]);
});

test("a discovery URL registers Google through the verified generic OIDC plugin", () => {
  const parsed = options({
    googleDiscoveryUrl: "http://127.0.0.1:18081/.well-known/openid-configuration",
  });
  assert.equal(parsed.socialProviders, undefined);
  assert.equal(parsed.plugins?.length, 1);
  const plugin = parsed.plugins?.[0];
  assert.equal(plugin?.id, "generic-oauth");
  const provider = plugin?.options.config[0];
  assert.equal(provider?.providerId, "google");
  assert.equal(provider?.discoveryUrl, "http://127.0.0.1:18081/.well-known/openid-configuration");
  assert.equal(provider?.requireIdTokenVerification, true);
  assert.deepEqual(provider?.scopes, ["openid", "email", "profile"]);
});

test("sessions expire after a week and refresh at most once a day", () => {
  const parsed = options();
  assert.equal(parsed.session.expiresIn, 60 * 60 * 24 * 7);
  assert.equal(parsed.session.updateAge, 60 * 60 * 24);
});

test("authentication refuses insecure or credential-bearing origins", () => {
  assert.throws(() => options({ baseURL: "http://app.example.com" }), /HTTPS origin/);
  assert.throws(() => options({ baseURL: "https://user:pass@app.example.com" }), /HTTPS origin/);
  assert.throws(() => options({ baseURL: "https://app.example.com/path" }), /HTTPS origin/);
  assert.doesNotThrow(() => options({ baseURL: "http://localhost:13000" }));
});
