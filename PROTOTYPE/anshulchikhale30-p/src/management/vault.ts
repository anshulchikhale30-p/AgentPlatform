import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import { AuthorizationError, type Principal } from "../auth/authorization.ts";
import { accessSchema, botVault, parseAssignments } from "../secrets/vault.ts";

const scopeSchema = z.object({ tenantId: z.uuid(), botId: z.uuid() }).strict();
const originSchema = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    url.pathname === "/" &&
    !url.search &&
    !url.hash
  );
}, "An HTTPS origin without a path or credentials is required");

export const vaultSaveInput = z
  .object({
    scope: scopeSchema,
    assignments: z.string().min(1).max(60000),
    origin: originSchema,
    access: accessSchema,
  })
  .strict();

export const vaultRemoveInput = z
  .object({ scope: scopeSchema, name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/) })
  .strict();

export class InvalidVaultInput extends Error {}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export function manageVault(db: Database, principal: Principal, key: string | undefined) {
  async function authorized<T>(
    requestedScope: z.input<typeof scopeSchema>,
    operation: (
      vault: ReturnType<typeof botVault>,
      tx: Transaction,
      scope: z.infer<typeof scopeSchema>,
    ) => Promise<T>,
    options: Readonly<{ write?: boolean }> = {},
  ) {
    const scope = scopeSchema.parse(requestedScope);
    // Reading masked metadata is allowed to any member; storing or deleting
    // credentials changes tenant configuration and requires owner or admin.
    const roleFilter = options.write ? sql`AND m.role IN ('owner', 'admin')` : sql``;
    return db.transaction(async (tx) => {
      const [row] = await tx.execute<{ id: string }>(sql`
        SELECT b.id FROM ap_bots b
        JOIN ap_tenant_members m ON m.tenant_id = b.tenant_id
        JOIN ap_auth_user u ON u.id = m.user_id
        WHERE b.tenant_id = ${scope.tenantId} AND b.id = ${scope.botId}
          AND m.user_id = ${principal.userId} AND u.email_verified
          ${roleFilter}
        FOR SHARE OF b, m, u
      `);
      if (!row) throw new AuthorizationError("Bot is unavailable");
      if (!key) throw new Error("Vault configuration unavailable");
      return operation(botVault(tx, scope, key), tx, scope);
    });
  }

  return {
    list(scope: z.input<typeof scopeSchema>) {
      return authorized(scope, async (vault, tx, owner) => {
        const destinations = await tx.execute<{ id: string; external_key: string }>(sql`
          SELECT d.id, d.external_key FROM ap_destinations d
          JOIN ap_connections p ON (d.tenant_id, d.bot_id, d.connection_id) =
            (p.tenant_id, p.bot_id, p.id)
          WHERE d.tenant_id = ${owner.tenantId} AND d.bot_id = ${owner.botId}
            AND d.provider AND d.active AND p.active ORDER BY d.external_key, d.id
        `);
        return { entries: await vault.list(), destinations };
      });
    },

    async save(input: unknown) {
      const data = vaultSaveInput.parse(input);
      let entries;
      try {
        entries = parseAssignments(data.assignments);
      } catch {
        throw new InvalidVaultInput("Invalid KEY=VALUE assignments");
      }
      if (entries.size === 0 || entries.size > 100) {
        throw new InvalidVaultInput("Submit between one and 100 entries");
      }
      return authorized(
        data.scope,
        async (vault) => {
          // A transaction encloses all writes; individual saves use nested savepoints.
          // Sort the keys to avoid lock-order inversions during concurrent rotations.
          for (const name of [...entries.keys()].sort()) {
            await vault.save(name, entries.get(name)!, data.origin, data.access);
          }
          return { saved: entries.size };
        },
        { write: true },
      );
    },

    async remove(input: unknown) {
      const data = vaultRemoveInput.parse(input);
      return authorized(
        data.scope,
        async (vault) => {
          await vault.remove(data.name);
          return { status: "removed" };
        },
        { write: true },
      );
    },
  };
}
