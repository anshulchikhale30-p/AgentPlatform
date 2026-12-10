import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; notNull: false; default: false }>({
  dataType: () => "bytea",
});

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
    context: text("context"),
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
    label: text("label"),
    credentialName: text("credential_name"),
    status: text("status").notNull().default("pending"),
    capabilities: jsonb("capabilities").notNull().default({}),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    replacedBy: uuid("replaced_by"),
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

export const botAiConfig = pgTable(
  "ap_bot_ai_config",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    baseUrl: text("base_url").notNull(),
    model: text("model"),
    apiKeyCiphertext: text("api_key_ciphertext"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId] }),
    foreignKey({ columns: [t.tenantId, t.botId], foreignColumns: [bots.tenantId, bots.id] }),
  ],
);

export const interactions = pgTable(
  "ap_interactions",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    id: uuid("id").notNull(),
    originConversationId: uuid("origin_conversation_id").notNull(),
    originMessageId: uuid("origin_message_id").notNull(),
    category: text("category").notNull(),
    summary: text("summary").notNull(),
    status: text("status").notNull().default("open"),
    responderConnectionId: uuid("responder_connection_id"),
    responderDestinationId: uuid("responder_destination_id"),
    responseConversationId: uuid("response_conversation_id"),
    responseMessageId: uuid("response_message_id"),
    dispatchStatus: text("dispatch_status").notNull().default("pending"),
    failure: text("failure"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.botId, t.originConversationId],
      foreignColumns: [conversations.tenantId, conversations.botId, conversations.id],
    }),
  ],
);

export const schedules = pgTable(
  "ap_schedules",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    id: uuid("id").notNull(),
    kind: text("kind").notNull(),
    prompt: text("prompt").notNull(),
    timezone: text("timezone").notNull(),
    hour: integer("hour"),
    minute: integer("minute"),
    weekday: integer("weekday"),
    dayOfMonth: integer("day_of_month"),
    month: integer("month"),
    intervalSeconds: integer("interval_seconds"),
    runAt: timestamp("run_at", { withTimezone: true }),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.id] }),
    foreignKey({ columns: [t.tenantId, t.botId], foreignColumns: [bots.tenantId, bots.id] }),
  ],
);

export const scheduleRuns = pgTable(
  "ap_schedule_runs",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    id: uuid("id").notNull(),
    scheduleId: uuid("schedule_id").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("queued"),
    taskId: uuid("task_id"),
    failure: text("failure"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.botId, t.scheduleId],
      foreignColumns: [schedules.tenantId, schedules.botId, schedules.id],
    }),
    unique().on(t.tenantId, t.botId, t.scheduleId, t.dueAt),
  ],
);

export const outbox = pgTable(
  "ap_outbox",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    id: uuid("id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    destinationId: uuid("destination_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    body: text("body").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    cause: text("cause"),
    lastError: text("last_error"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.id] }),
    unique().on(t.tenantId, t.botId, t.idempotencyKey),
    foreignKey({
      columns: [t.tenantId, t.botId, t.connectionId],
      foreignColumns: [connections.tenantId, connections.botId, connections.id],
    }),
  ],
);

export const eventCursors = pgTable(
  "ap_event_cursors",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    cursor: text("cursor").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.connectionId] }),
    foreignKey({
      columns: [t.tenantId, t.botId, t.connectionId],
      foreignColumns: [connections.tenantId, connections.botId, connections.id],
    }),
  ],
);

export const eventReceipts = pgTable(
  "ap_event_receipts",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    sourceEvent: text("source_event").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.connectionId, t.sourceEvent] }),
    foreignKey({
      columns: [t.tenantId, t.botId, t.connectionId],
      foreignColumns: [connections.tenantId, connections.botId, connections.id],
    }),
  ],
);

export const attachments = pgTable(
  "ap_attachments",
  {
    tenantId: uuid("tenant_id").notNull(),
    botId: uuid("bot_id").notNull(),
    id: uuid("id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    messageId: uuid("message_id"),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    content: bytea("content"),
    externalRef: text("external_ref"),
    retained: boolean("retained").notNull().default(false),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.botId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.botId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.botId, conversations.id],
    }),
  ],
);
