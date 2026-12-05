#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${AGENT_DISPOSABLE_DEVICE:-}" != true ]; then
  test "${GITHUB_REPOSITORY:-}" = everhush/AgentPlatform
  test "${RUNNER_ENVIRONMENT:-}" = github-hosted
fi
command -v npx >/dev/null
mkdir -p evidence/browser
rm -rf evidence/browser-auth
export PLAYWRIGHT_AUTH_DIR="$PWD/evidence/browser-auth"
kubectl -n agent-platform port-forward --address 127.0.0.1 svc/agent-db-rw 15432:5432 >evidence/browser/database-forward.log 2>&1 &
database_pid=$!
kubectl -n agent-platform port-forward --address 127.0.0.1 svc/agent-api 13000:3000 >evidence/browser/api-forward.log 2>&1 &
api_pid=$!
trap 'kill "$database_pid" "$api_pid" 2>/dev/null || true; wait "$database_pid" "$api_pid" 2>/dev/null || true' EXIT
for attempt in $(seq 1 30); do
  if (echo >/dev/tcp/127.0.0.1/15432) 2>/dev/null; then break; fi
  sleep 1
done
(echo >/dev/tcp/127.0.0.1/15432) 2>/dev/null
export DATABASE_URL="$(kubectl -n agent-platform get secret agent-db-app -o jsonpath='{.data.uri}' | base64 -d)"
export AGENT_DISPOSABLE_DATABASE=true
export BETTER_AUTH_URL=http://localhost:13000
export BETTER_AUTH_SECRET="$(kubectl -n agent-platform get secret agent-auth-credentials -o jsonpath='{.data.secret}' | base64 -d)"
for attempt in $(seq 1 30); do
  if curl --fail --silent --max-time 2 http://127.0.0.1:13000/api/v1/ready >/dev/null; then break; fi
  sleep 1
done
curl --fail --silent --max-time 5 http://127.0.0.1:13000/api/v1/ready >/dev/null
npm ci --no-audit --no-fund
npx playwright install --with-deps chromium
node scripts/browser-seed.ts | tee evidence/browser/seed.txt
npx playwright test
