#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  checks)
    node scripts/check-node.ts
    npm ci --no-audit --no-fund
    npm run check
    if [ -n "${AGENT_STATIC_TEST_REPORT:-}" ]; then
      test_report="$AGENT_STATIC_TEST_REPORT"
      test ! -e "$test_report"
    else
      test_report=$(mktemp -t agent-platform-tests.XXXXXX.json)
      trap 'rm -f "$test_report"' EXIT
    fi
    npm test -- --reporter=json --outputFile="$test_report"
    node scripts/verify-static-test-report.ts "$test_report"
    DATABASE_URL=postgres://build:build@127.0.0.1:5432/build \
      WORKFLOW_POSTGRES_URL=postgres://build:build@127.0.0.1:5432/build \
      ./node_modules/.bin/eve build
    npm run build
    for f in scripts/*.sh; do bash -n "$f"; done
    test ! -e Dockerfile && test ! -e .dockerignore
    ;;
  kubernetes)
    test "${2:-}" = --confirm-disposable
    test "$#" -eq 2
    test -z "$(git status --porcelain --untracked-files=no)"
    test ! -e /etc/rancher/k3s/k3s.yaml
    test ! -e "$HOME/.kube/config"
    test -z "${KUBECONFIG:-}"
    for cmd in node npm git curl jq; do command -v "$cmd" >/dev/null; done
    export AGENT_DISPOSABLE_DEVICE=true
    bash scripts/device-validate.sh checks
    bash scripts/install-oci-tools.sh
    bash scripts/provision-ci.sh
    bash scripts/build-oci.sh k3s
    bash scripts/kubernetes-smoke.sh
    bash scripts/persistence-smoke.sh
    bash scripts/gitops-ci.sh
    bash scripts/backup-smoke.sh
    ;;
  *) echo 'Usage: bash scripts/device-validate.sh checks | kubernetes --confirm-disposable' >&2; exit 2 ;;
esac
