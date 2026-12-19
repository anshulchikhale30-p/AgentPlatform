# AKS fallback qualification (Issue #13 local prep)

This document is **preparation only**. No Azure resources were created, no cluster
was deployed, no money was spent, and no DNS/TLS was changed. AKS is accepted by the mentor as
a valid managed Kubernetes target for the public showcase, but this is **not OKE**
and does not by itself close Issue #13. Deployment requires explicit approval and
local-only access details.

## Why AKS

- Real managed Kubernetes control plane and node pools.
- Azure Container Registry (ACR) for an immutable image digest.
- Azure managed CSI StorageClass for CloudNativePG PVCs.
- Azure Blob Storage for Barman PostgreSQL backups and Velero cluster backups.
- Public HTTPS through an AKS Load Balancer/public IP plus Ingress/Gateway API
  with cert-manager or an imported certificate.

## Cost warning

The AKS control plane has a free tier, but node pools, load balancers, public IPs,
ACR storage and Blob storage are billable. Nothing here authorizes resource
creation, deployment, or spending. Explicit approval and an available card/budget
are required before any of it.

## Prerequisites (provide locally on the VM, never in chat)

- Azure subscription ID, tenant, resource group and region (names only).
- An AKS cluster name and kubeconfig at a local path, or explicit permission and
  approval to create one. The kubeconfig contents must not be pasted into chat.
- A `kubectl` context name for that cluster.
- An existing ACR login server and repository, plus a scoped auth file path for
  Skopeo (`REGISTRY_AUTH_FILE`). No registry keys in Git or chat.
- The exact worker StorageClass name, normally `managed-csi` or
  `managed-csi-premium`.
- A CloudNativePG operator version compatible with the recorded manifests.
- Two independent Azure Blob containers: one for Barman PostgreSQL backups and
  one for Velero. Secrets `barman-storage` (connection string) and
  `velero-storage` must be created out of band, never committed.
- An approved HTTPS hostname, DNS control and TLS Secret source
  (cert-manager or imported certificate). No DNS/TLS changes by this repo.
- Network reachability: nodes can pull from ACR and reach the Blob endpoints.

## Mapping from repo defaults to AKS

| Concern | Repo default / CI | AKS target |
| --- | --- | --- |
| Image build | `scripts/build-oci.sh` (Buildah, daemonless) | unchanged |
| Image registry | `localhost/agent-platform:ci` | `example.azurecr.io/agent-platform@sha256:...` |
| Storage class | disposable K3s local path | `managed-csi` (or approved premium class) |
| Database | CloudNativePG `agent-db` | unchanged operator/CRD |
| Postgres backup | in-cluster RustFS S3 | Azure Blob via Barman `azure://` + `barman-storage` |
| Cluster backup | Velero AWS plugin, in-cluster S3 | `velero-plugin-for-azure`, Blob container, `velero-storage` |
| Ingress | private Gateway/HTTPRoute | HTTPS Gateway listener on 443, `agent-tls`, public Load Balancer |
| Identity | Kubernetes Secret references | optionally Azure Workload Identity / Managed Identity |
| DR drill | #24, gated | still separate and approval-gated |

The example overlay is `infra/overlays/aks/kustomization.yaml`. It uses placeholders
only. Do not apply it unchanged. The real ACR digest, StorageClass, Blob secret
names and TLS hostname belong in the deployment GitOps repository.

## Local-only work in this change

- Added the AKS mapping/checklist above.
- Added an AKS example overlay with immutable ACR image, `managed-csi`, Azure Blob
  backup reference and HTTPS Gateway listener.
- Added local tests that validate the overlay and renderer behavior.
- No Azure API calls, no cluster context changes, no image push, no deploy.

## Steps for the approved run only

1. Confirm the local context and storage class:

   ```sh
   test -n "$CONTEXT" && test -n "$STORAGE_CLASS"
   kubectl --context "$CONTEXT" get storageclass "$STORAGE_CLASS"
   kubectl --context "$CONTEXT" get crd clusters.postgresql.cnpg.io
   ```

2. Build and publish the image with Buildah/Skopeo as described in
   [managed Kubernetes](managed-kubernetes.md), using the ACR repository and
   scoped auth file. Record the immutable digest.

3. Render from the base manifests (the renderer refuses mutable tags and invalid
   storage classes):

   ```sh
   node scripts/render-managed-kubernetes.ts --image "$REGISTRY_REPO@$DIGEST" \
     --storage-class "$STORAGE_CLASS" --output aks-render
   ```

4. Review rendered YAML, then apply only to the approved evaluation cluster:

   ```sh
   kubectl --context "$CONTEXT" apply -f aks-render/namespace.yaml
   kubectl --context "$CONTEXT" apply --dry-run=server -f aks-render/database.yaml
   kubectl --context "$CONTEXT" apply -f aks-render/database.yaml
   kubectl --context "$CONTEXT" -n agent-platform wait cluster agent-db --for=condition=Ready --timeout=600s
   kubectl --context "$CONTEXT" apply --dry-run=server -f aks-render/app.yaml
   kubectl --context "$CONTEXT" apply -f aks-render/app.yaml
   kubectl --context "$CONTEXT" -n agent-platform rollout status deployment/agent-api --timeout=300s
   ```

5. Verify privately first with port-forward and `curl` on `/api/v1/health` and
   `/api/v1/ready`. Only then enable/verify the public HTTPS Route/Gateway and
   record the browser walkthrough.

## Evidence to capture

`kubectl get nodes`, pods and services, the ACR image digest, the public HTTPS URL,
health/readiness responses, and the browser walkthrough. Label it clearly as
**AKS evaluation/demo**, not OKE and not production. Do not close Issue #13 from
this prep PR; closure belongs to the maintainer after the approved run.
