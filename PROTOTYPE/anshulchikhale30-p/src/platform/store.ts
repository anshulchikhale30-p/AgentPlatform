import type {
  Attachment,
  BotAiConfig,
  BotScope,
  BotSettings,
  Connection,
  Conversation,
  Destination,
  Interaction,
  Knowledge,
  Message,
  OutboxItem,
  Schedule,
  ScheduleRun,
  TenantGrants,
} from "./types.ts";

export type ConnectionCreate = Readonly<{
  scope: BotScope;
  id: string;
  adapter: string;
  externalIdentity: string;
  label?: string | null;
  credentialName?: string | null;
  capabilities: Connection["capabilities"];
  status?: Connection["status"];
}>;

export type DestinationCreate = Readonly<{
  scope: BotScope;
  id: string;
  connectionId: string;
  externalKey: string;
  provider?: boolean;
  active?: boolean;
}>;

export type MessageAppend = Readonly<{
  scope: BotScope;
  conversationId: string;
  id: string;
  sourceEvent: string;
  direction: Message["direction"];
  body: string;
  senderId?: string | null;
  eventTime: Date;
}>;

export type ScheduleCreate = Readonly<{
  scope: BotScope;
  id: string;
  kind: Schedule["kind"];
  prompt: string;
  timezone: string;
  hour?: number | null;
  minute?: number | null;
  weekday?: number | null;
  dayOfMonth?: number | null;
  month?: number | null;
  intervalSeconds?: number | null;
  runAt?: Date | null;
  nextRunAt?: Date | null;
  active?: boolean;
}>;

export type InteractionCreate = Readonly<{
  scope: BotScope;
  id: string;
  originConversationId: string;
  originMessageId: string;
  category: string;
  summary: string;
  responderConnectionId?: string | null;
  responderDestinationId?: string | null;
}>;

export type AttachmentCreate = Readonly<{
  scope: BotScope;
  id: string;
  conversationId: string;
  messageId?: string | null;
  filename: string;
  mimeType: string;
  byteSize: number;
  content?: Uint8Array | null;
  externalRef?: string | null;
  retained?: boolean;
  expiresAt?: Date | null;
}>;

/**
 * The persistence boundary. Every method takes or derives the owning tenant and
 * bot scope; there is no unscoped cross-tenant query in the application.
 */
export interface PlatformStore {
  getBotSettings(scope: BotScope): Promise<BotSettings | null>;
  getTenantGrants(tenantId: string): Promise<TenantGrants>;
  createConnection(input: ConnectionCreate): Promise<Connection>;
  getConnection(scope: BotScope, id: string): Promise<Connection | null>;
  listConnections(scope: BotScope): Promise<Connection[]>;
  /** Active connections for one adapter, used by tenant-aware webhook routing. */
  listActiveConnectionsByAdapter(adapter: string): Promise<Connection[]>;
  /** Active connections matching a verified adapter + provider identity. */
  listActiveConnectionsByAdapterIdentity(
    adapter: string,
    externalIdentity: string,
  ): Promise<Connection[]>;
  updateConnection(
    scope: BotScope,
    id: string,
    patch: Partial<Pick<Connection, "label" | "credentialName" | "capabilities" | "status">>,
  ): Promise<Connection>;
  revokeConnection(scope: BotScope, id: string, at: Date): Promise<Connection>;
  replaceConnection(
    scope: BotScope,
    previousId: string,
    replacement: ConnectionCreate,
    at: Date,
  ): Promise<{ previous: Connection; replacement: Connection }>;

  createDestination(input: DestinationCreate): Promise<Destination>;
  getDestination(scope: BotScope, id: string): Promise<Destination | null>;
  findDestination(
    scope: BotScope,
    connectionId: string,
    externalKey: string,
  ): Promise<Destination | null>;
  listDestinations(scope: BotScope, connectionId?: string): Promise<Destination[]>;
  setDestinationActive(scope: BotScope, id: string, active: boolean): Promise<Destination>;
  setDestinationProvider(scope: BotScope, id: string, provider: boolean): Promise<Destination>;
  deleteDestination(scope: BotScope, id: string): Promise<void>;

  findConversation(
    scope: BotScope,
    destinationId: string,
    externalThread: string,
  ): Promise<Conversation | null>;
  createConversation(
    input: Readonly<{
      scope: BotScope;
      id: string;
      destinationId: string;
      externalThread: string;
    }>,
  ): Promise<Conversation>;
  getConversation(scope: BotScope, id: string): Promise<Conversation | null>;
  listConversations(scope: BotScope): Promise<Conversation[]>;

  appendMessage(input: MessageAppend): Promise<Message>;
  getMessage(scope: BotScope, conversationId: string, id: string): Promise<Message | null>;
  listMessages(
    scope: BotScope,
    conversationId: string,
    options?: { before?: Date; limit?: number },
  ): Promise<Message[]>;
  searchMessages(
    scope: BotScope,
    conversationId: string,
    query: string,
    options?: { limit?: number; offset?: number },
  ): Promise<Message[]>;

  getBotAiConfig(scope: BotScope): Promise<BotAiConfig | null>;
  saveBotAiConfig(input: BotAiConfig): Promise<BotAiConfig>;
  deleteBotAiConfig(scope: BotScope): Promise<void>;

  addKnowledge(
    input: Readonly<{
      scope: BotScope;
      id: string;
      conversationId: string;
      sourceMessageId: string;
      body: string;
    }>,
  ): Promise<Knowledge>;
  listKnowledge(scope: BotScope): Promise<Knowledge[]>;

  createSchedule(input: ScheduleCreate): Promise<Schedule>;
  getSchedule(scope: BotScope, id: string): Promise<Schedule | null>;
  listSchedules(scope: BotScope): Promise<Schedule[]>;
  listDueSchedules(at: Date): Promise<Schedule[]>;
  updateSchedule(
    scope: BotScope,
    id: string,
    patch: Partial<Pick<Schedule, "prompt" | "timezone" | "nextRunAt" | "active" | "runAt">>,
  ): Promise<Schedule>;
  countActiveSchedules(scope: BotScope): Promise<number>;
  countActiveSchedulesDeployment(): Promise<number>;
  /**
   * Serialize schedule-quota mutations for a tenant. The PostgreSQL adapter
   * holds a transaction-scoped advisory lock so concurrent creations cannot
   * exceed the per-bot or deployment limits.
   */
  withScheduleQuotaLock<T>(tenantId: string, fn: () => Promise<T>): Promise<T>;
  createScheduleRun(
    input: Readonly<{
      scope: BotScope;
      id: string;
      scheduleId: string;
      dueAt: Date;
    }>,
  ): Promise<ScheduleRun>;
  listScheduleRuns(scope: BotScope, scheduleId: string): Promise<ScheduleRun[]>;

  enqueueOutbox(
    input: Readonly<{
      scope: BotScope;
      id: string;
      connectionId: string;
      destinationId: string;
      idempotencyKey: string;
      body: string;
      cause?: string | null;
      availableAt?: Date;
      maxAttempts?: number;
    }>,
  ): Promise<OutboxItem>;
  getOutbox(scope: BotScope, id: string): Promise<OutboxItem | null>;
  listOutbox(scope: BotScope): Promise<OutboxItem[]>;
  listDueOutbox(at: Date): Promise<OutboxItem[]>;
  updateOutbox(
    scope: BotScope,
    id: string,
    patch: Partial<
      Pick<
        OutboxItem,
        "status" | "attempts" | "availableAt" | "lastError" | "acceptedAt" | "confirmedAt"
      >
    >,
  ): Promise<OutboxItem>;

  getEventCursor(scope: BotScope, connectionId: string): Promise<string | null>;
  setEventCursor(scope: BotScope, connectionId: string, cursor: string, at: Date): Promise<void>;
  recordEventReceipt(
    scope: BotScope,
    connectionId: string,
    sourceEvent: string,
    at: Date,
  ): Promise<boolean>;
  removeEventReceipt(scope: BotScope, connectionId: string, sourceEvent: string): Promise<void>;

  createInteraction(input: InteractionCreate): Promise<Interaction>;
  getInteraction(scope: BotScope, id: string): Promise<Interaction | null>;
  listInteractions(scope: BotScope): Promise<Interaction[]>;
  updateInteraction(
    scope: BotScope,
    id: string,
    patch: Partial<
      Pick<
        Interaction,
        | "status"
        | "dispatchStatus"
        | "failure"
        | "responderConnectionId"
        | "responderDestinationId"
        | "responseConversationId"
        | "responseMessageId"
      >
    >,
    at: Date,
  ): Promise<Interaction>;

  createAttachment(input: AttachmentCreate): Promise<Attachment>;
  getAttachment(scope: BotScope, id: string): Promise<Attachment | null>;
  listAttachments(scope: BotScope, conversationId: string): Promise<Attachment[]>;
  deleteAttachment(scope: BotScope, id: string): Promise<void>;

  getTenantScheduleLimits(tenantId: string): Promise<{
    maxActiveSchedules: number | null;
    minScheduleIntervalSeconds: number | null;
  }>;
}
