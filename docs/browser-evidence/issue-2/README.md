# Issue #2 authorization evidence

Screenshots captured from the issue #2 branch against real PostgreSQL, using seeded
owner, administrator, member and platform-administrator accounts. They show the
reviewer-visible outcomes of the role and capability enforcement added by this PR.

| File | Scenario |
|---|---|
| `01-member-bot-management-denied.png` | A tenant `member` can view the bot list but saving a new bot returns `403`. |
| `02-member-vault-denied.png` | A `member` opening a bot gets `403` from the bot secret vault with no save controls. |
| `03-member-platform-admin-denied.png` | A `member` cannot load the platform user directory. |
| `04-platform-admin-revokes-attachments.png` | A platform administrator removes the tenant attachment grant and saves. |
| `05-owner-capability-revoked.png` | The owner reloads and the bot's effective attachments are now `disabled`. |
| `06-owner-write-blocked-after-revocation.png` | The owner cannot re-enable attachments after the grant is revoked: the save returns `403`. |
| `07-admin-manages-vault.png` | An authorized tenant administrator can still save a masked, destination-scoped vault entry. |

These are static review artifacts. They were captured with Playwright against the
seeded disposable stack; the browser harness itself is introduced by #14 (PR #27) and
is not a runtime dependency of this PR.
