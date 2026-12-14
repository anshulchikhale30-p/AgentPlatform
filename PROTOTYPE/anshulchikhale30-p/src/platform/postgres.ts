import { sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { NotFoundError } from "./errors.ts";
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
  AdapterCapabilities,
  Attachment,
  BotAiConfig,
  BotSettings,
  Connection,
  ConnectionStatus,
  Conversation,
  Destination,
  Interaction,
  InteractionStatus,
  Knowledge,
  Message,
  OutboxItem,
  OutboxStatus,
  Schedule,
  ScheduleKind,
  ScheduleRun,
  TenantGrants,
} from "./types.ts";

type Row = Record<string, unknown>;
const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const maybeDate = (value: unknown): Date | null => (value == null ? null : date(value));
const text = (value: unknown): string => String(value);
// postgres.js prepared parameters do not serialize Date instances, so bind ISO text.
const timestamp = (value: Date | null | undefined): string | null =>
  value == null ? null : value.toISOString();

function mapConnection(row: Row): Connection {
  return {
    tenantId: text(row.tenant_id),
    botId: text(row.bot_id),
    id: text(row.id),
    adapter: text(row.adapter),
    externalIdentity: text(row.external_identity),
    label: row.label == null ? null : text(row.label),
    credentialName: row.credential_name == null ? null : text(row.credential_name),
    status: text(row.status) as ConnectionStatus,
    capabilities: (row.capabilities ?? {}) as AdapterCapabilities,
    replacedBy: row.replaced_by == null ? null : text(row.replaced_by),
    createdAt: date(row.created_at),
    revokedAt: maybeDate(row.revoked_at),
  };
}

function mapDestination(row: Row): Destination {
  return {
    tenantId: text(row.tenant_id),
    botId: text(row.bot_id),
    id: text(row.id),
    connectionId: text(row.connection_id),
    externalKey: text(row.external_key),
    provider: Boolean(row.provider),
    active: Boolean(row.active),
    createdAt: date(row.created_at),
  };
}

function mapConversation(row: Row): Conversation {
  return {
    tenantId: text(row.tenant_id),
    botId: text(row.bot_id),
    id: text(row.id),
    destinationId: text(row.destination_id),
    externalThread: text(row.external_thread),
    createdAt: date(row.created_at),
  };
}

function mapMessage(row: Row): Message {
  return {
    tenantId: text(row.tenant_id),
    botId: text(row.bot_id),
    conversationId: text(row.conversation_id),
    id: text(row.id),
    sourceEvent: text(row.source_event),
    direction: text(row.direction) as Message["direction"],
    body: text(row.body),
    senderId: row.sender_id == null ? null : text(row.sender_id),
    eventTime: date(row.event_time),
    createdAt: date(row.created_at),
  };
}

function mapSchedule(row: Row): Schedule {
  const nullableNumber = (value: unknown) => (value == null ? null : Number(value));
  return {
    tenantId: text(row.tenant_id),
    botId: text(row.bot_id),
    id: text(row.id),
    kind: text(row.kind) as ScheduleKind,
    prompt: text(row.prompt),
    timezone: text(row.timezone),
    hour: nullableNumber(row.hour),
    minute: nullableNumber(row.minute),
    weekday: nullableNumber(row.weekday),
    dayOfMonth: nullableNumber(row.day_of_month),
    month: nullableNumber(row.month),
    intervalSeconds: nullableNumber(row.interval_seconds),
    runAt: maybeDate(row.run_at),
    nextRunAt: maybeDate(row.next_run_at),
    active: Boolean(row.active),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
  };
}

function mapOutbox(row: Row): OutboxItem {
  return {
    tenantId: text(row.tenant_id),
    botId: text(row.bot_id),
    id: text(row.id),
    connectionId: text(row.connection_id),
    destinationId: text(row.destination_id),
    idempotencyKey: text(row.idempotency_key),
    body: text(row.body),
    status: text(row.status) as OutboxStatus,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    availableAt: date(row.available_at),
    cause: row.cause == null ? null : text(row.cause),
    lastError: row.last_error == null ? null : text(row.last_error),
    acceptedAt: maybeDate(row.accepted_at),
    confirmedAt: maybeDate(row.confirmed_at),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
  };
}

function mapInteraction(row: Row): Interaction {
  return {
    tenantId: text(row.tenant_id),
    botId: text(row.bot_id),
    id: text(row.id),
    originConversationId: text(row.origin_conversation_id),
    originMessageId: text(row.origin_message_id),
    category: text(row.category),
    summary: text(row.summary),
    status: text(row.status) as InteractionStatus,
    responderConnectionId:
      row.responder_connection_id == null ? null : text(row.responder_connection_id),
    responderDestinationId:
      row.responder_destination_id == null ? null : text(row.responder_destination_id),
    responseConversationId:
      row.response_conversation_id == null ? null : text(row.response_conversation_id),
    responseMessageId: row.response_message_id == null ? null : text(row.response_message_id),
    dispatchStatus: text(row.dispatch_status) as Interaction["dispatchStatus"],
    failure: row.failure == null ? null : text(row.failure),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
  };
}

function mapAttachment(row: Row): Attachment {
  const content = row.content;
  return {
    tenantId: text(row.tenant_id),
    botId: text(row.bot_id),
    id: text(row.id),
    conversationId: text(row.conversation_id),
    messageId: row.message_id == null ? null : text(row.message_id),
    filename: text(row.filename),
    mimeType: text(row.mime_type),
    byteSize: Number(row.byte_size),
    content:
      content == null
        ? null
        : content instanceof Uint8Array
          ? content
          : new Uint8Array(content as ArrayBufferLike),
    externalRef: row.external_ref == null ? null : text(row.external_ref),
    retained: Boolean(row.retained),
    expiresAt: maybeDate(row.expires_at),
    createdAt: date(row.created_at),
  };
}

export function postgresStore(db: Database): PlatformStore {
  const rows = async <T extends Row>(query: ReturnType<typeof sql>): Promise<T[]> => {
    const result = await db.execute<T>(query);
    return [...result] as unknown as T[];
  };

  return {
    async getBotSettings(scope) {
      const [row] = await rows(sql`
        SELECT tenant_id, id, name, system_prompt, context, require_mention, attachments,
          voice_input, internet
        FROM ap_bots WHERE tenant_id = ${scope.tenantId} AND id = ${scope.botId}
      `);
      if (!row) return null;
      return {
        tenantId: text(row.tenant_id),
        botId: text(row.id),
        name: text(row.name),
        systemPrompt: row.system_prompt == null ? null : text(row.system_prompt),
        context: row.context == null ? null : text(row.context),
        requireMention: Boolean(row.require_mention),
        attachments: Boolean(row.attachments),
        voiceInput: Boolean(row.voice_input),
        internet: Boolean(row.internet),
      } satisfies BotSettings;
    },

    async getTenantGrants(tenantId) {
      const [row] = await rows(sql`
        SELECT schedule_override, attachments, voice_input, internet,
          max_active_schedules, min_schedule_interval_seconds
        FROM ap_tenant_grants WHERE tenant_id = ${tenantId}
      `);
      if (!row) {
        return {
          scheduleOverride: false,
          attachments: false,
          voiceInput: false,
          internet: false,
          maxActiveSchedules: null,
          minScheduleIntervalSeconds: null,
        } satisfies TenantGrants;
      }
      return {
        scheduleOverride: Boolean(row.schedule_override),
        attachments: Boolean(row.attachments),
        voiceInput: Boolean(row.voice_input),
        internet: Boolean(row.internet),
        maxActiveSchedules:
          row.max_active_schedules == null ? null : Number(row.max_active_schedules),
        minScheduleIntervalSeconds:
          row.min_schedule_interval_seconds == null
            ? null
            : Number(row.min_schedule_interval_seconds),
      } satisfies TenantGrants;
    },

    async createConnection(input: ConnectionCreate) {
      const [row] = await rows(sql`
        INSERT INTO ap_connections (
          tenant_id, bot_id, id, name, adapter, external_identity, active, label, credential_name,
          status, capabilities
        ) VALUES (
          ${input.scope.tenantId}, ${input.scope.botId}, ${input.id}, ${input.label ?? input.adapter},
          ${input.adapter}, ${input.externalIdentity}, ${(input.status ?? "pending") === "active"},
          ${input.label ?? null}, ${input.credentialName ?? null},
          ${input.status ?? "pending"}, ${JSON.stringify(input.capabilities)}::jsonb
        ) RETURNING *
      `);
      return mapConnection(row!);
    },

    async getConnection(scope, id) {
      const [row] = await rows(sql`
        SELECT * FROM ap_connections
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
      `);
      return row ? mapConnection(row) : null;
    },

    async listConnections(scope) {
      const result = await rows(sql`
        SELECT * FROM ap_connections
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
        ORDER BY created_at, id
      `);
      return result.map(mapConnection);
    },

    async listActiveConnectionsByAdapter(adapter) {
      const result = await rows(sql`
        SELECT * FROM ap_connections
        WHERE adapter = ${adapter} AND status = 'active'
          AND active AND revoked_at IS NULL
        ORDER BY created_at, id
      `);
      return result.map(mapConnection);
    },

    async listActiveConnectionsByAdapterIdentity(adapter, externalIdentity) {
      const result = await rows(sql`
        SELECT * FROM ap_connections
        WHERE adapter = ${adapter} AND external_identity = ${externalIdentity}
          AND status = 'active' AND active AND revoked_at IS NULL
        ORDER BY created_at, id
      `);
      return result.map(mapConnection);
    },

    async updateConnection(scope, id, patch) {
      const [row] = await rows(sql`
        UPDATE ap_connections SET
          label = COALESCE(${patch.label ?? null}, label),
          credential_name = COALESCE(${patch.credentialName ?? null}, credential_name),
          capabilities = COALESCE(${patch.capabilities ? JSON.stringify(patch.capabilities) : null}::jsonb, capabilities),
          status = COALESCE(${patch.status ?? null}, status),
          active = CASE WHEN ${patch.status ?? null} = 'active' THEN true
            WHEN ${patch.status ?? null} IN ('revoked', 'replaced', 'pending') THEN false
            ELSE active END
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
        RETURNING *
      `);
      if (!row) throw new NotFoundError("Connection not found");
      return mapConnection(row);
    },

    async revokeConnection(scope, id, at) {
      const [row] = await rows(sql`
        UPDATE ap_connections SET status = 'revoked', active = false, revoked_at = ${timestamp(at)}
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
        RETURNING *
      `);
      if (!row) throw new NotFoundError("Connection not found");
      await db.execute(sql`
        UPDATE ap_destinations SET active = false
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND connection_id = ${id}
      `);
      return mapConnection(row);
    },

    async replaceConnection(scope, previousId, replacement, at) {
      const previous = await this.getConnection(scope, previousId);
      if (!previous) throw new NotFoundError("Connection not found");
      const next = await this.createConnection(replacement);
      const [row] = await rows(sql`
        UPDATE ap_connections SET status = 'replaced', active = false, revoked_at = ${timestamp(at)},
          replaced_by = ${next.id}
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${previousId}
        RETURNING *
      `);
      await db.execute(sql`
        UPDATE ap_destinations SET active = false
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
          AND connection_id = ${previousId}
      `);
      return { previous: mapConnection(row!), replacement: next };
    },

    async createDestination(input: DestinationCreate) {
      const [row] = await rows(sql`
        INSERT INTO ap_destinations (
          tenant_id, bot_id, id, connection_id, external_key, provider, active
        ) VALUES (
          ${input.scope.tenantId}, ${input.scope.botId}, ${input.id}, ${input.connectionId},
          ${input.externalKey}, ${input.provider ?? false}, ${input.active ?? true}
        ) RETURNING *
      `);
      return mapDestination(row!);
    },

    async getDestination(scope, id) {
      const [row] = await rows(sql`
        SELECT * FROM ap_destinations
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
      `);
      return row ? mapDestination(row) : null;
    },

    async findDestination(scope, connectionId, externalKey) {
      const [row] = await rows(sql`
        SELECT * FROM ap_destinations
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
          AND connection_id = ${connectionId} AND external_key = ${externalKey}
      `);
      return row ? mapDestination(row) : null;
    },

    async listDestinations(scope, connectionId) {
      const result = await rows(sql`
        SELECT * FROM ap_destinations
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
          AND (${connectionId ?? null}::uuid IS NULL OR connection_id = ${connectionId ?? null})
        ORDER BY created_at, id
      `);
      return result.map(mapDestination);
    },

    async setDestinationActive(scope, id, active) {
      const [row] = await rows(sql`
        UPDATE ap_destinations SET active = ${active}
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
        RETURNING *
      `);
      if (!row) throw new NotFoundError("Destination not found");
      return mapDestination(row);
    },

    async setDestinationProvider(scope, id, provider) {
      const [row] = await rows(sql`
        UPDATE ap_destinations SET provider = ${provider}
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
        RETURNING *
      `);
      if (!row) throw new NotFoundError("Destination not found");
      return mapDestination(row);
    },

    async deleteDestination(scope, id) {
      await db.execute(sql`
        DELETE FROM ap_destinations
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
      `);
    },

    async findConversation(scope, destinationId, externalThread) {
      const [row] = await rows(sql`
        SELECT * FROM ap_conversations
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
          AND destination_id = ${destinationId} AND external_thread = ${externalThread}
      `);
      return row ? mapConversation(row) : null;
    },

    async createConversation(input) {
      const [row] = await rows(sql`
        INSERT INTO ap_conversations (tenant_id, bot_id, id, destination_id, external_thread)
        VALUES (${input.scope.tenantId}, ${input.scope.botId}, ${input.id},
          ${input.destinationId}, ${input.externalThread})
        RETURNING *
      `);
      return mapConversation(row!);
    },

    async getConversation(scope, id) {
      const [row] = await rows(sql`
        SELECT * FROM ap_conversations
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
      `);
      return row ? mapConversation(row) : null;
    },

    async listConversations(scope) {
      const result = await rows(sql`
        SELECT * FROM ap_conversations
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
        ORDER BY created_at DESC, id
      `);
      return result.map(mapConversation);
    },

    async appendMessage(input: MessageAppend) {
      const [row] = await rows(sql`
        INSERT INTO ap_messages (
          tenant_id, bot_id, conversation_id, id, source_event, direction, body, sender_id, event_time
        ) VALUES (
          ${input.scope.tenantId}, ${input.scope.botId}, ${input.conversationId}, ${input.id},
          ${input.sourceEvent}, ${input.direction}, ${input.body}, ${input.senderId ?? null},
          ${timestamp(input.eventTime)}
        )
        ON CONFLICT (tenant_id, bot_id, conversation_id, source_event) DO UPDATE
          SET source_event = excluded.source_event
        RETURNING *
      `);
      return mapMessage(row!);
    },

    async getMessage(scope, conversationId, id) {
      const [row] = await rows(sql`
        SELECT * FROM ap_messages
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
          AND conversation_id = ${conversationId} AND id = ${id}
      `);
      return row ? mapMessage(row) : null;
    },

    async listMessages(scope, conversationId, options) {
      const limit = Math.min(Math.max(options?.limit ?? 100, 1), 200);
      const before = options?.before ?? null;
      const result = await rows(sql`
        SELECT * FROM (
          SELECT * FROM ap_messages
          WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
            AND conversation_id = ${conversationId}
            AND (${timestamp(before)}::timestamptz IS NULL OR event_time < ${timestamp(before)})
          ORDER BY event_time DESC, id DESC
          LIMIT ${limit}
        ) recent ORDER BY event_time ASC, id ASC
      `);
      return result.map(mapMessage);
    },

    async searchMessages(scope, conversationId, query, options) {
      const limit = Math.min(Math.max(options?.limit ?? 20, 1), 50);
      const offset = Math.max(options?.offset ?? 0, 0);
      const result = await rows(sql`
        SELECT * FROM ap_messages
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
          AND conversation_id = ${conversationId}
          AND to_tsvector('simple', body) @@ plainto_tsquery('simple', ${query})
        ORDER BY ts_rank(to_tsvector('simple', body), plainto_tsquery('simple', ${query})) DESC,
          event_time ASC, id ASC
        LIMIT ${limit} OFFSET ${offset}
      `);
      return result.map(mapMessage);
    },

    async getBotAiConfig(scope) {
      const [row] = await rows(sql`
        SELECT * FROM ap_bot_ai_config
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
      `);
      if (!row) return null;
      return {
        tenantId: text(row.tenant_id),
        botId: text(row.bot_id),
        baseUrl: text(row.base_url),
        model: row.model == null ? null : text(row.model),
        apiKeyCiphertext: row.api_key_ciphertext == null ? null : text(row.api_key_ciphertext),
        updatedAt: date(row.updated_at),
      } satisfies BotAiConfig;
    },

    async saveBotAiConfig(input) {
      const [row] = await rows(sql`
        INSERT INTO ap_bot_ai_config (
          tenant_id, bot_id, base_url, model, api_key_ciphertext, updated_at
        ) VALUES (${input.tenantId}, ${input.botId}, ${input.baseUrl}, ${input.model},
          ${input.apiKeyCiphertext}, now())
        ON CONFLICT (tenant_id, bot_id) DO UPDATE SET
          base_url = excluded.base_url, model = excluded.model,
          api_key_ciphertext = excluded.api_key_ciphertext, updated_at = now()
        RETURNING *
      `);
      const config = await this.getBotAiConfig({ tenantId: input.tenantId, botId: input.botId });
      return (
        config ?? {
          ...input,
          updatedAt: date(row!.updated_at),
        }
      );
    },

    async deleteBotAiConfig(scope) {
      await db.execute(sql`
        DELETE FROM ap_bot_ai_config
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
      `);
    },

    async addKnowledge(input) {
      const [row] = await rows(sql`
        INSERT INTO ap_knowledge (
          tenant_id, bot_id, id, conversation_id, source_message_id, body
        ) VALUES (${input.scope.tenantId}, ${input.scope.botId}, ${input.id},
          ${input.conversationId}, ${input.sourceMessageId}, ${input.body})
        RETURNING *
      `);
      return {
        tenantId: text(row!.tenant_id),
        botId: text(row!.bot_id),
        id: text(row!.id),
        conversationId: text(row!.conversation_id),
        sourceMessageId: text(row!.source_message_id),
        body: text(row!.body),
        createdAt: date(row!.created_at),
      } satisfies Knowledge;
    },

    async listKnowledge(scope) {
      const result = await rows(sql`
        SELECT * FROM ap_knowledge
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
        ORDER BY created_at, id
      `);
      return result.map((row): Knowledge => ({
        tenantId: text(row.tenant_id),
        botId: text(row.bot_id),
        id: text(row.id),
        conversationId: text(row.conversation_id),
        sourceMessageId: text(row.source_message_id),
        body: text(row.body),
        createdAt: date(row.created_at),
      }));
    },

    async createSchedule(input: ScheduleCreate) {
      const [row] = await rows(sql`
        INSERT INTO ap_schedules (
          tenant_id, bot_id, id, kind, prompt, timezone, hour, minute, weekday, day_of_month,
          month, interval_seconds, run_at, next_run_at, active
        ) VALUES (
          ${input.scope.tenantId}, ${input.scope.botId}, ${input.id}, ${input.kind},
          ${input.prompt}, ${input.timezone}, ${input.hour ?? null}, ${input.minute ?? null},
          ${input.weekday ?? null}, ${input.dayOfMonth ?? null}, ${input.month ?? null},
          ${input.intervalSeconds ?? null}, ${timestamp(input.runAt)}, ${timestamp(input.nextRunAt)},
          ${input.active ?? true}
        ) RETURNING *
      `);
      return mapSchedule(row!);
    },

    async getSchedule(scope, id) {
      const [row] = await rows(sql`
        SELECT * FROM ap_schedules
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
      `);
      return row ? mapSchedule(row) : null;
    },

    async listSchedules(scope) {
      const result = await rows(sql`
        SELECT * FROM ap_schedules
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
        ORDER BY created_at, id
      `);
      return result.map(mapSchedule);
    },

    async listDueSchedules(at) {
      const result = await rows(sql`
        SELECT * FROM ap_schedules
        WHERE active AND next_run_at IS NOT NULL AND next_run_at <= ${timestamp(at)}
        ORDER BY next_run_at, tenant_id, bot_id, id
        LIMIT 200
      `);
      return result.map(mapSchedule);
    },

    async updateSchedule(scope, id, patch) {
      const [row] = await rows(sql`
        UPDATE ap_schedules SET
          prompt = COALESCE(${patch.prompt ?? null}, prompt),
          timezone = COALESCE(${patch.timezone ?? null}, timezone),
          next_run_at = CASE WHEN ${Object.prototype.hasOwnProperty.call(patch, "nextRunAt")}
            THEN ${timestamp(patch.nextRunAt ?? null)} ELSE next_run_at END,
          run_at = COALESCE(${timestamp(patch.runAt ?? null)}, run_at),
          active = COALESCE(${patch.active ?? null}, active),
          updated_at = now()
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
        RETURNING *
      `);
      if (!row) throw new NotFoundError("Schedule not found");
      return mapSchedule(row);
    },

    async countActiveSchedules(scope) {
      const [row] = await rows(sql`
        SELECT count(*)::int AS count FROM ap_schedules
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND active
      `);
      return Number(row?.count ?? 0);
    },

    async countActiveSchedulesDeployment() {
      const [row] = await rows(sql`SELECT count(*)::int AS count FROM ap_schedules WHERE active`);
      return Number(row?.count ?? 0);
    },

    async withScheduleQuotaLock(tenantId, fn) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}))`);
        return fn();
      });
    },

    async createScheduleRun(input) {
      const [row] = await rows(sql`
        INSERT INTO ap_schedule_runs (tenant_id, bot_id, id, schedule_id, due_at)
        VALUES (${input.scope.tenantId}, ${input.scope.botId}, ${input.id},
          ${input.scheduleId}, ${timestamp(input.dueAt)})
        ON CONFLICT (tenant_id, bot_id, schedule_id, due_at) DO UPDATE
          SET due_at = excluded.due_at
        RETURNING *
      `);
      return {
        tenantId: text(row!.tenant_id),
        botId: text(row!.bot_id),
        id: text(row!.id),
        scheduleId: text(row!.schedule_id),
        dueAt: date(row!.due_at),
        status: text(row!.status) as ScheduleRun["status"],
        taskId: row!.task_id == null ? null : text(row!.task_id),
        failure: row!.failure == null ? null : text(row!.failure),
        createdAt: date(row!.created_at),
      } satisfies ScheduleRun;
    },

    async listScheduleRuns(scope, scheduleId) {
      const result = await rows(sql`
        SELECT * FROM ap_schedule_runs
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
          AND schedule_id = ${scheduleId}
        ORDER BY due_at
      `);
      return result.map((row): ScheduleRun => ({
        tenantId: text(row.tenant_id),
        botId: text(row.bot_id),
        id: text(row.id),
        scheduleId: text(row.schedule_id),
        dueAt: date(row.due_at),
        status: text(row.status) as ScheduleRun["status"],
        taskId: row.task_id == null ? null : text(row.task_id),
        failure: row.failure == null ? null : text(row.failure),
        createdAt: date(row.created_at),
      }));
    },

    async enqueueOutbox(input) {
      const [row] = await rows(sql`
        INSERT INTO ap_outbox (
          tenant_id, bot_id, id, connection_id, destination_id, idempotency_key, body,
          cause, available_at, max_attempts
        ) VALUES (
          ${input.scope.tenantId}, ${input.scope.botId}, ${input.id}, ${input.connectionId},
          ${input.destinationId}, ${input.idempotencyKey}, ${input.body}, ${input.cause ?? null},
          ${timestamp(input.availableAt ?? new Date())}, ${input.maxAttempts ?? 5}
        )
        ON CONFLICT (tenant_id, bot_id, idempotency_key) DO UPDATE
          SET idempotency_key = excluded.idempotency_key
        RETURNING *
      `);
      return mapOutbox(row!);
    },

    async getOutbox(scope, id) {
      const [row] = await rows(sql`
        SELECT * FROM ap_outbox
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
      `);
      return row ? mapOutbox(row) : null;
    },

    async listOutbox(scope) {
      const result = await rows(sql`
        SELECT * FROM ap_outbox
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
        ORDER BY created_at, id
      `);
      return result.map(mapOutbox);
    },

    async listDueOutbox(at) {
      const result = await rows(sql`
        SELECT * FROM ap_outbox
        WHERE status IN ('pending', 'retrying') AND available_at <= ${timestamp(at)}
        ORDER BY available_at, tenant_id, bot_id, id
        LIMIT 200
      `);
      return result.map(mapOutbox);
    },

    async updateOutbox(scope, id, patch) {
      const [row] = await rows(sql`
        UPDATE ap_outbox SET
          status = COALESCE(${patch.status ?? null}, status),
          attempts = COALESCE(${patch.attempts ?? null}, attempts),
          available_at = COALESCE(${timestamp(patch.availableAt ?? null)}, available_at),
          last_error = ${patch.lastError === undefined ? sql`last_error` : patch.lastError},
          accepted_at = COALESCE(${timestamp(patch.acceptedAt ?? null)}, accepted_at),
          confirmed_at = ${patch.confirmedAt === undefined ? sql`confirmed_at` : timestamp(patch.confirmedAt)},
          updated_at = now()
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
        RETURNING *
      `);
      if (!row) throw new NotFoundError("Outbox item not found");
      return mapOutbox(row);
    },

    async getEventCursor(scope, connectionId) {
      const [row] = await rows(sql`
        SELECT cursor FROM ap_event_cursors
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
          AND connection_id = ${connectionId}
      `);
      return row ? text(row.cursor) : null;
    },

    async setEventCursor(scope, connectionId, cursor, at) {
      await db.execute(sql`
        INSERT INTO ap_event_cursors (tenant_id, bot_id, connection_id, cursor, updated_at)
        VALUES (${scope.tenantId}, ${scope.botId}, ${connectionId}, ${cursor}, ${timestamp(at)})
        ON CONFLICT (tenant_id, bot_id, connection_id) DO UPDATE SET
          cursor = excluded.cursor, updated_at = excluded.updated_at
      `);
    },

    async recordEventReceipt(scope, connectionId, sourceEvent, at) {
      const result = await rows(sql`
        INSERT INTO ap_event_receipts (tenant_id, bot_id, connection_id, source_event, received_at)
        VALUES (${scope.tenantId}, ${scope.botId}, ${connectionId}, ${sourceEvent}, ${timestamp(at)})
        ON CONFLICT (tenant_id, bot_id, connection_id, source_event) DO NOTHING
        RETURNING source_event
      `);
      return result.length === 1;
    },

    async removeEventReceipt(scope, connectionId, sourceEvent) {
      await db.execute(sql`
        DELETE FROM ap_event_receipts
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
          AND connection_id = ${connectionId} AND source_event = ${sourceEvent}
      `);
    },

    async createInteraction(input: InteractionCreate) {
      const [row] = await rows(sql`
        INSERT INTO ap_interactions (
          tenant_id, bot_id, id, origin_conversation_id, origin_message_id, category, summary,
          responder_connection_id, responder_destination_id
        ) VALUES (
          ${input.scope.tenantId}, ${input.scope.botId}, ${input.id}, ${input.originConversationId},
          ${input.originMessageId}, ${input.category}, ${input.summary},
          ${input.responderConnectionId ?? null}, ${input.responderDestinationId ?? null}
        ) RETURNING *
      `);
      return mapInteraction(row!);
    },

    async getInteraction(scope, id) {
      const [row] = await rows(sql`
        SELECT * FROM ap_interactions
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
      `);
      return row ? mapInteraction(row) : null;
    },

    async listInteractions(scope) {
      const result = await rows(sql`
        SELECT * FROM ap_interactions
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
        ORDER BY created_at, id
      `);
      return result.map(mapInteraction);
    },

    async updateInteraction(scope, id, patch, at) {
      const [row] = await rows(sql`
        UPDATE ap_interactions SET
          status = COALESCE(${patch.status ?? null}, status),
          dispatch_status = COALESCE(${patch.dispatchStatus ?? null}, dispatch_status),
          failure = ${patch.failure === undefined ? sql`failure` : patch.failure},
          responder_connection_id = COALESCE(${patch.responderConnectionId ?? null},
            responder_connection_id),
          responder_destination_id = COALESCE(${patch.responderDestinationId ?? null},
            responder_destination_id),
          response_conversation_id = COALESCE(${patch.responseConversationId ?? null},
            response_conversation_id),
          response_message_id = COALESCE(${patch.responseMessageId ?? null}, response_message_id),
          updated_at = ${timestamp(at)}
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
        RETURNING *
      `);
      if (!row) throw new NotFoundError("Interaction not found");
      return mapInteraction(row);
    },

    async createAttachment(input: AttachmentCreate) {
      const [row] = await rows(sql`
        INSERT INTO ap_attachments (
          tenant_id, bot_id, id, conversation_id, message_id, filename, mime_type, byte_size,
          content, external_ref, retained, expires_at
        ) VALUES (
          ${input.scope.tenantId}, ${input.scope.botId}, ${input.id}, ${input.conversationId},
          ${input.messageId ?? null}, ${input.filename}, ${input.mimeType}, ${input.byteSize},
          ${input.content ?? null}, ${input.externalRef ?? null}, ${input.retained ?? false},
          ${timestamp(input.expiresAt ?? null)}
        ) RETURNING *
      `);
      return mapAttachment(row!);
    },

    async getAttachment(scope, id) {
      const [row] = await rows(sql`
        SELECT * FROM ap_attachments
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
      `);
      return row ? mapAttachment(row) : null;
    },

    async listAttachments(scope, conversationId) {
      const result = await rows(sql`
        SELECT * FROM ap_attachments
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId}
          AND conversation_id = ${conversationId}
        ORDER BY created_at, id
      `);
      return result.map(mapAttachment);
    },

    async deleteAttachment(scope, id) {
      await db.execute(sql`
        DELETE FROM ap_attachments
        WHERE tenant_id = ${scope.tenantId} AND bot_id = ${scope.botId} AND id = ${id}
      `);
    },

    async getTenantScheduleLimits(tenantId) {
      const grants = await this.getTenantGrants(tenantId);
      return {
        maxActiveSchedules: grants.maxActiveSchedules,
        minScheduleIntervalSeconds: grants.minScheduleIntervalSeconds,
      };
    },
  };
}

export type PostgresStore = ReturnType<typeof postgresStore>;
