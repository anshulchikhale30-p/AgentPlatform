// Database tables (Drizzle). Every row has a tenant id; bot-owned rows also have a bot id.
// Scope values are always set by our code from the verified connection, never by the AI.
import { sql } from "drizzle-orm";
import { boolean, customType, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** Optional features a platform admin grants to a tenant (all off by default). */
export type TenantGrants = { attachments?: boolean; voiceInput?: boolean; internet?: boolean; scheduleOverrides?: boolean };

export const tenants = pgTable("tenants", {
  id: id(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  grants: jsonb("grants").$type<TenantGrants>().notNull().default({}),
  createdAt: createdAt(),
});

// A logical bot: owns its settings, instructions, context and history.
export const bots = pgTable(
  "bots",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    systemInstructions: text("system_instructions"),
    timezone: text("timezone").notNull().default("UTC"),
    // Per-bot toggles (spec §7.3). A feature works only if the tenant grant is also on.
    requireMention: boolean("require_mention").notNull().default(true),
    attachmentsEnabled: boolean("attachments_enabled").notNull().default(false),
    voiceInputEnabled: boolean("voice_input_enabled").notNull().default(false), // used once voice input exists
    internetAccess: boolean("internet_access").notNull().default(false), // used once web tools exist
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("bots_tenant_slug").on(t.tenantId, t.slug)],
);

// A provider-owned platform identity (e.g. a Discord app) connected to one bot.
export const connections = pgTable(
  "connections",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    botId: uuid("bot_id").notNull().references(() => bots.id),
    platform: text("platform").notNull(), // discord | whatsapp | web
    adapterName: text("adapter_name").notNull(), // Chat SDK adapter key
    externalIdentity: text("external_identity").notNull(), // e.g. Discord application id
    credentialRef: text("credential_ref").notNull(), // where the secret lives, never the secret
    status: text("status").notNull().default("active"), // active | revoked | replaced
    capabilities: jsonb("capabilities").$type<Record<string, boolean>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("connections_platform_identity").on(t.platform, t.externalIdentity)],
);

// Channels linked to a bot. role=provider is where handoffs go: a team group, or a
// one-to-one chat with a staff member where groups are unavailable (e.g. WhatsApp).
export const destinations = pgTable(
  "destinations",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    botId: uuid("bot_id").notNull().references(() => bots.id),
    connectionId: uuid("connection_id").notNull().references(() => connections.id),
    externalId: text("external_id").notNull(), // Chat SDK channel id, e.g. discord:<guild>:<channel>
    role: text("role").notNull().default("member"), // provider = the team's group or a staff member's DM
    label: text("label"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("destinations_conn_external").on(t.connectionId, t.externalId)],
);

// A person on a platform, scoped to one connection (platform ids are not global).
export const participants = pgTable(
  "participants",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    botId: uuid("bot_id").notNull().references(() => bots.id),
    connectionId: uuid("connection_id").notNull().references(() => connections.id),
    externalId: text("external_id").notNull(),
    displayName: text("display_name"),
    blocked: boolean("blocked").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("participants_conn_external").on(t.connectionId, t.externalId)],
);

// One conversation per DM, channel or thread. Never mixed with another.
export const conversations = pgTable(
  "conversations",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    botId: uuid("bot_id").notNull().references(() => bots.id),
    connectionId: uuid("connection_id").notNull().references(() => connections.id),
    platform: text("platform").notNull(),
    adapterThreadId: text("adapter_thread_id").notNull(), // Chat SDK thread id, e.g. discord:guild:channel
    kind: text("kind").notNull(), // dm | group | provider_group
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("conversations_conn_thread").on(t.connectionId, t.adapterThreadId)],
);

// Every message, in and out. `search` is a full-text index for search_conversation_history.
export const messages = pgTable(
  "messages",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    botId: uuid("bot_id").notNull().references(() => bots.id),
    conversationId: uuid("conversation_id").notNull().references(() => conversations.id),
    role: text("role").notNull(), // user | agent | provider | system
    participantId: uuid("participant_id").references(() => participants.id),
    externalMessageId: text("external_message_id"), // unique per conversation = duplicate guard
    replyToExternalId: text("reply_to_external_id"),
    text: text("text").notNull(),
    search: tsvector("search").generatedAlwaysAs(sql`to_tsvector('english', coalesce(text, ''))`),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("messages_conversation_time").on(t.conversationId, t.sentAt),
    index("messages_search").using("gin", t.search),
    uniqueIndex("messages_conv_external").on(t.conversationId, t.externalMessageId),
  ],
);

// Context the bot keeps. shared = bot-level, reused in every conversation (only providers can
// add it); conversation = kept only for one conversation. There is no per-person memory.
export const botContext = pgTable(
  "bot_context",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    botId: uuid("bot_id").notNull().references(() => bots.id),
    scope: text("scope").notNull(), // shared | conversation
    conversationId: uuid("conversation_id").references(() => conversations.id), // set when scope = conversation
    content: text("content").notNull(),
    sourceMessageId: uuid("source_message_id").references(() => messages.id),
    interactionId: uuid("interaction_id"),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    active: boolean("active").notNull().default(true), // false = retired with `forget`
    search: tsvector("search").generatedAlwaysAs(sql`to_tsvector('english', coalesce(content, ''))`),
    createdAt: createdAt(),
  },
  (t) => [index("bot_context_scope").on(t.tenantId, t.botId, t.scope, t.active), index("bot_context_search").using("gin", t.search)],
);

// A question handed to the provider team, linked to where it came from (spec §5.4).
export const interactions = pgTable(
  "interactions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    botId: uuid("bot_id").notNull().references(() => bots.id),
    originConversationId: uuid("origin_conversation_id").notNull().references(() => conversations.id),
    originAdapterThreadId: text("origin_adapter_thread_id").notNull(),
    requesterId: uuid("requester_id").notNull().references(() => participants.id),
    summary: text("summary").notNull(), // short question, not a copied transcript
    sharedContext: text("shared_context"), // only what the team needs
    status: text("status").notNull().default("open"), // open | response_received | resolved | cancelled
    providerAdapterThreadId: text("provider_adapter_thread_id"), // team destination it was posted to
    providerMessageId: text("provider_message_id"), // the posted message, for reference
    response: text("response"),
    responderExternalId: text("responder_external_id"),
    createdAt: createdAt(),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("interactions_bot_status").on(t.tenantId, t.botId, t.status),
    index("interactions_provider_destination").on(t.providerAdapterThreadId),
  ],
);

// ---------- Dashboard sign-in (Better Auth) and roles ----------
// Better Auth's own tables, mapped to plural names. Platform admins come from the
// PLATFORM_ADMIN_EMAILS deployment setting; tenant roles from tenant_members.

export const authUsers = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authSessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authAccounts = pgTable("accounts", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authVerifications = pgTable("verifications", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Who may manage a tenant. Keyed by email so an admin can add someone before their
// first sign-in; Google verifies the email at sign-in.
export const tenantMembers = pgTable(
  "tenant_members",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    email: text("email").notNull(), // lowercase
    role: text("role").notNull().default("admin"), // owner | admin | member (member: view and chat only)
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("tenant_members_tenant_email").on(t.tenantId, t.email)],
);

// Named secrets for one bot, encrypted at rest (AES-256-GCM, key from VAULT_KEY). Values are
// never returned to the browser or the AI; a trusted request executor will resolve them.
// destinationIds = null: usable in every conversation; otherwise only in those destinations.
export const botSecrets = pgTable(
  "bot_secrets",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    botId: uuid("bot_id").notNull().references(() => bots.id),
    name: text("name").notNull(),
    ciphertext: text("ciphertext").notNull(), // base64(iv | tag | encrypted value)
    destinationIds: jsonb("destination_ids").$type<string[] | null>(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("bot_secrets_bot_name").on(t.botId, t.name)],
);
