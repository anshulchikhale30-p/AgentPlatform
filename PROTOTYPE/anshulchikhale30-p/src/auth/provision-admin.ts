import { openDatabase } from "../db/client.ts";
import { sql } from "drizzle-orm";

const [operation, userId] = process.argv.slice(2);
if (!userId || !["grant", "revoke"].includes(operation) || process.argv.length !== 4) {
  throw new Error("Usage: node src/auth/provision-admin.ts grant|revoke VERIFIED_USER_ID");
}
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const connection = openDatabase(url);
try {
  if (operation === "grant") {
    const rows = await connection.db.execute<{ user_id: string }>(sql`
      INSERT INTO ap_platform_admins (user_id)
      SELECT id FROM ap_auth_user WHERE id = ${userId} AND email_verified
      ON CONFLICT (user_id) DO UPDATE SET user_id = excluded.user_id RETURNING user_id
    `);
    if (rows.length !== 1) throw new Error("Verified user was not found");
  } else {
    await connection.db.execute(sql`DELETE FROM ap_platform_admins WHERE user_id = ${userId}`);
  }
  console.log("Platform administrator role updated");
} finally {
  await connection.close();
}
