import { randomUUID } from "node:crypto";
import type { AdapterRegistry } from "./adapters.ts";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors.ts";
import type { PlatformStore } from "./store.ts";
import type { AdapterCapabilities, BotScope, Connection, Destination } from "./types.ts";

export type AddConnectionInput = Readonly<{
  scope: BotScope;
  adapter: string;
  externalIdentity: string;
  label?: string | null;
  credentialName?: string | null;
  capabilities?: Partial<AdapterCapabilities>;
}>;

/**
 * Connection lifecycle. A connection belongs to exactly one logical bot and
 * carries its own credentials, capabilities and destinations. Replacing or
 * revoking a connection never deletes application-owned bot records.
 */
export function connectionService(
  store: PlatformStore,
  registry: AdapterRegistry,
  newId: () => string = randomUUID,
) {
  const requireConnection = async (scope: BotScope, id: string) => {
    const connection = await store.getConnection(scope, id);
    if (!connection) throw new NotFoundError("Connection not found for this bot");
    return connection;
  };

  const requireDestination = async (scope: BotScope, id: string) => {
    const destination = await store.getDestination(scope, id);
    if (!destination) throw new NotFoundError("Destination not found for this bot");
    return destination;
  };

  const assertCredential = (adapter: string, credentialName?: string | null) => {
    const descriptor = registry.get(adapter);
    const hasCredential = typeof credentialName === "string" && credentialName.trim().length > 0;
    if (descriptor.requiresExternalCredential && !hasCredential) {
      throw new ValidationError(
        `Adapter "${descriptor.displayName}" requires a bot-scoped credential entry`,
      );
    }
  };

  const narrowCapabilities = (
    reported: AdapterCapabilities,
    requested?: Partial<AdapterCapabilities>,
  ): AdapterCapabilities => {
    if (!requested) return { ...reported };
    const effective = { ...reported };
    for (const capability of Object.keys(requested) as (keyof AdapterCapabilities)[]) {
      if (requested[capability] && !reported[capability]) {
        throw new ValidationError(
          `Requested capability ${capability} is not supported by this adapter`,
        );
      }
      if (requested[capability] !== undefined) effective[capability] = requested[capability]!;
    }
    return effective;
  };

  return {
    async add(input: AddConnectionInput) {
      const descriptor = registry.get(input.adapter);
      assertCredential(input.adapter, input.credentialName ?? null);
      const capabilities = narrowCapabilities(descriptor.capabilities, input.capabilities);
      return store.createConnection({
        scope: input.scope,
        id: newId(),
        adapter: input.adapter,
        externalIdentity: input.externalIdentity,
        label: input.label ?? null,
        credentialName: input.credentialName ?? null,
        capabilities,
        status: "pending",
      });
    },

    /** Verify that the provider completed the platform-side authorization. */
    async verify(scope: BotScope, id: string) {
      const connection = await requireConnection(scope, id);
      if (connection.status === "revoked" || connection.status === "replaced") {
        throw new ConflictError("A revoked or replaced connection cannot be reactivated");
      }
      assertCredential(connection.adapter, connection.credentialName);
      return store.updateConnection(scope, id, {
        status: "active",
        capabilities: { ...connection.capabilities },
      });
    },

    async rotateCredential(scope: BotScope, id: string, credentialName: string) {
      const connection = await requireConnection(scope, id);
      if (connection.status === "revoked" || connection.status === "replaced") {
        throw new ConflictError("A revoked or replaced connection cannot be rotated");
      }
      assertCredential(connection.adapter, credentialName);
      return store.updateConnection(scope, id, { credentialName, status: "pending" });
    },

    async revoke(scope: BotScope, id: string) {
      const connection = await requireConnection(scope, id);
      if (connection.status === "revoked") return connection;
      return store.revokeConnection(scope, id, new Date());
    },

    async replace(scope: BotScope, previousId: string, replacement: AddConnectionInput) {
      const previous = await requireConnection(scope, previousId);
      if (previous.status === "replaced") {
        throw new ConflictError("This connection has already been replaced");
      }
      const descriptor = registry.get(replacement.adapter);
      assertCredential(replacement.adapter, replacement.credentialName ?? null);
      const capabilities = narrowCapabilities(descriptor.capabilities, replacement.capabilities);
      return store.replaceConnection(
        scope,
        previousId,
        {
          scope,
          id: newId(),
          adapter: replacement.adapter,
          externalIdentity: replacement.externalIdentity,
          label: replacement.label ?? previous.label,
          credentialName: replacement.credentialName ?? null,
          capabilities,
          status: "pending",
        },
        new Date(),
      );
    },

    async list(scope: BotScope) {
      return store.listConnections(scope);
    },

    async linkDestination(
      scope: BotScope,
      input: Readonly<{
        connectionId: string;
        externalKey: string;
        provider?: boolean;
      }>,
    ) {
      const connection = await requireConnection(scope, input.connectionId);
      if (connection.status !== "active") {
        throw new ForbiddenError("Destinations can only be linked to an active connection");
      }
      const existing = await store.findDestination(scope, input.connectionId, input.externalKey);
      if (existing) {
        if (existing.active) {
          throw new ConflictError("Destination is already linked to this connection");
        }
        // Relinking restores the same row so the canonical conversation and
        // message history remain attached to this destination.
        const restored = await store.setDestinationActive(scope, existing.id, true);
        if (input.provider !== undefined) {
          return store.setDestinationProvider(scope, existing.id, input.provider);
        }
        return restored;
      }
      return store.createDestination({
        scope,
        id: newId(),
        connectionId: input.connectionId,
        externalKey: input.externalKey,
        provider: input.provider ?? false,
        active: true,
      });
    },

    /**
     * Unlinking is a soft deactivation, never a delete. Conversation history
     * references the destination row, so it must survive until an authorized
     * retention removal.
     */
    async unlinkDestination(scope: BotScope, destinationId: string) {
      const destination = await requireDestination(scope, destinationId);
      if (!destination.active) return destination;
      return store.setDestinationActive(scope, destinationId, false);
    },

    async setProviderDestination(scope: BotScope, destinationId: string, provider: boolean) {
      const destination = await requireDestination(scope, destinationId);
      if (!destination.active) throw new ConflictError("Destination is not active");
      return store.setDestinationProvider(scope, destinationId, provider);
    },

    async listDestinations(scope: BotScope, connectionId?: string): Promise<Destination[]> {
      return store.listDestinations(scope, connectionId);
    },

    /**
     * Handoff is available only when a verified provider destination exists on
     * an active connection whose adapter can initiate outbound delivery.
     */
    async handoffRoutes(
      scope: BotScope,
    ): Promise<{ connection: Connection; destination: Destination }[]> {
      const connections = await store.listConnections(scope);
      const routes: { connection: Connection; destination: Destination }[] = [];
      for (const connection of connections) {
        if (connection.status !== "active" || !connection.capabilities.outboundInitiation) continue;
        try {
          registry.get(connection.adapter);
        } catch {
          continue;
        }
        const destinations = await store.listDestinations(scope, connection.id);
        for (const destination of destinations) {
          if (destination.active && destination.provider) {
            routes.push({ connection, destination });
          }
        }
      }
      return routes;
    },
  };
}

export type ConnectionService = ReturnType<typeof connectionService>;
