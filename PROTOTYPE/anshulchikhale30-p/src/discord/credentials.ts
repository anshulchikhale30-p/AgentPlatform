import { sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import type { Connection } from "../platform/types.ts";
import { vaultCipher } from "../secrets/crypto.ts";
import type { DiscordBotCredentials, DiscordCredentialResolver } from "./outbound.ts";

/**
 * Trusted server-side credential reader for background workers.
 *
 * Dashboard requests resolve credentials through the management service with a
 * signed-in principal. A Kubernetes worker has no browser session, so it reads
 * the same encrypted row directly and refuses anything that is not an active,
 * unrevoked Discord connection.
 */
export function readDiscordCredentials(
  db: Database,
  vaultKey: string | undefined,
): DiscordCredentialResolver {
  if (!vaultKey) {
    throw new Error("AGENT_VAULT_KEY is required to resolve Discord credentials");
  }
  const cipher = vaultCipher(vaultKey);

  return async (connection: Connection): Promise<DiscordBotCredentials | null> => {
    if (connection.adapter !== "discord") return null;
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
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    const botToken = typeof record.botToken === "string" ? record.botToken : "";
    const publicKey = typeof record.publicKey === "string" ? record.publicKey : "";
    if (!botToken || !publicKey) return null;
    return { botToken, publicKey };
  };
}
