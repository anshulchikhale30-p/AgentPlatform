import type { PlatformStore } from "../platform/store.ts";
import type { Connection } from "../platform/types.ts";
import type { WhatsAppCredentialResolver, WhatsAppCredentials } from "./credentials.ts";

/**
 * Resolves the tenant connection that owns a WhatsApp phone number ID.
 *
 * The directory is intentionally the only place that enumerates WhatsApp
 * connections. The adapter wrapper uses it for webhook routing, outbound sends,
 * and media rehydration, so every path applies the same active/revoked checks
 * and the same encrypted credential reader.
 */

export type WhatsAppConnectionCredentials = Readonly<{
  connection: Connection;
  credentials: WhatsAppCredentials;
}>;

export type WhatsAppDirectory = Readonly<{
  /** Every active WhatsApp connection with usable credentials. */
  listActive(): Promise<WhatsAppConnectionCredentials[]>;
  /** Active connections whose external identity is this phone number ID. */
  findByPhoneNumberId(phoneNumberId: string): Promise<WhatsAppConnectionCredentials[]>;
}>;

export type WhatsAppDirectoryOptions = Readonly<{
  store: () => PlatformStore;
  resolveCredentials: WhatsAppCredentialResolver;
}>;

async function withCredentials(
  connections: readonly Connection[],
  resolve: WhatsAppCredentialResolver,
): Promise<WhatsAppConnectionCredentials[]> {
  const resolved = await Promise.all(
    connections.map(async (connection) => {
      const credentials = await resolve(connection);
      return credentials ? { connection, credentials } : null;
    }),
  );
  return resolved.filter(
    (entry): entry is WhatsAppConnectionCredentials => entry !== null,
  );
}

export function createWhatsAppDirectory(options: WhatsAppDirectoryOptions): WhatsAppDirectory {
  return {
    async listActive() {
      const connections = await options.store().listActiveConnectionsByAdapter("whatsapp");
      return withCredentials(connections, options.resolveCredentials);
    },

    async findByPhoneNumberId(phoneNumberId) {
      const connections = await options.store().listActiveConnectionsByAdapterIdentity(
        "whatsapp",
        phoneNumberId,
      );
      return withCredentials(connections, options.resolveCredentials);
    },
  };
}
