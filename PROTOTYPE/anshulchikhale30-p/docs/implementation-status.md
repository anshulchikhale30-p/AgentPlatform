# Implementation status

**This is a working MVP prototype, not a scaffold.** TypeScript (strict); Vite+/Vinext/React 19; DaisyUI; Zod; Drizzle ORM; PostgreSQL (CloudNativePG); Better Auth; Vercel EVE (`eve`) `chatSdkChannel`; `@chat-adapter/{web,discord,whatsapp,state-pg}`; `@workflow/world-postgres`. Kubernetes-only deployment (Buildah OCI, no Dockerfile/daemon). **No Anthropic; all chat through EVE `chatSdkChannel`.** Generated JS is build output, not authored source.

Canonical contract: [spec.md](spec.md). See [mvp.md](mvp.md) for the issue→implementation→tests→PR→merge-order map. See [foundation.md](foundation.md) and [managed-kubernetes.md](managed-kubernetes.md) for deployment.

## Validation gates

- `npm run typecheck` — pass (100 files).
- `npm test` — **31/31** (`vp test run`); connections + gateway + authorization + vault + health + readiness + kubernetes.
- `npm run build` — pass.
- `npm run lint` / `npm run check`.
- `bash scripts/device-validate.sh checks` — full static gate incl. build + test-report verification (CI runs on Linux).
- `bash scripts/device-validate.sh kubernetes --confirm-disposable` — real K3s/CloudNativePG smoke (disposable).
- Real PostgreSQL integration (disposable DB, `AGENT_DISPOSABLE_DATABASE=true`): `scripts/auth-integration.ts`, `scripts/persistence-integration.ts`.
- **Windows:** no global `npm run fmt`; use `npx vp fmt <paths>`. `tests/kubernetes.test.ts` now tolerates CRLF via normalization in `scripts/render-managed-kubernetes.ts`.
- Test-only fixtures only; never seed production. No live provider credentials in CI. No claiming queued/skipped CI as passed.

## Architecture — what is implemented

### Application boundary
- Multi-tenant, logical-bot platform. Tenant + bot scope on every record and query. Tenant isolation enforced in the store and re-asserted in SQL.
- Modular services under `src/platform/*`, `src/management/*`, `src/auth/*`, `src/db/*`, `src/secrets/*`, `src/eve/*`, `src/tasks/*`.

### Shared EVE runtime + unified gateway (#4)
- `agent/agent.ts`, `agent/instructions.md`, `agent/channels/chat-sdk.ts`; `src/eve/{context,identity,scope,runtime,services,answerEngine,prompt}.ts`.
- `src/platform/gateway.ts` `unifiedGateway`: normalized `InboundTurn`; trusted scope from verified identity; adapter + external-identity match; active connection + active destination; mention policy; canonical conversation; voice; attachments; effective AI; knowledge for provider destinations; durable event intake + idempotency; canonical incoming + agent persistence; failure persistence; outbox routing; `deliveredByRuntime` handling; history search; `ensureWebConversation`.
- Runtime: EVE Chat SDK handler via `eveHandlerContext`, `adaptEVESend`, `createEVEAgentRuntime`, AI-SDK fallback answer engine; no Anthropic; secrets never reach the model.
- Deployment: `infra/base/eve.yaml` runs the built runtime as `agent-eve` on port 2000; `agent-api` points `EVE_WEB_URL` at it. The OCI image includes `agent/` and the EVE bundle, and CI compiles it with `eve build`.

### Adapter registry + connection lifecycle (#3, #9, #15, #16)
- `src/platform/adapters.ts`: built-in `web`, `discord`, `whatsapp`; per-connection credentials; capability sets; requested caps can only narrow; unknown adapter rejected.
- `src/platform/connections.ts`: add → verify → rotateCredential → replace → linkDestination/unlinkDestination → revoke; `replacedBy`; revoked/replaced terminal; **unlink = soft deactivation, history preserved; relink restores same row + reactivates**; whitespace-only credentials rejected; active-connection-only linking.
- `agent/channels/chat-sdk.ts`: real `createWebAdapter`/`createDiscordAdapter`/`createWhatsAppAdapter` + `createPostgresState`; authenticated web `getUser` (verified Better Auth + `requireBot`); provider identity from `DISCORD_APPLICATION_ID`/`WHATSAPP_PHONE_NUMBER_ID` + `resolveProviderScope`.
- **Live provider round-trips need real external accounts + tokens (#9,#15,#16,#25).**

### Connection credentials (vault) + role-scoped secrets (#2, #3, #17, #18)
- `src/secrets/crypto.ts` AES-256-GCM; canonical base64 32-byte `AGENT_VAULT_KEY`; AAD binding `[tenantId, botId, connectionId, name]`; `src/secrets/vault.ts` per-bot vault; masked listing; no plaintext API; rotation/revocation; `src/platform/secrets.ts`.
- `src/management/vault.ts` `manageVault`: owner+admin write, member read of masked metadata, HTTPS origin, `accessSchema`, size limits, transactional.
- Connection credentialName → vault resolution for trusted executor; never returned/logged/sent to model.

### Tenant authentication + authorization (#2, #23, #25)
- Better Auth pinned `1.7.29`, Drizzle pg adapter, `ap_auth_*`, HTTPS/localhost, `trustedOrigins`, `requirePrincipal` (verified email).
- `src/auth/authorization.ts`: `requireTenant`, **`requireTenantRole`, `requireManager` (owner+admin), `requireOwner`**, `requireBot`, `requirePlatformAdmin`, `registerTenant`, `listTenants`; role read server-side from locked `ap_tenant_members`.
- **Roles: `owner`, `admin`, `member`.** `owner` manages membership; `owner`+`admin` manage bots/vault/connections/schedules/AI/interactions/knowledge/outbox/executor; `member` read-only. Platform admin separate (`ap_platform_admins`, `provision-admin.ts`).
- **Membership management (#2):** `listMembers`, `addMember`, `updateMemberRole`, `removeMember` (owner-only; `FOR UPDATE` locking; **last-owner protection**); HTTP `GET/POST /api/v1/tenants/members`, `PATCH/DELETE /api/v1/tenants/members/:userId`.
- **Migration 6** adds `member` role + `ap_tenant_members(user_id)` index.
- Strict CSRF origin check; `no-store`; size limits; 401/403/404/409/400/500 mapping.
- Sessions expire after 7 days and refresh at most once daily; revoked or expired sessions fail `requirePrincipal`.
- Optional `GOOGLE_OIDC_DISCOVERY_URL` swaps in a Google-compatible OIDC provider for local/CI validation while production keeps the built-in Google provider. `scripts/mock-google-oidc.mjs` + `scripts/capture-issue25-evidence.mjs` prove sign-in/sign-out, expiry, revocation, and unverified-identity denial with real Chromium (`docs/mvp-evidence/issue-25-validation.json`).
- **Live Google OAuth sign-in on the OKE HTTPS redirect is #25/#13 and still needs Google credentials; production security review is #23.**

### Persistence (#5, #6, #13, #24)
- `src/db/migrate.ts`: ordered transactional versioned migrations (`ap_schema_migrations`), concurrency-safe; **1** core · **2** vault · **3** tasks · **4** auth/membership · **5** platform · **6** membership roles. `node src/db/migrate.ts`.
- Drizzle schema `src/db/schema.ts`; `src/db/client.ts`; `src/db/conversation-repository.ts`.
- PostgreSQL adapter `src/platform/postgres.ts` implements full `PlatformStore`; `memoryStore()` deterministic in-memory for tests (same scoping/uniqueness/lifecycle).
- Canonical conversations/messages: stable destination→conversation, ordering, `sourceEvent` idempotency, `senderId` backend-only; history + search; knowledge.
- Durable execution + disaster recovery packaging (CloudNativePG Barman + Velero, `scripts/backup-smoke.sh`); **live OKE qualification #13, DR drill #24** tracked.

### Canonical conversations + history + knowledge (#5)
- `conversation-repository`, `historyService`, `knowledge`, retention, search; full-history `searchHistory` in runtime turn.

### Durable tasks (#6)
- `src/tasks/repository.ts`: enqueue (idempotency key), inspect, claim lease, heartbeat, checkpoint, finish, retry w/ backoff, `fenceExpired`, resume, cancel; fencing token; conversation binding; bounded attempts; transactional. `@workflow/world-postgres`.
- **EVE task runner wiring + scheduler→task integration + user controls further (#6,#21,#22).**

### Scheduling (#21)
- `src/platform/scheduler.ts` + `schedule-time.ts`: once/daily/weekly/monthly/yearly/interval/event; timezone; quota (`scheduleOverride`); `processDue`; schedule runs; pause/resume/update/deactivate; `triggerEvent`; `schedule-time` math. **No built-in cron loop shipped; you run `processDue`.**

### Durable event processing + outbound delivery (#22)
- `src/platform/events.ts`: receipt idempotency + cursor, release-on-failure. `src/platform/outbox.ts`: transactional outbox, idempotency key, retry/backoff, `processDue(transport)`, accept/confirm/fail, owner-initiated `enqueueOwnerMessage`, `enqueueWorkflowMessage`. **Provider `OutboundTransport` is deployment config.**

### Linked interactions + verified provider handoff (#7)
- `src/platform/interactions.ts`: open/origin/message, category, summary, responder connection+destination selection (active provider dest on active outbound adapter), dispatch status, verified response correlation, status transitions; `handoffRoutes`. Falls back gracefully when handoff unavailable (#spec 3.4).

### Per-bot AI provider configuration (#17)
- `src/platform/ai.ts`: strict Zod, HTTPS-no-credentials endpoint, per-bot `baseUrl/model/encrypted apiKey`, shared `CHATBOT_AI_*`/`CHATBOT_AI_CONFIG`, effective resolution (per-bot over shared), encrypted `apiKeyCiphertext`, probe, remove. Secrets server-side only.

### Trusted secret-bearing API execution + network policy (#18)
- `src/platform/executor.ts` `trustedExecutor`: trusted scope, verified connection/origin, HTTPS, SSRF/private-network guard, redirect re-validation + count, credential injection scoped to origin, no secret echo, size/timeout limits, revoked-credential blocking; `SecretResolver`.

### Attachments (#19)
- `src/platform/attachments.ts`: tenant+bot policy + bot toggle, size/mime limits, retention flag, ignored-notice when disabled, retrieval/delete, transient vs retained, no raw cross-tenant access. Retention policy + DB rows.

### Voice (#20)
- `src/platform/voice.ts` + `src/platform/speech.ts`: server-side OpenAI-compatible STT, TTS abstraction, disclosure (provider/location/languages/rawAudioRetention=none), text+authorized-audio, **no raw-audio retention**, unconfigured provider fails closed. **Real provider quality needs `SPEECH_*`.**

### Owner-initiated outbound (#spec 3.3)
- `outbox.enqueueOwnerMessage` / `enqueueWorkflowMessage`, provider handoff routes, active destination required.

### Shared web client + dashboard (#14, #16)
- Vinext/React `app/`, DaisyUI; `app/bot-workspace.tsx`, `app/bot-vault.tsx`, admin (`/admin`, `/admin/users`); client `app/client.ts`; typed API; **not provider-handoff dependent for core chat**; reliability/security. **Playwright E2E + reproducible browser harness + screenshots = #14.**
- **#14 validated:** `tests/browser/issue-14.spec.ts` passes in real Chromium against the K3s-backed dev app through `BASE_URL=http://localhost:13000`: tenant registration + reload, member denial for the platform directory, bot configuration + reload, vault masking, platform user filter/pagination, and clipboard copy of exactly the visible email. Evidence: `docs/mvp-evidence/browser-results.json`, `docs/mvp-evidence/screens/issue-14-*.png`, `docs/mvp-evidence/clips/issue-14.webm`.

### CI + deployment (#8, #24)
- `.github/workflows/ci.yml`: typecheck/lint/format, unit, `verify-static-test-report`, build, shell syntax, no Dockerfile, real K3s/CloudNativePG smoke, GitOps/backup, artifacts. `scripts/device-validate.sh`. `docs/managed-kubernetes.md`, `infra/`. **#8 K3s acceptance is validated** by the disposable-device run: app readiness, pod replacement, Barman base backup + post-backup WAL restore into a separate cluster, and Velero Secret restore. Managed OKE qualification (#13) and the DR drill (#24) remain separate.

## Platform HTTP API (all auth + role + tenant checked)

`GET /api/v1/health`, `GET /api/v1/ready`, `GET/POST /api/v1/tenants`, **`GET/POST /api/v1/tenants/members`, `PATCH/DELETE /api/v1/tenants/members/:userId`**, `GET/PUT /api/v1/admin/tenants`, `GET /api/v1/admin/users`, `GET /api/v1/adapters`, bot `GET/POST/PUT /api/v1/bots`, vault `GET/POST/DELETE /api/v1/bot-secrets`, connections `GET/POST /api/v1/bots/:id/connections`, `PATCH/DELETE .../connections/:cid`, destinations `GET/POST /api/v1/bots/:id/destinations`, `PATCH/DELETE .../destinations/:did`, AI `GET/PUT/DELETE /api/v1/bots/:id/ai`, attachments, history, conversations(+messages), knowledge, interactions(+`PATCH`), schedules(+`PATCH`/`DELETE`), outbox(`GET`/`POST`), executor(`POST`), voice, workspace, EVE web `POST /api/auth/...`, `POST` chat-sdk channel.

## Real vs. stubbed (honest)

**Real + tested:** everything above incl. auth/authorization, persistence, vault, connection lifecycle, gateway + EVE Chat SDK, canonical history, knowledge, durable tasks/scheduler/outbox/events, interactions/handoff, per-bot AI, attachments, voice abstraction, trusted executor, dashboard, Kubernetes, CI.

**Stubbed / external-configuration-required:**
- Real provider accounts/tokens + live round-trips (Discord #15, WhatsApp #9, OAuth #25, X/demo scenarios #10–#12).
- Provider `OutboundTransport` sender is deployment config; `processDue` workers not built-in.
- Speech needs `SPEECH_*`; AI needs `CHATBOT_AI_*`/per-bot; no bundled model; no Anthropic.
- Trusted executor needs target APIs to accept injected creds (#18).
- Live OKE (#13), full K3s qualification (#8), DR drill (#24), production security review (#23), Playwright E2E (#14) tracked separately.
- Showcase video + live demo URL placeholders; physical workflow diagram image to be added in [mvp.md](mvp.md).

## Known gaps (tracked)
- Provider-specific `OutboundTransport` + built-in scheduler/outbox cron worker (#21/#22).
- Real external provider integration + live proofs (#9,#15,#16,#25).
- Browser E2E + committed per-PR screenshots (#14).
- Physical workflow diagram (this repo) + showcase video + live demo URL.

No live provider credentials are used in CI. Real external integration/video evidence is tracked in the issues above.
