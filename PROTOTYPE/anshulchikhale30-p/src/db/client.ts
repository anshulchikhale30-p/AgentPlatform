import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export function openDatabase(url: string) {
  if (!url) throw new Error("DATABASE_URL is required");
  const client = postgres(url, { max: 5, connect_timeout: 5, idle_timeout: 20 });
  return { db: drizzle(client), close: () => client.end({ timeout: 5 }) };
}

export type Database = ReturnType<typeof openDatabase>["db"];

let configured: ReturnType<typeof openDatabase> | undefined;

export function configuredDatabase() {
  if (!configured) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is required");
    configured = openDatabase(url);
  }
  return configured.db;
}
