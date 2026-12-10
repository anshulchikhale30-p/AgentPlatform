# Agent Platform MVP — issue map, evidence & merge order

This is the **umbrella MVP prototype**. It maps **every open issue** to its implementation in this prototype, tests, evidence, PR status, and the merge order for mentor review. Per-issue PRs are opened **independently against `main`**; dependent issues stay **draft** until their base merges. This prototype itself is one PR to `prototype-gsoc-2027` titled `[PROTOTYPE] anshulchikhale30-p`.

- **Code root:** `PROTOTYPE/anshulchikhale30-p/`
- **Spec:** [`docs/spec.md`](spec.md) · **Status:** [`docs/implementation-status.md`](implementation-status.md)
- **Constraints honored:** no Anthropic; all chat via EVE `chatSdkChannel`; Kubernetes-only; Better Auth; PostgreSQL/Drizzle/CloudNativePG; DaisyUI; Vinext + Vite+; strict TypeScript; tenant isolation; `owner`/`admin`/`member`; never commit secrets.

---

## Validation snapshot (this prototype, current HEAD)

```text
npm run typecheck   -> pass (100 files)
npm test            -> 31/31 passing (vp test run)
npm run build       -> build complete (all routes incl. /api/v1/tenants/members*)
npm run lint/check  -> pass
```

CI parity: `bash scripts/device-validate.sh checks`; real K3s `... kubernetes --confirm-disposable`. **Windows:** `npx vp fmt <paths>` (no global fmt); `tests/kubernetes.test.ts` CRLF fixed. Known live-external items (real provider accounts, OAuth, OKE, DR, video) are **not** claimed; see per-issue "Evidence / gaps".

---

## Workflow diagram (physical image)

> **Workflow diagram (physical image added by author).**
>
> ![Workflow](workflow-diagram.jpeg)
>
> Source: `docs/workflow-diagram.jpeg`. **Note:** this assistant could not visually verify the image contents in this environment; please confirm it matches the intent below.
>
> **Intended content** (so it can be checked against this map): issue → independent/draft classification → branch → per-issue PR → base dependency → merge order → evidence. Rough order:
>
> 1. **#2** auth + membership (`owner`/`admin`/`member`) → merge first (base for everything)
> 2. **#3** connection lifecycle (draft until #2) → merge
> 3. **#4** EVE Chat SDK gateway (draft until #2/#3) → merge
> 4. **#5** canonical history + knowledge → **#6** durable tasks → **#7** linked interactions/handoff (drafts on #4/#5)
> 5. independent branches any time: **#14** Playwright evidence, **#17** per-bot AI, **#18** trusted executor, **#19** attachments, **#20** voice
> 6. **#9/#15/#16** provider adapters (draft on #4/#7), **#21/#22** scheduler + outbox, **#8** CI/K3s
> 7. **#13** OKE → **#24** DR, **#25** live OAuth
> 8. **#10/#11/#12** scenario demos + **#23** security review
> 9. **`[PROTOTYPE]`** umbrella (this PR) merges independently of `main` per mentor instruction.
>
> **Mentor:** please add the physical workflow diagram image at this location.

---

## Merge order (recommended)

```text
#2 (owner/admin/member + membership)                 [PR #26]   <- base
        │
        ├─────────────► #3 (connection lifecycle)   [PR #28 DRAFT; fork #1 clean]  <- needs #2; rebase + ready after #2
        │                    │
        │                    ├─► #4 EVE + Chat SDK gateway   (draft on #2,#3)
        │                    │        ├─► #5 canonical history + knowledge
        │                    │        │        └─► #6 durable tasks ──► #21 scheduler ──► #22 event + outbox
        │                    │        ├─► #7 linked interactions + handoff ──► #9 WhatsApp (#4+#7) ──► #15 Discord (#4+#7)
        │                    │        │                                                   └─► #16 Web adapter (#4)
        │                    │        ├─► #19 attachments     (#4)
        │                    │        ├─► #20 voice           (#4)
        │                    │        └─► #8 CI + K3s ──► #13 OKE ──► #24 DR
        │                    │                                  └──────► #25 live Google OAuth
        │                    └─► #18 trusted executor + network policy (#2,#3) ──► #23 security review
        ├─────────────► #17 per-bot AI provider config (#2)
        ├─────────────► #14 Playwright dashboard evidence (independent; #2/#14 evidence)
        └─────────────► #23 security + isolation review

Independent issues (open directly, NON-DRAFT on a new branch; no dependency on another PR): #14, #17, #18*, #19, #20, #23* ...
(*#18 needs #2/#3 vault+scope; #23 needs #2/#18; classification confirmed with mentor. See per-issue "Depends on".)

Demo scenarios (after platform core + adapters + #18): #10 (X API), #11 (booking), #12 (SME assistant).
```

**Draft rule:** an issue with no cross-PR dependency opens **non-draft** on a new branch; an issue that depends on another not-yet-merged PR opens **draft** and flips to ready after its base merges + rebase. **#2 (#26) is currently `action_required` (first-time-contributor CI approval)**; **#3 (#28) stays draft until #2 merges.**

---

## Per-issue map

Legend: **Impl** = files in this prototype · **Tests** = unit/contract/integration covering it · **Evidence** = screenshots/CI/logs · **PR** = status/link · **Depends** = base PRs.

### #2 Finish tenant authentication and administrative authorization
- **Impl:** `src/auth/auth.ts`, `src/auth/authorization.ts`, `src/auth/schema.ts`, `src/auth/provision-admin.ts`, `src/management/http.ts`, `src/management/repository.ts`, `src/db/migrate.ts` (migrations 4,6), `app/api/auth/[...all]`, `app/api/v1/tenants/*`, `app/api/v1/admin/*`, `app/api/v1/tenants/members/*`, `app/admin/*`.
- **Roles:** `owner`/`admin`/`member`; `owner` manages membership (add/remove/re-role, **last-owner protection**, `FOR UPDATE`); `owner`+`admin` manage bots/vault/connections; `member` read-only; separate platform-admin. Membership re-checked in locked SQL. **Migration 6 adds `member`.**
- **Membership API:** `GET/POST /api/v1/tenants/members`, `PATCH/DELETE /api/v1/tenants/members/:userId`.
- **Tests:** `tests/authorization.test.ts`, `tests/connections.test.ts`, `tests/gateway.test.ts`, `scripts/auth-integration.ts` (real PG+HTTP: revocation, member/admin denial, CSRF).
- **Evidence:** typecheck/test/build; real-PG `auth-integration`. Issue-2 CI on `main` referenced upstream.
- **PR:** **#26** (upstream, non-draft; `action_required` pending maintainer CI approval). **Depends:** none (base).

### #3 Complete bot configuration and connection lifecycle
- **Impl:** `src/platform/connections.ts`, `src/platform/adapters.ts`, `src/management/repository.ts` (bot CRUD + grants), `src/secrets/*`, `src/management/vault.ts`, `app/api/v1/bots/*`, `app/bot-workspace.tsx`, `app/bot-vault.tsx`, `app/connections.tsx`, migration 6; role-gated writes; **unlink=soft, history-preserving, relink reactivates; revoke terminal; whitespace-credential rejected; capabilities can only narrow.**
- **Tests:** `tests/connections.test.ts` (12), `tests/vault.test.ts`, `tests/authorization.test.ts`, `scripts/auth-integration.ts` (encrypted lifecycle/rotation/replacement/unlink/revoke/isolation/member denial).
- **Evidence:** 9 committed screenshots `docs/browser-evidence/issue-3` (upstream `everhush/AgentPlatform-main`), fork PR #1; prototype UI `app/bot-workspace.tsx`.
- **PR:** **#28** upstream **draft** + fork preview **#1**. **Depends:** #2 (PR #26). Rebase + mark ready after #2 merges. **Merge order:** after #2.

### #4 Integrate shared EVE runtime + Chat SDK gateway
- **Impl:** `agent/agent.ts`, `agent/instructions.md`, `agent/channels/chat-sdk.ts`, `src/eve/*`, `src/platform/gateway.ts`, `src/platform/executor.ts`, no messaging bypass, trusted routing/isolation, real error handling; EVE in K8s (`agent/`, `infra/`).
- **Tests:** `tests/gateway.test.ts` (happy path, duplicate, revoked/mismatched identity, inactive destination, mention, failure, audio), `tests/authorization.test.ts`, `scripts/auth-integration.ts`.
- **PR:** prototype-consolidated; per-issue PR to `main` **draft on #2,#3** (to open). **Depends:** #2,#3. **Merge order:** after #3.

### #5 Canonical conversations, history, shared knowledge
- **Impl:** `src/db/conversation-repository.ts`, `src/platform/history.ts`, `src/platform/knowledge.ts`, `src/db/schema.ts`, stable destination→conversation, opaque refs, exact search/pagination, provider-only shared context, dedup, reconnect persistence.
- **Tests:** `tests/connections.test.ts`, `tests/gateway.test.ts`, `scripts/persistence-integration.ts`.
- **PR:** per-issue **draft on #4**. **Depends:** #4. **Merge order:** after #4.

### #6 Durable task workers + execution lifecycle
- **Impl:** `src/tasks/repository.ts`, `@workflow/world-postgres`, migration 3; idempotency, leases, heartbeat, checkpoints, bounded retry, fencing, `fenceExpired`, `resume`, `cancel`, reconciliation, conversation binding; EVE-ready.
- **Tests:** `scripts/persistence-integration.ts`, `scripts/persistence-smoke.sh`.
- **PR:** per-issue **draft on #5**. **Depends:** #5. **Merge order:** after #5.
- **Gap:** EVE worker runner + scheduler→task + user controls further (tracked).

### #7 Linked interactions + verified provider handoff
- **Impl:** `src/platform/interactions.ts`, `handoffRoutes`, active provider destination on active outbound adapter, verified response correlation, dispatch status, revocation-safe, fallback when no provider (spec 3.4); `enqueueOwnerMessage`.
- **Tests:** prototype interaction routes + `tests/gateway.test.ts`.
- **PR:** per-issue **draft on #4,#5,#6**. **Depends:** #4,#5,#6. **Merge order:** after #6. **Live verification #9,#15.**

### #8 Integrated CI acceptance + deployment configuration
- **Impl:** `.github/workflows/ci.yml`, `scripts/device-validate.sh`, `scripts/verify-static-test-report.ts`, `infra/`, `docs/managed-kubernetes.md`, `docs/foundation.md`, `scripts/render-managed-kubernetes.ts` (CRLF fix), Buildah/K3s/Argo/Kustomize/Traefik/Barman/Velero, TS+Kubernetes only.
- **Evidence:** `tests/kubernetes.test.ts`, `npm run build`, `npm test`, `npm run typecheck`, `scripts/gitops-ci.sh`, `scripts/backup-smoke.sh`; upstream main CI reference. **Disposable-device run (tested commit `dd9073d`):** app readiness, pod replacement persistence, Barman backup `backupId=20261207T071253`, post-backup WAL marker recovered in `agent-db-restored`, and Velero Secret restore. Evidence: [PR #29 comment](https://github.com/everhush/AgentPlatform/pull/29#issuecomment-7474984910).
- **PR:** per-issue **draft on #4** + broad coverage. **Depends:** core stack. **Merge order:** after app stack. **#8 K3s acceptance validated; managed OKE qualification #13 and DR drill #24 remain.**

### #9 WhatsApp Business (independently)
- **Impl:** `whatsapp` adapter `createWhatsAppAdapter`, provider identity `WHATSAPP_PHONE_NUMBER_ID`, per-connection creds, rotation/reconnect, `src/eve/identity.ts`.
- **PR:** per-issue **draft on #4,#7**. **Depends:** #4,#7. **Merge order:** after #7. **Gap:** real account + signatures/webhook + OKE bidirectional + video (#13).

### #10 Demo: scheduled marketing/research (official X API)
- **Impl:** via trusted executor + scheduler + per-bot vault; no specialized adapter.
- **PR:** per-issue on a new branch. **Depends:** #4,#5,#6,#18. **Gap:** real authorized X API + approvals + video.

### #11 Demo: guest booking
- **Impl:** trusted executor + vault + canonical conversations.
- **PR:** per-issue on a new branch. **Depends:** #4,#5,#18. **Gap:** real isolated booking API + video.

### #12 Demo: organizational SME assistant
- **Impl:** provider destinations + shared knowledge + trusted executor.
- **PR:** per-issue on a new branch. **Depends:** #4,#5,#18. **Gap:** real org data + authorization + video.

### #13 Deploy & qualify complete platform on OKE
- **Impl:** `infra/`, `scripts/gitops-ci.sh`, `scripts/render-managed-kubernetes.ts`, `docs/managed-kubernetes.md`.
- **PR:** per-issue **draft on #8**. **Depends:** #8. **Gap:** live OKE + HTTPS + webhook + redacted evidence (not claimed here).

### #14 Validate dashboard workflows with Playwright
- **Impl:** dashboard `app/*`; prototype ships screenshot-ready UI. **Prototype harness:** `playwright.config.ts`, `tests/browser/issue-14.spec.ts`, `scripts/issue14-seed.mjs` (credential seeding enabled only with `AP_E2E_AUTH=1`).
- **Evidence:** real Chromium run against the K3s-backed dev app (`BASE_URL=http://localhost:13000`): tenant registration and reload, role separation (member denied the platform directory), bot configuration and reload, vault masking, platform user filtering/pagination, and copying exactly one visible email. Results `docs/mvp-evidence/browser-results.json`; screenshots `docs/mvp-evidence/screens/issue-14-*.png`; clip `docs/mvp-evidence/clips/issue-14.webm`.
- **PR:** `issue-14-playwright` → `prototype-gsoc-2027` (independent, non-draft). **Depends:** none. **Merge order:** independent.

### #15 Discord (independently)
- **Impl:** `discord` adapter `createDiscordAdapter`, `DISCORD_APPLICATION_ID`, creds, rotation/reconnect, mentions/DMs/groups.
- **PR:** per-issue **draft on #4,#7**. **Depends:** #4,#7. **Merge order:** after #7. **Gap:** real Discord app + OKE + video.

### #16 Authenticated Web adapter + bot chat
- **Impl:** `createWebAdapter`, `getWebUser` verified Better Auth + `requireBot`, `scopeFromAuthAttributes`, `ensureWebConversation`, canonical history, `app/bot-workspace.tsx`, `app/.../conversations`, `app/api/auth`. No parallel chat API.
- **PR:** per-issue **draft on #4**. **Depends:** #4. **Merge order:** after #4. **Gap:** SSE/streaming + browser E2E (#14).

### #17 Per-bot AI provider configuration
- **Impl:** `src/platform/ai.ts`, `src/eve/*`, `app/api/v1/bots/:id/ai`, dashboard AI controls; encrypted key; shared fallback; no fallback from failing override; probe.
- **Tests:** `src/platform/ai.ts` Zod + `tests/gateway.test.ts` effective-config path.
- **PR:** per-issue **non-draft on a new branch**. **Depends:** #2 (+vault). **Merge order:** independent after #2. **No Anthropic.**

### #18 Trusted secret-bearing API execution + network policy
- **Impl:** `src/platform/executor.ts`, `src/platform/secrets.ts`, vault resolution, SSRF/egress/redirect re-validation, tenant internet grant, revocation, scope, no leakage; `app/api/v1/bots/:id/executor`.
- **PR:** per-issue **draft on #2,#3**. **Depends:** #2,#3. **Merge order:** after vault+scope. **Gap:** real protected APIs.

### #19 Authorized attachment processing + retention
- **Impl:** `src/platform/attachments.ts`, `app/api/v1/bots/:id/attachments*`, policy, limits, retention, retrieval/cleanup, failure handling.
- **PR:** per-issue **draft on #4**. **Depends:** #4. **Merge order:** after #4.

### #20 Voice input + playback
- **Impl:** `src/platform/voice.ts`, `src/platform/speech.ts`, `app/api/v1/bots/:id/voice`, backend STT, skip audio when text present, fail-closed empty transcription, disclosure, TTS abstraction, no raw retention.
- **PR:** per-issue **draft on #4**. **Depends:** #4. **Merge order:** after #4. **Gap:** real provider quality `SPEECH_*`, web mic UI (#16/#14).

### #21 Durable scheduled execution
- **Impl:** `src/platform/scheduler.ts`, `schedule-time.ts`, `app/api/v1/bots/:id/schedules*`; once/calendar/interval/event; TZ/DST; missed runs; atomic caps; `processDue`; restart recovery.
- **PR:** per-issue **draft on #6**. **Depends:** #6. **Merge order:** after #6. **Gap:** built-in worker loop.

### #22 Durable event processing + outbound delivery
- **Impl:** `src/platform/events.ts`, `src/platform/outbox.ts`, cursors, dedup, transactional outbox, bounded retry, owner-initiated sends, accepted vs confirmed, `processDue(transport)`.
- **PR:** per-issue **draft on #6,#5**. **Depends:** #6,#5. **Merge order:** after #6. **Gap:** provider transport sender.

### #23 Production security + isolation
- **Impl:** least privilege, tenant/bot isolation, network policy, revocation, secret redaction, safe errors, no Anthropic, trusted scope. 
- **PR:** per-issue **draft on #2,#18** + review. **Depends:** #2,#18. **Merge order:** after stack; coordinate with #18. **Gap:** live regression evidence.

### #24 Disaster recovery (independent OCI backups)
- **Impl:** CloudNativePG Barman + Velero packaging, `scripts/backup-smoke.sh`, migration replay.
- **PR:** per-issue **draft on #8,#13**. **Depends:** #8,#13. **Gap:** live OKE restore evidence.

### #25 Live Google OAuth sign-in
- **Impl:** Better Auth Google + HTTPS origin + `requirePrincipal`.
- **PR:** per-issue **draft on #13**. **Depends:** #13. **Gap:** live redacted OAuth on OKE (#25 upstream notes #13 blocker).

---

## Cross-cutting requirements

- **No Anthropic; all chat through EVE `chatSdkChannel`.** Secrets never reach the model/logs. HTTPS/no-embedded-credentials for AI + executor. Strict Zod. `no-store`. CSRF origin check. No Dockerfile/daemon; Buildah; Kubernetes-only. PostgreSQL/Drizzle/CloudNativePG. Better Auth. DaisyUI + Vinext + Vite+. `member` read-only; `owner`+`admin` manage; `owner` manages membership; platform-admin separate.
- **Visual evidence per issue/PR**; don't mix issues in one PR; natural human PR comments; don't push without confirmation.
- **Per-issue PR split + per-PR screenshots** are finalized once this prototype is accepted (and the physical workflow diagram is added above).

---

## Submitted artifacts

- **Umbrella prototype PR:** `[PROTOTYPE] anshulchikhale30-p` → `prototype-gsoc-2027`.
- **Per-issue PRs to `main`:** #2 #26 · #3 #28 (draft) + fork #1 · #14 #27 · others draft/to-open per map.
- **Showcase video:** *(placeholder)* · **Live demo URL:** *(placeholder where applicable)*.
