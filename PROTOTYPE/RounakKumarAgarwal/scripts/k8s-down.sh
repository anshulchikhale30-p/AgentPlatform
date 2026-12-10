#!/usr/bin/env bash
# `npm run k8s:down`: stops the local cluster. Data (the database volume) is kept.
# `npm run k8s:down -- --delete`: deletes the cluster and all its data.
set -euo pipefail
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")/.."
export PATH="$PWD/.tools:$PATH"
K3D="$(command -v k3d || echo "$PWD/.tools/k3d.exe")"
[ -x "$K3D" ] || K3D="$PWD/.tools/k3d"

if [ "${1:-}" = "--delete" ]; then
  "$K3D" cluster delete frontdesk
else
  "$K3D" cluster stop frontdesk
fi
