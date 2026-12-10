import { sql } from "drizzle-orm";
import { pathToFileURL } from "node:url";
import { openDatabase, type Database } from "./client.ts";

const migration = `
CREATE TABLE ap_tenants (
  id uuid PRIMARY KEY, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ap_bots (
  tenant_id uuid NOT NULL REFERENCES ap_tenants(id), id uuid NOT NULL, name text NOT NULL,
  system_prompt text, require_mention boolean NOT NULL DEFAULT true,
  attachments boolean NOT NULL DEFAULT false, voice_input boolean NOT NULL DEFAULT false,
  internet boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE ap_connections (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL,
  adapter text NOT NULL, external_identity text NOT NULL, active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, id), FOREIGN KEY (tenant_id, bot_id) REFERENCES ap_bots
);
CREATE TABLE ap_destinations (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL, connection_id uuid NOT NULL,
  external_key text NOT NULL, provider boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, id),
  FOREIGN KEY (tenant_id, bot_id, connection_id) REFERENCES ap_connections,
  UNIQUE (tenant_id, bot_id, connection_id, external_key)
);
CREATE TABLE ap_conversations (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL, destination_id uuid NOT NULL,
  external_thread text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, id),
  FOREIGN KEY (tenant_id, bot_id, destination_id) REFERENCES ap_destinations,
  UNIQUE (tenant_id, bot_id, destination_id, external_thread)
);
CREATE TABLE ap_messages (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, conversation_id uuid NOT NULL, id uuid NOT NULL,
  source_event text NOT NULL, direction text NOT NULL, body text NOT NULL, sender_id text,
  event_time timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, conversation_id, id),
  FOREIGN KEY (tenant_id, bot_id, conversation_id) REFERENCES ap_conversations,
  UNIQUE (tenant_id, bot_id, conversation_id, source_event),
  CONSTRAINT ap_message_direction CHECK (direction IN ('incoming', 'agent', 'application'))
);
CREATE INDEX ap_message_search ON ap_messages USING gin(to_tsvector('simple', body));
CREATE INDEX ap_message_history ON ap_messages (tenant_id, bot_id, conversation_id, event_time, id);
CREATE TABLE ap_knowledge (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL,
  conversation_id uuid NOT NULL, source_message_id uuid NOT NULL,
  body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, id),
  FOREIGN KEY (tenant_id, bot_id, conversation_id, source_message_id) REFERENCES ap_messages
);
`;

const vaultMigration = `
CREATE TABLE ap_bot_secrets (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, name text NOT NULL,
  ciphertext text NOT NULL, access_scope text NOT NULL, origin text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, name),
  FOREIGN KEY (tenant_id, bot_id) REFERENCES ap_bots,
  CHECK (access_scope IN ('all', 'provider'))
);
CREATE TABLE ap_secret_destinations (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, name text NOT NULL, destination_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, bot_id, name, destination_id),
  FOREIGN KEY (tenant_id, bot_id, name) REFERENCES ap_bot_secrets ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, bot_id, destination_id) REFERENCES ap_destinations
);
`;

const tasksMigration = `
CREATE TABLE ap_tasks (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL,
  conversation_id uuid, idempotency_key text NOT NULL, handler text NOT NULL,
  payload jsonb NOT NULL, status text NOT NULL DEFAULT 'queued',
  attempts integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now(), lease_id uuid, lease_until timestamptz,
  checkpoint jsonb, result jsonb, failure text, cancel_requested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, id), UNIQUE (tenant_id, bot_id, idempotency_key),
  FOREIGN KEY (tenant_id, bot_id) REFERENCES ap_bots,
  FOREIGN KEY (tenant_id, bot_id, conversation_id) REFERENCES ap_conversations,
  CHECK (status IN ('queued', 'retrying', 'running', 'waiting-for-external-event',
    'waiting-for-human', 'succeeded', 'failed', 'cancelled', 'expired')),
  CHECK (attempts >= 0 AND max_attempts >= 1 AND attempts <= max_attempts),
  CHECK ((status = 'running' AND lease_id IS NOT NULL AND lease_until IS NOT NULL)
    OR (status <> 'running' AND lease_id IS NULL AND lease_until IS NULL))
);
CREATE INDEX ap_task_due ON ap_tasks (tenant_id, bot_id, available_at, id)
  WHERE status IN ('queued', 'retrying');
`;

const authMigration = `
CREATE TABLE ap_auth_user (
  id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE,
  email_verified boolean NOT NULL DEFAULT false, image text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ap_auth_session (
  id text PRIMARY KEY, expires_at timestamptz NOT NULL, token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  ip_address text, user_agent text, user_id text NOT NULL REFERENCES ap_auth_user ON DELETE CASCADE
);
CREATE INDEX ap_auth_session_user ON ap_auth_session (user_id);
CREATE TABLE ap_auth_account (
  id text PRIMARY KEY, account_id text NOT NULL, provider_id text NOT NULL,
  user_id text NOT NULL REFERENCES ap_auth_user ON DELETE CASCADE,
  access_token text, refresh_token text, id_token text, access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz, scope text, password text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, account_id)
);
CREATE INDEX ap_auth_account_user ON ap_auth_account (user_id);
CREATE TABLE ap_auth_verification (
  id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL, expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ap_auth_verification_identifier ON ap_auth_verification (identifier);
CREATE TABLE ap_tenant_members (
  tenant_id uuid NOT NULL REFERENCES ap_tenants, user_id text NOT NULL REFERENCES ap_auth_user,
  role text NOT NULL CHECK (role IN ('owner', 'admin')), PRIMARY KEY (tenant_id, user_id)
);
CREATE TABLE ap_tenant_registrations (
  user_id text PRIMARY KEY REFERENCES ap_auth_user, tenant_id uuid NOT NULL UNIQUE REFERENCES ap_tenants
);
CREATE TABLE ap_platform_admins (
  user_id text PRIMARY KEY REFERENCES ap_auth_user
);
CREATE TABLE ap_tenant_grants (
  tenant_id uuid PRIMARY KEY REFERENCES ap_tenants,
  schedule_override boolean NOT NULL DEFAULT false, attachments boolean NOT NULL DEFAULT false,
  voice_input boolean NOT NULL DEFAULT false, internet boolean NOT NULL DEFAULT false
);
`;

const platformMigration = `
ALTER TABLE ap_bots ADD COLUMN context text;
ALTER TABLE ap_tenant_grants ADD COLUMN max_active_schedules integer;
ALTER TABLE ap_tenant_grants ADD COLUMN min_schedule_interval_seconds integer;
ALTER TABLE ap_connections ADD COLUMN label text;
ALTER TABLE ap_connections ADD COLUMN credential_name text;
ALTER TABLE ap_connections ADD COLUMN status text NOT NULL DEFAULT 'pending';
ALTER TABLE ap_connections ADD COLUMN capabilities jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE ap_connections ADD COLUMN revoked_at timestamptz;
ALTER TABLE ap_connections ADD COLUMN replaced_by uuid;

CREATE TABLE ap_bot_ai_config (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, base_url text NOT NULL, model text,
  api_key_ciphertext text, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id),
  FOREIGN KEY (tenant_id, bot_id) REFERENCES ap_bots ON DELETE CASCADE
);

CREATE TABLE ap_interactions (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL,
  origin_conversation_id uuid NOT NULL, origin_message_id uuid NOT NULL,
  category text NOT NULL, summary text NOT NULL, status text NOT NULL DEFAULT 'open',
  responder_connection_id uuid, responder_destination_id uuid,
  response_conversation_id uuid, response_message_id uuid,
  dispatch_status text NOT NULL DEFAULT 'pending', failure text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, id),
  FOREIGN KEY (tenant_id, bot_id, origin_conversation_id) REFERENCES ap_conversations,
  CHECK (status IN ('open', 'waiting-for-response', 'response-received', 'resumed',
    'resolved', 'closed', 'cancelled')),
  CHECK (dispatch_status IN ('pending', 'accepted', 'confirmed', 'failed'))
);

CREATE TABLE ap_schedules (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL, kind text NOT NULL,
  prompt text NOT NULL, timezone text NOT NULL, hour integer, minute integer,
  weekday integer, day_of_month integer, month integer, interval_seconds integer,
  run_at timestamptz, next_run_at timestamptz, active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, id),
  FOREIGN KEY (tenant_id, bot_id) REFERENCES ap_bots,
  CHECK (kind IN ('once', 'daily', 'weekly', 'monthly', 'yearly', 'interval', 'event')),
  CHECK (NOT active OR next_run_at IS NOT NULL OR kind = 'event')
);

CREATE TABLE ap_schedule_runs (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL, schedule_id uuid NOT NULL,
  due_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'queued', task_id uuid,
  failure text, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, id),
  FOREIGN KEY (tenant_id, bot_id, schedule_id) REFERENCES ap_schedules ON DELETE CASCADE,
  UNIQUE (tenant_id, bot_id, schedule_id, due_at),
  CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled'))
);

CREATE TABLE ap_outbox (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL,
  connection_id uuid NOT NULL, destination_id uuid NOT NULL, idempotency_key text NOT NULL,
  body text NOT NULL, status text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5, available_at timestamptz NOT NULL DEFAULT now(),
  cause text, last_error text, accepted_at timestamptz, confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, id),
  UNIQUE (tenant_id, bot_id, idempotency_key),
  FOREIGN KEY (tenant_id, bot_id, connection_id) REFERENCES ap_connections,
  CHECK (status IN ('pending', 'retrying', 'accepted', 'confirmed', 'failed')),
  CHECK (attempts >= 0 AND attempts <= max_attempts)
);

CREATE TABLE ap_event_cursors (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, connection_id uuid NOT NULL,
  cursor text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, connection_id),
  FOREIGN KEY (tenant_id, bot_id, connection_id) REFERENCES ap_connections
);

CREATE TABLE ap_event_receipts (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, connection_id uuid NOT NULL,
  source_event text NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, connection_id, source_event),
  FOREIGN KEY (tenant_id, bot_id, connection_id) REFERENCES ap_connections
);

CREATE TABLE ap_attachments (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL, conversation_id uuid NOT NULL,
  message_id uuid, filename text NOT NULL, mime_type text NOT NULL, byte_size integer NOT NULL,
  content bytea, external_ref text, retained boolean NOT NULL DEFAULT false,
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, bot_id, id),
  FOREIGN KEY (tenant_id, bot_id, conversation_id) REFERENCES ap_conversations,
  CHECK (byte_size >= 0),
  CHECK (NOT retained OR content IS NOT NULL OR external_ref IS NOT NULL)
);
`;

const membershipMigration = `
ALTER TABLE ap_tenant_members DROP CONSTRAINT ap_tenant_members_role_check;
ALTER TABLE ap_tenant_members ADD CONSTRAINT ap_tenant_members_role_check
  CHECK (role IN ('owner', 'admin', 'member'));
CREATE INDEX ap_tenant_members_user ON ap_tenant_members (user_id);
`;

const taskDependenciesMigration = `
CREATE TABLE ap_task_dependencies (
  tenant_id uuid NOT NULL, bot_id uuid NOT NULL, task_id uuid NOT NULL, depends_on_task_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, bot_id, task_id, depends_on_task_id),
  FOREIGN KEY (tenant_id, bot_id, task_id) REFERENCES ap_tasks(tenant_id, bot_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, bot_id, depends_on_task_id) REFERENCES ap_tasks(tenant_id, bot_id, id) ON DELETE CASCADE,
  CHECK (task_id <> depends_on_task_id)
);
CREATE INDEX ap_task_dependencies_depends_on ON ap_task_dependencies (tenant_id, bot_id, depends_on_task_id);
`;

const connectionLifecycleMigration = `
ALTER TABLE ap_connections ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '';
ALTER TABLE ap_connections ADD COLUMN IF NOT EXISTS credentials_ciphertext text;
ALTER TABLE ap_connections ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
UPDATE ap_connections SET name = adapter WHERE name = '';
ALTER TABLE ap_connections ALTER COLUMN name DROP DEFAULT;
CREATE UNIQUE INDEX IF NOT EXISTS ap_connections_identity ON ap_connections
  (tenant_id, bot_id, adapter, external_identity) WHERE revoked_at IS NULL;
ALTER TABLE ap_destinations ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
`;
const migrations = [
  migration,
  vaultMigration,
  tasksMigration,
  authMigration,
  platformMigration,
  membershipMigration,
  taskDependenciesMigration,
  connectionLifecycleMigration,
];

export async function migrate(db: Database) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(721034625)`);
    await tx.execute(sql`
      CREATE TABLE IF NOT EXISTS ap_schema_migrations (
        version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const versions = await tx.execute<{ version: number }>(
      sql`SELECT version FROM ap_schema_migrations ORDER BY version`,
    );
    if (
      versions.length > migrations.length ||
      versions.some((row, index) => row.version !== index + 1)
    ) {
      throw new Error("Unsupported application database migration version");
    }
    for (let index = versions.length; index < migrations.length; index++) {
      for (const statement of migrations[index]
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        await tx.execute(sql.raw(statement));
      }
      await tx.execute(sql`INSERT INTO ap_schema_migrations (version) VALUES (${index + 1})`);
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const connection = openDatabase(url);
  try {
    await migrate(connection.db);
    console.log("Application migrations applied");
  } finally {
    await connection.close();
  }
}
