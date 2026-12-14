import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import type { Connection } from "../platform/types.ts";
import { vaultCipher } from "../secrets/crypto.ts";

/**
 * Per-connection WhatsApp Business Cloud API credentials.
 *
 * Tenants supply their own Meta app credentials in the dashboard; no provider
 * credentials are bundled with the platform. The phone number ID doubles as the
 * connection's external identity, which is how an inbound webhook or an
 * outbound thread is matched to exactly one tenant.
 */
export const whatsappCredentialsSchema = z
  .object({
    accessToken: z.string().trim().min(1).max(65536),
    appSecret: z.string().trim().min(1).max(65536),
    phoneNumberId: z.string().trim().min(1).max(300),
    verifyToken: z.string().trim().min(1).max(65536),
  })
  .strict();

export type WhatsAppCredentials = z.infer<typeof whatsappCredentialsSchema>;

export type WhatsAppCredentialResolver = (
  connection: Connection,
) => Promise<WhatsAppCredentials | null>;

/** Stable cache key for the official adapter instance that owns these credentials. */
export function whatsappCredentialFingerprint(credentials: WhatsAppCredentials): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        credentials.accessToken,
        credentials.appSecret,
        credentials.phoneNumberId,
        credentials.verifyToken,
      ]),
    )
    .digest("hex");
}

/**
 * Trusted server-side credential reader for webhook and outbound workers.
 *
 * Dashboard writes seal credentials with the tenant/bot/connection binding.
 * This reader opens the same ciphertext and refuses anything that is not an
 * active, unrevoked WhatsApp connection. A phone number ID that does not match
 * the connection identity is rejected rather than guessed: the identity is the
 * routing key for both inbound and outbound traffic.
 */
export function readWhatsAppCredentials(
  db: Database,
  vaultKey: string,
): WhatsAppCredentialResolver {
  if (!vaultKey) {
    throw new Error("AGENT_VAULT_KEY is required to resolve WhatsApp credentials");
  }
  const cipher = vaultCipher(vaultKey);

  return async (connection: Connection): Promise<WhatsAppCredentials | null> => {
    if (connection.adapter !== "whatsapp") return null;
    const rows = await db.execute<{
      credentials_ciphertext: string | null;
      active: boolean;
      revoked_at: string | null;
      status: string;
    }>(sql`
      SELECT credentials_ciphertext, active, revoked_at, status
      FROM ap_connections
      WHERE tenant_id = ${connection.tenantId} AND bot_id = ${connection.botId}
        AND id = ${connection.id}
    `);
    const row = rows[0];
    if (!row || !row.active || row.revoked_at || row.status !== "active") return null;
    if (!row.credentials_ciphertext) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(
        cipher.open(row.credentials_ciphertext, [
          connection.tenantId,
          connection.botId,
          connection.id,
          "credentials",
        ]),
      );
    } catch {
      return null;
    }
    const result = whatsappCredentialsSchema.safeParse(parsed);
    if (!result.success) return null;
    if (result.data.phoneNumberId !== connection.externalIdentity) return null;
    return result.data;
  };
}

/**
 * Resolve the vault key and database lazily.
 *
 * `eve build` bakes adapter webhook routes before deployment secrets exist, so
 * module initialization must not require a vault key. Missing or changed keys
 * fail closed: no candidates are returned and the webhook is rejected.
 */
export function lazyWhatsAppCredentialResolver(
  getDatabase: () => Database,
  getVaultKey: () => string | undefined,
): WhatsAppCredentialResolver {
  let cachedKey: string | null = null;
  let resolver: WhatsAppCredentialResolver | null = null;

  return async (connection: Connection): Promise<WhatsAppCredentials | null> => {
    const key = getVaultKey();
    if (!key) return null;
    if (!resolver || cachedKey !== key) {
      resolver = readWhatsAppCredentials(getDatabase(), key);
      cachedKey = key;
    }
    return resolver(connection);
  };
}
