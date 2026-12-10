// Dashboard sign-in with Better Auth (Google OAuth/OIDC), plus who-may-do-what.
// Used by the web server (sign-in, dashboard APIs) and the EVE server (web chat's getUser).
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq, sql } from "drizzle-orm";
import { platformAdminEmails, publicUrl } from "./config.js";
import { db, schema } from "./db/client.js";

function createAuth() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  return betterAuth({
    baseURL: publicUrl(),
    secret: process.env.BETTER_AUTH_SECRET,
    trustedOrigins: [publicUrl()],
    database: drizzleAdapter(db(), {
      provider: "pg",
      schema: { user: schema.authUsers, session: schema.authSessions, account: schema.authAccounts, verification: schema.authVerifications },
    }),
    socialProviders: clientId && clientSecret ? { google: { clientId, clientSecret } } : {},
    // Local testing only (browser tests with seeded accounts); never set in a deployment.
    emailAndPassword: { enabled: process.env.AUTH_DEV_PASSWORD_LOGIN === "true" },
  });
}

let instance: ReturnType<typeof createAuth> | undefined;
/** Created on first use, because eve also loads this module at build time. */
export function getAuth() {
  instance ??= createAuth();
  return instance;
}

export interface Viewer {
  userId: string;
  email: string;
  name: string;
  image: string | null;
  isPlatformAdmin: boolean;
  memberships: { tenantId: string; tenantName: string; role: string }[];
}

/** The signed-in person for a request, with their roles; null if not signed in. */
export async function viewerFromHeaders(headers: Headers): Promise<Viewer | null> {
  const session = await getAuth().api.getSession({ headers });
  if (!session) return null;
  const email = session.user.email.toLowerCase();
  const memberships = await db()
    .select({ tenantId: schema.tenantMembers.tenantId, tenantName: schema.tenants.name, role: schema.tenantMembers.role })
    .from(schema.tenantMembers)
    .innerJoin(schema.tenants, eq(schema.tenants.id, schema.tenantMembers.tenantId))
    .where(sql`lower(${schema.tenantMembers.email}) = ${email}`);
  return {
    userId: session.user.id,
    email,
    name: session.user.name,
    image: session.user.image ?? null,
    isPlatformAdmin: platformAdminEmails().has(email),
    memberships,
  };
}

export type Role = "owner" | "admin" | "member";
const rank: Record<Role, number> = { member: 1, admin: 2, owner: 3 };

/** The viewer's role in a tenant (platform admins act as owner everywhere); null = no access. */
export function roleIn(viewer: Viewer, tenantId: string): Role | null {
  if (viewer.isPlatformAdmin) return "owner";
  const m = viewer.memberships.find((x) => x.tenantId === tenantId);
  return m && m.role in rank ? (m.role as Role) : null;
}

/** True if the viewer has at least `min` in the tenant. Members only view and chat. */
export function hasRole(viewer: Viewer, tenantId: string, min: Role): boolean {
  const r = roleIn(viewer, tenantId);
  return r !== null && rank[r] >= rank[min];
}

/** Web chat's getUser: the signed-in dashboard user, from the session cookie. */
export async function webChatUser(request: Request): Promise<{ id: string; name?: string } | null> {
  const session = await getAuth().api.getSession({ headers: request.headers });
  return session ? { id: session.user.id, name: session.user.name } : null;
}
