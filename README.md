# Agent Platform: Build AI agents for conversations and tasks

Agent Platform is designed to let individuals, businesses and organizations build custom AI agents from a shared dashboard. Define an agent's system prompt, connect your own messaging accounts, supply authorized API credentials and configure the knowledge and tools it needs. The same agent can answer questions, perform tasks, coordinate with people and follow up across conversations without requiring a separate bot implementation for each use case.

[Project specification](docs/spec.md) · [Implementation status](docs/implementation-status.md) · [Report an issue](https://github.com/everhush/AgentPlatform/issues) · [Community](https://discord.gg/5HkAwUjNR)

## What you can build

- **Customer support agent:** answer product and service questions, help with requests and route unresolved issues to staff.
- **Virtual receptionist or front desk agent:** handle inquiries, coordinate appointments and send reminders using connected business services.
- **Personal or team assistant:** answer questions, look up authorized information, perform tasks and schedule follow-ups.
- **Community agent:** help members with onboarding, project information, events and questions for maintainers.
- **Conversation mediator:** coordinate a request between a customer and a business, or between two people or teams, by linking separate conversations and sharing only authorized information.

These are examples of agents that can be configured on the planned platform, not separate built-in business applications.

## How it is designed to work

- **Direct and group conversations:** run a standalone assistant for one-to-one chat, participate in authorized group conversations or mediate between separate conversations.
- **Agent configuration:** manage multiple agents with individual system instructions, knowledge, conversation history and connected accounts.
- **Messaging integrations:** use browser chat and connect provider-owned messaging identities. Discord and WhatsApp Business are the initial external integration targets. Available features depend on platform permissions and policies.
- **API tools and credentials:** describe external API capabilities in an agent's instructions and provide scoped credentials through an encrypted vault. Authorized requests use a trusted executor without exposing stored credential values to the model.
- **Tasks and follow-ups:** schedule work, track asynchronous requests and coordinate replies without blocking unrelated conversations.
- **Tenant isolation:** keep each organization's agents, secrets and conversations separate. Shared agent knowledge is drawn only from designated provider conversations.

## Current status

Agent Platform is under active development. The repository includes a qualified Kubernetes foundation, scoped conversation persistence, authenticated tenant and bot management, and vault management. The complete AI agent runtime, live messaging connections, API execution, scheduling and linked-conversation workflows are not yet qualified or fully implemented. It is not a production-ready chatbot service.

## Development and self-hosting

Use Node.js 24.11+ (24.x) and npm for source development and checks:

```sh
npm ci
npm run dev
bash scripts/device-validate.sh checks
```

The complete application is Kubernetes-only, including local or managed deployments and in-cluster PostgreSQL through CloudNativePG. OCI images are built with Buildah without a Docker daemon. The HTTP liveness endpoint is `/api/v1/health` and the separate database readiness endpoint is `/api/v1/ready`.

See the [documentation](docs/) for the canonical specification, deployment procedures, foundation configuration, security and implementation evidence. The private service is not exposed publicly by the supplied deployment.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).
