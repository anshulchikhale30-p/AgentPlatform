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
import { botVault } from "../src/secrets/vault.ts";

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
  const c = await helpers.saveUser(
    helpers.createUser({ email: `${randomUUID()}@example.invalid`, emailVerified: true }),
  );
  const unverified = await helpers.saveUser(
    helpers.createUser({ email: `${randomUUID()}@example.invalid`, emailVerified: false }),
  );
  const aLogin = await helpers.login({ userId: a.id });
  const bLogin = await helpers.login({ userId: b.id });
  const cLogin = await helpers.login({ userId: c.id });
  await assert.rejects(requirePrincipal(auth, new Headers()));
  const aPrincipal = await requirePrincipal(auth, aLogin.headers);
  const bPrincipal = await requirePrincipal(auth, bLogin.headers);
  const cPrincipal = await requirePrincipal(auth, cLogin.headers);
  assert.equal(aPrincipal.userId, a.id);
  assert.equal(bPrincipal.userId, b.id);
  assert.equal(cPrincipal.userId, c.id);
  const aAccess = authorization(db, aPrincipal);
  const bAccess = authorization(db, bPrincipal);
  const cAccess = authorization(db, cPrincipal);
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
  const cManagement = managementRepository(db, cPrincipal);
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

  // Membership and role lifecycle, including the owner invariant.
  const cTenant = await cAccess.registerTenant("CI lifecycle tenant");
  await assert.rejects(aManagement.listMembers(cTenant));
  await assert.rejects(aManagement.addMember(cTenant, { email: a.email, role: "admin" }));
  const invited = await cManagement.addMember(cTenant, { email: a.email, role: "admin" });
  assert.equal(invited.user_id, a.id);
  assert.equal(invited.role, "admin");
  assert.equal(await aAccess.requireTenant(cTenant), cTenant);
  await aManagement.listMembers(cTenant);
  await aManagement.saveBot(cTenant, null, { ...settings, attachments: false });
  await assert.rejects(aManagement.addMember(cTenant, { email: b.email, role: "member" }));
  await assert.rejects(aManagement.setMemberRole(cTenant, a.id, { userId: a.id, role: "owner" }));
  await assert.rejects(aManagement.removeMember(cTenant, c.id));
  await assert.rejects(
    cManagement.addMember(cTenant, { email: unverified.email, role: "member" }),
    "unverified users cannot be added",
  );
  await assert.rejects(cManagement.addMember(cTenant, { email: a.email, role: "owner" }));
  await assert.rejects(cManagement.removeMember(cTenant, c.id), "last owner cannot be removed");
  await assert.rejects(cManagement.setMemberRole(cTenant, c.id, { userId: c.id, role: "admin" }));
  await cManagement.setMemberRole(cTenant, a.id, { userId: a.id, role: "owner" });
  await cManagement.setMemberRole(cTenant, c.id, { userId: c.id, role: "admin" });
  await assert.rejects(cManagement.removeMember(cTenant, a.id), "admin cannot remove an owner");
  await aManagement.removeMember(cTenant, c.id);
  await assert.rejects(cAccess.requireTenant(cTenant), "removed member loses access");
  const replacementTenant = await cAccess.registerTenant("CI replacement tenant");
  assert.notEqual(replacementTenant, cTenant);

  // Removing a member revokes tenant access on the next operation.
  await aManagement.addMember(tenantId, { email: b.email, role: "admin" });
  assert.equal(await bAccess.requireTenant(tenantId), tenantId);
  await bManagement.saveBot(tenantId, null, { ...settings, attachments: false });
  await aManagement.removeMember(tenantId, b.id);
  await assert.rejects(bAccess.requireTenant(tenantId));
  await assert.rejects(bManagement.listBots(tenantId));
  await assert.rejects(bManagement.saveBot(tenantId, null, { ...settings, attachments: false }));

  // Explicit capability revocation is tenant-scoped and enforced on later writes.
  await bManagement.setGrants(tenantId, { ...grants, attachments: true });
  await bManagement.setGrants(otherTenant, { ...grants, attachments: true });
  await assert.rejects(aManagement.revokeGrants(tenantId), "tenant user cannot revoke grants");
  assert.deepEqual(await bManagement.revokeGrants(tenantId), { tenantId, revoked: true });
  const adminTenants = await bManagement.listAdminTenants();
  assert.equal(adminTenants.find((tenant) => tenant.id === tenantId)?.attachments, false);
  assert.equal(adminTenants.find((tenant) => tenant.id === otherTenant)?.attachments, true);
  await assert.rejects(
    aManagement.saveBot(tenantId, null, { ...settings, attachments: true }),
    "revoked capability blocks subsequent writes",
  );

  // The same lifecycle over the real authenticated HTTP surface.
  const memberPath = config.baseURL + "/api/v1/tenants/members";
  const writeHeaders = new Headers([
    ["origin", config.baseURL],
    ["content-type", "application/json"],
  ]);
  const write = (path: string, headers: Headers, method: string, body: unknown) =>
    fetch(path, {
      method,
      headers: new Headers([...headers, ...writeHeaders]),
      body: JSON.stringify(body),
    });
  const noOrigin = await fetch(memberPath, {
    method: "POST",
    headers: new Headers([...aLogin.headers, ["content-type", "application/json"]]),
    body: JSON.stringify({ tenantId, member: { email: c.email, role: "member" } }),
  });
  assert.equal(noOrigin.status, 403);
  const addedHttp = await write(memberPath, aLogin.headers, "POST", {
    tenantId,
    member: { email: c.email, role: "member" },
  });
  assert.equal(addedHttp.status, 200);
  const addedMember = (await addedHttp.json()) as { user_id: string; role: string };
  assert.equal(addedMember.user_id, c.id);
  assert.equal(addedMember.role, "member");
  const memberList = await fetch(memberPath + "?" + new URLSearchParams({ tenantId }), {
    headers: aLogin.headers,
  });
  assert.equal(memberList.status, 200);
  assert((await memberList.text()).includes(c.email));
  const memberWrite = await write(config.baseURL + "/api/v1/bots", cLogin.headers, "POST", {
    tenantId,
    settings: { ...settings, attachments: false },
  });
  assert.equal(memberWrite.status, 403);
  assert.equal(
    (
      await write(memberPath, aLogin.headers, "PUT", {
        tenantId,
        member: { userId: c.id, role: "admin" },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await write(memberPath, aLogin.headers, "DELETE", {
        tenantId,
        member: { userId: c.id },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await fetch(memberPath + "?" + new URLSearchParams({ tenantId }), {
        headers: cLogin.headers,
      })
    ).status,
    403,
  );
  await bManagement.setGrants(tenantId, { ...grants, attachments: true });
  assert.equal(
    (await write(config.baseURL + "/api/v1/admin/tenants", bLogin.headers, "DELETE", { tenantId }))
      .status,
    200,
  );
  const adminGrants = await fetch(config.baseURL + "/api/v1/admin/tenants", {
    headers: bLogin.headers,
  });
  assert.equal(adminGrants.status, 200);
  const grantRows = (await adminGrants.json()) as { id: string; attachments: boolean }[];
  assert.equal(grantRows.find((row) => row.id === tenantId)?.attachments, false);
  assert.equal(
    (
      await write(config.baseURL + "/api/v1/bots", aLogin.headers, "POST", {
        tenantId,
        settings: { ...settings, attachments: true },
      })
    ).status,
    403,
  );

  // Connection lifecycle: encrypted credentials rotate in place, destinations link
  // and unlink without losing history, identity replacement preserves the canonical
  // conversation, and revocation gates later execution.
  await aManagement.addMember(tenantId, { email: c.email, role: "member" });
  const connectionBot = configured.id;
  const connectionsPath = config.baseURL + "/api/v1/connections";
  const destinationsPath = config.baseURL + "/api/v1/destinations";
  const connectionQuery = "?" + new URLSearchParams({ tenantId, botId: connectionBot }).toString();
  const createConnection = (headers: Headers, body: Record<string, unknown>) =>
    write(connectionsPath, headers, "POST", { tenantId, botId: connectionBot, ...body });
  const discordResponse = await createConnection(aLogin.headers, {
    adapter: "discord",
    name: "Discord support",
    externalIdentity: "discord:owner",
    credentials: { botToken: "discord-token-one", publicKey: "discord-key-one" },
  });
  assert.equal(discordResponse.status, 200);
  const discordText = await discordResponse.text();
  assert(!discordText.includes("discord-token-one"));
  assert(!discordText.includes("discord-key-one"));
  const discord = JSON.parse(discordText) as {
    id: string;
    active: boolean;
    has_credentials: boolean;
  };
  assert.equal(discord.active, true);
  assert.equal(discord.has_credentials, true);
  assert.equal(
    (
      await createConnection(aLogin.headers, {
        adapter: "whatsapp",
        name: "Missing credentials",
        externalIdentity: "whatsapp:missing",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await createConnection(aLogin.headers, {
        adapter: "discord",
        name: "Duplicate identity",
        externalIdentity: "discord:owner",
        credentials: { botToken: "other", publicKey: "other" },
      })
    ).status,
    400,
  );
  assert.equal(
    (await fetch(connectionsPath + connectionQuery, { headers: cLogin.headers })).status,
    200,
  );
  assert.equal(
    (
      await createConnection(cLogin.headers, {
        adapter: "web",
        name: "Member connection",
        externalIdentity: "web:member",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await createConnection(bLogin.headers, {
        adapter: "web",
        name: "Platform admin without membership",
        externalIdentity: "web:platform",
      })
    ).status,
    403,
  );
  const whatsappResponse = await createConnection(aLogin.headers, {
    adapter: "whatsapp",
    name: "WhatsApp customer support",
    externalIdentity: "whatsapp:owner",
    credentials: {
      accessToken: "whatsapp-token-one",
      phoneNumberId: "phone-one",
      verifyToken: "verify-one",
    },
  });
  assert.equal(whatsappResponse.status, 200);
  const whatsapp = (await whatsappResponse.json()) as { id: string };
  const linkDestination = (
    headers: Headers,
    connectionId: string,
    externalKey: string,
    provider: boolean,
  ) =>
    write(destinationsPath, headers, "POST", {
      tenantId,
      botId: connectionBot,
      connectionId,
      externalKey,
      provider,
    });
  const discordDestinationResponse = await linkDestination(
    aLogin.headers,
    discord.id,
    "discord-provider-channel",
    true,
  );
  assert.equal(discordDestinationResponse.status, 200);
  const discordDestination = (await discordDestinationResponse.json()) as { id: string };
  const whatsappDestinationResponse = await linkDestination(
    aLogin.headers,
    whatsapp.id,
    "whatsapp-customer-channel",
    false,
  );
  assert.equal(whatsappDestinationResponse.status, 200);
  const whatsappDestination = (await whatsappDestinationResponse.json()) as { id: string };

  // A provider-scoped secret saved for one connection must not resolve through another.
  const isolationSecret = randomUUID();
  const isolationOrigin = "https://service.example.invalid";
  const isolationSave = await write(
    config.baseURL + "/api/v1/bot-secrets",
    aLogin.headers,
    "POST",
    {
      scope: { tenantId, botId: connectionBot },
      assignments: "ISOLATED=" + isolationSecret,
      origin: isolationOrigin,
      access: { kind: "provider", destinations: [discordDestination.id] },
    },
  );
  assert.equal(isolationSave.status, 200);
  const discordConversation = randomUUID();
  const whatsappConversation = randomUUID();
  await db.execute(sql`
    INSERT INTO ap_conversations (tenant_id, bot_id, id, destination_id, external_thread)
    VALUES (${tenantId}, ${connectionBot}, ${discordConversation}, ${discordDestination.id},
        'discord-thread'),
      (${tenantId}, ${connectionBot}, ${whatsappConversation}, ${whatsappDestination.id},
        'whatsapp-thread')
  `);
  await db.execute(sql`
    INSERT INTO ap_messages (tenant_id, bot_id, conversation_id, id, source_event,
      direction, body, event_time)
    VALUES (${tenantId}, ${connectionBot}, ${discordConversation}, ${randomUUID()},
        'discord-event', 'incoming', 'Discord history', now()),
      (${tenantId}, ${connectionBot}, ${whatsappConversation}, ${randomUUID()},
        'whatsapp-event', 'incoming', 'WhatsApp history', now())
  `);
  assert(process.env.AGENT_VAULT_KEY);
  const resolver = botVault(db, { tenantId, botId: connectionBot }, process.env.AGENT_VAULT_KEY);
  assert.equal(
    await resolver.resolveForRequest(discordConversation, "ISOLATED", isolationOrigin),
    isolationSecret,
  );
  await assert.rejects(
    resolver.resolveForRequest(whatsappConversation, "ISOLATED", isolationOrigin),
    "provider destination scope must not cross connections",
  );
  assert.deepEqual(
    await aManagement.connections.resolveCredentials({
      tenantId,
      botId: connectionBot,
      connectionId: discord.id,
    }),
    { botToken: "discord-token-one", publicKey: "discord-key-one" },
  );
  assert.equal(
    (
      await write(connectionsPath, aLogin.headers, "PUT", {
        tenantId,
        botId: connectionBot,
        connectionId: discord.id,
        credentials: { botToken: "discord-token-two", publicKey: "discord-key-two" },
      })
    ).status,
    200,
  );
  assert.deepEqual(
    await aManagement.connections.resolveCredentials({
      tenantId,
      botId: connectionBot,
      connectionId: discord.id,
    }),
    { botToken: "discord-token-two", publicKey: "discord-key-two" },
  );
  const replacedResponse = await write(connectionsPath, aLogin.headers, "PUT", {
    tenantId,
    botId: connectionBot,
    connectionId: discord.id,
    externalIdentity: "discord:replacement",
  });
  assert.equal(replacedResponse.status, 200);
  assert.equal(
    ((await replacedResponse.json()) as { external_identity: string }).external_identity,
    "discord:replacement",
  );
  const [retainedHistory] = await db.execute<{ conversations: number; messages: number }>(sql`
    SELECT
      (SELECT count(*)::int FROM ap_conversations
        WHERE tenant_id = ${tenantId} AND bot_id = ${connectionBot}
          AND id = ${discordConversation}) AS conversations,
      (SELECT count(*)::int FROM ap_messages
        WHERE tenant_id = ${tenantId} AND bot_id = ${connectionBot}
          AND conversation_id = ${discordConversation}) AS messages
  `);
  assert.deepEqual({ ...retainedHistory }, { conversations: 1, messages: 1 });
  assert.equal(
    await resolver.resolveForRequest(discordConversation, "ISOLATED", isolationOrigin),
    isolationSecret,
  );
  assert.equal(
    (
      await write(destinationsPath, aLogin.headers, "DELETE", {
        tenantId,
        botId: connectionBot,
        destinationId: whatsappDestination.id,
      })
    ).status,
    200,
  );
  const relinkedResponse = await linkDestination(
    aLogin.headers,
    whatsapp.id,
    "whatsapp-customer-channel",
    false,
  );
  assert.equal(relinkedResponse.status, 200);
  assert.equal(
    ((await relinkedResponse.json()) as { id: string }).id,
    whatsappDestination.id,
    "unlinking is reversible without replacing the destination row",
  );
  const revokeResponse = await write(connectionsPath, aLogin.headers, "DELETE", {
    tenantId,
    botId: connectionBot,
    connectionId: discord.id,
  });
  assert.equal(revokeResponse.status, 200);
  assert.deepEqual(await revokeResponse.json(), {
    connectionId: discord.id,
    revoked: true,
    destinations: 1,
  });
  const listed = (await (
    await fetch(connectionsPath + connectionQuery, { headers: aLogin.headers })
  ).json()) as {
    connections: {
      id: string;
      revoked_at: string | null;
      destinations: { active: boolean }[];
    }[];
  };
  const revoked = listed.connections.find((row) => row.id === discord.id);
  assert(revoked);
  assert(revoked.revoked_at);
  assert.equal(revoked.destinations[0]?.active, false);
  await assert.rejects(
    aManagement.connections.resolveCredentials({
      tenantId,
      botId: connectionBot,
      connectionId: discord.id,
    }),
    "revoked connection credentials are unavailable",
  );
  await assert.rejects(
    resolver.resolveForRequest(discordConversation, "ISOLATED", isolationOrigin),
    "revoked connection stops secret-bearing execution",
  );
  assert.equal(
    (
      await write(connectionsPath, aLogin.headers, "PUT", {
        tenantId,
        botId: connectionBot,
        connectionId: discord.id,
        externalIdentity: "discord:after-revocation",
      })
    ).status,
    400,
  );
  assert.equal(
    (await linkDestination(aLogin.headers, discord.id, "discord-after-revoke", true)).status,
    403,
  );
  await aManagement.removeMember(tenantId, c.id);
  console.log(
    "Encrypted connection lifecycle, rotation, identity replacement, unlink and revocation passed",
  );

  await db.execute(sql`DELETE FROM ap_platform_admins WHERE user_id = ${b.id}`);
  await assert.rejects(bAccess.requirePlatformAdmin());

  // Revocation: deleting the server-side row ends a still-valid session.
  await db.execute(sql`DELETE FROM ap_auth_session WHERE user_id = ${a.id}`);
  await assert.rejects(requirePrincipal(auth, aLogin.headers));
  console.log("Revoked sessions stop authorizing requests");

  // Expiry: a session aged past expires_at no longer authorizes, even though
  // the client still presents its cookie.
  const reLogin = await helpers.login({ userId: a.id });
  assert.equal((await requirePrincipal(auth, reLogin.headers)).userId, a.id);
  await db.execute(sql`
    UPDATE ap_auth_session SET expires_at = now() - interval '1 minute'
    WHERE user_id = ${a.id}
  `);
  await assert.rejects(requirePrincipal(auth, reLogin.headers));
  const expiredSession = await fetch(config.baseURL + "/api/auth/get-session", {
    headers: reLogin.headers,
  });
  assert.equal(expiredSession.status, 200);
  assert.equal(await expiredSession.json(), null);
  console.log("Expired sessions stop authorizing requests");

  console.log(
    "Better Auth real PostgreSQL sessions, tenant registration and role isolation passed",
  );
} finally {
  await connection.close();
}
