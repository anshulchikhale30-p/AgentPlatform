# Agent Platform: Configurable AI agents for communities and businesses

Agent Platform is an open source project for building reusable AI assistants that can serve customers and communities across web chat and messaging channels. Its goal is to let a team manage a bot's knowledge, instructions and authorized integrations in one place, rather than maintain separate bots for each platform.

## What we are building

- Configurable assistants for support, appointments and internal workflows.
- Shared conversation context across supported messaging integrations, with authorized human handoffs.
- Scheduled tasks and permission-checked external API operations.
- A self-hostable platform with tenant and bot isolation.

These are product goals. The full agent service and its integrations are still under development. Do not treat the project as a production-ready chatbot service.

[Project specification](docs/spec.md) · [Report an issue](https://github.com/everhush/AgentPlatform/issues) · [Community](https://discord.gg/5HkAwUjNR)


This repository contains the initial application scaffold, not an implemented agent service. The [living technical specification](docs/spec.md) is the canonical implementation contract for this repository. Maintain architecture, requirements and acceptance criteria in that file.

## Development

Use Node.js 24.11+ (24.x) and npm. The pinned shared Vinext, React, TypeScript, Vite+, Zod, Drizzle ORM and PostgreSQL client toolchain is derived from [VM Interface](https://github.com/everhush/vm_interface/tree/0f201f62f34af0bd38439a52c9b3b70258f91576), excluding VM-specific dependencies.

```sh
npm ci
npm run dev
bash scripts/device-validate.sh checks
```

The liveness endpoint is `/api/v1/health`. It checks only HTTP liveness. The separate `/api/v1/ready` endpoint queries PostgreSQL via Drizzle and fails closed when it is unavailable.

## Kubernetes-only deployment

Deployment definitions are Kubernetes YAML under `infra/`: namespace and service account, CloudNativePG PostgreSQL cluster, and API Deployment/ClusterIP Service. Like VM Interface, the project builds an OCI image using Buildah without a Dockerfile, Docker Compose, Docker daemon or existing image store. K3s imports the image into containerd. A managed cluster uses a digest-pinned registry image and operator-specified storage class.

Read [Kubernetes deployment](docs/managed-kubernetes.md) for the disposable local/CI and managed evaluation procedures. The private service is not exposed publicly. The application validates database connectivity separately from HTTP liveness and uses a scoped persistence schema.

The scaffold includes locally bundled DaisyUI component CSS, Argo CD and Kustomize configuration, Traefik Gateway API, CloudNativePG Barman backups and Velero. The disposable Kubernetes workflow exercises reconciliation, database persistence and restoration of PostgreSQL and a Kubernetes Secret. See [foundation configuration](docs/foundation.md). See the implementation status for the authenticated management and persistence increments. Main-application EVE and Chat SDK integration and live provider qualification remain work.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).
