# Agent Platform

A **multi-tenant platform for configuring and running logical chat agents** across messaging platforms. One logical bot can connect to Web, Discord and WhatsApp, keep a canonical conversation history per destination, answer through a shared **EVE + Chat SDK** runtime, run durable scheduled work, and deliver outbound messages — with tenant isolation and `owner` / `admin` / `member` authorization enforced end to end.

This is a working **MVP prototype**, not a scaffold. It builds, type-checks and ships a real PostgreSQL persistence layer, Better Auth, an encrypted per-bot secret vault, a unified gateway, durable tasks/outbox/scheduler, and a dashboard. See [docs/mvp.md](docs/mvp.md) for the issue-by-issue map and merge order, and [docs/implementation-status.md](docs/implementation-status.md) for exactly what is real vs. stubbed. The [living technical specification](docs/spec.md) is the canonical contract.

---

## Architecture

- **Shared EVE runtime + unified gateway** (`src/platform/gateway.ts`, `agent/channels/chat-sdk.ts`, `src/eve/*`): every inbound event from every adapter is normalized to one `InboundTurn`, tenant/bot/connection scope is taken from trusted server context (never message text), canonical messages are persisted once with idempotency, policy is applied, and replies are routed back through the origin. No Anthropic; all chat flows through EVE `chatSdkChannel`.
- **Application adapter registry** (`src/platform/adapters.ts`): only installed adapters (`web`, `discord`, `whatsapp`) can be configured; requested capabilities can only narrow what an adapter advertises. Adapter code is never installed by name from the dashboard.
- **Connection lifecycle** (`src/platform/connections.ts`): add → verify → rotate credential → replace identity → unlink/relink destination (soft, history-preserving) → revoke. Credentials live in the encrypted vault and are never returned.
- **Encrypted per-bot vault** (`src/secrets/*`, `src/management/vault.ts`): AES-256-GCM, authenticated binding to tenant/bot/connection/name, canonical base64 32-byte key, masked listing, no plaintext API.
- **Tenant authorization** (`src/auth/*`, `src/management/*`, `src/platform/http.ts`): Better Auth (pinned) with Drizzle/PostgreSQL; verified email; tenant membership; roles `owner` / `admin` / `member`. `owner` manages membership; `owner`+`admin` manage bots/vault/connections; `member` is read-only. Last-owner protection. SQL guards re-check membership+role inside locked transactions.
- **Canonical conversations + history + knowledge** (`src/db/conversation-repository.ts`, `src/platform/history.ts`, `src/platform/knowledge.ts`): stable destination→conversation mapping, per-tenant/bot ordering, full-history search, shared knowledge.
- **Durable work** (`src/tasks/*`, `src/platform/scheduler.ts`, `src/platform/outbox.ts`, `src/platform/events.ts`): lease-based task claiming/heartbeat/checkpoint/fencing, durable schedules (once/daily/weekly/monthly/yearly/interval/event), idempotent event intake, transactional outbox with retry, `processDue` workers. PostgreSQL durable execution via `@workflow/world-postgres`.
- **Linked interactions + provider handoff** (`src/platform/interactions.ts`): provider-independent category, responder routing to an active provider destination, verified response correlation, dispatch status.
- **Per-bot AI** (`src/platform/ai.ts`, `src/eve/*`): OpenAI-compatible per-bot `baseUrl`/`model`/encrypted `apiKey`, shared `CHATBOT_AI_*` fallback, effective-config resolution, probe; secrets never reach the model.
- **Attachments + voice** (`src/platform/attachments.ts`, `src/platform/voice.ts`): policy-gated attachment ingest with retention, server-side speech-to-text + TTS abstraction, disclosure, no raw-audio retention by default.
- **Trusted secret-bearing execution** (`src/platform/executor.ts`): network policy, HTTPS, SSRF guard, redirect re-validation, credential injection scoped to a verified connection/origin, no secret echo.
- **Kubernetes-only deployment** (`infra/`, `scripts/`, `docs/managed-kubernetes.md`): namespace + service account, CloudNativePG, Deployment/ClusterIP, Buildah OCI (no Dockerfile/daemon), digest-pinned images, Argo CD/Kustomize, Traefik Gateway API, Barman backups + Velero, disposable K3s smoke.

## Technology stack

Node.js 24.x + npm · Vite+ (`vp`) · Vinext + Vite + React 19 · TypeScript (strict) · DaisyUI · Zod · Drizzle ORM · PostgreSQL (CloudNativePG, K3s/Kubernetes) · **Better Auth** · **Vercel EVE** (`eve`) · `@chat-adapter/{web,discord,whatsapp,state-pg}` · `@workflow/world-postgres`. No Anthropic; no Docker runtime for the app image.

---

## Local development

Requires **Node.js 24.11+ (24.x)**, npm, and a **PostgreSQL** database (local or the bundled CloudNativePG in `infra/`). Kubernetes is the *deployment* target; local dev just needs Postgres.

```sh
npm ci

# 1) start PostgreSQL (example with Docker; any PG 15+ works)
docker run -d --name agent-pg -p 5432:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=agent_platform postgres:17

# 2) environment
cp .env.example .env 2>/dev/null || true   # see "Configuration" below
# DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/agent_platform
# BETTER_AUTH_URL=http://localhost:3000
# BETTER_AUTH_SECRET=...(>=32 bytes random)...
# GOOGLE_CLIENT_ID=...   GOOGLE_CLIENT_SECRET=...
# AGENT_VAULT_KEY=...(canonical base64 of 32 bytes)...

# generate a vault key:
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"

# 3) migrate, then run
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/agent_platform node src/db/migrate.ts
npm run dev          # vp dev  -> http://localhost:3000
```

### Migrations

`src/db/migrate.ts` applies an ordered, transactional, versioned migration set (`ap_schema_migrations`), safe to run concurrently. Run it explicitly; it is **not** run automatically on app start.

```sh
DATABASE_URL=... node src/db/migrate.ts
```

Current migrations: **1** core tenants/bots/connections/conversations/messages · **2** encrypted bot vault · **3** durable tasks · **4** Better Auth + membership + platform admin · **5** platform (knowledge/AI/interactions/schedules/outbox/events/attachments/destinations…) · **6** membership roles incl. `member` + `ap_tenant_members(user_id)` index.

### First administrator

After signing in once with a verified account, grant platform admin (separate from tenant `owner`):

```sh
DATABASE_URL=... node src/auth/provision-admin.ts grant <VERIFIED_USER_ID>
```

### Scripts

```sh
npm run dev          # Vinext dev server
npm run build        # production build
npm run typecheck    # vp check --no-fmt --no-lint
npm run lint         # vp lint
npm test             # vp test run   (unit + contract)
npm run check        # typecheck + lint + format check
bash scripts/device-validate.sh checks        # full static gate (CI parity)
bash scripts/device-validate.sh kubernetes --confirm-disposable   # real K3s smoke (needs k3s/disposable)
```

**Windows note:** do not run global `npm run fmt`; use `npx vp fmt <specific-paths>`. The known `tests/kubernetes.test.ts` CRLF issue is fixed in `scripts/render-managed-kubernetes.ts`.

### Real PostgreSQL integration (optional, disposable DB)

```sh
AGENT_DISPOSABLE_DATABASE=true DATABASE_URL=... BETTER_AUTH_URL=http://localhost:13000 \
  BETTER_AUTH_SECRET=... GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... AGENT_VAULT_KEY=... \
  node scripts/auth-integration.ts
AGENT_DISPOSABLE_DATABASE=true DATABASE_URL=... node scripts/persistence-integration.ts
```

### Local OIDC sign-in validation (optional)

Production keeps the built-in Google provider. For local or CI validation without
Google credentials, start the test OIDC provider and point the app at its discovery
document:

```sh
node scripts/mock-google-oidc.mjs &
GOOGLE_OIDC_DISCOVERY_URL=http://127.0.0.1:18081/.well-known/openid-configuration \
  BETTER_AUTH_URL=http://localhost:13000 ... npm run start
node scripts/capture-issue25-evidence.mjs
```

The provider is local-only and implements discovery, authorization-code + PKCE,
token, JWKS and userinfo. The capture proves sign-in/sign-out, session expiry,
revocation, and denial of an unverified identity with a real headless browser, and
writes `docs/mvp-evidence/issue-25-validation.json`. It does **not** replace
validation against Google and the OKE HTTPS redirect (#25/#13).

### WhatsApp multi-tenant validation (optional, local emulator)

The platform never bundles WhatsApp credentials: each tenant supplies its own
phone-number ID, access token and app secret when adding a WhatsApp connection,
and those values are sealed in the encrypted vault. For local validation without
a Meta account, a Graph emulator and outbox worker exercise the same official
adapter path:

```sh
# requires a tenant, bot and per-bot AI configuration already present
node scripts/whatsapp-seed.mjs
node scripts/mock-ai.mjs &
node scripts/mock-whatsapp.mjs &           # Graph API + signed webhook simulator
node scripts/whatsapp-outbox-worker.mjs &  # drains the WhatsApp outbox
./node_modules/.bin/eve start --port 2000 &
EVE_WEB_URL=http://localhost:2000 PORT=13000 npm start
node scripts/capture-issue9-evidence.mjs
```

Set `WHATSAPP_API_URL=http://127.0.0.1:19091` and `WHATSAPP_API_VERSION=v22.0`
on the app, EVE and the worker. Leaving both unset uses the official Meta Graph
API, so real tenant credentials need no code changes. The capture writes four
screenshots, a walkthrough GIF, and `docs/mvp-evidence/issue-9-validation.json`.

---

## Configuration (environment)

### Required (application)
| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (app + Drizzle + migrations). |
| `BETTER_AUTH_URL` | HTTPS origin (or `http://localhost` in dev); trusted origin. |
| `BETTER_AUTH_SECRET` | ≥32-byte secret for Better Auth. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth (Better Auth social provider). |
| `AGENT_VAULT_KEY` | Canonical base64-encoded **32-byte** key; encrypts vault + per-bot AI key. |

### Chat SDK / EVE
| Variable | Purpose |
|---|---|
| `WORKFLOW_POSTGRES_URL` | PostgreSQL for `@workflow` + Chat SDK state. Falls back to `DATABASE_URL`. |
| `AGENT_USER_NAME` | Bot user name for Chat SDK. Default `agent-platform`. |
| `DISCORD_APPLICATION_ID` | Discord provider identity (matches a `discord` connection `externalIdentity`). |
| `WHATSAPP_PHONE_NUMBER_ID` | WhatsApp provider identity (matches a `whatsapp` connection `externalIdentity`). |
| `WHATSAPP_API_URL` / `WHATSAPP_API_VERSION` | Optional Graph API base URL and version for local emulator validation; unset uses the official Meta Graph API. |

### Per-bot AI (shared fallback; per-bot config overrides)
| Variable | Purpose |
|---|---|
| `CHATBOT_AI_CONFIG` | JSON `{baseUrl,model,apiKey}` (HTTPS or localhost, no embedded credentials), or empty. |
| `CHATBOT_AI_BASE_URL` / `CHATBOT_AI_MODEL` / `CHATBOT_AI_API_KEY` | Fallback when `CHATBOT_AI_CONFIG` unset. HTTPS required (localhost allowed). |
| `CHATBOT_CONTEXT` | Optional extra bot context. |

### Voice (optional; otherwise speech is unconfigured and fails closed)
| Variable | Purpose |
|---|---|
| `SPEECH_BASE_URL` / `SPEECH_MODEL` | OpenAI-compatible speech provider; if either missing, no-op provider. |
| `SPEECH_API_KEY`, `SPEECH_PROVIDER_NAME`, `SPEECH_LANGUAGES` | Provider auth, name, languages. |

### Scheduler limits
`CHATBOT_MAX_ACTIVE_SCHEDULES`, `CHATBOT_MAX_TOTAL_ACTIVE_SCHEDULES`, `CHATBOT_MIN_SCHEDULE_INTERVAL_SECONDS` (also overridable per tenant `scheduleOverride` grant).

### Test/CI only
`AGENT_DISPOSABLE_DATABASE=true` (required for destructive integration scripts), `AGENT_STATIC_TEST_REPORT`, `AGENT_USER_NAME`. `AGENT_VAULT_KEY` must be a fresh test key in CI. `GOOGLE_OIDC_DISCOVERY_URL` points at a local OIDC discovery document for tests; production leaves it unset.

---

## Security model (summary; see SECURITY.md + docs/spec.md §Security)

- Verified Better Auth session required; email verification required; tenant membership + role re-checked in SQL inside locked transactions.
- `owner` manages membership (add/remove/re-role; last-owner protection); `owner`+`admin` manage bots/vault/connections/schedules; `member` read-only. Platform admin (`ap_platform_admins`) is separate.
- Strict CSRF origin check on state-changing management routes; `cache-control: no-store`; request size limits; no-store for secrets.
- Secrets encrypted at rest (AES-256-GCM, bound AAD); never returned, never logged, never sent to the model; `AGENT_VAULT_KEY` is the only key.
- Trusted scope from verified identity, never model output; adapter identity match; revoked/inactive connection/destination rejected.
- SSRF guard + network policy for trusted executor; no secret echo; attachment policy; raw audio not retained by default.
- Tenant + bot isolation on every store query; idempotent event intake; fenced task leases; transactional outbox.

---

## What is real vs. stubbed

**Real (implemented + tested):** everything in *Architecture* above — auth, authorization, persistence, vault, connection lifecycle, unified gateway + EVE Chat SDK channel, canonical history, knowledge, durable tasks/scheduler/outbox/events, linked interactions, per-bot AI, attachments, voice abstraction, trusted executor, dashboard, Kubernetes packaging, CI.

**Stubbed / external-configuration-required (honest limits):**
- **Provider transport credentials & live external accounts**: WhatsApp credentials are read per connection from the encrypted vault, signed webhooks are verified against that tenant's app secret, and replies are delivered through the official `WhatsAppAdapter`; the flow is validated locally against a Graph emulator in `docs/mvp-evidence/issue-9-validation.json` (#9). Discord is wired through the official adapter with a local simulator (#15). Real Meta/Discord tokens and live provider round-trips still require the tenant's own accounts; no credentials are bundled with the platform. Outbox `processDue` takes a deployment `OutboundTransport`; a provider-specific sender is deployment config.
- **Speech**: `unconfiguredSpeechProvider` until `SPEECH_*` set; TTS/STT quality depends on provider (#20).
- **AI**: OpenAI-compatible HTTP; no bundled model; needs `CHATBOT_AI_*` or per-bot config (#17). (No Anthropic.)
- **Trusted executor**: network policy + SSRF guard implemented; reaching real protected APIs requires those APIs to accept the injected credentials (#18).
- **Scheduler/outbox**: durable + `processDue`; you run workers (no built-in cron loop shipped in this MVP) (#21, #22).
- **Demo scenarios** (#10–#12), **production security hardening review** (#23), **disaster recovery drill** (#24), **live OKE qualification** (#13), **Playwright dashboard E2E** (#14): architecture + unit/integration coverage exist; live external proof is tracked separately.
- **Live Google OAuth sign-in on the OKE HTTPS redirect** (#25/#13): the local OIDC path (authorization-code + PKCE + JWKS), sign-out, session expiry, revocation, and verified-identity denial are validated with real Chromium (`docs/mvp-evidence/issue-25-validation.json`); Google credentials and the stable HTTPS redirect still require OKE.
- **Showcase video + live demo URL**: placeholders in [docs/mvp.md](docs/mvp.md); to be attached (see below).
- **Workflow diagram**: physical-diagram placeholder in [docs/mvp.md](docs/mvp.md); image to be added.

**Validated on the disposable K3s device (#8):** the full `scripts/backup-smoke.sh` gate passed — app readiness, a database marker surviving pod replacement, a real Barman backup (`backupId=20261207T071253`), post-backup WAL recovery into the separate `agent-db-restored` cluster, and a Velero Secret restore. See the [PR #29 evidence comment](https://github.com/everhush/AgentPlatform/pull/29#issuecomment-7474984910).

See [docs/implementation-status.md](docs/implementation-status.md) for per-area status and [docs/mvp.md](docs/mvp.md) for the full issue map.

---

## Showcase / evidence

- **Visual evidence**: per-issue screenshots are attached to each PR. Issue #3 has committed browser evidence. (Reproducible browser harness: #14.)
- **Workflow diagram**: a physical diagram image will be embedded in [docs/mvp.md](docs/mvp.md). *(placeholder — image to be added)*
- **Showcase video**: *(placeholder — link to be added)*
- **Live demo URL**: *(placeholder — link to be added where applicable)*

---

## Kubernetes-only deployment

Deployment definitions are Kubernetes YAML under `infra/`: namespace + service account, CloudNativePG PostgreSQL, API Deployment/ClusterIP Service. Builds produce an OCI image with **Buildah** (no Dockerfile / Docker daemon / image store); K3s imports into containerd; managed clusters use a digest-pinned registry image + operator storage class. Argo CD + Kustomize, Traefik Gateway API, CloudNativePG Barman + Velero included. Private service; not exposed publicly.

- Liveness `/api/v1/health` (HTTP only).
- Readiness `/api/v1/ready` (queries PostgreSQL via Drizzle; fails closed).
- See [docs/managed-kubernetes.md](docs/managed-kubernetes.md) and [docs/foundation.md](docs/foundation.md).

---

## GSoC 2027 prototype submissions

Submit a pull request to the [`prototype-gsoc-2027` branch](https://github.com/everhush/AgentPlatform/tree/prototype-gsoc-2027/prototype), placing independent work under `PROTOTYPE/<GitHub username>/`. One consolidated prototype covering project scope; PR title starts with `[PROTOTYPE]` (e.g. `[PROTOTYPE] your-github-username`). Include source, reproducible run/test instructions, a showcase video link and live demo URL where applicable. Follow the [official rules](https://discord.com/channels/1576086775686893618/1576086775686893620) and [project-specific evaluation](https://discord.com/channels/1576086775686893618/1576595626890760263). Do not submit prototypes against the default development branch.

This prototype lives under `PROTOTYPE/anshulchikhale30-p/`. Per-issue PRs are opened against `main`; dependent issues stay draft until their base merges. See [docs/mvp.md](docs/mvp.md).

## Contributing / License

[CONTRIBUTING.md](CONTRIBUTING.md) · [Apache License 2.0](LICENSE) · [NOTICE](NOTICE).
