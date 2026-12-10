// Calls to the web server's /api. The session cookie is sent automatically (same origin).
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient();

export interface Viewer {
  userId: string;
  email: string;
  name: string;
  image: string | null;
  isPlatformAdmin: boolean;
  memberships: { tenantId: string; tenantName: string; role: string }[];
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: init?.json !== undefined ? { "content-type": "application/json", ...init?.headers } : init?.headers,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? res.statusText);
  return body as T;
}
