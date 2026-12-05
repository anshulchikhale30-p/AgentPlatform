import { ValidationError } from "./errors.ts";
import type { AdapterCapabilities, AdapterId } from "./types.ts";

export type AdapterDescriptor = Readonly<{
  id: AdapterId;
  displayName: string;
  /** Adapter instances are constructed per connection with that connection's credentials. */
  credentialMode: "per-connection" | "static";
  requiresExternalCredential: boolean;
  capabilities: AdapterCapabilities;
}>;

const webCapabilities: AdapterCapabilities = {
  directMessages: true,
  groupMessages: false,
  mentions: false,
  replies: true,
  threads: true,
  fullMessageSubscription: false,
  edits: false,
  reactions: false,
  attachments: false,
  outboundInitiation: true,
  deliveryReceipts: false,
  dynamicCredentials: true,
};

const discordCapabilities: AdapterCapabilities = {
  directMessages: true,
  groupMessages: true,
  mentions: true,
  replies: true,
  threads: true,
  fullMessageSubscription: true,
  edits: true,
  reactions: true,
  attachments: true,
  outboundInitiation: true,
  deliveryReceipts: false,
  dynamicCredentials: true,
};

const whatsappCapabilities: AdapterCapabilities = {
  directMessages: true,
  groupMessages: false,
  mentions: false,
  replies: true,
  threads: false,
  fullMessageSubscription: false,
  edits: false,
  reactions: true,
  attachments: true,
  outboundInitiation: true,
  deliveryReceipts: true,
  dynamicCredentials: true,
};

export const builtInAdapters: readonly AdapterDescriptor[] = [
  {
    id: "web",
    displayName: "Built-in web chat",
    credentialMode: "per-connection",
    requiresExternalCredential: false,
    capabilities: webCapabilities,
  },
  {
    id: "discord",
    displayName: "Discord",
    credentialMode: "per-connection",
    requiresExternalCredential: true,
    capabilities: discordCapabilities,
  },
  {
    id: "whatsapp",
    displayName: "WhatsApp Business",
    credentialMode: "per-connection",
    requiresExternalCredential: true,
    capabilities: whatsappCapabilities,
  },
];

/**
 * The application adapter registry. Dashboard users may only configure the
 * adapters installed here; they cannot install executable code by name.
 */
export function adapterRegistry(descriptors: readonly AdapterDescriptor[] = builtInAdapters) {
  const byId = new Map(descriptors.map((descriptor) => [descriptor.id, descriptor]));
  return {
    list(): readonly AdapterDescriptor[] {
      return descriptors;
    },
    get(id: string): AdapterDescriptor {
      const descriptor = byId.get(id);
      if (!descriptor) {
        throw new ValidationError(`Adapter "${id}" is not registered in this application`);
      }
      return descriptor;
    },
    requireCapability(id: string, capability: keyof AdapterCapabilities): AdapterDescriptor {
      const descriptor = this.get(id);
      if (!descriptor.capabilities[capability]) {
        throw new ValidationError(
          `Adapter "${descriptor.displayName}" does not support ${capability}`,
        );
      }
      return descriptor;
    },
    supportsIndependentCredentials(id: string): boolean {
      const descriptor = this.get(id);
      return (
        descriptor.credentialMode === "per-connection" && descriptor.capabilities.dynamicCredentials
      );
    },
  };
}

export type AdapterRegistry = ReturnType<typeof adapterRegistry>;
