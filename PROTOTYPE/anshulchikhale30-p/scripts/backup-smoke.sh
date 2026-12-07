#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${AGENT_DISPOSABLE_DEVICE:-}" != true ]; then
  test "${GITHUB_REPOSITORY:-}" = everhush/AgentPlatform
  test "${RUNNER_ENVIRONMENT:-}" = github-hosted
fi
mkdir -p evidence
ns=agent-platform
# Poll the actual application through Traefik and require the DB query to succeed.
kubectl -n traefik port-forward --address 127.0.0.1 svc/traefik 13001:80 >evidence/gateway-forward.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
ready=false
for attempt in $(seq 1 60); do
  if curl --fail --silent --max-time 5 http://127.0.0.1:13001/api/v1/ready >evidence/readiness.json && jq -e '.status == "ready"' evidence/readiness.json; then ready=true; break; fi
  sleep 2
done
test "$ready" = true
primary() { kubectl -n "$ns" get cluster "$1" -o jsonpath='{.status.currentPrimary}'; }
db() { kubectl -n "$ns" exec "$(primary "$1")" -c postgres -- psql -X -v ON_ERROR_STOP=1 -d app -Atc "$2"; }
marker=$(openssl rand -hex 12)
db agent-db "CREATE TABLE IF NOT EXISTS ci_persistence (value text PRIMARY KEY); INSERT INTO ci_persistence VALUES ('$marker');"
# Verify the data survives replacement of the PostgreSQL pod, not just an app restart.
kubectl -n "$ns" delete pod "$(primary agent-db)" --wait=true
for attempt in $(seq 1 120); do
  if [ "$(db agent-db "SELECT value FROM ci_persistence WHERE value='$marker'" 2>/dev/null || true)" = "$marker" ]; then break; fi
  sleep 3
done
test "$(db agent-db "SELECT value FROM ci_persistence WHERE value='$marker'")" = "$marker"
printf 'database marker survived pod replacement\n' >evidence/persistence.txt
# Force WAL rotation and wait for a real Barman backup.
db agent-db 'SELECT pg_switch_wal();'
kubectl apply -f - <<EOF
apiVersion: postgresql.cnpg.io/v1
kind: Backup
metadata:
  name: ci-barman
  namespace: $ns
spec:
  cluster:
    name: agent-db
  method: plugin
  pluginConfiguration:
    name: barman-cloud.cloudnative-pg.io
EOF
kubectl -n "$ns" wait backups.postgresql.cnpg.io/ci-barman --for=jsonpath='{.status.phase}'=completed --timeout=900s
# A second write after the base backup must be recovered from WAL.
walmarker=$(openssl rand -hex 12)
db agent-db "INSERT INTO ci_persistence VALUES ('$walmarker');"
walfile=$(db agent-db 'SELECT pg_walfile_name(pg_current_wal_lsn());')
db agent-db 'SELECT pg_switch_wal();'
for attempt in $(seq 1 120); do
  archived=$(db agent-db 'SELECT last_archived_wal FROM pg_stat_archiver;' || true)
  if [[ "$archived" == "$walfile" || "$archived" > "$walfile" ]]; then break; fi
  sleep 3
done
[[ "$archived" == "$walfile" || "$archived" > "$walfile" ]]
kubectl apply -f - <<EOF
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata:
  name: agent-db-restored
  namespace: $ns
spec:
  # Keep restore on the same pinned image line as the source cluster.
  imageName: ghcr.io/cloudnative-pg/postgresql:18.4-system-trixie
  instances: 1
  storage:
    size: 2Gi
  bootstrap:
    recovery:
      source: original
  externalClusters:
    - name: original
      plugin:
        name: barman-cloud.cloudnative-pg.io
        parameters:
          barmanObjectName: agent-backups
          serverName: agent-db
EOF
kubectl -n "$ns" wait cluster/agent-db-restored --for=condition=Ready --timeout=900s
test "$(db agent-db-restored "SELECT count(*) FROM ci_persistence WHERE value IN ('$marker','$walmarker')")" = 2
printf 'base backup and subsequent WAL recovered into separate cluster\n' >evidence/barman-restore.txt
# Verify a disposable secret actually survives a Velero backup/restore.
kubectl -n velero wait backupstoragelocation/default --for=jsonpath='{.status.phase}'=Available --timeout=300s
kubectl -n "$ns" create secret generic ci-recovery-check --from-literal=marker="$marker"
kubectl -n "$ns" label secret ci-recovery-check ci-restore-check=true
kubectl apply -f - <<EOF
apiVersion: velero.io/v1
kind: Backup
metadata:
  name: ci-secret-backup
  namespace: velero
spec:
  includedNamespaces: [$ns]
  includedResources: [secrets]
  labelSelector:
    matchLabels:
      ci-restore-check: "true"
  storageLocation: default
  snapshotVolumes: false
  ttl: 1h
EOF
kubectl -n velero wait backups.velero.io/ci-secret-backup --for=jsonpath='{.status.phase}'=Completed --timeout=600s
kubectl create namespace agent-restore-ci
kubectl apply -f - <<EOF
apiVersion: velero.io/v1
kind: Restore
metadata:
  name: ci-secret-restore
  namespace: velero
spec:
  backupName: ci-secret-backup
  namespaceMapping:
    $ns: agent-restore-ci
  includedResources: [secrets]
EOF
kubectl -n velero wait restores.velero.io/ci-secret-restore --for=jsonpath='{.status.phase}'=Completed --timeout=600s
test "$(kubectl -n agent-restore-ci get secret ci-recovery-check -o jsonpath='{.data.marker}' | base64 -d)" = "$marker"
printf 'Velero restored disposable Secret in separate namespace\n' >evidence/velero-restore.txt
