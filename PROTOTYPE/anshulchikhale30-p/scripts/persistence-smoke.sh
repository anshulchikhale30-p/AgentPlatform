#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${AGENT_DISPOSABLE_DEVICE:-}" != true ]; then
  test "${GITHUB_REPOSITORY:-}" = everhush/AgentPlatform
  test "${RUNNER_ENVIRONMENT:-}" = github-hosted
fi
npm ci --no-audit --no-fund
kubectl -n agent-platform port-forward --address 127.0.0.1 svc/agent-db-rw 15432:5432 >/tmp/agent-db-forward.log 2>&1 &
pid=$!
kubectl -n agent-platform port-forward --address 127.0.0.1 svc/agent-api 13000:3000 >/tmp/agent-api-forward.log 2>&1 &
api_pid=$!
trap 'kill "$pid" "$api_pid" 2>/dev/null || true; wait "$pid" "$api_pid" 2>/dev/null || true' EXIT
for attempt in $(seq 1 30); do
  if (echo >/dev/tcp/127.0.0.1/15432) 2>/dev/null; then break; fi
  sleep 1
done
export DATABASE_URL="$(kubectl -n agent-platform get secret agent-db-app -o jsonpath='{.data.uri}' | base64 -d)"
export AGENT_DISPOSABLE_DATABASE=true
export BETTER_AUTH_URL=http://localhost:13000
export BETTER_AUTH_SECRET="$(kubectl -n agent-platform get secret agent-auth-credentials -o jsonpath='{.data.secret}' | base64 -d)"
for attempt in $(seq 1 30); do
  if curl --fail --silent --max-time 2 http://127.0.0.1:13000/api/v1/ready >/dev/null; then break; fi
  sleep 1
done
mkdir -p evidence
node scripts/persistence-integration.ts | tee evidence/persistence-repository.txt
node scripts/auth-integration.ts | tee evidence/auth-integration.txt
unset DATABASE_URL BETTER_AUTH_SECRET BETTER_AUTH_URL
