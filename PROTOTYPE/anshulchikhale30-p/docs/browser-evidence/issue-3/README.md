# Issue #3 connection lifecycle evidence

Screenshots captured from the issue #3 branch against real PostgreSQL and the real
Vinext HTTP surface, using seeded owner, administrator and member accounts. They show
the reviewer-visible outcomes of the bot connection lifecycle added by this PR: creating
adapters with encrypted credentials, linking destinations, rotating credentials,
replacing an external identity, unlinking a destination, revoking a connection and
denying member writes.

| File | Scenario |
|---|---|
| `01-owner-connection-form.png` | An owner opens a bot and sees the adapter registry and empty connection form. |
| `02-owner-two-connections.png` | The owner creates a Discord and a WhatsApp connection; credentials are stored but never rendered. |
| `03-owner-destinations-linked.png` | The owner links a provider destination to Discord and a customer destination to WhatsApp. |
| `04-owner-rotate-credentials-form.png` | The owner opens the rotate-credentials form for the Discord connection. |
| `05-owner-credentials-rotated.png` | Credentials are replaced in place; the connection still reports credentials configured, with no secret values. |
| `06-owner-identity-replaced.png` | The owner replaces the Discord external identity; the connection keeps its id and history. |
| `07-owner-destination-unlinked.png` | The owner unlinks the WhatsApp destination; it remains listed as `(unlinked)` so history is preserved. |
| `08-owner-connection-revoked.png` | Revoking the Discord connection shows `status: revoked` and deactivates its destinations. |
| `09-member-write-denied.png` | A tenant `member` can read connections but revoking one returns `403`. |

The integration script additionally verifies encrypted credential resolution, rotation,
identity replacement preserving conversations and messages, reversible unlink, revoked
connections refusing later updates, destination links and secret-bearing execution.

These are static review artifacts. They were captured with Playwright against the
seeded disposable stack; the browser harness itself is introduced by #14 (PR #27) and
is not a runtime dependency of this PR.
