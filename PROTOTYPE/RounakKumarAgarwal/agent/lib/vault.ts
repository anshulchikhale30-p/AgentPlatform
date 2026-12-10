// The bot secret vault: named secrets per bot, encrypted with AES-256-GCM. The key comes from
// VAULT_KEY (a deployment secret; `npm run k8s:up` generates one). Values go in, never out:
// listing shows names and scope only. Resolving a value is reserved for the trusted request
// executor (not built yet), so neither the browser nor the AI can read a secret.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { db, schema } from "./db/client.js";

const { botSecrets, destinations } = schema;

function key(): Buffer {
  const k = process.env.VAULT_KEY;
  if (!k || k.length < 16) throw new Error("VAULT_KEY is not set (at least 16 characters)");
  return createHash("sha256").update(k).digest();
}

export function encrypt(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

/** For the trusted executor only. */
export function decrypt(stored: string): string {
  const raw = Buffer.from(stored, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

/** Parses "KEY=VALUE" lines (blank lines and # comments ignored). Values may contain "=". */
export function parseAssignments(text: string): { entries: [string, string][]; errors: string[] } {
  const entries: [string, string][] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith("#")) return;
    const eq = t.indexOf("=");
    const name = eq > 0 ? t.slice(0, eq).trim() : "";
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) errors.push(`Line ${i + 1}: use NAME=value (letters, digits, underscore)`);
    else entries.push([name, t.slice(eq + 1)]);
  });
  return { entries, errors };
}

export async function listSecrets(tenantId: string, botId: string) {
  return db()
    .select({ id: botSecrets.id, name: botSecrets.name, destinationIds: botSecrets.destinationIds, updatedAt: botSecrets.updatedAt })
    .from(botSecrets)
    .where(and(eq(botSecrets.tenantId, tenantId), eq(botSecrets.botId, botId)))
    .orderBy(asc(botSecrets.name));
}

/** Saves or rotates secrets. destinationIds must be this bot's own destinations (or null = everywhere). */
export async function saveSecrets(tenantId: string, botId: string, entries: [string, string][], destinationIds: string[] | null) {
  if (destinationIds?.length) {
    const own = await db().select({ id: destinations.id }).from(destinations).where(and(eq(destinations.tenantId, tenantId), eq(destinations.botId, botId)));
    const ownIds = new Set(own.map((d) => d.id));
    if (!destinationIds.every((id) => ownIds.has(id))) return { ok: false as const, error: "Unknown destination for this bot" };
  }
  for (const [name, value] of entries) {
    const ciphertext = encrypt(value);
    await db()
      .insert(botSecrets)
      .values({ tenantId, botId, name, ciphertext, destinationIds: destinationIds?.length ? destinationIds : null })
      .onConflictDoUpdate({ target: [botSecrets.botId, botSecrets.name], set: { ciphertext, destinationIds: destinationIds?.length ? destinationIds : null, updatedAt: new Date() } });
  }
  return { ok: true as const, saved: entries.length };
}

export async function removeSecret(tenantId: string, botId: string, secretId: string) {
  const rows = await db()
    .delete(botSecrets)
    .where(and(eq(botSecrets.id, secretId), eq(botSecrets.tenantId, tenantId), eq(botSecrets.botId, botId)))
    .returning({ id: botSecrets.id });
  return rows.length > 0;
}
