import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  const url = process.env.DATABASE_URL;
  if (!url) return Response.json({ status: "unavailable" }, { status: 503 });
  const client = postgres(url, { max: 1, connect_timeout: 3, idle_timeout: 3 });
  try {
    await drizzle(client).execute(sql`SELECT 1`);
    return Response.json({ status: "ready" });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503 });
  } finally {
    await client.end({ timeout: 1 });
  }
}
