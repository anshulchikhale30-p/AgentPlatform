import { z } from "zod";
import {
  AuthorizationError,
  authorization,
  requirePrincipal,
  type Principal,
} from "../auth/authorization.ts";
import { configuredAuth, type createAuth } from "../auth/auth.ts";
import { configuredDatabase, type Database } from "../db/client.ts";
import { PlatformError } from "./errors.ts";
import { createPlatformServices, type PlatformServices } from "./index.ts";
import type { BotScope } from "./types.ts";

class InvalidRequest extends Error {}

const DEFAULT_JSON_LIMIT = 1_048_576;
const ATTACHMENT_JSON_LIMIT = 16 * 1024 * 1024;

export async function readPlatformJson(
  request: Request,
  maxBytes = DEFAULT_JSON_LIMIT,
): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    throw new InvalidRequest("JSON is required");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new InvalidRequest("JSON is required");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBytes) {
        await reader.cancel();
        throw new InvalidRequest("Request is too large");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (cause) {
    if (cause instanceof InvalidRequest) throw cause;
    throw new InvalidRequest("Invalid JSON request");
  } finally {
    reader.releaseLock();
  }
}

export const attachmentUploadInput = z
  .object({
    conversationId: z.uuid(),
    messageId: z.uuid().nullable().optional(),
    filename: z.string().trim().min(1).max(300),
    mimeType: z.string().trim().min(1).max(200),
    base64: z.string().min(1),
    retentionRequested: z.boolean().default(false),
  })
  .strict();

export type PlatformContext = Readonly<{
  request: Request;
  principal: Principal;
  services: PlatformServices;
  requireTenant(tenantId: string): Promise<string>;
  requireScope(tenantId: string, botId: string): Promise<BotScope>;
  /** `owner` or `admin`; use for configuration, credentials and connections. */
  requireManager(tenantId: string): Promise<string>;
  /** Owner only; use for membership and ownership changes. */
  requireOwner(tenantId: string): Promise<string>;
}>;

export type PlatformOperation = (context: PlatformContext) => Promise<unknown>;

export function createPlatformHandler(
  auth: ReturnType<typeof createAuth>,
  db: Database,
  baseURL: string,
  factory: (db: Database) => PlatformServices = (database) => createPlatformServices(database),
) {
  const origin = new URL(baseURL).origin;
  return async (request: Request, operation: PlatformOperation) => {
    if (request.method !== "GET" && request.headers.get("origin") !== origin) {
      return Response.json({ error: "Request origin is not authorized" }, { status: 403 });
    }
    let principal: Principal;
    try {
      principal = await requirePrincipal(auth, request.headers);
    } catch (error) {
      const status = error instanceof AuthorizationError ? 401 : 503;
      return Response.json({ error: "Verified session unavailable" }, { status });
    }
    let services: PlatformServices;
    try {
      services = factory(db);
    } catch {
      return Response.json({ error: "Platform is unavailable" }, { status: 503 });
    }
    const access = authorization(db, principal);
    try {
      const result = await operation({
        request,
        principal,
        services,
        requireTenant: (tenantId) => access.requireTenant(tenantId),
        requireScope: async (tenantId, botId) => access.requireBot({ tenantId, botId }),
        requireManager: async (tenantId) => {
          await access.requireManager(tenantId);
          return tenantId;
        },
        requireOwner: async (tenantId) => {
          await access.requireOwner(tenantId);
          return tenantId;
        },
      });
      if (result instanceof Response) return result;
      return Response.json(result ?? { status: "ok" }, {
        headers: { "cache-control": "no-store" },
      });
    } catch (error) {
      if (error instanceof AuthorizationError) {
        return Response.json({ error: "Operation not authorized" }, { status: 403 });
      }
      if (error instanceof PlatformError) {
        return Response.json({ error: error.message, code: error.code }, { status: error.status });
      }
      if (error instanceof z.ZodError || error instanceof InvalidRequest) {
        return Response.json({ error: "Invalid request" }, { status: 400 });
      }
      return Response.json({ error: "Operation failed" }, { status: 500 });
    }
  };
}

export function platformHandler(request: Request, operation: PlatformOperation) {
  try {
    const baseURL = process.env.BETTER_AUTH_URL;
    if (!baseURL) throw new Error("Authentication is not configured");
    return createPlatformHandler(
      configuredAuth(),
      configuredDatabase(),
      baseURL,
    )(request, operation);
  } catch {
    return Response.json({ error: "Platform unavailable" }, { status: 503 });
  }
}

export function tenantIdFrom(request: Request): string {
  return z.uuid().parse(new URL(request.url).searchParams.get("tenantId"));
}

export async function botRouteParams(context: {
  params: Promise<{ botId: string }>;
}): Promise<string> {
  return z.uuid().parse((await context.params).botId);
}

export { ATTACHMENT_JSON_LIMIT, InvalidRequest };
