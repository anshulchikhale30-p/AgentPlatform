import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { z } from "zod";
import { configuredDatabase, type Database } from "../db/client.ts";
import * as schema from "./schema.ts";

const configuration = z
  .object({
    baseURL: z.url(),
    secret: z.string().min(32),
    googleClientId: z.string().min(1),
    googleClientSecret: z.string().min(1),
  })
  .strict();

export function authOptions(db: Database, input: z.input<typeof configuration>) {
  const config = configuration.parse(input);
  const base = new URL(config.baseURL);
  if (
    (base.protocol !== "https:" && !(base.protocol === "http:" && base.hostname === "localhost")) ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash
  ) {
    throw new Error("Authentication requires a configured HTTPS origin or localhost");
  }
  return {
    database: drizzleAdapter(db, { provider: "pg", schema }),
    baseURL: base.origin,
    secret: config.secret,
    trustedOrigins: [base.origin],
    socialProviders: {
      google: { clientId: config.googleClientId, clientSecret: config.googleClientSecret },
    },
    emailAndPassword: { enabled: process.env.AP_E2E_AUTH === "1" },
    rateLimit: { enabled: process.env.AP_E2E_AUTH !== "1" },
    account: { encryptOAuthTokens: true, accountLinking: { enabled: false } },
  };
}

export function createAuth(db: Database, config: z.input<typeof configuration>) {
  return betterAuth(authOptions(db, config));
}

let instance: ReturnType<typeof createAuth> | undefined;

export function configuredAuth() {
  if (instance) return instance;
  const {
    DATABASE_URL,
    BETTER_AUTH_URL,
    BETTER_AUTH_SECRET,
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
  } = process.env;
  if (
    !DATABASE_URL ||
    !BETTER_AUTH_URL ||
    !BETTER_AUTH_SECRET ||
    !GOOGLE_CLIENT_ID ||
    !GOOGLE_CLIENT_SECRET
  ) {
    throw new Error("Authentication is not configured");
  }
  const config = configuration.parse({
    baseURL: BETTER_AUTH_URL,
    secret: BETTER_AUTH_SECRET,
    googleClientId: GOOGLE_CLIENT_ID,
    googleClientSecret: GOOGLE_CLIENT_SECRET,
  });
  instance = createAuth(configuredDatabase(), config);
  return instance;
}
