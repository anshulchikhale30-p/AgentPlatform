import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import type { BotScope } from "../db/conversation-repository.ts";
import type { createAuth } from "./auth.ts";

export type Principal = Readonly<{ userId: string }>;

export const tenantRoles = ["owner", "admin", "member"] as const;
export type TenantRole = (typeof tenantRoles)[number];
export const tenantRoleSchema = z.enum(tenantRoles);

/** Roles allowed to change tenant configuration. `member` is read-only. */
export const managerRoles: readonly TenantRole[] = ["owner", "admin"];

export class AuthorizationError extends Error {}

export async function requirePrincipal(auth: ReturnType<typeof createAuth>, headers: Headers) {
  const session = await auth.api.getSession({ headers });
  if (!session?.user.emailVerified) throw new AuthorizationError("Verified session required");
  return { userId: session.user.id } satisfies Principal;
}

// The principal is obtained only from requirePrincipal or an authorized internal service.
export function authorization(db: Database, principal: Principal) {
  const userId = z.string().min(1).parse(principal.userId);
  return {
    async requirePlatformAdmin() {
      const [row] = await db.execute<{ user_id: string }>(sql`
        SELECT a.user_id FROM ap_platform_admins a JOIN ap_auth_user u ON u.id = a.user_id
        WHERE a.user_id = ${userId} AND u.email_verified
      `);
      if (!row) throw new AuthorizationError("Platform administration is not authorized");
    },

    async requireTenant(tenantId: string) {
      const [row] = await db.execute<{ tenant_id: string }>(sql`
        SELECT m.tenant_id FROM ap_tenant_members m JOIN ap_auth_user u ON u.id = m.user_id
        WHERE m.user_id = ${userId} AND m.tenant_id = ${z.uuid().parse(tenantId)}
          AND u.email_verified
      `);
      if (!row) throw new AuthorizationError("Tenant is unavailable in execution scope");
      return row.tenant_id;
    },

    /**
     * Require one of the supplied tenant roles. Role is read from the same
     * locked-by-verified-user check as `requireTenant`, never from client input.
     */
    async requireTenantRole(tenantId: string, roles: readonly TenantRole[]) {
      const [row] = await db.execute<{ role: TenantRole }>(sql`
        SELECT m.role FROM ap_tenant_members m JOIN ap_auth_user u ON u.id = m.user_id
        WHERE m.user_id = ${userId} AND m.tenant_id = ${z.uuid().parse(tenantId)}
          AND u.email_verified
      `);
      if (!row || !roles.includes(row.role)) {
        throw new AuthorizationError("Tenant role is not authorized");
      }
      return row.role;
    },

    /** `owner` and `admin` may change bots, vault entries and connections. */
    async requireManager(tenantId: string) {
      return this.requireTenantRole(tenantId, managerRoles);
    },

    /** Only `owner` may add, remove or re-role tenant members. */
    async requireOwner(tenantId: string) {
      return this.requireTenantRole(tenantId, ["owner"]);
    },

    async requireBot(request: BotScope) {
      const tenantId = z.uuid().parse(request.tenantId);
      const botId = z.uuid().parse(request.botId);
      const [row] = await db.execute<{ id: string }>(sql`
        SELECT b.id FROM ap_bots b
        JOIN ap_tenant_members m ON m.tenant_id = b.tenant_id
        JOIN ap_auth_user u ON u.id = m.user_id
        WHERE b.tenant_id = ${tenantId} AND b.id = ${botId}
          AND m.user_id = ${userId} AND u.email_verified
      `);
      if (!row) throw new AuthorizationError("Bot is unavailable in execution scope");
      return { tenantId, botId };
    },

    async registerTenant(requestedName: string) {
      const name = z.string().trim().min(1).max(200).parse(requestedName);
      return db.transaction(async (tx) => {
        const [verified] = await tx.execute<{ id: string }>(sql`
          SELECT id FROM ap_auth_user WHERE id = ${userId} AND email_verified FOR UPDATE
        `);
        if (!verified) throw new AuthorizationError("Verified session required");
        const [existing] = await tx.execute<{ tenant_id: string }>(sql`
          SELECT tenant_id FROM ap_tenant_registrations WHERE user_id = ${userId}
        `);
        if (existing) return existing.tenant_id;
        const tenantId = randomUUID();
        await tx.execute(sql`INSERT INTO ap_tenants (id, name) VALUES (${tenantId}, ${name})`);
        await tx.execute(sql`
          INSERT INTO ap_tenant_members (tenant_id, user_id, role) VALUES (${tenantId}, ${userId}, 'owner')
        `);
        await tx.execute(sql`
          INSERT INTO ap_tenant_registrations (user_id, tenant_id) VALUES (${userId}, ${tenantId})
        `);
        await tx.execute(sql`INSERT INTO ap_tenant_grants (tenant_id) VALUES (${tenantId})`);
        return tenantId;
      });
    },

    async listTenants() {
      return db.execute<{ id: string; name: string; role: string }>(sql`
        SELECT t.id, t.name, m.role FROM ap_tenants t
        JOIN ap_tenant_members m ON m.tenant_id = t.id
        JOIN ap_auth_user u ON u.id = m.user_id
        WHERE m.user_id = ${userId} AND u.email_verified ORDER BY t.name, t.id
      `);
    },
  };
}
