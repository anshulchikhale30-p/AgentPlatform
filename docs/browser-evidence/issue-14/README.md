# Issue #14 browser evidence

Deterministic screenshots captured from the built application against real PostgreSQL,
using the fixtures in `scripts/browser-seed.ts`. They show the reviewer-visible outcomes
asserted by the Playwright suite in `tests/browser/`.

| File | Scenario |
|---|---|
| `01-tenant-registration.png` | An unregistered verified user can enter a tenant name and register. |
| `02-tenant-dashboard-after-reload.png` | The registered tenant remains selected after a full page reload. |
| `03-platform-user-directory.png` | A platform administrator filters the user directory and sees 30 matches with 25 rows on the first page. |
| `04-platform-copy-visible-emails.png` | Copying emails reports exactly the 25 addresses visible on the current page. |
| `05-tenant-administrator-denied-directory.png` | A tenant administrator receives `403` from the platform user directory. |
| `06-owner-create-bot.png` | An owner fills the bot configuration form including the attachment toggle. |
| `07-owner-bot-saved.png` | The saved bot appears in the tenant bot list with its effective capabilities. |
| `08-owner-vault-masked-entry.png` | A saved vault entry shows its name, origin and destination scope without revealing the value. |

Regenerate with the disposable stack from `scripts/browser-smoke.sh`, then:

```bash
PLAYWRIGHT_BASE_URL=http://localhost:13000 \
PLAYWRIGHT_AUTH_DIR=$PWD/evidence/browser-auth \
node scripts/capture-browser-evidence.ts
```
