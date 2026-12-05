import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const tenants = pgTable("ap_tenants", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

export const bots = pgTable(
  "ap_bots",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    id: uuid("id").notNull(),
    name: text("name").notNull(),
    systemPrompt: text("system_prompt"),
    requireMention: boolean("require_mention").notNull().default(true),
    attachments: boolean("attachments").notNull().default(false),
    voiceInput: boolean("voice_input").notNull().default(false),
    internet: boolean("internet").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const connections = pgTable(
  "ap_connections",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    id: uuid("id").notNull(),
    name: text("name").notNull(),
    adapter: text("adapter").notNull(),
    externalIdentity: text("external_identity").notNull(),
    credentialsCiphertext: text("credentials_ciphertext"),
    active: boolean("active").notNull().default(false),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.id] }),
    foreignKey({ columns: [t.tenantId, t.botId], foreignColumns: [bots.tenantId, bots.id] }),
  ],
);

export const destinations = pgTable(
  "ap_destinations",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    id: uuid("id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    externalKey: text("external_key").notNull(),
    provider: boolean("provider").notNull().default(false),
    active: boolean("active").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.botId, t.connectionId],
      foreignColumns: [connections.tenantId, connections.botId, connections.id],
    }),
    unique().on(t.tenantId, t.botId, t.connectionId, t.externalKey),
  ],
);

export const conversations = pgTable(
  "ap_conversations",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    id: uuid("id").notNull(),
    destinationId: uuid("destination_id").notNull(),
    externalThread: text("external_thread").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.botId, t.destinationId],
      foreignColumns: [destinations.tenantId, destinations.botId, destinations.id],
    }),
    unique().on(t.tenantId, t.botId, t.destinationId, t.externalThread),
  ],
);

export const messages = pgTable(
  "ap_messages",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    id: uuid("id").notNull(),
    sourceEvent: text("source_event").notNull(),
    direction: text("direction", { enum: ["incoming", "agent", "application"] }).notNull(),
    body: text("body").notNull(),
    senderId: text("sender_id"),
    eventTime: timestamp("event_time", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.conversationId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.botId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.botId, conversations.id],
    }),
    unique().on(t.tenantId, t.botId, t.conversationId, t.sourceEvent),
    check("ap_message_direction", sql`${t.direction} in ('incoming', 'agent', 'application')`),
    index("ap_message_search").using("gin", sql`to_tsvector('simple', ${t.body})`),
    index("ap_message_history").on(t.tenantId, t.botId, t.conversationId, t.eventTime, t.id),
  ],
);

export const knowledge = pgTable(
  "ap_knowledge",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    id: uuid("id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    sourceMessageId: uuid("source_message_id").notNull(),
    body: text("body").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.botId, t.conversationId, t.sourceMessageId],
      foreignColumns: [messages.tenantId, messages.botId, messages.conversationId, messages.id],
    }),
  ],
);
