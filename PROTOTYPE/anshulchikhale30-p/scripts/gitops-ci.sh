#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${AGENT_DISPOSABLE_DEVICE:-}" != true ]; then
  test "${GITHUB_REPOSITORY:-}" = everhush/AgentPlatform
  test "${RUNNER_ENVIRONMENT:-}" = github-hosted
fi
kubectl kustomize infra/overlays/ci >/dev/null
kubectl kustomize infra/overlays/managed >/dev/null
# Defaults target the upstream repository. Fork/device runs can override with
# AGENT_GITOPS_REPO and AGENT_GITOPS_REVISION.
revision=${AGENT_GITOPS_REVISION:-$(git rev-parse HEAD)}
project_path=PROTOTYPE/anshulchikhale30-p
repo=${AGENT_GITOPS_REPO:-https://github.com/everhush/AgentPlatform.git}
# Only a published commit can be reconciled by Argo CD's repository server.
git ls-remote "$repo" >/dev/null
kubectl create namespace argocd --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -n argocd --server-side --force-conflicts -f https://raw.githubusercontent.com/argoproj/argo-cd/v3.6.3/manifests/install.yaml
# Redis is required by the repository server. Fail at the missing dependency
# rather than waiting for an unrelated manifest-generation deadline.
if ! kubectl -n argocd rollout status deploy/argocd-redis --timeout=300s; then
  kubectl -n argocd get events --sort-by=.lastTimestamp >&2
  kubectl -n argocd describe pods -l app.kubernetes.io/name=argocd-redis >&2
  exit 1
fi
kubectl -n argocd rollout status deploy/argocd-repo-server --timeout=300s
kubectl -n argocd rollout status statefulset/argocd-application-controller --timeout=300s
kubectl wait crd/applications.argoproj.io --for=condition=Established --timeout=180s
# CI credentials are generated at runtime and never included in evidence.
kubectl create namespace agent-backup-ci --dry-run=client -o yaml | kubectl apply -f -
kubectl create namespace velero --dry-run=client -o yaml | kubectl apply -f -
kubectl create namespace traefik --dry-run=client -o yaml | kubectl apply -f -
# Reuse existing credentials so reruns remain safe and consistent.
if kubectl -n agent-backup-ci get secret rustfs-credentials >/dev/null 2>&1; then
  user=$(kubectl -n agent-backup-ci get secret rustfs-credentials -o jsonpath='{.data.RUSTFS_ACCESS_KEY}' | base64 -d)
  password=$(kubectl -n agent-backup-ci get secret rustfs-credentials -o jsonpath='{.data.RUSTFS_SECRET_KEY}' | base64 -d)
else
  user=ci-backup
  password=$(openssl rand -hex 24)
  kubectl -n agent-backup-ci create secret generic rustfs-credentials --from-literal=RUSTFS_ACCESS_KEY="$user" --from-literal=RUSTFS_SECRET_KEY="$password"
fi
if ! kubectl -n agent-platform get secret barman-storage >/dev/null 2>&1; then
  kubectl -n agent-platform create secret generic barman-storage --from-literal=access-key="$user" --from-literal=secret-key="$password"
fi
kubectl -n agent-platform label secret barman-storage velero.io/exclude-from-backup=true --overwrite
credential=$(mktemp)
chmod 600 "$credential"
trap 'rm -f "$credential"' EXIT
printf '[default]\naws_access_key_id=%s\naws_secret_access_key=%s\n' "$user" "$password" >"$credential"
if ! kubectl -n velero get secret velero-storage >/dev/null 2>&1; then
  kubectl -n velero create secret generic velero-storage --from-file=cloud="$credential"
fi
rm -f "$credential"
kubectl apply -f infra/ci/storage.yaml
if ! kubectl -n agent-backup-ci rollout status deploy/backup-s3 --timeout=300s; then
  kubectl -n agent-backup-ci get pods -o wide
  kubectl -n agent-backup-ci get events --sort-by=.lastTimestamp
  kubectl -n agent-backup-ci logs deploy/backup-s3 --tail=100 || true
  exit 1
fi
# Use the hosted runner's AWS CLI against the local S3 service, never AWS.
command -v aws >/dev/null
kubectl -n agent-backup-ci port-forward --address 127.0.0.1 svc/backup-s3 19000:9000 >/tmp/agent-s3-forward.log 2>&1 &
s3pid=$!
trap 'kill "$s3pid" 2>/dev/null || true; rm -f "$credential"' EXIT
for attempt in $(seq 1 30); do
  if curl --fail --silent --max-time 2 http://127.0.0.1:19000/health >/dev/null; then break; fi
  sleep 1
done
for bucket in agent-postgres agent-kubernetes; do
  if ! AWS_ACCESS_KEY_ID="$user" AWS_SECRET_ACCESS_KEY="$password" AWS_DEFAULT_REGION=us-east-1 AWS_EC2_METADATA_DISABLED=true aws --endpoint-url http://127.0.0.1:19000 s3api head-bucket --bucket "$bucket" >/dev/null 2>&1; then
    AWS_ACCESS_KEY_ID="$user" AWS_SECRET_ACCESS_KEY="$password" AWS_DEFAULT_REGION=us-east-1 AWS_EC2_METADATA_DISABLED=true aws --endpoint-url http://127.0.0.1:19000 s3api create-bucket --bucket "$bucket"
  fi
done
kill "$s3pid"
wait "$s3pid" 2>/dev/null || true
unset password
trap 'rm -f "$credential"' EXIT
sync_wait() {
  local name="$1"
  for attempt in $(seq 1 180); do
    status=$(kubectl -n argocd get application "$name" -o jsonpath='{.status.sync.status}' 2>/dev/null || true)
    health=$(kubectl -n argocd get application "$name" -o jsonpath='{.status.health.status}' 2>/dev/null || true)
    if [ "$status" = Synced ] && [ "$health" = Healthy ]; then return 0; fi
    conditions=$(kubectl -n argocd get application "$name" -o jsonpath='{.status.conditions}' 2>/dev/null || true)
    if [[ "$conditions" == *"ComparisonError"* ]] && [[ "$conditions" == *"values don't meet"* || "$conditions" == *"cycle detected"* ]]; then
      printf '%s\n' "$conditions" >&2
      return 1
    fi
    sleep 3
  done
  kubectl -n argocd get application "$name" -o jsonpath='{.status.conditions}' >&2
  echo "Argo CD application $name did not become Synced and Healthy" >&2
  return 1
}
git_app() {
  local name="$1" path="$2" ns="$3"
  path="$project_path/$path"
  kubectl apply -f - <<EOF
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: $name
  namespace: argocd
spec:
  project: default
  source:
    repoURL: $repo
    targetRevision: $revision
    path: $path
  destination:
    server: https://kubernetes.default.svc
    namespace: $ns
  syncPolicy:
    automated:
      selfHeal: true
      prune: false
    syncOptions:
      - ServerSideApply=true
      - CreateNamespace=true
EOF
  sync_wait "$name"
}
helm_app() {
  local name="$1" ns="$2" chartrepo="$3" chart="$4" version="$5" values="$6"
  values="$project_path/$values"
  kubectl apply -f - <<EOF
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: $name
  namespace: argocd
spec:
  project: default
  sources:
    - repoURL: $chartrepo
      chart: $chart
      targetRevision: "$version"
      helm:
        releaseName: $name
        valueFiles:
          - \$values/$values
    - repoURL: $repo
      targetRevision: $revision
      ref: values
  destination:
    server: https://kubernetes.default.svc
    namespace: $ns
  syncPolicy:
    automated:
      selfHeal: true
      prune: false
    syncOptions:
      - ServerSideApply=true
      - CreateNamespace=true
EOF
  sync_wait "$name"
}
# Adopt the integrity-checked CNPG installation from provision-ci.sh.
git_app cnpg infra/operators/cnpg cnpg-system
git_app cert-manager infra/operators/cert-manager cert-manager
kubectl -n cert-manager rollout status deploy/cert-manager-webhook --timeout=300s
git_app gateway-api infra/operators/gateway-api default
kubectl wait crd/gateways.gateway.networking.k8s.io --for=condition=Established --timeout=180s
git_app barman infra/operators/barman cnpg-system
kubectl -n cnpg-system rollout status deploy/barman-cloud --timeout=300s
helm_app traefik traefik https://traefik.github.io/charts traefik 43.0.0 infra/gitops/traefik-values.yaml
helm_app velero velero https://vmware-tanzu.github.io/helm-charts velero 12.2.5 infra/gitops/velero-values-ci.yaml
kubectl -n velero rollout status deploy/velero --timeout=300s
git_app agent-platform infra/overlays/ci agent-platform
kubectl -n agent-platform rollout status deploy/agent-api --timeout=300s
kubectl -n agent-platform wait cluster agent-db --for=condition=Ready --timeout=600s
kubectl -n agent-platform wait gateway agent-gateway --for=condition=Programmed --timeout=180s
mkdir -p evidence
kubectl -n argocd get applications >evidence/gitops-applications.txt
kubectl -n agent-platform get gateway,httproute >evidence/gateway-status.txt
