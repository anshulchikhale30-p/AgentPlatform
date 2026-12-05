import { ValidationError } from "./errors.ts";

const referencePattern = /\$\{([A-Za-z_][A-Za-z0-9_]{0,127})\}/g;

export function secretReferences(value: string): string[] {
  const names = new Set<string>();
  for (const match of value.matchAll(referencePattern)) names.add(match[1]!);
  return [...names];
}

export function substituteReferences(value: string, resolve: (name: string) => string): string {
  return value.replace(referencePattern, (_whole, name: string) => resolve(name));
}

export function redactSecrets(value: string, secrets: readonly string[]): string {
  let redacted = value;
  for (const secret of secrets) {
    if (!secret) continue;
    redacted = redacted.split(secret).join("[redacted]");
  }
  return redacted;
}

/**
 * Collect references from a request and reject ambiguous input before any
 * credential is resolved. The agent may only name variables; it never sees
 * stored values.
 */
export function collectRequestReferences(input: {
  url: string;
  headers?: Record<string, string>;
  body?: string;
}): string[] {
  const names = new Set(secretReferences(input.url));
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    if (name.toLowerCase() === "host" || name.toLowerCase() === "content-length") {
      throw new ValidationError(`Header ${name} cannot be set by the agent`);
    }
    for (const reference of secretReferences(value)) names.add(reference);
  }
  if (input.body) for (const reference of secretReferences(input.body)) names.add(reference);
  return [...names];
}
