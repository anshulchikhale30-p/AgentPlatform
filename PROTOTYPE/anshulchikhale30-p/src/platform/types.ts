import { z } from "zod";

/** Tenant and logical-bot ownership keys. Every platform record carries both. */
export type BotScope = Readonly<{ tenantId: string; botId: string }>;

export const botScopeSchema = z
  .object({ tenantId: z.uuid(), botId: z.uuid() })
  .strict() satisfies z.ZodType<BotScope>;

export const adapterIds = ["web", "discord", "whatsapp"] as const;
export type AdapterId = (typeof adapterIds)[number] | (string & {});

/**
 * Capabilities are reported by each registered adapter and copied onto a
 * connection when it is verified. Never infer a capability that the adapter
 * does not advertise.
 */
export const adapterCapabilitiesSchema = z
  .object({
    directMessages: z.boolean(),
    groupMessages: z.boolean(),
    mentions: z.boolean(),
    replies: z.boolean(),
    threads: z.boolean(),
    fullMessageSubscription: z.boolean(),
    edits: z.boolean(),
    reactions: z.boolean(),
    attachments: z.boolean(),
    outboundInitiation: z.boolean(),
    deliveryReceipts: z.boolean(),
    dynamicCredentials: z.boolean(),
  })
  .strict();
export type AdapterCapabilities = z.infer<typeof adapterCapabilitiesSchema>;

export const connectionStatusSchema = z.enum(["pending", "active", "revoked", "replaced"]);
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>;

export type Connection = Readonly<{
  tenantId: string;
  botId: string;
  id: string;
  adapter: AdapterId;
  externalIdentity: string;
  label: string | null;
  credentialName: string | null;
  status: ConnectionStatus;
  capabilities: AdapterCapabilities;
  replacedBy: string | null;
  createdAt: Date;
  revokedAt: Date | null;
}>;

export type Destination = Readonly<{
  tenantId: string;
  botId: string;
  id: string;
  connectionId: string;
  externalKey: string;
  provider: boolean;
  active: boolean;
  createdAt: Date;
}>;

export type Conversation = Readonly<{
  tenantId: string;
  botId: string;
  id: string;
  destinationId: string;
  externalThread: string;
  createdAt: Date;
}>;

export type MessageDirection = "incoming" | "agent" | "application";

export type Message = Readonly<{
  tenantId: string;
  botId: string;
  conversationId: string;
  id: string;
  sourceEvent: string;
  direction: MessageDirection;
  body: string;
  /** Backend-only routing metadata. Never projected to the agent. */
  senderId: string | null;
  eventTime: Date;
  createdAt: Date;
}>;

export type Knowledge = Readonly<{
  tenantId: string;
  botId: string;
  id: string;
  conversationId: string;
  sourceMessageId: string;
  body: string;
  createdAt: Date;
}>;

export type BotSettings = Readonly<{
  tenantId: string;
  botId: string;
  name: string;
  systemPrompt: string | null;
  context: string | null;
  requireMention: boolean;
  attachments: boolean;
  voiceInput: boolean;
  internet: boolean;
}>;

export type TenantGrants = Readonly<{
  scheduleOverride: boolean;
  attachments: boolean;
  voiceInput: boolean;
  internet: boolean;
  maxActiveSchedules: number | null;
  minScheduleIntervalSeconds: number | null;
}>;

export type BotAiConfig = Readonly<{
  tenantId: string;
  botId: string;
  baseUrl: string;
  model: string | null;
  apiKeyCiphertext: string | null;
  updatedAt: Date;
}>;

/** Effective AI configuration supplied to the shared EVE runtime. */
export type EffectiveAiConfig = Readonly<{
  source: "bot" | "shared";
  baseUrl: string;
  model: string | null;
  apiKey: string | null;
}>;

export const scheduleKindSchema = z.enum([
  "once",
  "daily",
  "weekly",
  "monthly",
  "yearly",
  "interval",
  "event",
]);
export type ScheduleKind = z.infer<typeof scheduleKindSchema>;

export type Schedule = Readonly<{
  tenantId: string;
  botId: string;
  id: string;
  kind: ScheduleKind;
  prompt: string;
  timezone: string;
  hour: number | null;
  minute: number | null;
  weekday: number | null;
  dayOfMonth: number | null;
  month: number | null;
  intervalSeconds: number | null;
  runAt: Date | null;
  nextRunAt: Date | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}>;

export type ScheduleRunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export type ScheduleRun = Readonly<{
  tenantId: string;
  botId: string;
  id: string;
  scheduleId: string;
  dueAt: Date;
  status: ScheduleRunStatus;
  taskId: string | null;
  failure: string | null;
  createdAt: Date;
}>;

export type OutboxStatus = "pending" | "retrying" | "accepted" | "confirmed" | "failed";

export type OutboxItem = Readonly<{
  tenantId: string;
  botId: string;
  id: string;
  connectionId: string;
  destinationId: string;
  idempotencyKey: string;
  body: string;
  status: OutboxStatus;
  attempts: number;
  maxAttempts: number;
  availableAt: Date;
  cause: string | null;
  lastError: string | null;
  acceptedAt: Date | null;
  confirmedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}>;

export type InteractionStatus =
  | "open"
  | "waiting-for-response"
  | "response-received"
  | "resumed"
  | "resolved"
  | "closed"
  | "cancelled";

export type DispatchStatus = "pending" | "accepted" | "confirmed" | "failed";

export type Interaction = Readonly<{
  tenantId: string;
  botId: string;
  id: string;
  originConversationId: string;
  originMessageId: string;
  category: string;
  summary: string;
  status: InteractionStatus;
  responderConnectionId: string | null;
  responderDestinationId: string | null;
  responseConversationId: string | null;
  responseMessageId: string | null;
  dispatchStatus: DispatchStatus;
  failure: string | null;
  createdAt: Date;
  updatedAt: Date;
}>;

export type Attachment = Readonly<{
  tenantId: string;
  botId: string;
  id: string;
  conversationId: string;
  messageId: string | null;
  filename: string;
  mimeType: string;
  byteSize: number;
  content: Uint8Array | null;
  externalRef: string | null;
  retained: boolean;
  expiresAt: Date | null;
  createdAt: Date;
}>;

/** Normalized inbound content before canonical persistence and dispatch. */
export type InboundTurn = Readonly<{
  connectionId: string;
  adapter: AdapterId;
  externalIdentity: string;
  externalThread: string;
  externalMessageId: string;
  /** Backend-only external sender identity, scoped to the connection. */
  externalSenderId: string;
  destinationExternalKey: string;
  text: string;
  audio?: { mimeType: string; data: Uint8Array };
  attachments?: readonly InboundAttachment[];
  replyToExternalMessageId?: string | null;
  eventTime: Date;
  /** True when a group message directly mentions or replies to the bot. */
  mentionsBot: boolean;
  isDirectMessage: boolean;
}>;

export type InboundAttachment = Readonly<{
  filename: string;
  mimeType: string;
  data?: Uint8Array;
  externalRef?: string;
}>;

export type AdapterSendResult =
  | { status: "accepted"; externalMessageId?: string }
  | { status: "confirmed"; externalMessageId?: string }
  | { status: "failed"; error: string; transient: boolean };

/** A reply the gateway must persist and route back through the origin. */
export type AgentReply = Readonly<{
  conversationId: string;
  body: string;
  replyToMessageId?: string | null;
}>;

export type Clock = Readonly<{ now(): Date }>;

export const systemClock: Clock = { now: () => new Date() };
