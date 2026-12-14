#!/usr/bin/env node
/**
 * Seed one active WhatsApp connection plus the destination used by the local
 * simulator. Run after the database has a tenant, bot and AI configuration.
 *
 * Credentials are sealed with the same vault key and binding as the dashboard
 * management path, so the webhook directory and outbound worker read them
 * exactly like production. The emulator's account file is written next to the
 * database change so a credential rotation updates both sides atomically from
 * the simulator's point of view.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";
import { vaultCipher } from "../src/secrets/crypto.ts";

const DB_URL =
  process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:15434/postgres";
const vaultKey = process.env.AGENT_VAULT_KEY;
if (!vaultKey) throw new Error("AGENT_VAULT_KEY is required");

const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID ?? "1001";
const suffix = process.env.WHATSAPP_CREDENTIAL_SUFFIX ?? "";
const accessToken =
  process.env.WHATSAPP_ACCESS_TOKEN ?? `local-whatsapp-token-${phoneNumberId}${suffix}`;
const appSecret =
  process.env.WHATSAPP_APP_SECRET ?? `local-whatsapp-secret-${phoneNumberId}${suffix}`;
const verifyToken =
  process.env.WHATSAPP_VERIFY_TOKEN ?? `local-whatsapp-verify-${phoneNumberId}${suffix}`;
const userWaId = process.env.WHATSAPP_USER_WA_ID ?? "15551234567";
const customerName = process.env.WHATSAPP_CUSTOMER_NAME ?? "Acme Customer";
const label = process.env.WHATSAPP_LABEL ?? "Acme Support WhatsApp";
const displayPhoneNumber = process.env.WHATSAPP_DISPLAY_PHONE_NUMBER ?? "+1 555 000 1001";
const accountsFile =
  process.env.WHATSAPP_ACCOUNTS_FILE ??
  path.join(os.tmpdir(), "issue9-whatsapp-accounts.json");

const capabilities = {
  directMessages: true,
  groupMessages: false,
  mentions: false,
  replies: true,
  threads: true,
  fullMessageSubscription: false,
  edits: false,
  reactions: true,
  attachments: true,
  outboundInitiation: true,
  deliveryReceipts: false,
  dynamicCredentials: true,
};

const sql = postgres(DB_URL);

try {
  let tenantId = process.env.WHATSAPP_TENANT_ID ?? process.env.TENANT_ID;
  let botId = process.env.WHATSAPP_BOT_ID ?? process.env.BOT_ID;
  if (!tenantId || !botId) {
    const [configured] = await sql`
      SELECT c.tenant_id, c.bot_id
      FROM ap_bot_ai_config c
      ORDER BY c.tenant_id, c.bot_id
      LIMIT 1
    `;
    if (!configured) {
      throw new Error("A bot with an AI configuration is required (or set TENANT_ID/BOT_ID)");
    }
    tenantId = tenantId ?? configured.tenant_id;
    botId = botId ?? configured.bot_id;
  }

  const [existing] = await sql`
    SELECT id FROM ap_connections
    WHERE tenant_id = ${tenantId} AND bot_id = ${botId}
      AND adapter = 'whatsapp' AND external_identity = ${phoneNumberId}
      AND revoked_at IS NULL
    ORDER BY created_at DESC
    LIMIT 1
  `;
  const connectionId = existing?.id ?? randomUUID();
  const sealed = vaultCipher(vaultKey).seal(
    JSON.stringify({ accessToken, appSecret, phoneNumberId, verifyToken }),
    [tenantId, botId, connectionId, "credentials"],
  );

  if (existing) {
    await sql`
      UPDATE ap_connections SET
        name = ${label},
        label = ${label},
        credential_name = ${`whatsapp-${phoneNumberId}`},
        active = true,
        status = 'active',
        capabilities = ${JSON.stringify(capabilities)}::jsonb,
        credentials_ciphertext = ${sealed},
        revoked_at = NULL,
        updated_at = now()
      WHERE tenant_id = ${tenantId} AND bot_id = ${botId} AND id = ${connectionId}
    `;
  } else {
    await sql`
      INSERT INTO ap_connections (
        tenant_id, bot_id, id, name, adapter, external_identity, active, label,
        credential_name, status, capabilities, credentials_ciphertext, updated_at
      ) VALUES (
        ${tenantId}, ${botId}, ${connectionId}, ${label}, 'whatsapp',
        ${phoneNumberId}, true, ${label}, ${`whatsapp-${phoneNumberId}`}, 'active',
        ${JSON.stringify(capabilities)}::jsonb, ${sealed}, now()
      )
    `;
  }

  const destinationKey = `whatsapp:${phoneNumberId}:${userWaId}`;
  const [destination] = await sql`
    INSERT INTO ap_destinations (
      tenant_id, bot_id, id, connection_id, external_key, provider, active, updated_at
    ) VALUES (
      ${tenantId}, ${botId}, ${randomUUID()}, ${connectionId}, ${destinationKey},
      false, true, now()
    )
    ON CONFLICT (tenant_id, bot_id, connection_id, external_key) DO UPDATE SET
      provider = false, active = true, updated_at = now()
    RETURNING id, external_key, provider, active
  `;

  const record = {
    accounts: [
      {
        phoneNumberId,
        label,
        displayPhoneNumber,
        accessToken,
        appSecret,
        verifyToken,
      },
    ],
    customer: { waId: userWaId, name: customerName },
    tenantId,
    botId,
    connectionId,
  };
  fs.mkdirSync(path.dirname(accountsFile), { recursive: true });
  fs.writeFileSync(accountsFile, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });

  console.log(
    JSON.stringify(
      {
        tenantId,
        botId,
        connectionId,
        phoneNumberId,
        destination,
        accountsFile,
        rotated: Boolean(suffix),
        tokens: {
          accessToken: `${accessToken.slice(0, 6)}…${accessToken.slice(-4)}`,
          appSecretMasked: true,
        },
      },
      null,
      2,
    ),
  );
} finally {
  await sql.end({ timeout: 5 });
}
