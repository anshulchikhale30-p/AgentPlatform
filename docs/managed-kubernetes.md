# Kubernetes evaluation deployment

This scaffold uses the same Kubernetes-only pattern as [VM Interface](https://github.com/everhush/vm_interface/tree/0f201f62f34af0bd38439a52c9b3b70258f91576): a daemonless Buildah OCI build, K3s/containerd for disposable qualification, native YAML manifests, and CloudNativePG. The VM-specific KubeVirt/CDI, KVM, VNC, recording, guest media and storage growth components are deliberately not imported.

## Disposable local or CI validation

Use a fresh authorized Linux x86_64 or AArch64 host with Node.js 24.11+, Git, Bash, curl, jq, sudo and outbound access to the package and release sources. Never use an existing cluster, shared runner or personal machine. The script refuses an existing K3s installation, kubeconfig or dirty tracked checkout. The K3s installer, architecture-specific binaries and CloudNativePG operator assets reuse the exact size/SHA256 pins from VM Interface in `scripts/provision-sources.json`. Integrity pins are not publisher signature verification.

```sh
bash scripts/device-validate.sh kubernetes --confirm-disposable
```

The script runs static checks, installs Buildah, provisions K3s and CloudNativePG, waits for the database cluster, builds and imports the application image directly into containerd, applies the Kubernetes application manifests and verifies the actual service response through a loopback port-forward. Evidence is written under `evidence/`. The operator owns disposal of the dedicated cluster. Hosted CI runs the same components for both maintained branches; pull requests run only unprivileged static checks.

The app runs as UID/GID 1000 with no service account token, dropped capabilities and no privilege escalation. The ClusterIP Service is private. CloudNativePG generates the database credentials in its app secret; the application receives the URI by reference, not from tracked credentials. The health route proves HTTP liveness; readiness checks a real PostgreSQL query. Tenant, bot and provider readiness remain implementation work.

## Managed Kubernetes

Use an authorized dedicated evaluation cluster, a ready CloudNativePG operator compatible with the recorded version, a working provider CSI StorageClass, and a registry reachable by the worker nodes. The local K3s provisioning script must never be run against a managed cluster. Build on an authorized Linux build host with Buildah:

```sh
bash scripts/install-oci-tools.sh
bash scripts/build-oci.sh archive /tmp/agent-platform.oci.tar
```

Publish only to an explicitly authorized existing OCI registry using Skopeo and scoped existing registry credentials. Match the target worker architecture; no paid provisioning or publication is performed by CI. The `docker://` spelling is Skopeo's registry transport, not a daemon.

```sh
test -n "$REGISTRY_REPO" && test -n "$TAG" && test -f "$REGISTRY_AUTH_FILE"
umask 077
DIGEST_FILE=$(mktemp)
skopeo copy --preserve-digests --dest-authfile "$REGISTRY_AUTH_FILE" \
  --digestfile "$DIGEST_FILE" oci-archive:/tmp/agent-platform.oci.tar:ci \
  "docker://$REGISTRY_REPO:$TAG"
DIGEST=$(cat "$DIGEST_FILE")
test "$DIGEST" = "$(skopeo inspect --authfile "$REGISTRY_AUTH_FILE" --format '{{.Digest}}' "docker://$REGISTRY_REPO:$TAG")"
rm -f "$DIGEST_FILE"
node scripts/render-managed-kubernetes.ts --image "$REGISTRY_REPO@$DIGEST" \
  --storage-class "$STORAGE_CLASS" --output managed-render
```

Review the rendered YAML and image permissions. The renderer refuses mutable image tags and malformed storage classes. Verify your explicit authorized context and actual storage class before applying:

```sh
test -n "$CONTEXT" && test -n "$STORAGE_CLASS"
kubectl --context "$CONTEXT" get storageclass "$STORAGE_CLASS"
kubectl --context "$CONTEXT" get crd clusters.postgresql.cnpg.io
kubectl --context "$CONTEXT" apply -f managed-render/namespace.yaml
kubectl --context "$CONTEXT" apply --dry-run=server -f managed-render/database.yaml
kubectl --context "$CONTEXT" apply -f managed-render/database.yaml
kubectl --context "$CONTEXT" -n agent-platform wait cluster agent-db --for=condition=Ready --timeout=600s
kubectl --context "$CONTEXT" apply --dry-run=server -f managed-render/app.yaml
kubectl --context "$CONTEXT" apply -f managed-render/app.yaml
kubectl --context "$CONTEXT" -n agent-platform rollout status deployment/agent-api --timeout=300s
kubectl --context "$CONTEXT" -n agent-platform port-forward --address 127.0.0.1 service/agent-api 3000:3000
```

Use private operator-authorized access. This manual procedure is only a basic managed-cluster smoke test. For the GitOps, Gateway API and backup-enabled foundation see [foundation configuration](foundation.md). Managed runtime, production security, network policy, provider-specific storage and external HTTPS require separate validation. No public ingress is configured by the manual procedure.

## Provider mappings

For the AKS fallback preparation, see [AKS qualification](aks-qualification.md). The generic renderer and immutable-image rules are shared; AKS-specific registry, StorageClass, backup and ingress values belong in the deployment GitOps repository, not in this scaffold.
