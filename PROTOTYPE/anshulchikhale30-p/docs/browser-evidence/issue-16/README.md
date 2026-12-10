# Issue #16 authenticated web chat evidence

Captured from the issue #16 branch against real PostgreSQL and the real Vinext HTTP
surface, with a real EVE runtime behind it and the mock model endpoint. The seeded
owner and member accounts drive the new **Chat** and **Conversations** tabs inside the
bot workspace; no separate page or stubbed adapter is involved.

| File | Scenario |
|---|---|
| `01-owner-chat-thread.png` | The owner opens **Chat**, selects the `mvp-chat` conversation, and sees the persisted `KB-REFUND-30D` answer. |
| `02-member-chat-thread.png` | A tenant member starts a new conversation, sends a message, gets a reply, and sees their own canonical `web:<principal>:<client>` thread in **Conversations**. |
| `issue-16-test-run.gif` | Full Playwright run for `tests/browser/issue-16.spec.ts`, recorded from the browser session. |

The spec also asserts that sending through the authenticated web adapter returns `200`,
that the new answer is appended to history (count increases by one), that the Send
button returns to enabled, and that the member's thread is distinct from the owner's.

## Verification run

Environment: disposable local PostgreSQL 18.7, `vp build` + `vinext start` on port
13000, `eve build` + `eve start` on port 2000, and `node scripts/mock-ai.mjs` on port
18080. Fixtures are created by `node scripts/browser-seed.mjs`.

| Check | Command | Result |
|---|---|---|
| Typecheck | `vp check --no-fmt --no-lint` | No type errors in 254 files |
| Unit/integration | `vp test run` | 13 files, 75 tests passed |
| Browser acceptance | `playwright test tests/browser/issue-16.spec.ts` | 1 passed (24.3s) |

These are static review artifacts, captured with Playwright against the seeded
disposable stack. The video is also committed at
`docs/mvp-evidence/clips/issue-16.webm`.
