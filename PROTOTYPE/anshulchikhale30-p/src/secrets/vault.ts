import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import type { BotScope } from "../db/conversation-repository.ts";
import { vaultCipher } from "./crypto.ts";

const nameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const valueSchema = z.string().min(1).max(65536);
const scopeSchema = z.object({ tenantId: z.uuid(), botId: z.uuid() }).strict();
export const accessSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }).strict(),
  z
    .object({ kind: z.literal("provider"), destinations: z.array(z.uuid()).min(1).max(100) })
    .strict(),
]);

function httpsOrigin(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("An HTTPS origin without embedded credentials is required");
  }
  return url.origin;
}

export function parseAssignments(input: string) {
  const entries = new Map<string, string>();
  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const separator = line.indexOf("=");
    if (separator < 1) throw new Error("Expected KEY=VALUE");
    const name = nameSchema.parse(line.slice(0, separator));
    const value = valueSchema.parse(line.slice(separator + 1));
    if (entries.has(name)) throw new Error("Duplicate secret name");
    entries.set(name, value);
  }
  return entries;
}

// Internal server-side repository. Callers must authenticate management operations
// and derive execution scope from verified routing, never from agent input.
// No HTTP, tool or client entry point may return resolved plaintext.
export function botVault(
  db: Pick<Database, "execute" | "transaction">,
  requestedScope: BotScope,
  encodedKey: string,
) {
  const { tenantId, botId } = scopeSchema.parse(requestedScope);
  const cipher = vaultCipher(encodedKey);
  const binding = (name: string) => [tenantId, botId, name];
  return {
    async save(
      requestedName: string,
      requestedValue: string,
      requestedOrigin: string,
      requestedAccess: z.input<typeof accessSchema>,
    ) {
      const name = nameSchema.parse(requestedName);
      const value = valueSchema.parse(requestedValue);
      const origin = httpsOrigin(requestedOrigin);
      const access = accessSchema.parse(requestedAccess);
      const ciphertext = cipher.seal(value, binding(name));
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          INSERT INTO ap_bot_secrets (tenant_id, bot_id, name, ciphertext, access_scope, origin)
          VALUES (${tenantId}, ${botId}, ${name}, ${ciphertext}, ${access.kind}, ${origin})
          ON CONFLICT (tenant_id, bot_id, name) DO UPDATE SET
            ciphertext = excluded.ciphertext, access_scope = excluded.access_scope,
            origin = excluded.origin, updated_at = now()
        `);
        await tx.execute(sql`
          DELETE FROM ap_secret_destinations
          WHERE tenant_id = ${tenantId} AND bot_id = ${botId} AND name = ${name}
        `);
        if (access.kind === "provider") {
          for (const destination of new Set(access.destinations)) {
            const rows = await tx.execute<{ destination_id: string }>(sql`
              INSERT INTO ap_secret_destinations (tenant_id, bot_id, name, destination_id)
              SELECT d.tenant_id, d.bot_id, ${name}, d.id
              FROM ap_destinations d JOIN ap_connections p
                ON (d.tenant_id, d.bot_id, d.connection_id) = (p.tenant_id, p.bot_id, p.id)
              WHERE d.tenant_id = ${tenantId} AND d.bot_id = ${botId}
                AND d.id = ${destination} AND d.provider AND d.active AND p.active
              RETURNING destination_id
            `);
            if (rows.length !== 1) throw new Error("Provider destination is unavailable");
          }
        }
      });
    },

    async list() {
      return db.execute<{
        name: string;
        access_scope: string;
        origin: string;
        destinations: string[];
      }>(sql`
        SELECT s.name, s.access_scope, s.origin,
          ARRAY(SELECT d.destination_id FROM ap_secret_destinations d
            WHERE (d.tenant_id, d.bot_id, d.name) = (s.tenant_id, s.bot_id, s.name)
            ORDER BY d.destination_id) AS destinations
        FROM ap_bot_secrets s
        WHERE s.tenant_id = ${tenantId} AND s.bot_id = ${botId}
        ORDER BY s.name
      `);
    },

    async remove(requestedName: string) {
      const name = nameSchema.parse(requestedName);
      await db.execute(sql`
        DELETE FROM ap_bot_secrets
        WHERE tenant_id = ${tenantId} AND bot_id = ${botId} AND name = ${name}
      `);
    },

    // Only the trusted request executor may call this method. It must additionally
    // enforce network policy, approved API paths, redirect and response handling.
    async resolveForRequest(conversationId: string, requestedName: string, endpoint: string) {
      const conversation = z.uuid().parse(conversationId);
      const name = nameSchema.parse(requestedName);
      const origin = httpsOrigin(endpoint);
      const [row] = await db.execute<{ ciphertext: string }>(sql`
        SELECT s.ciphertext FROM ap_bot_secrets s
        JOIN ap_conversations c ON (c.tenant_id, c.bot_id) = (s.tenant_id, s.bot_id)
        JOIN ap_destinations d ON (c.tenant_id, c.bot_id, c.destination_id) =
          (d.tenant_id, d.bot_id, d.id)
        JOIN ap_connections p ON (d.tenant_id, d.bot_id, d.connection_id) =
          (p.tenant_id, p.bot_id, p.id)
        WHERE s.tenant_id = ${tenantId} AND s.bot_id = ${botId}
          AND c.id = ${conversation} AND s.name = ${name} AND s.origin = ${origin}
          AND d.active AND p.active AND (
            s.access_scope = 'all' OR (d.provider AND EXISTS (
              SELECT 1 FROM ap_secret_destinations g
              WHERE (g.tenant_id, g.bot_id, g.name, g.destination_id) =
                (s.tenant_id, s.bot_id, s.name, d.id)
            ))
          )
      `);
      if (!row) throw new Error("Secret is unavailable for this execution scope");
      return cipher.open(row.ciphertext, binding(name));
    },
  };
}
