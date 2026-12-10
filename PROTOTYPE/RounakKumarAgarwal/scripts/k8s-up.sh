#!/usr/bin/env bash
# `npm run k8s:up`: starts the whole platform in a local Kubernetes cluster with one command.
#   1. local K3s cluster (k3d, runs inside Docker)
#   2. build the app image from this folder and load it into the cluster
#   3. install Argo CD (GitOps), give it your .env values as a ConfigMap/Secret
#   4. Argo CD installs CloudNativePG, the database and the app from deploy/ in Git
#   5. wait until everything is healthy
# Safe to run again: it reuses the cluster and redeploys your current code.
set -euo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash on Windows: don't rewrite /paths in arguments
cd "$(dirname "$0")/.."

CLUSTER=frontdesk
CTX="k3d-$CLUSTER"
OVERLAY=local
ARGOCD_VERSION=v3.6.2
K3D_VERSION=v5.9.0
KUBECTL_VERSION=v1.34.0

step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\033[31mError: %s\033[0m\n' "$*" >&2; exit 1; }

# ---------- tools ----------
step "Checking tools"
command -v node >/dev/null || fail "Node.js is not installed"
command -v git >/dev/null || fail "git is not installed"
command -v docker >/dev/null || fail "Docker is not installed"
docker info >/dev/null 2>&1 || fail "Docker is not running. Start Docker Desktop and try again."
[ -f .env ] || fail ".env not found. Copy .env.example to .env and fill it in."

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) OS=windows EXE=.exe ;;
  Darwin) OS=darwin EXE= ;;
  *) OS=linux EXE= ;;
esac
case "$(uname -m)" in arm64 | aarch64) ARCH=arm64 ;; *) ARCH=amd64 ;; esac

# k3d and kubectl are downloaded into .tools/ if they are not installed.
# They are called by full path, because Git Bash may not see new files on PATH mid-run.
mkdir -p .tools
export PATH="$PWD/.tools:$PATH"
K3D="$(command -v k3d || true)"
if [ -z "$K3D" ]; then
  K3D="$PWD/.tools/k3d$EXE"
  if [ ! -x "$K3D" ]; then
    echo "Downloading k3d $K3D_VERSION"
    curl -fsSL -o "$K3D" "https://github.com/k3d-io/k3d/releases/download/$K3D_VERSION/k3d-$OS-$ARCH$EXE"
    chmod +x "$K3D"
  fi
fi
KUBECTL="$(command -v kubectl || true)"
if [ -z "$KUBECTL" ]; then
  KUBECTL="$PWD/.tools/kubectl$EXE"
  if [ ! -x "$KUBECTL" ]; then
    echo "Downloading kubectl $KUBECTL_VERSION"
    curl -fsSL -o "$KUBECTL" "https://dl.k8s.io/release/$KUBECTL_VERSION/bin/$OS/$ARCH/kubectl$EXE"
    chmod +x "$KUBECTL"
  fi
fi
k3d() { "$K3D" "$@"; }
k() { "$KUBECTL" --context "$CTX" "$@"; }
envget() { node scripts/k8s-env.mjs get "$1"; }

# ---------- Git source for Argo CD ----------
REPO_URL="$(envget GITOPS_REPO_URL)"
[ -n "$REPO_URL" ] || REPO_URL="$(git remote get-url origin)"
REPO_URL="$(echo "$REPO_URL" | sed -E 's#^git@github.com:#https://github.com/#')"
REVISION="$(envget GITOPS_REVISION)"
[ -n "$REVISION" ] || REVISION="$(git rev-parse --abbrev-ref HEAD)"
TOKEN="$(envget GITOPS_TOKEN)"
# Where this project sits inside its Git repo ("" at the root, "MVP/<user>/" in a submission).
PREFIX="$(git rev-parse --show-prefix)"

if [ -n "$(git status --porcelain -- deploy)" ] || [ -n "$(git log "origin/$REVISION..HEAD" --oneline -- deploy 2>/dev/null)" ]; then
  echo "Warning: deploy/ has changes that are not pushed. Argo CD deploys deploy/ from GitHub"
  echo "($REPO_URL, branch $REVISION), so commit and push them first if you want them used."
fi

# ---------- cluster ----------
step "Starting the local cluster ($CLUSTER)"
if k3d cluster list "$CLUSTER" >/dev/null 2>&1; then
  k3d cluster start "$CLUSTER" --wait
else
  # Traefik (ingress) is off until the web app needs it.
  # k3s's bundled Traefik is off: Argo CD installs Traefik from Git instead.
  k3d cluster create "$CLUSTER" --servers 1 --agents 0 --k3s-arg "--disable=traefik@server:0" -p "8080:80@loadbalancer" --wait
fi
# The web app is served at http://localhost:8080 (added to clusters created before it existed).
if ! docker port "k3d-$CLUSTER-serverlb" 2>/dev/null | grep -q ':8080$'; then
  k3d cluster edit "$CLUSTER" --port-add "8080:80@loadbalancer"
fi
k3d kubeconfig merge "$CLUSTER" --kubeconfig-merge-default --kubeconfig-switch-context >/dev/null
k get nodes

# ---------- image ----------
step "Building the app image"
TAG="$(git rev-parse --short HEAD)"
[ -z "$(git status --porcelain)" ] || TAG="$TAG-dev$(date +%s)" # uncommitted changes get a unique tag
docker build -t "agent-platform:$TAG" .
k3d image import "agent-platform:$TAG" -c "$CLUSTER"

# ---------- Argo CD ----------
step "Installing Argo CD $ARGOCD_VERSION"
k create namespace argocd --dry-run=client -o yaml | k apply -f -
k apply -n argocd --server-side --force-conflicts -f "https://raw.githubusercontent.com/argoproj/argo-cd/$ARGOCD_VERSION/manifests/install.yaml" >/dev/null
# Let the parent app wait for each child app's health, so sync waves really run in order.
k patch configmap argocd-cm -n argocd --type merge -p '{"data":{"resource.customizations.health.argoproj.io_Application":"hs = {}\nhs.status = \"Progressing\"\nhs.message = \"\"\nif obj.status ~= nil and obj.status.health ~= nil then\n  hs.status = obj.status.health.status\n  if obj.status.health.message ~= nil then hs.message = obj.status.health.message end\nend\nreturn hs\n"}}' >/dev/null
k rollout status -n argocd deploy/argocd-repo-server --timeout=300s
k rollout status -n argocd statefulset/argocd-application-controller --timeout=300s

if [ -n "$TOKEN" ]; then
  # Read access to a private repo (a fine-grained GitHub token with Contents: read-only).
  k apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: repo-agent-platform
  namespace: argocd
  labels: { argocd.argoproj.io/secret-type: repository }
stringData: { type: git, url: "$REPO_URL", username: x-access-token, password: "$TOKEN" }
EOF
fi

# ---------- app settings from .env ----------
step "Loading settings from .env into the cluster"
k create namespace agent-platform --dry-run=client -o yaml | k apply -f -
node scripts/k8s-env.mjs manifests | k apply -f -
# Random keys the app needs, created once and kept: BETTER_AUTH_SECRET (changing it signs
# everyone out) and VAULT_KEY (encrypts bot secrets; changing it makes saved secrets unreadable).
rand() { node -e 'console.log(require("crypto").randomBytes(32).toString("base64url"))'; }
if ! k get secret agent-platform-generated -n agent-platform >/dev/null 2>&1; then
  k create secret generic agent-platform-generated -n agent-platform --from-literal=BETTER_AUTH_SECRET="$(rand)" --from-literal=VAULT_KEY="$(rand)"
elif [ -z "$(k get secret agent-platform-generated -n agent-platform -o jsonpath='{.data.VAULT_KEY}')" ]; then
  k patch secret agent-platform-generated -n agent-platform --type merge -p "{\"stringData\":{\"VAULT_KEY\":\"$(rand)\"}}" >/dev/null
fi

# ---------- GitOps ----------
step "Deploying from $REPO_URL (branch $REVISION, folder /${PREFIX}deploy) with image agent-platform:$TAG"
k apply -f - <<EOF
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: root
  namespace: argocd
spec:
  project: default
  source:
    repoURL: $REPO_URL
    targetRevision: $REVISION
    path: ${PREFIX}deploy/argocd/apps
    kustomize:
      patches:
        - target: { kind: Application, labelSelector: agent-platform/source=self }
          patch: |
            - { op: replace, path: /spec/source/repoURL, value: "$REPO_URL" }
            - { op: replace, path: /spec/source/targetRevision, value: "$REVISION" }
        - target: { kind: Application, name: database }
          patch: |
            - { op: replace, path: /spec/source/path, value: ${PREFIX}deploy/database }
        - target: { kind: Application, name: platform }
          patch: |
            - { op: replace, path: /spec/source/path, value: ${PREFIX}deploy/overlays/$OVERLAY }
            - { op: add, path: /spec/source/kustomize, value: { images: ["agent-platform=agent-platform:$TAG"] } }
  destination: { server: https://kubernetes.default.svc, namespace: argocd }
  syncPolicy:
    automated: { prune: true, selfHeal: true }
EOF
# Pick up new .env values even when the image did not change.
k rollout restart -n agent-platform deploy/agent-platform deploy/discord-gateway deploy/web >/dev/null 2>&1 || true
k annotate application root -n argocd argocd.argoproj.io/refresh=hard --overwrite >/dev/null

# ---------- wait ----------
step "Waiting for everything to become healthy (first run takes several minutes)"
deadline=$(($(date +%s) + 1200))
while :; do
  line=""
  for app in gateway-api-crds cnpg-operator traefik database platform; do
    s="$(k get application "$app" -n argocd -o jsonpath='{.status.sync.status}/{.status.health.status}' 2>/dev/null || true)"
    line="$line $app=${s:-pending}"
  done
  printf '\r%s   ' "$line"
  case "$line" in *"platform=Synced/Healthy"*) echo; break ;; esac
  if [ "$(date +%s)" -gt "$deadline" ]; then
    echo
    k get applications -n argocd
    k get pods -A
    fail "Not healthy after 20 minutes. See the statuses above, or run: kubectl get application platform -n argocd -o yaml"
  fi
  sleep 10
done
k get pods -n agent-platform

cat <<EOF

The platform is running in the local cluster.
  Web app:    http://localhost:8080
  WhatsApp:   needs a public HTTPS address for Meta's webhook (VPS deployment), at /eve/v1/whatsapp
  Logs:       kubectl logs -n agent-platform deploy/agent-platform -f
              kubectl logs -n agent-platform deploy/web -f
              kubectl logs -n agent-platform deploy/discord-gateway -f
  Settings:   kubectl exec -n agent-platform deploy/agent-platform -- npm run bot:settings
              (add: -- requireMention=false  to change one)
  Argo CD UI: kubectl port-forward -n argocd svc/argocd-server 8443:443  -> https://localhost:8443
              user admin, password: kubectl get secret argocd-initial-admin-secret -n argocd -o jsonpath='{.data.password}' | base64 -d
  Stop:       npm run k8s:down   (data is kept; npm run k8s:up starts it again)
EOF
