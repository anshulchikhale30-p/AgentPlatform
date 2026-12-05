# Contributing

Read the [README](README.md), [Kubernetes deployment guide](docs/managed-kubernetes.md) and [living specification](docs/spec.md). Branch from the current default branch, keep changes focused and add relevant regression tests.

Use Node.js 24.11+ (24.x) and run `bash scripts/device-validate.sh checks` (locked install, formatting, typecheck, lint, tests and build). Kubernetes is the only deployment target. On an authorized disposable Linux host, follow the deployment guide for actual K3s qualification; do not modify existing or shared clusters. Do not introduce Dockerfiles, Compose or VM-specific infrastructure.

For feature work, test real behavior and relevant tenant, bot and conversation isolation. Never report a mocked integration as a live provider test. Submit independent prototypes on the prototype branch under `MVP/[username]/`.

Open a pull request with the change summary, risks, exact tested commit and verification results. Do not commit credentials, private conversation data or unredacted logs.

Contributions must be authorized and compatible with [Apache-2.0](LICENSE). Identify third-party material and preserve its license and attribution.
