import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors.ts";
import type { PlatformStore } from "./store.ts";
import type { AdapterSendResult, BotScope, Connection, Destination, OutboxItem } from "./types.ts";

export type OutboundMessage = Readonly<{
  connection: Connection;
  destination: Destination;
  body: string;
  idempotencyKey: string;
}>;

/** Implemented by the EVE Chat SDK channel bridge; never a direct platform API. */
export type OutboundTransport = Readonly<{
  send(message: OutboundMessage): Promise<AdapterSendResult>;
}>;

export const ownerMessageInput = z
  .object({
    connectionId: z.uuid(),
    destinationId: z.uuid(),
    body: z.string().trim().min(1).max(50000),
    idempotencyKey: z.string().trim().min(1).max(200),
    cause: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export type OutboxConfig = Readonly<{
  baseRetryDelayMs: number;
  maxRetryDelayMs: number;
}>;

/**
 * Durable outbound queue. Intent is persisted before delivery. Delivery is
 * idempotent by key, retries transient failures with bounded backoff, and never
 * rolls back the domain action that triggered it.
 */
export function outboxService(
  store: PlatformStore,
  config: OutboxConfig = { baseRetryDelayMs: 5_000, maxRetryDelayMs: 5 * 60_000 },
  newId: () => string = randomUUID,
) {
  const requireRoutable = async (scope: BotScope, connectionId: string, destinationId: string) => {
    const connection = await store.getConnection(scope, connectionId);
    if (!connection) throw new NotFoundError("Connection not found for this bot");
    if (connection.status !== "active") {
      throw new ForbiddenError("The selected connection is not active");
    }
    if (!connection.capabilities.outboundInitiation) {
      throw new ForbiddenError("The selected adapter cannot initiate outbound messages");
    }
    const destination = await store.getDestination(scope, destinationId);
    if (!destination) throw new NotFoundError("Destination not found for this bot");
    if (destination.connectionId !== connectionId) {
      throw new ForbiddenError("The destination does not belong to the selected connection");
    }
    if (!destination.active) throw new ForbiddenError("The selected destination is not active");
    return { connection, destination };
  };

  return {
    /** Explicit owner-directed message, independent of any inbound turn. */
    async enqueueOwnerMessage(scope: BotScope, raw: unknown, now = new Date()) {
      const input = ownerMessageInput.parse(raw);
      await requireRoutable(scope, input.connectionId, input.destinationId);
      return store.enqueueOutbox({
        scope,
        id: newId(),
        connectionId: input.connectionId,
        destinationId: input.destinationId,
        idempotencyKey: input.idempotencyKey,
        body: input.body,
        cause: input.cause ?? "owner",
        availableAt: now,
      });
    },

    /** Tenant-workflow delivery tied to an authorized workflow reference. */
    async enqueueWorkflowMessage(
      scope: BotScope,
      input: Readonly<{
        connectionId: string;
        destinationId: string;
        body: string;
        idempotencyKey: string;
        cause: string;
      }>,
      now = new Date(),
    ) {
      if (!input.cause.trim()) {
        throw new ValidationError("Workflow delivery requires an authorized cause reference");
      }
      await requireRoutable(scope, input.connectionId, input.destinationId);
      return store.enqueueOutbox({
        scope,
        id: newId(),
        connectionId: input.connectionId,
        destinationId: input.destinationId,
        idempotencyKey: input.idempotencyKey,
        body: input.body,
        cause: input.cause,
        availableAt: now,
      });
    },

    async list(scope: BotScope) {
      return store.listOutbox(scope);
    },

    async get(scope: BotScope, id: string) {
      const item = await store.getOutbox(scope, id);
      if (!item) throw new NotFoundError("Outbound message not found for this bot");
      return item;
    },

    async processDue(
      transport: OutboundTransport,
      now = new Date(),
      options: Readonly<{ adapters?: readonly string[] }> = {},
    ) {
      const due = await store.listDueOutbox(now);
      const adapters = options.adapters ? new Set(options.adapters) : null;
      const results: OutboxItem[] = [];
      for (const item of due) {
        const scope = { tenantId: item.tenantId, botId: item.botId };
        const connection = await store.getConnection(scope, item.connectionId);
        // A worker that owns one adapter must leave other adapters' rows
        // untouched so their own worker can deliver or fail them.
        if (adapters && connection && !adapters.has(connection.adapter)) continue;
        const destination = await store.getDestination(scope, item.destinationId);
        if (
          !connection ||
          connection.status !== "active" ||
          !destination ||
          !destination.active ||
          destination.connectionId !== connection.id
        ) {
          results.push(
            await store.updateOutbox(scope, item.id, {
              status: "failed",
              lastError: "The connection or destination is no longer eligible",
            }),
          );
          continue;
        }
        if (item.attempts >= item.maxAttempts) {
          results.push(
            await store.updateOutbox(scope, item.id, {
              status: "failed",
              lastError: "Retry limit reached",
            }),
          );
          continue;
        }
        const attempts = item.attempts + 1;
        try {
          const outcome = await transport.send({
            connection,
            destination,
            body: item.body,
            idempotencyKey: item.idempotencyKey,
          });
          if (outcome.status === "accepted" || outcome.status === "confirmed") {
            results.push(
              await store.updateOutbox(scope, item.id, {
                status: outcome.status,
                attempts,
                acceptedAt: now,
                confirmedAt: outcome.status === "confirmed" ? now : null,
                lastError: null,
              }),
            );
          } else if (outcome.transient && attempts < item.maxAttempts) {
            results.push(
              await store.updateOutbox(scope, item.id, {
                status: "retrying",
                attempts,
                availableAt: new Date(
                  now.getTime() +
                    Math.min(config.baseRetryDelayMs * 2 ** (attempts - 1), config.maxRetryDelayMs),
                ),
                lastError: outcome.error,
              }),
            );
          } else {
            results.push(
              await store.updateOutbox(scope, item.id, {
                status: "failed",
                attempts,
                lastError: outcome.error,
              }),
            );
          }
        } catch (cause) {
          const error = cause instanceof Error ? cause.message : String(cause);
          if (attempts < item.maxAttempts) {
            results.push(
              await store.updateOutbox(scope, item.id, {
                status: "retrying",
                attempts,
                availableAt: new Date(
                  now.getTime() +
                    Math.min(config.baseRetryDelayMs * 2 ** (attempts - 1), config.maxRetryDelayMs),
                ),
                lastError: error,
              }),
            );
          } else {
            results.push(
              await store.updateOutbox(scope, item.id, {
                status: "failed",
                attempts,
                lastError: error,
              }),
            );
          }
        }
      }
      return results;
    },

    async enqueueReply(
      scope: BotScope,
      input: Readonly<{
        connectionId: string;
        destinationId: string;
        body: string;
        idempotencyKey: string;
      }>,
      now = new Date(),
    ) {
      const result = await store.enqueueOutbox({
        scope,
        id: newId(),
        connectionId: input.connectionId,
        destinationId: input.destinationId,
        idempotencyKey: input.idempotencyKey,
        body: input.body,
        cause: "agent-reply",
        availableAt: now,
      });
      if (result.status === "failed") throw new ConflictError("Message delivery already failed");
      return result;
    },
  };
}

export type OutboxService = ReturnType<typeof outboxService>;
