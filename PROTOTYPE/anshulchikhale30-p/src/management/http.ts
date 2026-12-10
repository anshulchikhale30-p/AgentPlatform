import { z } from "zod";
import { configuredAuth, type createAuth } from "../auth/auth.ts";
import { AuthorizationError, requirePrincipal } from "../auth/authorization.ts";
import { configuredDatabase, type Database } from "../db/client.ts";
import { ManagementConflict, ManagementNotFound, managementRepository } from "./repository.ts";
import { InvalidVaultInput } from "./vault.ts";
import { InvalidConnectionInput } from "./connections.ts";

class InvalidRequest extends Error {}

export async function readJson(request: Request) {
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
      if (length > 65536) {
        await reader.cancel();
        throw new InvalidRequest("Request is too large");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new InvalidRequest("Invalid JSON request");
  } finally {
    reader.releaseLock();
  }
}

type Operation = (repository: ReturnType<typeof managementRepository>) => Promise<unknown>;

export function createManagementHandler(
  auth: ReturnType<typeof createAuth>,
  db: Database,
  baseURL: string,
) {
  const origin = new URL(baseURL).origin;
  return async (request: Request, operation: Operation) => {
    if (request.method !== "GET" && request.headers.get("origin") !== origin) {
      return Response.json({ error: "Request origin is not authorized" }, { status: 403 });
    }
    let principal;
    try {
      principal = await requirePrincipal(auth, request.headers);
    } catch (error) {
      const status = error instanceof AuthorizationError ? 401 : 503;
      return Response.json({ error: "Verified session unavailable" }, { status });
    }
    try {
      const result = await operation(managementRepository(db, principal));
      return Response.json(result ?? { status: "updated" }, {
        headers: { "cache-control": "no-store" },
      });
    } catch (error) {
      if (error instanceof AuthorizationError) {
        return Response.json({ error: "Operation not authorized" }, { status: 403 });
      }
      if (error instanceof ManagementNotFound) {
        return Response.json({ error: "Resource not found" }, { status: 404 });
      }
      if (error instanceof ManagementConflict) {
        return Response.json({ error: error.message }, { status: 409 });
      }
      if (
        error instanceof z.ZodError ||
        error instanceof InvalidRequest ||
        error instanceof InvalidVaultInput ||
        error instanceof InvalidConnectionInput
      ) {
        return Response.json({ error: "Invalid request" }, { status: 400 });
      }
      return Response.json({ error: "Operation failed" }, { status: 500 });
    }
  };
}

export function managementHandler(request: Request, operation: Operation) {
  try {
    const baseURL = process.env.BETTER_AUTH_URL;
    if (!baseURL) throw new Error("Authentication is not configured");
    return createManagementHandler(
      configuredAuth(),
      configuredDatabase(),
      baseURL,
    )(request, operation);
  } catch {
    return Response.json({ error: "Management unavailable" }, { status: 503 });
  }
}
