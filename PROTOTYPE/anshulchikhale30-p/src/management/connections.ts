import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, type Principal } from "../auth/authorization.ts";
import type { Database } from "../db/client.ts";
import { vaultCipher } from "../secrets/crypto.ts";
import {
  adapterCatalog,
  adapterSchema,
  connectionNameSchema,
  credentialFields,
  credentialRecordSchema,
  externalIdentitySchema,
  type AdapterId,
} from "./adapters.ts";

const scopeSchema = z.object({ tenantId: z.uuid(), botId: z.uuid() }).strict();
const connectionScopeSchema = scopeSchema.extend({ connectionId: z.uuid() }).strict();
const destinationScopeSchema = scopeSchema.extend({ destinationId: z.uuid() }).strict();

const credentialsSchema = z.record(z.string(), z.string().min(1).max(65536));

export const connectionCreateInput = scopeSchema
  .extend({
    adapter: adapterSchema,
    name: connectionNameSchema,
    externalIdentity: externalIdentitySchema,
    credentials: credentialsSchema.optional(),
    active: z.boolean().default(true),
  })
  .strict();

export const connectionUpdateInput = connectionScopeSchema
  .extend({
    name: connectionNameSchema.optional(),
    externalIdentity: externalIdentitySchema.optional(),
    credentials: credentialsSchema.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined ||
      value.externalIdentity !== undefined ||
      value.credentials !== undefined ||
      value.active !== undefined,
    "At least one connection field is required",
  );

export const connectionRevokeInput = connectionScopeSchema.strict();

export const destinationLinkInput = connectionScopeSchema
  .extend({
    externalKey: z.string().trim().min(1).max(500),
    provider: z.boolean(),
  })
  .strict();

export const destinationUnlinkInput = destinationScopeSchema.strict();

export class InvalidConnectionInput extends Error {}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

type Connection = {
  id: string;
  name: string;
  adapter: string;
  external_identity: string;
  active: boolean;
  revoked_at: string | null;
  updated_at: string;
  has_credentials: boolean;
  destinations: { id: string; external_key: string; provider: boolean; active: boolean }[];
};

const connectionSelection = sql`
  c.id, c.name, c.adapter, c.external_identity, c.active, c.revoked_at, c.updated_at,
  (c.credentials_ciphertext IS NOT NULL) AS has_credentials,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', d.id, 'external_key', d.external_key,
      'provider', d.provider, 'active', d.active
    ) ORDER BY d.external_key, d.id)
    FROM ap_destinations d
    WHERE (d.tenant_id, d.bot_id, d.connection_id) = (c.tenant_id, c.bot_id, c.id)
  ), '[]'::jsonb) AS destinations
`;

export function manageConnections(db: Database, principal: Principal, key: string | undefined) {
  const userId = principal.userId;

  async function requireMember(tx: Transaction, tenantId: string, botId: string) {
    const [row] = await tx.execute<{ id: string }>(sql`
      SELECT b.id FROM ap_bots b
      JOIN ap_tenant_members m ON m.tenant_id = b.tenant_id
      JOIN ap_auth_user u ON u.id = m.user_id
      WHERE b.tenant_id = ${tenantId} AND b.id = ${botId}
        AND m.user_id = ${userId} AND u.email_verified
      FOR SHARE OF b, m, u
    `);
    if (!row) throw new AuthorizationError("Bot is unavailable");
  }

  // Only an owner or administrator may change connection and destination records.
  async function requireAdmin(tx: Transaction, tenantId: string, botId: string) {
    const [row] = await tx.execute<{ id: string }>(sql`
      SELECT b.id FROM ap_bots b
      JOIN ap_tenant_members m ON m.tenant_id = b.tenant_id
      JOIN ap_auth_user u ON u.id = m.user_id
      WHERE b.tenant_id = ${tenantId} AND b.id = ${botId}
        AND m.user_id = ${userId} AND m.role IN ('owner', 'admin') AND u.email_verified
      FOR SHARE OF b, m, u
    `);
    if (!row) throw new AuthorizationError("Bot is unavailable");
  }

  function assertWhatsAppIdentity(
    adapter: AdapterId,
    credentials: Record<string, string> | undefined,
    externalIdentity: string,
  ) {
    if (adapter !== "whatsapp" || !credentials) return;
    if (credentials.phoneNumberId !== externalIdentity) {
      throw new InvalidConnectionInput(
        "WhatsApp phoneNumberId must match the connection external identity",
      );
    }
  }

  async function sealCredentials(
    adapter: AdapterId,
    credentials: Record<string, string>,
    ids: string[],
  ) {
    const parsed = credentialRecordSchema(adapter).safeParse(credentials);
    if (!parsed.success) throw new InvalidConnectionInput("Invalid connection credentials");
    if (credentialFields(adapter).length === 0) return null;
    if (!key) throw new Error("Vault configuration unavailable");
    return vaultCipher(key).seal(JSON.stringify(parsed.data), ids);
  }

  async function read(tx: Transaction, tenantId: string, botId: string, connectionId: string) {
    const [row] = await tx.execute<Connection>(sql`
      SELECT ${connectionSelection} FROM ap_connections c
      WHERE c.tenant_id = ${tenantId} AND c.bot_id = ${botId} AND c.id = ${connectionId}
    `);
    if (!row) throw new AuthorizationError("Connection is unavailable");
    return row;
  }

  return {
    adapters: adapterCatalog(),

    // Only a trusted server-side executor may call this. It is never exposed by an
    // HTTP route and refuses revoked or inactive connections.
    async resolveCredentials(requestedScope: unknown) {
      const scope = connectionScopeSchema.parse(requestedScope);
      return db.transaction(async (tx) => {
        await requireMember(tx, scope.tenantId, scope.botId);
        const [row] = await tx.execute<{
          credentials_ciphertext: string | null;
          active: boolean;
          revoked_at: string | null;
        }>(sql`
          SELECT credentials_ciphertext, active, revoked_at FROM ap_connections
          WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
            AND id = ${scope.connectionId}
        `);
        if (!row || !row.active || row.revoked_at) {
          throw new AuthorizationError("Connection is unavailable");
        }
        if (!row.credentials_ciphertext) return null;
        if (!key) throw new Error("Vault configuration unavailable");
        return JSON.parse(
          vaultCipher(key).open(row.credentials_ciphertext, [
            scope.tenantId,
            scope.botId,
            scope.connectionId,
            "credentials",
          ]),
        ) as Record<string, string>;
      });
    },

    async list(requestedScope: unknown) {
      const scope = scopeSchema.parse(requestedScope);
      return db.transaction(async (tx) => {
        await requireMember(tx, scope.tenantId, scope.botId);
        const connections = await tx.execute<Connection>(sql`
          SELECT ${connectionSelection} FROM ap_connections c
          WHERE c.tenant_id = ${scope.tenantId} AND c.bot_id = ${scope.botId}
          ORDER BY c.name, c.id
        `);
        return { adapters: adapterCatalog(), connections: Array.from(connections) };
      });
    },

    async create(input: unknown) {
      const data = connectionCreateInput.parse(input);
      assertWhatsAppIdentity(data.adapter, data.credentials, data.externalIdentity);
      const connectionId = randomUUID();
      return db.transaction(async (tx) => {
        await requireAdmin(tx, data.tenantId, data.botId);
        const [duplicate] = await tx.execute<{ id: string }>(sql`
          SELECT id FROM ap_connections
          WHERE tenant_id = ${data.tenantId} AND bot_id = ${data.botId}
            AND adapter = ${data.adapter} AND external_identity = ${data.externalIdentity}
            AND revoked_at IS NULL
        `);
        if (duplicate) throw new InvalidConnectionInput("External identity is already connected");
        const credentials = data.credentials
          ? await sealCredentials(data.adapter, data.credentials, [
              data.tenantId,
              data.botId,
              connectionId,
              "credentials",
            ])
          : null;
        if (!credentials && credentialFields(data.adapter).length > 0) {
          throw new InvalidConnectionInput("Connection credentials are required");
        }
        await tx.execute(sql`
          INSERT INTO ap_connections (tenant_id, bot_id, id, name, adapter,
            external_identity, active, status, credentials_ciphertext, updated_at)
          VALUES (${data.tenantId}, ${data.botId}, ${connectionId}, ${data.name},
            ${data.adapter}, ${data.externalIdentity}, ${data.active},
            ${data.active ? "active" : "pending"}, ${credentials}, now())
        `);
        return read(tx, data.tenantId, data.botId, connectionId);
      });
    },

    async update(input: unknown) {
      const data = connectionUpdateInput.parse(input);
      return db.transaction(async (tx) => {
        await requireAdmin(tx, data.tenantId, data.botId);
        const [current] = await tx.execute<{
          adapter: AdapterId;
          external_identity: string;
          revoked_at: string | null;
        }>(sql`
          SELECT adapter, external_identity, revoked_at FROM ap_connections
          WHERE tenant_id = ${data.tenantId} AND bot_id = ${data.botId} AND id = ${data.connectionId}
          FOR UPDATE
        `);
        if (!current) throw new AuthorizationError("Connection is unavailable");
        if (current.revoked_at) {
          throw new InvalidConnectionInput("Revoked connections cannot be updated");
        }
        const nextIdentity = data.externalIdentity ?? current.external_identity;
        if (current.adapter === "whatsapp") {
          if (data.credentials !== undefined) {
            assertWhatsAppIdentity(current.adapter, data.credentials, nextIdentity);
          } else if (nextIdentity !== current.external_identity) {
            throw new InvalidConnectionInput(
              "Changing the WhatsApp phone number ID requires matching credentials",
            );
          }
        }
        if (data.externalIdentity !== undefined) {
          const [duplicate] = await tx.execute<{ id: string }>(sql`
            SELECT id FROM ap_connections
            WHERE tenant_id = ${data.tenantId} AND bot_id = ${data.botId}
              AND adapter = ${current.adapter} AND external_identity = ${data.externalIdentity}
              AND id <> ${data.connectionId} AND revoked_at IS NULL
          `);
          if (duplicate) {
            throw new InvalidConnectionInput("External identity is already connected");
          }
        }
        const assignments = [
          data.name === undefined ? null : sql`name = ${data.name}`,
          data.externalIdentity === undefined
            ? null
            : sql`external_identity = ${data.externalIdentity}`,
          data.active === undefined
            ? null
            : sql`active = ${data.active}, status = ${data.active ? "active" : "pending"}`,
        ].filter((value): value is ReturnType<typeof sql> => value !== null);
        if (data.credentials !== undefined) {
          const credentials = await sealCredentials(current.adapter, data.credentials, [
            data.tenantId,
            data.botId,
            data.connectionId,
            "credentials",
          ]);
          if (!credentials) {
            throw new InvalidConnectionInput("This adapter does not accept credentials");
          }
          assignments.push(sql`credentials_ciphertext = ${credentials}`);
        }
        if (assignments.length === 0) {
          throw new InvalidConnectionInput("At least one connection field is required");
        }
        await tx.execute(sql`
          UPDATE ap_connections SET ${sql.join(assignments, sql`, `)}, updated_at = now()
          WHERE tenant_id = ${data.tenantId} AND bot_id = ${data.botId} AND id = ${data.connectionId}
        `);
        return read(tx, data.tenantId, data.botId, data.connectionId);
      });
    },

    async revoke(input: unknown) {
      const data = connectionRevokeInput.parse(input);
      return db.transaction(async (tx) => {
        await requireAdmin(tx, data.tenantId, data.botId);
        const [current] = await tx.execute<{ revoked_at: string | null }>(sql`
          SELECT revoked_at FROM ap_connections
          WHERE tenant_id = ${data.tenantId} AND bot_id = ${data.botId} AND id = ${data.connectionId}
          FOR UPDATE
        `);
        if (!current) throw new AuthorizationError("Connection is unavailable");
        if (current.revoked_at)
          return { connectionId: data.connectionId, revoked: true, destinations: 0 };
        await tx.execute(sql`
          UPDATE ap_connections SET active = false, revoked_at = now(), updated_at = now()
          WHERE tenant_id = ${data.tenantId} AND bot_id = ${data.botId} AND id = ${data.connectionId}
        `);
        const destinations = await tx.execute<{ id: string }>(sql`
          UPDATE ap_destinations SET active = false, updated_at = now()
          WHERE tenant_id = ${data.tenantId} AND bot_id = ${data.botId}
            AND connection_id = ${data.connectionId} AND active
          RETURNING id
        `);
        return {
          connectionId: data.connectionId,
          revoked: true,
          destinations: destinations.length,
        };
      });
    },

    async linkDestination(input: unknown) {
      const data = destinationLinkInput.parse(input);
      return db.transaction(async (tx) => {
        await requireAdmin(tx, data.tenantId, data.botId);
        const [connection] = await tx.execute<{ active: boolean; revoked_at: string | null }>(sql`
          SELECT active, revoked_at FROM ap_connections
          WHERE tenant_id = ${data.tenantId} AND bot_id = ${data.botId} AND id = ${data.connectionId}
          FOR UPDATE
        `);
        if (!connection || !connection.active || connection.revoked_at) {
          throw new AuthorizationError("Connection is unavailable");
        }
        const [destination] = await tx.execute<{
          id: string;
          external_key: string;
          provider: boolean;
          active: boolean;
        }>(sql`
          INSERT INTO ap_destinations (tenant_id, bot_id, id, connection_id,
            external_key, provider, active)
          VALUES (${data.tenantId}, ${data.botId}, ${randomUUID()}, ${data.connectionId},
            ${data.externalKey}, ${data.provider}, true)
          ON CONFLICT (tenant_id, bot_id, connection_id, external_key) DO UPDATE SET
            provider = excluded.provider, active = true, updated_at = now()
          RETURNING id, external_key, provider, active
        `);
        if (!destination) throw new Error("Destination link failed");
        return destination;
      });
    },

    async unlinkDestination(input: unknown) {
      const data = destinationUnlinkInput.parse(input);
      return db.transaction(async (tx) => {
        await requireAdmin(tx, data.tenantId, data.botId);
        const rows = await tx.execute<{ id: string }>(sql`
          UPDATE ap_destinations SET active = false, updated_at = now()
          WHERE tenant_id = ${data.tenantId} AND bot_id = ${data.botId}
            AND id = ${data.destinationId} AND active
          RETURNING id
        `);
        if (rows.length === 0) throw new AuthorizationError("Destination is unavailable");
        return { destinationId: data.destinationId, status: "unlinked" };
      });
    },
  };
}
