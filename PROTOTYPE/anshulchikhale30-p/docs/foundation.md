# Shared Kubernetes foundation

This extends the existing disposable K3s/Buildah smoke test. The default application
remains private; no cloud account, public ingress, domain or cloud backup credentials
are required for CI. The GitOps test needs the tested commit published in this
repository because Argo CD checks out that exact revision.

## Components

- Argo CD v3.6.3 reconciles Git applications and Helm sources. The bootstrap
  script installs Argo CD, then reconciles CNPG, cert-manager, Gateway API,
  Barman, Traefik and Velero in dependency order.
- Kustomize uses `infra/base/kustomization.yaml` as the base and
  `infra/overlays/ci` as the disposable backup-enabled overlay.
- Traefik Helm chart 43.0.0 uses Gateway API v1.7.0 with a private ClusterIP.
  The CI check reaches the API via an HTTPRoute, not direct Pod access.
- CloudNativePG 1.30 and Barman Cloud Plugin 0.16.0 schedule base backups,
  archive WAL continuously and retain backups for 14 days.
- Velero chart 12.2.5 (Velero 1.18.2) uses the AWS object-store plugin and
  file-system backup support for other volumes. CloudNativePG-owned resources
  are excluded from Velero; PostgreSQL is recovered through Barman.
- DaisyUI 5.8.3 uses its prebuilt component stylesheet imported from the local
  npm package. Add Tailwind's build integration when utility generation is
  needed; no browser CDN is required.

## Validation

`bash scripts/device-validate.sh kubernetes --confirm-disposable` is destructive
to the disposable host and must never be run against an existing cluster.
It runs static checks, provisions the cluster, builds the OCI image, reconciles
the foundation and checks PostgreSQL readiness, persistence after Pod replacement,
recovery of base backup plus subsequent archived WAL, and restoration of a
synthetic Kubernetes Secret into another namespace. CI stores non-secret
evidence under `evidence/`. The in-cluster RustFS instance is only a disposable
test destination; losing that cluster loses its test backups. This is not a
machine-loss or production disaster-recovery certification.

**Device validation status (2026-12-07):** the disposable-device run passed on tested commit `dd9073d`: application readiness, persistence after Pod replacement, Barman base backup `backupId=20261207T071253`, recovery of the post-backup WAL marker into the separate `agent-db-restored` cluster, and the Velero Secret restore. Evidence: [PR #29 comment](https://github.com/everhush/AgentPlatform/pull/29#issuecomment-7474984910).

## Managed environments

The existing manual evaluation procedure remains available for a basic smoke
deployment. For production, use Argo CD Applications with the same versioned
operator paths and Helm charts. Copy and configure the managed Kustomize overlay
in the deployment Git repository. Replace the example image digest, StorageClass,
object-store endpoint, HTTPS hostname and TLS Secret reference. Configure Traefik
service exposure for the target cluster and ensure the HTTPS listener matches
its websecure entrypoint. Configure a production Velero values file with the
same S3-compatible independent endpoint, separate bucket, scoped access and
appropriate node-agent settings. Do not apply the example overlay unchanged.

Provision the independent PostgreSQL and Velero buckets and the
`barman-storage` and `velero-storage` Secrets out of band or through the
deployment's secret manager before reconciliation. Do not commit credentials.
Protect the backup objects, enable encryption/access controls and retain
the recovery credentials and encryption keys independently. Verify actual
provider storage behavior, database backup recovery, Secrets recovery and
fresh-cluster restore before production use. Retained application files
belong in PostgreSQL; no separate application object storage is required.
