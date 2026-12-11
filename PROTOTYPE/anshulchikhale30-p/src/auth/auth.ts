import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { genericOAuth } from "better-auth/plugins";
import { z } from "zod";
import { configuredDatabase, type Database } from "../db/client.ts";
import * as schema from "./schema.ts";

const configuration = z
  .object({
    baseURL: z.url(),
    secret: z.string().min(32),
    googleClientId: z.string().min(1),
    googleClientSecret: z.string().min(1),
    /**
     * OIDC discovery document for the Google-compatible provider. Production
     * leaves this unset so the built-in Google provider keeps its fixed
     * endpoints. Local and CI runs point it at an OIDC test provider.
     */
    googleDiscoveryUrl: z.url().optional(),
  })
  .strict();

type Configuration = z.infer<typeof configuration>;

/**
 * The built-in Google provider has fixed Google endpoints and cannot be
 * pointed at a local relying party. When a discovery URL is configured we
 * register the same `google` provider through the generic OIDC plugin instead:
 * discovery supplies the endpoints and JWKS, ID tokens are verified, and
 * `email_verified` maps onto the authorization checks. Production keeps the
 * built-in provider so behaviour and performance are unchanged.
 */
function googleProvider(config: Configuration) {
  if (!config.googleDiscoveryUrl) {
    return {
      socialProviders: {
        google: { clientId: config.googleClientId, clientSecret: config.googleClientSecret },
      },
    };
  }
  return {
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: "google",
            name: "Google",
            discoveryUrl: config.googleDiscoveryUrl,
            clientId: config.googleClientId,
            clientSecret: config.googleClientSecret,
            scopes: ["openid", "email", "profile"],
            prompt: "select_account",
            // Reject unsigned or wrongly-issued ID tokens. Discovery must
            // provide an issuer and JWKS, otherwise the provider is skipped.
            requireIdTokenVerification: true,
            // Google has no RP-initiated logout endpoint. Signing out clears
            // the Better Auth session; no provider round-trip is required.
            disableProviderLogout: true,
          },
        ],
      }),
    ],
  };
}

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
    ...googleProvider(config),
    emailAndPassword: { enabled: process.env.AP_E2E_AUTH === "1" },
    rateLimit: { enabled: process.env.AP_E2E_AUTH !== "1" },
    account: { encryptOAuthTokens: true, accountLinking: { enabled: false } },
    // Sessions expire after a week and are refreshed at most once a day.
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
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
    GOOGLE_OIDC_DISCOVERY_URL,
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
    googleDiscoveryUrl: GOOGLE_OIDC_DISCOVERY_URL || undefined,
  });
  instance = createAuth(configuredDatabase(), config);
  return instance;
}
