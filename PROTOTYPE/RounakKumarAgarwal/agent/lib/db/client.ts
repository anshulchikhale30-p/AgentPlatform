// One shared PostgreSQL connection pool, created on first use (never at build time).
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { databaseUrl } from "../config.js";
import * as schema from "./schema.js";

let pool: pg.Pool | undefined;
let instance: ReturnType<typeof drizzle<typeof schema>> | undefined;

export function getPool(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: databaseUrl(), max: Number(process.env.APP_DB_POOL_SIZE ?? 10) });
  return pool;
}

export function db() {
  instance ??= drizzle(getPool(), { schema });
  return instance;
}

export { schema };
