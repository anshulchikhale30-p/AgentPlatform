#!/usr/bin/env bash
# Build a single-architecture OCI image without a daemon or an existing image store.
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:-}"
case "$mode" in
  k3s) test "$#" -eq 1; sudo k3s ctr version >/dev/null ;;
  archive) test "$#" -eq 2; output="$(realpath -m "$2")"; test ! -e "$output"; test -d "$(dirname "$output")" ;;
  *) echo 'Usage: bash scripts/build-oci.sh k3s | archive /absolute/output.tar' >&2; exit 2 ;;
esac
test -z "$(git status --porcelain --untracked-files=no)"
command -v buildah >/dev/null
work="$(mktemp -d)"
b() { sudo buildah --root "$work/store" --runroot "$work/run" --storage-driver overlay "$@"; }
cleanup() {
  b rm --all >/dev/null 2>&1 || true
  b rmi --all --force >/dev/null 2>&1 || true
  sudo rm -rf -- "$work"
}
trap cleanup EXIT
mkdir "$work/context"
# Only tracked application sources and locked dependencies enter the image.
# `scripts/` ships the Discord Gateway and outbox workers that run as their own
# deployments, so the same image serves the API, EVE and the workers.
sources=(app agent scripts package.json package-lock.json tsconfig.json vite.config.ts LICENSE NOTICE)
if git ls-tree -d --name-only HEAD -- src | grep -qx src; then sources+=(src); fi
git archive HEAD "${sources[@]}" | tar -x -C "$work/context"
base="${AGENT_OCI_BASE_IMAGE:-docker.io/library/node:24-bookworm-slim}"
ctr="$(b from --pull=always "$base")"
b config --workingdir /app "$ctr"
b copy "$ctr" "$work/context/package.json" "$work/context/package-lock.json" /app/
b run --isolation chroot "$ctr" -- npm ci --no-audit --no-fund
b copy "$ctr" "$work/context/" /app/
# EVE needs a database URL while bundling the channel module; the value is not
# used until the runtime starts with its real environment.
b run --isolation chroot --env DATABASE_URL=postgres://build:build@127.0.0.1:5432/build --env WORKFLOW_POSTGRES_URL=postgres://build:build@127.0.0.1:5432/build "$ctr" -- ./node_modules/.bin/eve build
b run --isolation chroot "$ctr" -- npm run build
b config --env NODE_ENV=production --env HOST=0.0.0.0 --env PORT=3000 --user 1000 --port 3000 --entrypoint '[]' --cmd '["npm","run","start","--","--host","0.0.0.0","--port","3000"]' "$ctr"
b commit --format oci "$ctr" localhost/agent-platform:ci
b push --format oci localhost/agent-platform:ci "oci-archive:$work/image.tar:ci"
# Check the archive is an actual OCI image layout before importing or publishing.
sudo tar -tf "$work/image.tar" | grep -Fx 'oci-layout'
sudo tar -tf "$work/image.tar" | grep -Fx 'index.json'
if [ "$mode" = k3s ]; then
  sudo k3s ctr -n k8s.io images import --base-name localhost/agent-platform "$work/image.tar"
  sudo k3s ctr -n k8s.io images list -q | grep -Fx 'localhost/agent-platform:ci'
else
  sudo install -m 0644 -o "$(id -u)" -g "$(id -g)" "$work/image.tar" "$output"
  sha256sum "$output"
fi
