import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { sql } from "drizzle-orm";
import { openDatabase } from "../src/db/client.ts";
import { migrate } from "../src/db/migrate.ts";
import { authOptions, createAuth } from "../src/auth/auth.ts";
import { authorization, requirePrincipal } from "../src/auth/authorization.ts";
import { managementRepository } from "../src/management/repository.ts";
import { createManagementHandler, readJson } from "../src/management/http.ts";

const url = process.env.DATABASE_URL;
assert(url);
assert.equal(process.env.AGENT_DISPOSABLE_DATABASE, "true");
const local = new URL(url);
assert(local.hostname === "agent-db-rw" || local.hostname.startsWith("agent-db-rw."));
local.hostname = "127.0.0.1";
local.port = "15432";
const connection = openDatabase(local.toString());
const db = connection.db;

try {
  await migrate(db);
  const { BETTER_AUTH_URL, BETTER_AUTH_SECRET } = process.env;
  assert.equal(BETTER_AUTH_URL, "http://localhost:13000");
  assert(BETTER_AUTH_SECRET);
  const config = {
    baseURL: BETTER_AUTH_URL,
    secret: BETTER_AUTH_SECRET,
    googleClientId: "ci-only",
    googleClientSecret: "ci-only",
  };
  const auth = createAuth(db, config);
  const testAuth = betterAuth({ ...authOptions(db, config), plugins: [testUtils()] });
  const helpers = (await testAuth.$context).test;
  const a = await helpers.saveUser(
    helpers.createUser({ email: `${randomUUID()}@example.invalid`, emailVerified: true }),
  );
  const b = await helpers.saveUser(
    helpers.createUser({ email: `${randomUUID()}@example.invalid`, emailVerified: true }),
  );
  const aLogin = await helpers.login({ userId: a.id });
  const bLogin = await helpers.login({ userId: b.id });
  await assert.rejects(requirePrincipal(auth, new Headers()));
  const aPrincipal = await requirePrincipal(auth, aLogin.headers);
  const bPrincipal = await requirePrincipal(auth, bLogin.headers);
  assert.equal(aPrincipal.userId, a.id);
  assert.equal(bPrincipal.userId, b.id);
  const aAccess = authorization(db, aPrincipal);
  const bAccess = authorization(db, bPrincipal);
  const registrations = await Promise.all([
    aAccess.registerTenant("CI tenant owner"),
    aAccess.registerTenant("CI tenant owner"),
  ]);
  assert.equal(registrations[0], registrations[1]);
  const tenantId = registrations[0];
  const otherTenant = await bAccess.registerTenant("CI other tenant");
  assert.notEqual(tenantId, otherTenant);
  assert.equal((await aAccess.listTenants()).length, 1);
  assert.equal(await aAccess.requireTenant(tenantId), tenantId);
  await assert.rejects(bAccess.requireTenant(tenantId));
  const botId = randomUUID();
  await db.execute(sql`
    INSERT INTO ap_bots (tenant_id, id, name) VALUES (${tenantId}, ${botId}, 'CI bot')
  `);
  assert.deepEqual(await aAccess.requireBot({ tenantId, botId }), { tenantId, botId });
  await assert.rejects(bAccess.requireBot({ tenantId, botId }));
  await assert.rejects(aAccess.requirePlatformAdmin());
  await db.execute(sql`INSERT INTO ap_platform_admins (user_id) VALUES (${b.id})`);
  await bAccess.requirePlatformAdmin();
  await assert.rejects(bAccess.requireBot({ tenantId, botId }));
  const aManagement = managementRepository(db, aPrincipal);
  const bManagement = managementRepository(db, bPrincipal);
  const settings = {
    name: "CI configured bot",
    systemPrompt: null,
    requireMention: true,
    attachments: true,
    voiceInput: false,
    internet: false,
  };
  const grants = {
    scheduleOverride: false,
    attachments: true,
    voiceInput: false,
    internet: false,
  };
  await assert.rejects(aManagement.saveBot(tenantId, null, settings));
  await assert.rejects(aManagement.setGrants(tenantId, grants));
  await bManagement.setGrants(tenantId, grants);
  const configured = await aManagement.saveBot(tenantId, null, settings);
  assert.equal(configured.effective_attachments, true);
  await assert.rejects(bManagement.saveBot(tenantId, configured.id, settings));
  await bManagement.setGrants(tenantId, { ...grants, attachments: false });
  const retained = (await aManagement.listBots(tenantId)).find((bot) => bot.id === configured.id);
  assert(retained);
  assert.equal(retained.attachments, true);
  assert.equal(retained.effective_attachments, false);
  await assert.rejects(aManagement.directory({ search: "", page: 1, pageSize: 1 }));
  const directory = await bManagement.directory({ search: a.email, page: 1, pageSize: 1 });
  assert.deepEqual(directory.visibleEmails, [a.email]);
  assert.equal(directory.total, 1);
  const handler = createManagementHandler(auth, db, config.baseURL);
  const unauthenticated = await handler(
    new Request(config.baseURL + "/api/v1/tenants"),
    (repository) => repository.listTenants(),
  );
  assert.equal(unauthenticated.status, 401);
  const crossOrigin = await handler(
    new Request(config.baseURL + "/api/v1/tenants", {
      method: "POST",
      headers: new Headers([...aLogin.headers, ["origin", "https://other.example.invalid"]]),
    }),
    (repository) => repository.listTenants(),
  );
  assert.equal(crossOrigin.status, 403);
  const request = new Request(config.baseURL + "/api/v1/tenants", {
    method: "POST",
    headers: new Headers([
      ...aLogin.headers,
      ["origin", config.baseURL],
      ["content-type", "application/json"],
    ]),
    body: JSON.stringify({ name: "CI owner" }),
  });
  const response = await handler(request, async (repository) => {
    const data = await readJson(request);
    assert.deepEqual(data, { name: "CI owner" });
    return repository.listTenants();
  });
  assert.equal(response.status, 200);
  const denied = await handler(
    new Request(config.baseURL + "/api/v1/admin/users", { headers: aLogin.headers }),
    (repository) => repository.directory({ search: "", page: 1, pageSize: 1 }),
  );
  assert.equal(denied.status, 403);
  const actualSession = await fetch(config.baseURL + "/api/auth/get-session", {
    headers: aLogin.headers,
  });
  assert.equal(actualSession.status, 200);
  const actualSessionData = (await actualSession.json()) as { user: { id: string } };
  assert.equal(actualSessionData.user.id, a.id);
  const actualTenants = await fetch(config.baseURL + "/api/v1/tenants", {
    headers: aLogin.headers,
  });
  assert.equal(actualTenants.status, 200);
  const actualRows = (await actualTenants.json()) as { id: string }[];
  assert.deepEqual(
    actualRows.map((row) => row.id),
    [tenantId],
  );
  const actualForbidden = await fetch(config.baseURL + "/api/v1/admin/users", {
    headers: aLogin.headers,
  });
  assert.equal(actualForbidden.status, 403);
  const actualDirectory = await fetch(
    config.baseURL + "/api/v1/admin/users?search=" + encodeURIComponent(a.email),
    { headers: bLogin.headers },
  );
  assert.equal(actualDirectory.status, 200);
  const actualUsers = (await actualDirectory.json()) as { visibleEmails: string[] };
  assert.deepEqual(actualUsers.visibleEmails, [a.email]);
  const actualCreate = await fetch(config.baseURL + "/api/v1/bots", {
    method: "POST",
    headers: new Headers([
      ...aLogin.headers,
      ["origin", config.baseURL],
      ["content-type", "application/json"],
    ]),
    body: JSON.stringify({
      tenantId,
      settings: { ...settings, name: "CI HTTP bot", attachments: false },
    }),
  });
  assert.equal(actualCreate.status, 200);
  const vaultScope = { tenantId, botId };
  const vaultPath = config.baseURL + "/api/v1/bot-secrets";
  const vaultQuery = "?" + new URLSearchParams(vaultScope).toString();
  const secretValue = randomUUID();
  const vaultWrite = (headers: Headers, method: string, body: unknown) =>
    fetch(vaultPath, {
      method,
      headers: new Headers([
        ...headers,
        ["origin", config.baseURL],
        ["content-type", "application/json"],
      ]),
      body: JSON.stringify(body),
    });
  const data = {
    scope: vaultScope,
    assignments: "FIRST=" + secretValue + "\nSECOND=second-ci-secret",
    origin: "https://service.example.invalid",
    access: { kind: "all" },
  };
  assert.equal((await vaultWrite(bLogin.headers, "POST", data)).status, 403);
  const save = await vaultWrite(aLogin.headers, "POST", data);
  assert.equal(save.status, 200);
  assert.deepEqual(await save.json(), { saved: 2 });
  const list = await fetch(vaultPath + vaultQuery, { headers: aLogin.headers });
  assert.equal(list.status, 200);
  const listing = await list.text();
  assert(!listing.includes(secretValue));
  assert(!listing.includes("second-ci-secret"));
  assert(!listing.includes("ciphertext"));
  assert.equal((JSON.parse(listing) as { entries: unknown[] }).entries.length, 2);
  assert.equal((await fetch(vaultPath + vaultQuery, { headers: bLogin.headers })).status, 403);
  const invalid = await vaultWrite(aLogin.headers, "POST", {
    ...data,
    assignments: "FIRST=bad\nFIRST=duplicate",
  });
  assert.equal(invalid.status, 400);
  const remove = await vaultWrite(aLogin.headers, "DELETE", { scope: vaultScope, name: "FIRST" });
  assert.equal(remove.status, 200);
  const remaining = await fetch(vaultPath + vaultQuery, { headers: aLogin.headers });
  assert.equal(((await remaining.json()) as { entries: unknown[] }).entries.length, 1);
  console.log("Authenticated vault bulk save, metadata masking and tenant isolation passed");
  const page = await fetch(config.baseURL);
  assert.equal(page.status, 200);
  assert((await page.text()).includes("Agent Platform"));
  console.log("Authenticated Vinext HTTP, management and directory checks passed");
  await db.execute(sql`DELETE FROM ap_platform_admins WHERE user_id = ${b.id}`);
  await assert.rejects(bAccess.requirePlatformAdmin());
  await db.execute(sql`DELETE FROM ap_auth_session WHERE user_id = ${a.id}`);
  await assert.rejects(requirePrincipal(auth, aLogin.headers));
  console.log(
    "Better Auth real PostgreSQL sessions, tenant registration and role isolation passed",
  );
} finally {
  await connection.close();
}
