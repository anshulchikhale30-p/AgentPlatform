import { configuredDatabase } from "../db/client.ts";
import { createPlatformServices, type PlatformServices } from "../platform/index.ts";

/**
 * Lazily-built shared services. Both the EVE agent and the Chat SDK channel
 * resolve the same `createPlatformServices` composition root against the same
 * PostgreSQL database, so policy is identical on every path.
 */
let cached: PlatformServices | undefined;

export function platformServices(): PlatformServices {
  if (!cached) cached = createPlatformServices(configuredDatabase());
  return cached;
}

export function resetPlatformServicesForTests(): void {
  cached = undefined;
}
