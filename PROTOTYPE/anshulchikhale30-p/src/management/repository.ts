import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import { manageVault } from "./vault.ts";
import {
  authorization,
  AuthorizationError,
  tenantRoleSchema,
  type Principal,
} from "../auth/authorization.ts";

export class ManagementConflict extends Error {}
export class ManagementNotFound extends Error {}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type MemberRow = { user_id: string; role: string };

/** Lock every membership row for a tenant before changing owner invariants. */
function lockMembers(tx: Transaction, tenantId: string) {
  return tx.execute<MemberRow>(sql`
    SELECT user_id, role FROM ap_tenant_members
    WHERE tenant_id = ${tenantId} ORDER BY user_id FOR UPDATE
  `);
}

function ownerCount(members: readonly MemberRow[]) {
  return members.filter((member) => member.role === "owner").length;
}

export const botSettings = z
  .object({
    name: z.string().trim().min(1).max(200),
    systemPrompt: z.string().max(50000).nullable(),
    requireMention: z.boolean(),
    attachments: z.boolean(),
    voiceInput: z.boolean(),
    internet: z.boolean(),
  })
  .strict();
export const capabilitySettings = z
  .object({
    scheduleOverride: z.boolean(),
    attachments: z.boolean(),
    voiceInput: z.boolean(),
    internet: z.boolean(),
  })
  .strict();
export const directoryFilter = z
  .object({
    search: z.string().trim().max(200),
    tenantId: z.uuid().optional(),
    page: z.number().int().min(1).max(100000),
    pageSize: z.number().int().min(1).max(100),
  })
  .strict();
export const memberAddInput = z
  .object({
    email: z.email().trim().max(320),
    role: tenantRoleSchema.default("member"),
  })
  .strict();
export const memberRoleInput = z.object({ role: tenantRoleSchema }).strict();

type Bot = {
  id: string;
  name: string;
  system_prompt: string | null;
  require_mention: boolean;
  attachments: boolean;
  voice_input: boolean;
  internet: boolean;
  effective_attachments: boolean;
  effective_voice_input: boolean;
  effective_internet: boolean;
};

export function managementRepository(db: Database, principal: Principal) {
  const access = authorization(db, principal);
  const userId = principal.userId;
  const member = (tenantId: string) => sql`EXISTS (
    SELECT 1 FROM ap_tenant_members m JOIN ap_auth_user u ON u.id = m.user_id
    WHERE m.tenant_id = ${tenantId} AND m.user_id = ${userId} AND u.email_verified
  )`;
  const admin = sql`EXISTS (
    SELECT 1 FROM ap_platform_admins a JOIN ap_auth_user u ON u.id = a.user_id
    WHERE a.user_id = ${userId} AND u.email_verified
  )`;
  const effective = sql`b.id, b.name, b.system_prompt, b.require_mention,
    b.attachments, b.voice_input, b.internet,
    (b.attachments AND g.attachments) AS effective_attachments,
    (b.voice_input AND g.voice_input) AS effective_voice_input,
    (b.internet AND g.internet) AS effective_internet`;

  return {
    ...access,
    vault: manageVault(db, principal, process.env.AGENT_VAULT_KEY),
    async listBots(requestedTenant: string) {
      const tenantId = await access.requireTenant(requestedTenant);
      return db.execute<Bot>(sql`
        SELECT ${effective} FROM ap_bots b JOIN ap_tenant_grants g ON g.tenant_id = b.tenant_id
        WHERE b.tenant_id = ${tenantId} AND ${member(tenantId)}
        ORDER BY b.name, b.id
      `);
    },

    async saveBot(requestedTenant: string, requestedBot: string | null, input: unknown) {
      const tenantId = z.uuid().parse(requestedTenant);
      const botId = requestedBot === null ? randomUUID() : z.uuid().parse(requestedBot);
      const settings = botSettings.parse(input);
      const permitted = sql`
        (NOT ${settings.attachments} OR g.attachments)
        AND (NOT ${settings.voiceInput} OR g.voice_input)
        AND (NOT ${settings.internet} OR g.internet)
      `;
      // Lock the membership/grants rows so a concurrent revocation cannot race the write.
      return db.transaction(async (tx) => {
        const [grant] = await tx.execute<{ tenant_id: string }>(sql`
          SELECT g.tenant_id FROM ap_tenant_grants g
          JOIN ap_tenant_members m ON m.tenant_id = g.tenant_id
          JOIN ap_auth_user u ON u.id = m.user_id
          WHERE g.tenant_id = ${tenantId} AND m.user_id = ${userId}
            AND m.role IN ('owner', 'admin')
            AND u.email_verified AND ${permitted} FOR SHARE OF g, m, u
        `);
        if (!grant) throw new AuthorizationError("Tenant or requested capability is unavailable");
        if (requestedBot === null) {
          await tx.execute(sql`
            INSERT INTO ap_bots (tenant_id, id, name, system_prompt, require_mention,
              attachments, voice_input, internet)
            VALUES (${tenantId}, ${botId}, ${settings.name}, ${settings.systemPrompt},
              ${settings.requireMention}, ${settings.attachments}, ${settings.voiceInput},
              ${settings.internet})
          `);
        } else {
          const changed = await tx.execute<{ id: string }>(sql`
            UPDATE ap_bots SET name = ${settings.name}, system_prompt = ${settings.systemPrompt},
              require_mention = ${settings.requireMention}, attachments = ${settings.attachments},
              voice_input = ${settings.voiceInput}, internet = ${settings.internet}
            WHERE tenant_id = ${tenantId} AND id = ${botId} RETURNING id
          `);
          if (changed.length !== 1) throw new AuthorizationError("Bot is unavailable");
        }
        const [bot] = await tx.execute<Bot>(sql`
          SELECT ${effective} FROM ap_bots b JOIN ap_tenant_grants g ON g.tenant_id = b.tenant_id
          WHERE b.tenant_id = ${tenantId} AND b.id = ${botId}
        `);
        return bot;
      });
    },

    async listMembers(requestedTenant: string) {
      const tenantId = await access.requireTenant(requestedTenant);
      return db.execute<{
        userId: string;
        name: string;
        email: string;
        role: string;
        joinedAt: string;
      }>(sql`
        SELECT m.user_id AS "userId", u.name, u.email, m.role, u.created_at AS "joinedAt"
        FROM ap_tenant_members m JOIN ap_auth_user u ON u.id = m.user_id
        WHERE m.tenant_id = ${tenantId}
        ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
          u.name, m.user_id
      `);
    },

    async addMember(requestedTenant: string, input: unknown) {
      const parsed = memberAddInput.parse(input);
      const tenantId = await access.requireOwner(requestedTenant);
      return db.transaction(async (tx) => {
        await lockMembers(tx, tenantId);
        const [user] = await tx.execute<{ id: string }>(sql`
          SELECT id FROM ap_auth_user
          WHERE lower(email) = lower(${parsed.email}) AND email_verified
        `);
        if (!user) throw new ManagementNotFound("No verified user with that email");
        const [existing] = await tx.execute<{ role: string }>(sql`
          SELECT role FROM ap_tenant_members
          WHERE tenant_id = ${tenantId} AND user_id = ${user.id}
        `);
        if (existing) throw new ManagementConflict("That user is already a member");
        await tx.execute(sql`
          INSERT INTO ap_tenant_members (tenant_id, user_id, role)
          VALUES (${tenantId}, ${user.id}, ${parsed.role})
        `);
        return { userId: user.id, role: parsed.role };
      });
    },

    async updateMemberRole(requestedTenant: string, requestedUser: string, input: unknown) {
      const parsed = memberRoleInput.parse(input);
      const target = z.string().min(1).max(200).parse(requestedUser);
      const tenantId = await access.requireOwner(requestedTenant);
      return db.transaction(async (tx) => {
        const members = await lockMembers(tx, tenantId);
        const current = members.find((member) => member.user_id === target);
        if (!current) throw new ManagementNotFound("Member not found");
        if (current.role === "owner" && parsed.role !== "owner" && ownerCount(members) === 1) {
          throw new ManagementConflict("A tenant must keep at least one owner");
        }
        await tx.execute(sql`
          UPDATE ap_tenant_members SET role = ${parsed.role}
          WHERE tenant_id = ${tenantId} AND user_id = ${target}
        `);
        return { userId: target, role: parsed.role };
      });
    },

    async removeMember(requestedTenant: string, requestedUser: string) {
      const target = z.string().min(1).max(200).parse(requestedUser);
      const tenantId = await access.requireOwner(requestedTenant);
      return db.transaction(async (tx) => {
        const members = await lockMembers(tx, tenantId);
        const current = members.find((member) => member.user_id === target);
        if (!current) throw new ManagementNotFound("Member not found");
        if (current.role === "owner" && ownerCount(members) === 1) {
          throw new ManagementConflict("A tenant must keep at least one owner");
        }
        await tx.execute(sql`
          DELETE FROM ap_tenant_members WHERE tenant_id = ${tenantId} AND user_id = ${target}
        `);
        await tx.execute(sql`
          DELETE FROM ap_tenant_registrations
          WHERE tenant_id = ${tenantId} AND user_id = ${target}
        `);
        return { removed: target };
      });
    },

    async listAdminTenants() {
      await access.requirePlatformAdmin();
      return db.execute<{
        id: string;
        name: string;
        schedule_override: boolean;
        attachments: boolean;
        voice_input: boolean;
        internet: boolean;
      }>(sql`
        SELECT t.id, t.name, g.schedule_override, g.attachments, g.voice_input, g.internet
        FROM ap_tenants t JOIN ap_tenant_grants g ON g.tenant_id = t.id
        WHERE ${admin} ORDER BY t.name, t.id
      `);
    },

    async setGrants(requestedTenant: string, input: unknown) {
      const tenantId = z.uuid().parse(requestedTenant);
      const grants = capabilitySettings.parse(input);
      const rows = await db.execute<{ tenant_id: string }>(sql`
        UPDATE ap_tenant_grants SET schedule_override = ${grants.scheduleOverride},
          attachments = ${grants.attachments}, voice_input = ${grants.voiceInput},
          internet = ${grants.internet}
        WHERE tenant_id = ${tenantId} AND ${admin} RETURNING tenant_id
      `);
      if (rows.length !== 1) throw new AuthorizationError("Grant update is not authorized");
    },

    async directory(input: unknown) {
      await access.requirePlatformAdmin();
      const filter = directoryFilter.parse(input);
      const search = "%" + filter.search.replace(/[\\%_]/g, (value) => "\\" + value) + "%";
      const where = sql`${admin} AND (
        u.name ILIKE ${search} OR u.email ILIKE ${search}
      ) AND (
        ${filter.tenantId ?? null}::uuid IS NULL OR EXISTS (
          SELECT 1 FROM ap_tenant_members m
          WHERE m.user_id = u.id AND m.tenant_id = ${filter.tenantId ?? null}::uuid
        )
      )`;
      const offset = (filter.page - 1) * filter.pageSize;
      return db.transaction(async (tx) => {
        const [count] = await tx.execute<{ count: number }>(sql`
          SELECT count(*)::int AS count FROM ap_auth_user u WHERE ${where}
        `);
        const rows = await tx.execute<{
          id: string;
          name: string;
          email: string;
          email_verified: boolean;
          created_at: string;
          platform_admin: boolean;
          tenants: { id: string; name: string; role: string }[];
        }>(sql`
          SELECT u.id, u.name, u.email, u.email_verified, u.created_at,
            EXISTS (SELECT 1 FROM ap_platform_admins a WHERE a.user_id = u.id) AS platform_admin,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'role', m.role)
              ORDER BY t.name, t.id) FROM ap_tenant_members m JOIN ap_tenants t ON t.id = m.tenant_id
              WHERE m.user_id = u.id), '[]'::jsonb) AS tenants
          FROM ap_auth_user u WHERE ${where}
          ORDER BY u.created_at, u.id LIMIT ${filter.pageSize} OFFSET ${offset}
        `);
        return {
          total: count.count,
          page: filter.page,
          pageSize: filter.pageSize,
          rows: Array.from(rows),
          visibleEmails: [...new Set(rows.map((row) => row.email).filter(Boolean))],
        };
      });
    },
  };
}
