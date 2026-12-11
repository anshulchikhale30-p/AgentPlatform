#!/usr/bin/env node
/**
 * Seed one active Discord connection and the destinations used by the local
 * simulator. Run after `scripts/browser-seed.mjs` so a tenant and bot exist.
 *
 * Credentials are sealed with the same vault key and binding as the dashboard
 * management path, so the outbound worker reads them exactly like production.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { vaultCipher } from "../src/secrets/crypto.ts";

const DB_URL = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:15434/postgres";
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN ?? "local-discord-token";
const APPLICATION_ID = process.env.DISCORD_APPLICATION_ID ?? "local-discord-app";
// A valid 64-character hex key keeps the adapter constructor happy. Forwarded
// Gateway events authenticate with the bot token, not Ed25519.
const PUBLIC_KEY =
  process.env.DISCORD_PUBLIC_KEY ??
  "1111111111111111111111111111111111111111111111111111111111111111";
const GUILD_ID = process.env.MOCK_DISCORD_GUILD_ID ?? "guild-local";
const CHANNEL_ID = process.env.MOCK_DISCORD_CHANNEL_ID ?? "channel-support";
const DM_CHANNEL_ID = process.env.MOCK_DISCORD_DM_CHANNEL_ID ?? "dm-owner";

const capabilities = {
  directMessages: true,
  groupMessages: true,
  mentions: true,
  replies: true,
  threads: true,
  fullMessageSubscription: true,
  edits: true,
  reactions: true,
  attachments: true,
  outboundInitiation: true,
  deliveryReceipts: false,
  dynamicCredentials: true,
};

function fixtures() {
  const file = path.join(process.cwd(), "tests", "browser", "fixtures.json");
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

const fixture = fixtures();
const tenantId = process.env.TENANT_ID ?? fixture.tenantId;
const botId = process.env.BOT_ID ?? fixture.botId;
if (!tenantId || !botId) {
  throw new Error("TENANT_ID/BOT_ID or tests/browser/fixtures.json is required");
}
const vaultKey = process.env.AGENT_VAULT_KEY;
if (!vaultKey) throw new Error("AGENT_VAULT_KEY is required");

const sql = postgres(DB_URL);

try {
  const [existing] = await sql`
    SELECT id FROM ap_connections
    WHERE tenant_id = ${tenantId} AND bot_id = ${botId}
      AND adapter = 'discord' AND external_identity = ${APPLICATION_ID}
      AND revoked_at IS NULL
  `;
  const connectionId = existing?.id ?? randomUUID();
  const sealed = vaultCipher(vaultKey).seal(
    JSON.stringify({ botToken: BOT_TOKEN, publicKey: PUBLIC_KEY }),
    [tenantId, botId, connectionId, "credentials"],
  );

  if (existing) {
    await sql`
      UPDATE ap_connections SET
        name = 'Discord support bot',
        label = 'Discord support bot',
        credential_name = 'discord-local',
        active = true,
        status = 'active',
        capabilities = ${JSON.stringify(capabilities)}::jsonb,
        credentials_ciphertext = ${sealed},
        updated_at = now()
      WHERE tenant_id = ${tenantId} AND bot_id = ${botId} AND id = ${connectionId}
    `;
  } else {
    await sql`
      INSERT INTO ap_connections (
        tenant_id, bot_id, id, name, adapter, external_identity, active, label,
        credential_name, status, capabilities, credentials_ciphertext, updated_at
      ) VALUES (
        ${tenantId}, ${botId}, ${connectionId}, 'Discord support bot', 'discord',
        ${APPLICATION_ID}, true, 'Discord support bot', 'discord-local', 'active',
        ${JSON.stringify(capabilities)}::jsonb, ${sealed}, now()
      )
    `;
  }

  const keys = [
    { key: `discord:@me:${DM_CHANNEL_ID}`, provider: false },
    { key: `discord:${GUILD_ID}:${CHANNEL_ID}`, provider: true },
    { key: `discord:${GUILD_ID}:${CHANNEL_ID}:thread-${CHANNEL_ID}`, provider: true },
  ];
  const destinations = [];
  for (const entry of keys) {
    const [row] = await sql`
      INSERT INTO ap_destinations (
        tenant_id, bot_id, id, connection_id, external_key, provider, active, updated_at
      ) VALUES (
        ${tenantId}, ${botId}, ${randomUUID()}, ${connectionId}, ${entry.key},
        ${entry.provider}, true, now()
      )
      ON CONFLICT (tenant_id, bot_id, connection_id, external_key) DO UPDATE SET
        provider = excluded.provider, active = true, updated_at = now()
      RETURNING id, external_key, provider, active
    `;
    destinations.push(row);
  }

  console.log(
    JSON.stringify(
      {
        tenantId,
        botId,
        connectionId,
        applicationId: APPLICATION_ID,
        destinations,
      },
      null,
      2,
    ),
  );
} finally {
  await sql.end({ timeout: 5 });
}
