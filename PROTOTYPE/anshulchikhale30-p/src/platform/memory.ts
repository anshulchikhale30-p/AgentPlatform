import { ConflictError, NotFoundError } from "./errors.ts";
import type {
  AttachmentCreate,
  ConnectionCreate,
  DestinationCreate,
  InteractionCreate,
  MessageAppend,
  PlatformStore,
  ScheduleCreate,
} from "./store.ts";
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

const key = (scope: BotScope) => `${scope.tenantId}:${scope.botId}`;

/**
 * Deterministic in-memory implementation used by unit and contract tests. It
 * enforces the same tenant/bot scoping, uniqueness and lifecycle rules as the
 * PostgreSQL adapter, without requiring a live database.
 */
export function memoryStore() {
  const connections = new Map<string, Connection>();
  const destinations = new Map<string, Destination>();
  const conversations = new Map<string, Conversation>();
  const messages = new Map<string, Message>();
  const aiConfigs = new Map<string, BotAiConfig>();
  const knowledgeEntries = new Map<string, Knowledge>();
  const schedules = new Map<string, Schedule>();
  const scheduleRuns = new Map<string, ScheduleRun>();
  const outbox = new Map<string, OutboxItem>();
  const cursors = new Map<string, string>();
  const receipts = new Set<string>();
  const interactions = new Map<string, Interaction>();
  const attachments = new Map<string, Attachment>();
  const tenantLimits = new Map<
    string,
    { maxActiveSchedules: number | null; minScheduleIntervalSeconds: number | null }
  >();
  const botSettings = new Map<string, BotSettings>();
  const tenantGrants = new Map<string, TenantGrants>();

  const ckey = (scope: BotScope, id: string) => `${key(scope)}:${id}`;
  const dkey = (scope: BotScope, connectionId: string) => `${key(scope)}:${connectionId}`;
  const convKey = (scope: BotScope, id: string) => `${key(scope)}:${id}`;
  const msgKey = (scope: BotScope, conversationId: string, id: string) =>
    `${key(scope)}:${conversationId}:${id}`;

  const store: PlatformStore & {
    setTenantScheduleLimits(
      tenantId: string,
      limits: { maxActiveSchedules: number | null; minScheduleIntervalSeconds: number | null },
    ): void;
    setBotSettings(settings: BotSettings): void;
    setTenantGrants(grants: TenantGrants & { tenantId: string }): void;
  } = {
    setTenantScheduleLimits(tenantId, limits) {
      tenantLimits.set(tenantId, { ...limits });
    },

    setBotSettings(settings) {
      botSettings.set(key(settings), { ...settings });
    },

    setTenantGrants(grants) {
      const { tenantId, ...rest } = grants;
      tenantGrants.set(tenantId, { ...rest });
    },

    async getBotSettings(scope) {
      return botSettings.get(key(scope)) ?? null;
    },

    async getTenantGrants(tenantId) {
      return (
        tenantGrants.get(tenantId) ?? {
          scheduleOverride: false,
          attachments: false,
          voiceInput: false,
          internet: false,
          maxActiveSchedules: null,
          minScheduleIntervalSeconds: null,
        }
      );
    },

    async createConnection(input: ConnectionCreate) {
      const id = ckey(input.scope, input.id);
      if (connections.has(id)) throw new ConflictError("Connection already exists");
      const connection: Connection = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id,
        adapter: input.adapter,
        externalIdentity: input.externalIdentity,
        label: input.label ?? null,
        credentialName: input.credentialName ?? null,
        status: input.status ?? "active",
        capabilities: { ...input.capabilities },
        replacedBy: null,
        createdAt: new Date(),
        revokedAt: null,
      };
      connections.set(id, connection);
      return connection;
    },

    async getConnection(scope, id) {
      return connections.get(ckey(scope, id)) ?? null;
    },

    async listConnections(scope) {
      return [...connections.values()].filter(
        (c) => c.tenantId === scope.tenantId && c.botId === scope.botId,
      );
    },

    async listActiveConnectionsByAdapter(adapter) {
      return [...connections.values()].filter(
        (c) => c.adapter === adapter && c.status === "active",
      );
    },

    async listActiveConnectionsByAdapterIdentity(adapter, externalIdentity) {
      return [...connections.values()].filter(
        (c) =>
          c.adapter === adapter && c.externalIdentity === externalIdentity && c.status === "active",
      );
    },

    async updateConnection(scope, id, patch) {
      const existing = connections.get(ckey(scope, id));
      if (!existing) throw new NotFoundError("Connection not found");
      const updated: Connection = { ...existing, ...patch };
      connections.set(ckey(scope, id), updated);
      return updated;
    },

    async revokeConnection(scope, id, at) {
      const existing = connections.get(ckey(scope, id));
      if (!existing) throw new NotFoundError("Connection not found");
      const updated: Connection = { ...existing, status: "revoked", revokedAt: at };
      connections.set(ckey(scope, id), updated);
      for (const destination of destinations.values()) {
        if (
          destination.tenantId === scope.tenantId &&
          destination.botId === scope.botId &&
          destination.connectionId === id
        ) {
          destinations.set(ckey(scope, destination.id), { ...destination, active: false });
        }
      }
      return updated;
    },

    async replaceConnection(scope, previousId, replacement, at) {
      const previous = connections.get(ckey(scope, previousId));
      if (!previous) throw new NotFoundError("Connection not found");
      if (connections.has(ckey(scope, replacement.id))) {
        throw new ConflictError("Replacement connection id already exists");
      }
      const next = await store.createConnection(replacement);
      const replaced: Connection = {
        ...previous,
        status: "replaced",
        revokedAt: at,
        replacedBy: next.id,
      };
      connections.set(ckey(scope, previousId), replaced);
      for (const destination of destinations.values()) {
        if (
          destination.tenantId === scope.tenantId &&
          destination.botId === scope.botId &&
          destination.connectionId === previousId
        ) {
          destinations.set(ckey(scope, destination.id), { ...destination, active: false });
        }
      }
      return { previous: replaced, replacement: next };
    },

    async createDestination(input: DestinationCreate) {
      const id = ckey(input.scope, input.id);
      if (destinations.has(id)) throw new ConflictError("Destination already exists");
      const destination: Destination = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id,
        connectionId: input.connectionId,
        externalKey: input.externalKey,
        provider: input.provider ?? false,
        active: input.active ?? true,
        createdAt: new Date(),
      };
      destinations.set(id, destination);
      return destination;
    },

    async getDestination(scope, id) {
      return destinations.get(ckey(scope, id)) ?? null;
    },

    async findDestination(scope, connectionId, externalKey) {
      return (
        [...destinations.values()].find(
          (d) =>
            d.tenantId === scope.tenantId &&
            d.botId === scope.botId &&
            d.connectionId === connectionId &&
            d.externalKey === externalKey,
        ) ?? null
      );
    },

    async listDestinations(scope, connectionId) {
      return [...destinations.values()].filter(
        (d) =>
          d.tenantId === scope.tenantId &&
          d.botId === scope.botId &&
          (connectionId === undefined || d.connectionId === connectionId),
      );
    },

    async setDestinationActive(scope, id, active) {
      const existing = destinations.get(ckey(scope, id));
      if (!existing) throw new NotFoundError("Destination not found");
      const updated = { ...existing, active };
      destinations.set(ckey(scope, id), updated);
      return updated;
    },

    async setDestinationProvider(scope, id, provider) {
      const existing = destinations.get(ckey(scope, id));
      if (!existing) throw new NotFoundError("Destination not found");
      const updated = { ...existing, provider };
      destinations.set(ckey(scope, id), updated);
      return updated;
    },

    async deleteDestination(scope, id) {
      destinations.delete(ckey(scope, id));
    },

    async findConversation(scope, destinationId, externalThread) {
      return (
        [...conversations.values()].find(
          (c) =>
            c.tenantId === scope.tenantId &&
            c.botId === scope.botId &&
            c.destinationId === destinationId &&
            c.externalThread === externalThread,
        ) ?? null
      );
    },

    async createConversation(input) {
      const conversation: Conversation = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id,
        destinationId: input.destinationId,
        externalThread: input.externalThread,
        createdAt: new Date(),
      };
      conversations.set(convKey(input.scope, input.id), conversation);
      return conversation;
    },

    async getConversation(scope, id) {
      return conversations.get(convKey(scope, id)) ?? null;
    },

    async listConversations(scope) {
      return [...conversations.values()].filter(
        (c) => c.tenantId === scope.tenantId && c.botId === scope.botId,
      );
    },

    async appendMessage(input: MessageAppend) {
      const existing = [...messages.values()].find(
        (m) =>
          m.tenantId === input.scope.tenantId &&
          m.botId === input.scope.botId &&
          m.conversationId === input.conversationId &&
          m.sourceEvent === input.sourceEvent,
      );
      if (existing) return existing;
      const message: Message = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        conversationId: input.conversationId,
        id: input.id,
        sourceEvent: input.sourceEvent,
        direction: input.direction,
        body: input.body,
        senderId: input.senderId ?? null,
        eventTime: input.eventTime,
        createdAt: new Date(),
      };
      messages.set(msgKey(input.scope, input.conversationId, input.id), message);
      return message;
    },

    async getMessage(scope, conversationId, id) {
      return messages.get(msgKey(scope, conversationId, id)) ?? null;
    },

    async listMessages(scope, conversationId, options) {
      return [...messages.values()]
        .filter(
          (m) =>
            m.tenantId === scope.tenantId &&
            m.botId === scope.botId &&
            m.conversationId === conversationId &&
            (options?.before === undefined || m.eventTime < options.before),
        )
        .sort((a, b) => a.eventTime.getTime() - b.eventTime.getTime())
        .slice(-(options?.limit ?? 100));
    },

    async searchMessages(scope, conversationId, query, options) {
      const trimmed = query.trim();
      if (!trimmed) return [];
      const phrase = trimmed.toLowerCase();
      const terms = phrase.split(/\s+/).filter(Boolean);
      const directed = new Map<string, number>();
      for (const m of messages.values()) {
        if (
          m.tenantId !== scope.tenantId ||
          m.botId !== scope.botId ||
          m.conversationId !== conversationId
        ) {
          continue;
        }
        const body = m.body.toLowerCase();
        let score = body.includes(phrase) ? 2 : 0;
        score += terms.filter((term) => body.includes(term)).length;
        if (score > 0) directed.set(m.id, score);
      }
      return [...directed.entries()]
        .map(([id, score]) => ({
          message: messages.get(msgKey(scope, conversationId, id))!,
          score,
        }))
        .filter((entry) => entry.message !== undefined)
        .sort(
          (a, b) =>
            b.score - a.score || a.message.eventTime.getTime() - b.message.eventTime.getTime(),
        )
        .slice(options?.offset ?? 0, (options?.offset ?? 0) + (options?.limit ?? 20))
        .map((entry) => entry.message);
    },

    async getBotAiConfig(scope) {
      return aiConfigs.get(key(scope)) ?? null;
    },

    async saveBotAiConfig(input) {
      aiConfigs.set(key(input), input);
      return input;
    },

    async deleteBotAiConfig(scope) {
      aiConfigs.delete(key(scope));
    },

    async addKnowledge(input) {
      const entry: Knowledge = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id,
        conversationId: input.conversationId,
        sourceMessageId: input.sourceMessageId,
        body: input.body,
        createdAt: new Date(),
      };
      knowledgeEntries.set(ckey(input.scope, input.id), entry);
      return entry;
    },

    async listKnowledge(scope) {
      return [...knowledgeEntries.values()].filter(
        (entry) => entry.tenantId === scope.tenantId && entry.botId === scope.botId,
      );
    },

    async createSchedule(input: ScheduleCreate) {
      const id = ckey(input.scope, input.id);
      if (schedules.has(id)) throw new ConflictError("Schedule already exists");
      const now = new Date();
      const schedule: Schedule = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id,
        kind: input.kind,
        prompt: input.prompt,
        timezone: input.timezone,
        hour: input.hour ?? null,
        minute: input.minute ?? null,
        weekday: input.weekday ?? null,
        dayOfMonth: input.dayOfMonth ?? null,
        month: input.month ?? null,
        intervalSeconds: input.intervalSeconds ?? null,
        runAt: input.runAt ?? null,
        nextRunAt: input.nextRunAt ?? null,
        active: input.active ?? true,
        createdAt: now,
        updatedAt: now,
      };
      schedules.set(id, schedule);
      return schedule;
    },

    async getSchedule(scope, id) {
      return schedules.get(ckey(scope, id)) ?? null;
    },

    async listSchedules(scope) {
      return [...schedules.values()].filter(
        (s) => s.tenantId === scope.tenantId && s.botId === scope.botId,
      );
    },

    async listDueSchedules(at) {
      return [...schedules.values()].filter(
        (s) => s.active && s.nextRunAt !== null && s.nextRunAt.getTime() <= at.getTime(),
      );
    },

    async updateSchedule(scope, id, patch) {
      const existing = schedules.get(ckey(scope, id));
      if (!existing) throw new NotFoundError("Schedule not found");
      const updated: Schedule = { ...existing, ...patch, updatedAt: new Date() };
      schedules.set(ckey(scope, id), updated);
      return updated;
    },

    async countActiveSchedules(scope) {
      return [...schedules.values()].filter(
        (s) => s.tenantId === scope.tenantId && s.botId === scope.botId && s.active,
      ).length;
    },

    async countActiveSchedulesDeployment() {
      return [...schedules.values()].filter((s) => s.active).length;
    },

    async withScheduleQuotaLock(_tenantId, fn) {
      return fn();
    },

    async createScheduleRun(input) {
      const existing = [...scheduleRuns.values()].find(
        (r) =>
          r.tenantId === input.scope.tenantId &&
          r.botId === input.scope.botId &&
          r.scheduleId === input.scheduleId &&
          r.dueAt.getTime() === input.dueAt.getTime(),
      );
      if (existing) return existing;
      const run: ScheduleRun = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id,
        scheduleId: input.scheduleId,
        dueAt: input.dueAt,
        status: "queued",
        taskId: null,
        failure: null,
        createdAt: new Date(),
      };
      scheduleRuns.set(ckey(input.scope, input.id), run);
      return run;
    },

    async listScheduleRuns(scope, scheduleId) {
      return [...scheduleRuns.values()]
        .filter(
          (r) =>
            r.tenantId === scope.tenantId && r.botId === scope.botId && r.scheduleId === scheduleId,
        )
        .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
    },

    async enqueueOutbox(input) {
      const existing = [...outbox.values()].find(
        (o) =>
          o.tenantId === input.scope.tenantId &&
          o.botId === input.scope.botId &&
          o.idempotencyKey === input.idempotencyKey,
      );
      if (existing) return existing;
      const now = new Date();
      const item: OutboxItem = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id,
        connectionId: input.connectionId,
        destinationId: input.destinationId,
        idempotencyKey: input.idempotencyKey,
        body: input.body,
        status: "pending",
        attempts: 0,
        maxAttempts: input.maxAttempts ?? 5,
        availableAt: input.availableAt ?? now,
        cause: input.cause ?? null,
        lastError: null,
        acceptedAt: null,
        confirmedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      outbox.set(ckey(input.scope, input.id), item);
      return item;
    },

    async getOutbox(scope, id) {
      return outbox.get(ckey(scope, id)) ?? null;
    },

    async listOutbox(scope) {
      return [...outbox.values()].filter(
        (o) => o.tenantId === scope.tenantId && o.botId === scope.botId,
      );
    },

    async listDueOutbox(at) {
      return [...outbox.values()].filter(
        (o) =>
          (o.status === "pending" || o.status === "retrying") &&
          o.availableAt.getTime() <= at.getTime(),
      );
    },

    async updateOutbox(scope, id, patch) {
      const existing = outbox.get(ckey(scope, id));
      if (!existing) throw new NotFoundError("Outbox item not found");
      const updated: OutboxItem = { ...existing, ...patch, updatedAt: new Date() };
      outbox.set(ckey(scope, id), updated);
      return updated;
    },

    async getEventCursor(scope, connectionId) {
      return cursors.get(dkey(scope, connectionId)) ?? null;
    },

    async setEventCursor(scope, connectionId, cursor) {
      cursors.set(dkey(scope, connectionId), cursor);
    },

    async recordEventReceipt(scope, connectionId, sourceEvent) {
      const id = `${dkey(scope, connectionId)}:${sourceEvent}`;
      if (receipts.has(id)) return false;
      receipts.add(id);
      return true;
    },

    async removeEventReceipt(scope, connectionId, sourceEvent) {
      receipts.delete(`${dkey(scope, connectionId)}:${sourceEvent}`);
    },

    async createInteraction(input: InteractionCreate) {
      const id = ckey(input.scope, input.id);
      if (interactions.has(id)) throw new ConflictError("Interaction already exists");
      const now = new Date();
      const interaction: Interaction = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id,
        originConversationId: input.originConversationId,
        originMessageId: input.originMessageId,
        category: input.category,
        summary: input.summary,
        status: "open",
        responderConnectionId: input.responderConnectionId ?? null,
        responderDestinationId: input.responderDestinationId ?? null,
        responseConversationId: null,
        responseMessageId: null,
        dispatchStatus: "pending",
        failure: null,
        createdAt: now,
        updatedAt: now,
      };
      interactions.set(id, interaction);
      return interaction;
    },

    async getInteraction(scope, id) {
      return interactions.get(ckey(scope, id)) ?? null;
    },

    async listInteractions(scope) {
      return [...interactions.values()].filter(
        (i) => i.tenantId === scope.tenantId && i.botId === scope.botId,
      );
    },

    async updateInteraction(scope, id, patch) {
      const existing = interactions.get(ckey(scope, id));
      if (!existing) throw new NotFoundError("Interaction not found");
      const updated: Interaction = { ...existing, ...patch, updatedAt: new Date() };
      interactions.set(ckey(scope, id), updated);
      return updated;
    },

    async createAttachment(input: AttachmentCreate) {
      const id = ckey(input.scope, input.id);
      if (attachments.has(id)) throw new ConflictError("Attachment already exists");
      const attachment: Attachment = {
        tenantId: input.scope.tenantId,
        botId: input.scope.botId,
        id: input.id,
        conversationId: input.conversationId,
        messageId: input.messageId ?? null,
        filename: input.filename,
        mimeType: input.mimeType,
        byteSize: input.byteSize,
        content: input.content ?? null,
        externalRef: input.externalRef ?? null,
        retained: input.retained ?? false,
        expiresAt: input.expiresAt ?? null,
        createdAt: new Date(),
      };
      attachments.set(id, attachment);
      return attachment;
    },

    async getAttachment(scope, id) {
      return attachments.get(ckey(scope, id)) ?? null;
    },

    async listAttachments(scope, conversationId) {
      return [...attachments.values()].filter(
        (a) =>
          a.tenantId === scope.tenantId &&
          a.botId === scope.botId &&
          a.conversationId === conversationId,
      );
    },

    async deleteAttachment(scope, id) {
      attachments.delete(ckey(scope, id));
    },

    async getTenantScheduleLimits(tenantId) {
      return (
        tenantLimits.get(tenantId) ?? {
          maxActiveSchedules: null,
          minScheduleIntervalSeconds: null,
        }
      );
    },
  };

  return store;
}

export type MemoryStore = ReturnType<typeof memoryStore>;
