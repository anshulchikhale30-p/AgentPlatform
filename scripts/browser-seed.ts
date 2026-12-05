import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { sql } from "drizzle-orm";
import { openDatabase } from "../src/db/client.ts";
import { migrate } from "../src/db/migrate.ts";
import { authOptions } from "../src/auth/auth.ts";

const url = process.env.DATABASE_URL;
assert(url, "DATABASE_URL is required for browser fixtures");
assert.equal(process.env.AGENT_DISPOSABLE_DATABASE, "true");
const local = new URL(url);
assert(local.hostname === "agent-db-rw" || local.hostname.startsWith("agent-db-rw."));
local.hostname = "127.0.0.1";
local.port = "15432";
const connection = openDatabase(local.toString());
const db = connection.db;

const ownerEmail = "browser-owner@example.invalid";
const adminEmail = "browser-admin@example.invalid";
const platformEmail = "browser-platform@example.invalid";
const outsiderEmail = "browser-outsider@example.invalid";
const authDirectory = process.env.PLAYWRIGHT_AUTH_DIR ?? "evidence/browser-auth";

try {
  await migrate(db);
  const { BETTER_AUTH_URL, BETTER_AUTH_SECRET } = process.env;
  assert(BETTER_AUTH_URL);
  assert(BETTER_AUTH_SECRET);
  const config = {
    baseURL: BETTER_AUTH_URL,
    secret: BETTER_AUTH_SECRET,
    googleClientId: "ci-only",
    googleClientSecret: "ci-only",
  };
  const testAuth = betterAuth({ ...authOptions(db, config), plugins: [testUtils()] });
  const helpers = (await testAuth.$context).test;

  async function createUser(email: string, name: string) {
    return helpers.saveUser(helpers.createUser({ email, name, emailVerified: true }));
  }

  const owner = await createUser(ownerEmail, "Browser Owner");
  const admin = await createUser(adminEmail, "Browser Admin");
  const platform = await createUser(platformEmail, "Browser Platform");
  const outsider = await createUser(outsiderEmail, "Browser Outsider");
  const pagination = await Promise.all(
    Array.from({ length: 30 }, (_, index) => {
      const suffix = String(index + 1).padStart(2, "0");
      return createUser(`pagination${suffix}@example.invalid`, `Directory Pagination ${suffix}`);
    }),
  );

  const tenantId = randomUUID();
  await db.execute(sql`
    INSERT INTO ap_tenants (id, name) VALUES (${tenantId}, 'Browser Owner Tenant')
  `);
  await db.execute(sql`
    INSERT INTO ap_tenant_members (tenant_id, user_id, role) VALUES
      (${tenantId}, ${owner.id}, 'owner'),
      (${tenantId}, ${admin.id}, 'admin')
  `);
  await db.execute(sql`
    INSERT INTO ap_tenant_grants (tenant_id, attachments) VALUES (${tenantId}, true)
  `);
  await db.execute(sql`INSERT INTO ap_platform_admins (user_id) VALUES (${platform.id})`);

  const botId = randomUUID();
  await db.execute(sql`
    INSERT INTO ap_bots (tenant_id, id, name, system_prompt, require_mention,
      attachments, voice_input, internet)
    VALUES (${tenantId}, ${botId}, 'Seeded Owner Bot', 'Seeded browser instructions',
      true, true, false, false)
  `);
  const connectionId = randomUUID();
  const destinationId = randomUUID();
  await db.execute(sql`
    INSERT INTO ap_connections (tenant_id, bot_id, id, adapter, external_identity, active)
    VALUES (${tenantId}, ${botId}, ${connectionId}, 'browser-test', 'browser-connection', true)
  `);
  await db.execute(sql`
    INSERT INTO ap_destinations (tenant_id, bot_id, id, connection_id, external_key,
      provider, active)
    VALUES (${tenantId}, ${botId}, ${destinationId}, ${connectionId}, 'browser-provider',
      true, true)
  `);

  await mkdir(authDirectory, { recursive: true });
  async function saveState(name: string, userId: string) {
    const { cookies } = await helpers.login({ userId });
    const state = {
      cookies: cookies.map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        expires: cookie.expires ?? -1,
        httpOnly: cookie.httpOnly ?? true,
        secure: cookie.secure ?? false,
        sameSite: cookie.sameSite ?? "Lax",
      })),
      origins: [],
    };
    await writeFile(join(authDirectory, name + ".json"), JSON.stringify(state, null, 2));
  }

  await Promise.all([
    saveState("owner", owner.id),
    saveState("admin", admin.id),
    saveState("platform", platform.id),
    saveState("outsider", outsider.id),
  ]);

  console.log(
    JSON.stringify({
      tenant: "Browser Owner Tenant",
      bot: "Seeded Owner Bot",
      users: {
        owner: ownerEmail,
        admin: adminEmail,
        platform: platformEmail,
        outsider: outsiderEmail,
        pagination: pagination.length,
      },
    }),
  );
  console.log("Browser authentication states written to " + authDirectory);
} finally {
  await connection.close();
}
