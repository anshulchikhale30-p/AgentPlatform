"use client";

import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient();

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...options, cache: "no-store" });
  if (!response.ok) {
    let detail = "";
    try {
      const payload = (await response.json()) as { error?: unknown };
      if (typeof payload.error === "string") detail = `: ${payload.error}`;
    } catch {
      // Keep the status-only message when the body is not JSON.
    }
    throw new Error(`Request failed (${response.status})${detail}`);
  }
  return (await response.json()) as T;
}

export function jsonRequest(method: string, data: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  };
}
