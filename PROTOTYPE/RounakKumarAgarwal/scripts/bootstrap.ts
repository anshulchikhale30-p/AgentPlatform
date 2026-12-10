// `npm run setup`: applies database migrations, then creates the tenant, bot and connections from .env.
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, getPool } from "../agent/lib/db/client.js";
import { bootstrap } from "../agent/lib/repo.js";

await migrate(db(), { migrationsFolder: "./drizzle" });
const result = await bootstrap();
console.log(`Bootstrapped tenant ${result.tenantId}, bot ${result.botId}, ${result.connections.length} platform connection(s)`);
await getPool().end();
