#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${AGENT_DISPOSABLE_DEVICE:-}" != true ]; then
  test "${GITHUB_REPOSITORY:-}" = everhush/AgentPlatform
  test "${RUNNER_ENVIRONMENT:-}" = github-hosted
fi
mkdir -p evidence
# Test-only credentials are generated in the disposable cluster; never commit them.
kubectl -n agent-platform create configmap agent-auth-config --from-literal=base-url=http://localhost:13000
kubectl -n agent-platform create secret generic agent-auth-credentials \
  --from-literal=secret="$(openssl rand -hex 32)" \
  --from-literal=google-client-id=ci-only --from-literal=google-client-secret=ci-only
kubectl -n agent-platform create secret generic agent-vault-key --from-literal=key="$(openssl rand -base64 32)"
kubectl apply --dry-run=server -f infra/base/app.yaml
kubectl apply --dry-run=server -f infra/base/eve.yaml
kubectl apply --dry-run=server -f infra/base/discord-gateway.yaml
kubectl apply --dry-run=server -f infra/base/discord-outbox.yaml
kubectl apply -f infra/base/app.yaml
kubectl apply -f infra/base/eve.yaml
kubectl apply -f infra/base/discord-gateway.yaml
kubectl apply -f infra/base/discord-outbox.yaml
kubectl -n agent-platform rollout status deployment/agent-api --timeout=300s
kubectl -n agent-platform rollout status deployment/agent-eve --timeout=300s
kubectl -n agent-platform rollout status deployment/agent-discord-gateway --timeout=300s
kubectl -n agent-platform rollout status deployment/agent-discord-outbox --timeout=300s
kubectl -n agent-platform get deployment agent-api -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -Fx 'localhost/agent-platform:ci'
kubectl -n agent-platform get deployment agent-eve -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -Fx 'localhost/agent-platform:ci'
kubectl -n agent-platform get deployment agent-discord-gateway -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -Fx 'localhost/agent-platform:ci'
kubectl -n agent-platform get deployment agent-discord-outbox -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -Fx 'localhost/agent-platform:ci'
for attempt in $(seq 1 60); do
  if kubectl -n agent-platform get endpoints agent-eve -o jsonpath='{.subsets[0].addresses[0].ip}' | grep -q .; then break; fi
  sleep 2
done
test -n "$(kubectl -n agent-platform get endpoints agent-eve -o jsonpath='{.subsets[0].addresses[0].ip}')"
kubectl -n agent-platform get deployment agent-eve -o yaml >evidence/eve-deployment.yaml
kubectl -n agent-platform get endpoints agent-eve -o wide >evidence/eve-endpoints.txt
kubectl -n agent-platform port-forward --address 127.0.0.1 service/agent-api 13000:3000 >evidence/port-forward.log 2>&1 &
pid=$!
cleanup() { kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; }
trap cleanup EXIT
for attempt in $(seq 1 30); do
  kill -0 "$pid"
  if curl --fail --silent --max-time 5 http://127.0.0.1:13000/api/v1/health >evidence/health.json && jq -e '.status == "ok"' evidence/health.json; then
    kubectl -n agent-platform get pods -o wide >evidence/pods.txt
    kubectl -n agent-platform get cluster agent-db >evidence/database-status.txt
    git rev-parse HEAD >evidence/commit.txt
    exit 0
  fi
  sleep 2
done
echo 'Kubernetes application liveness failed' >&2
exit 1
