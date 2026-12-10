#!/usr/bin/env bash
# Seeds the local test accounts used by tests/browser/dashboard.py (password sign-in must be on).
set -euo pipefail
BASE="${BASE_URL:-http://localhost:8080}"
for u in "owner@example.test:Olivia Owner" "admin@example.test:Ada Admin" "member@example.test:Milo Member" "outsider@example.test:Oscar Outsider"; do
  curl -sf -o /dev/null -H content-type:application/json -H "origin: $BASE" -X POST "$BASE/api/auth/sign-up/email" \
    -d "{\"email\":\"${u%%:*}\",\"password\":\"password-123\",\"name\":\"${u#*:}\"}" || echo "(${u%%:*} already exists)"
done
psql "$DATABASE_URL" -qc "insert into tenant_members (tenant_id, email, role)
  select id, 'member@example.test', 'member' from tenants where slug = 'default'
  union all select id, 'invited.admin@example.test', 'admin' from tenants where slug = 'default'
  on conflict do nothing"
