# Issue #4 shared EVE runtime and Chat SDK gateway evidence

The shared EVE runtime and unified gateway already live in `agent/agent.ts`,
`agent/channels/chat-sdk.ts`, `src/eve/*`, and `src/platform/gateway.ts`. This change
closes the deployment gap: the runtime is now built into the OCI image, compiled in CI,
deployed as its own workload, and reached by the API through an explicit URL.

## What this change wires together

- `infra/base/eve.yaml` runs the built runtime as Deployment/Service `agent-eve` on
  port 2000, with the same database, auth, and vault secrets as `agent-api`.
- `infra/base/app.yaml` sets `EVE_WEB_URL=http://agent-eve:2000`. The chat route reads
  that variable (`app/api/v1/bots/[botId]/chat/route.ts`) and otherwise defaults to
  `http://localhost:2000`, which would not resolve across pods.
- `scripts/build-oci.sh` copies `agent/` into the image and runs `eve build` before
  `npm run build`, so the image contains `.output` as well as the app build.
- `scripts/device-validate.sh` runs `eve build` in the CI `checks` job.
- `scripts/render-managed-kubernetes.ts` and `tests/kubernetes.test.ts` render and
  assert the EVE manifest with an immutable image and `IfNotPresent` pull policy.
- `scripts/kubernetes-smoke.sh` deploys `agent-eve`, waits for rollout and endpoints,
  and records the deployment and endpoints as smoke evidence.

## Verification run

Environment: disposable local PostgreSQL, the issue branch worktree at `3bcb529`, and
the locked dependencies. Commands were run in
`PROTOTYPE/anshulchikhale30-p` on the issue branch.

| Check | Command | Result |
|---|---|---|
| Typecheck | `vp check --no-fmt --no-lint` | No type errors in 139 files |
| Unit/integration | `vp test run` | 13 files, 75 tests passed |
| EVE bundle | `DATABASE_URL=... WORKFLOW_POSTGRES_URL=... eve build` | Built output at `.output` (26.5 MB) |
| Runtime start | `eve start --port 2001` | Listening on 2001, HTTP `200`, stopped cleanly |
| Managed render | `node scripts/render-managed-kubernetes.ts --image <digest> --storage-class managed-storage` | Wrote `app.yaml`, `database.yaml`, `eve.yaml`, `namespace.yaml` |
| Kustomize | `kubectl kustomize infra/base` | Contains `agent-eve` Deployment and Service |
| Shell syntax | `bash -n scripts/*.sh` | Clean |

The start check used the same command shape as the Deployment
(`./node_modules/.bin/eve start --port 2000`) on a spare port so it would not collide
with the running stack:

```text
➜ Listening on: http://localhost:2001/ (all interfaces)
[START] server listening at http://localhost:2001/
HTTP 200
```

## Rendered manifest

`managed-eve.yaml` is the renderer output for a pinned digest image. The EVE container
receives `DATABASE_URL` and `WORKFLOW_POSTGRES_URL` from `agent-db-app`, the auth and
vault secrets used by the API, and exposes `containerPort: 2000`. The app receives:

```yaml
- name: EVE_WEB_URL
  value: http://agent-eve:2000
```

## Scope boundary

This validates packaging, rendering, and the runtime artifact locally. The live
managed-cluster deploy and its qualification remain issue #13; the extended
`scripts/kubernetes-smoke.sh` is the path that will exercise it there. The local
cluster was stopped during this session, so the smoke script itself was not executed
here.
