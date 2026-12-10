# Browser evidence

Captured by `npm run test:browser` (`tests/browser/dashboard.py`) against the real web server, EVE server and PostgreSQL, with seeded local test accounts and the mock model. Each step also asserts the server's answer (for example 403 for a member, no secret values in any response).

### Sign-in page (Google is offered when configured; local test sign-in shown only with AUTH_DEV_PASSWORD_LOGIN=true)

![Sign-in page (Google is offered when configured; local test sign-in shown only with AUTH_DEV_PASSWORD_LOGIN=true)](01-sign-in.png)

### Owner's home: their tenant, and registering another tenant

![Owner's home: their tenant, and registering another tenant](02-owner-home.png)

### Tenant page: bots and members with roles (owner can add/remove members)

![Tenant page: bots and members with roles (owner can add/remove members)](03-tenant-bots-members.png)

### Built-in Chat view: the turn goes through @chat-adapter/web and EVE's chatSdkChannel; the reply streams back

![Built-in Chat view: the turn goes through @chat-adapter/web and EVE's chatSdkChannel; the reply streams back](04-chat-view-streamed-reply.png)

### Bot settings: instructions, timezone, mention toggle; attachments/voice/internet locked until the platform admin grants them

![Bot settings: instructions, timezone, mention toggle; attachments/voice/internet locked until the platform admin grants them](05-settings-grants-gated.png)

### Channels: a provider channel can only be linked to a platform the bot is connected to

![Channels: a provider channel can only be linked to a platform the bot is connected to](06-channels-connection-required.png)

### Shared context added by an admin; conversation-specific context never appears here

![Shared context added by an admin; conversation-specific context never appears here](07-shared-context.png)

### Platform admin grants attachments to the tenant

![Platform admin grants attachments to the tenant](08-admin-grants.png)

### Users directory: tenants and roles, registration date, invited vs signed in, counts

![Users directory: tenants and roles, registration date, invited vs signed in, counts](09-admin-users.png)

### Filtered by role; Copy visible emails copies only the rows shown

![Filtered by role; Copy visible emails copies only the rows shown](10-admin-users-filter-copy.png)

### After the grant, the owner can switch attachments on

![After the grant, the owner can switch attachments on](11-owner-enables-granted-feature.png)

### Bot secret vault: KEY=VALUE input, encrypted, write-only (names and scope listed, values never returned)

![Bot secret vault: KEY=VALUE input, encrypted, write-only (names and scope listed, values never returned)](12-secret-vault.png)

### Member sees settings read-only and no Secrets tab; the server answers 403 to a direct PATCH, the vault and /api/admin

![Member sees settings read-only and no Secrets tab; the server answers 403 to a direct PATCH, the vault and /api/admin](13-member-read-only.png)

### A new user registers their own tenant and becomes its owner

![A new user registers their own tenant and becomes its owner](14-self-registration.png)

### Another tenant's bot: dashboard API 403, and web chat refuses the turn

![Another tenant's bot: dashboard API 403, and web chat refuses the turn](15-outsider-blocked.png)

### Chat view on a phone-sized screen

![Chat view on a phone-sized screen](16-mobile-chat.png)
