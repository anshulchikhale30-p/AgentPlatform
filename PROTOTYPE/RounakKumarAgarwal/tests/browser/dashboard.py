# `npm run test:browser`: browser checks and screenshots for the dashboards and the Chat view.
# Runs against the real web server, EVE server and PostgreSQL, with seeded local accounts
# (AUTH_DEV_PASSWORD_LOGIN=true) and the mock model in tests/browser/mock-llm.mjs.
# Screenshots go to docs/browser-evidence/; every step also asserts what the server returns.
import json, os
from playwright.sync_api import sync_playwright, expect

OUT = os.environ.get("EVIDENCE_DIR", "docs/browser-evidence")
BASE = os.environ.get("BASE_URL", "http://localhost:8080")
os.makedirs(OUT, exist_ok=True)
log = []

def shot(page, name, note):
    page.screenshot(path=f"{OUT}/{name}.png", full_page=True)
    log.append((name, note)); print("shot", name)

def sign_in(ctx, email):
    page = ctx.new_page()
    page.goto(BASE)
    page.get_by_label("Email").fill(email)
    page.get_by_label("Password").fill("password-123")
    page.get_by_role("button", name="Sign in", exact=True).click()
    expect(page.get_by_text("Welcome,")).to_be_visible()
    return page

with sync_playwright() as p:
    browser = p.chromium.launch()
    new = lambda **kw: browser.new_context(viewport={"width": 1280, "height": 800}, device_scale_factor=2, **kw)

    # 1. Sign-in page
    ctx = new(); page = ctx.new_page(); page.goto(BASE)
    expect(page.get_by_text("Local test sign-in")).to_be_visible()
    shot(page, "01-sign-in", "Sign-in page (Google is offered when configured; local test sign-in shown only with AUTH_DEV_PASSWORD_LOGIN=true)")
    ctx.close()

    # 2. Owner: tenant, bot, chat
    ctx = new(); ctx.grant_permissions(["clipboard-read", "clipboard-write"])
    page = sign_in(ctx, "owner@example.test")
    shot(page, "02-owner-home", "Owner's home: their tenant, and registering another tenant")
    page.get_by_role("link", name="Demo tenant").click()
    expect(page.get_by_role("heading", name="Members")).to_be_visible()
    shot(page, "03-tenant-bots-members", "Tenant page: bots and members with roles (owner can add/remove members)")
    page.get_by_role("link", name="Front Desk").click()
    page.get_by_role("button", name="New chat").click()
    page.get_by_label("Message").fill("When is the weekly sync?")
    page.get_by_role("button", name="Send").click()
    expect(page.get_by_text("Mock reply to:").last).to_be_visible(timeout=60000)
    shot(page, "04-chat-view-streamed-reply", "Built-in Chat view: the turn goes through @chat-adapter/web and EVE's chatSdkChannel; the reply streams back")

    page.get_by_role("tab", name="Settings").click()
    expect(page.get_by_text("not granted to this tenant").first).to_be_visible()
    shot(page, "05-settings-grants-gated", "Bot settings: instructions, timezone, mention toggle; attachments/voice/internet locked until the platform admin grants them")

    page.get_by_role("tab", name="Channels").click()
    page.get_by_label("Channel id").fill("discord:111:222")
    page.get_by_role("button", name="Link channel").click()
    expect(page.get_by_text("has no active discord connection")).to_be_visible()
    shot(page, "06-channels-connection-required", "Channels: a provider channel can only be linked to a platform the bot is connected to")

    page.get_by_role("tab", name="Context").click()
    page.get_by_label("New shared context").fill("The office is closed on 25 December.")
    page.get_by_role("button", name="Add shared context").click()
    expect(page.get_by_text("The office is closed on 25 December.")).to_be_visible()
    shot(page, "07-shared-context", "Shared context added by an admin; conversation-specific context never appears here")
    ctx.close()

    # 3. Platform admin: grants and users
    ctx = new(); ctx.grant_permissions(["clipboard-read", "clipboard-write"])
    page = sign_in(ctx, "admin@example.test")
    page.goto(f"{BASE}/admin")
    card = page.locator(".card", has_text="Demo tenant")
    card.get_by_label("Attachments").check()
    card.get_by_role("button", name="Save grants").click()
    expect(card.get_by_text("Grants saved")).to_be_visible()
    shot(page, "08-admin-grants", "Platform admin grants attachments to the tenant")
    page.get_by_role("tab", name="Users").click()
    expect(page.get_by_text("Showing 1–")).to_be_visible()
    shot(page, "09-admin-users", "Users directory: tenants and roles, registration date, invited vs signed in, counts")
    page.get_by_label("Role filter").select_option("member")
    page.get_by_role("button", name="Apply filters").click()
    expect(page.get_by_text("Showing 1–1 of 1")).to_be_visible()
    page.get_by_role("button", name="Copy visible emails").click()
    expect(page.get_by_text("Copied 1 email(s) from this page")).to_be_visible()
    clip = page.evaluate("navigator.clipboard.readText()")
    assert clip == "member@example.test", clip
    shot(page, "10-admin-users-filter-copy", "Filtered by role; Copy visible emails copies only the rows shown")
    ctx.close()

    # 4. Owner can now enable attachments
    ctx = new(); page = sign_in(ctx, "owner@example.test")
    bot_id = page.evaluate("fetch('/api/me').then(r=>r.json()).then(m=>fetch('/api/tenants/'+m.memberships[0].tenantId)).then(r=>r.json()).then(t=>t.bots[0].id)")
    page.goto(f"{BASE}/b/{bot_id}")
    page.get_by_role("tab", name="Settings").click()
    page.get_by_label("Allow attachments").check()
    page.get_by_role("button", name="Save settings").click()
    expect(page.get_by_text("Saved.")).to_be_visible()
    shot(page, "11-owner-enables-granted-feature", "After the grant, the owner can switch attachments on")
    page.get_by_role("tab", name="Secrets").click()
    page.get_by_label("KEY=VALUE assignments").fill("WEATHER_API_KEY=sk-test-123\nBOOKING_TOKEN=tok-456")
    page.get_by_role("button", name="Save secrets").click()
    expect(page.get_by_text("Saved 2 secret(s)")).to_be_visible()
    listing = page.evaluate(f"fetch('/api/bots/{bot_id}/secrets').then(r=>r.text())")
    assert "WEATHER_API_KEY" in listing and "sk-test-123" not in listing and "tok-456" not in listing, listing
    assert "sk-test-123" not in page.content()
    shot(page, "12-secret-vault", "Bot secret vault: KEY=VALUE input, encrypted, write-only (names and scope listed, values never returned)")
    ctx.close()

    # 5. Member: read-only, API refuses edits
    ctx = new(); page = sign_in(ctx, "member@example.test")
    page.goto(f"{BASE}/b/{bot_id}")
    page.get_by_role("tab", name="Settings").click()
    expect(page.get_by_text("Members can view settings")).to_be_visible()
    status = page.evaluate(f"fetch('/api/bots/{bot_id}', {{method:'PATCH', headers:{{'content-type':'application/json'}}, body: JSON.stringify({{requireMention:false}})}}).then(r=>r.status)")
    assert status == 403, status
    admin_status = page.evaluate("fetch('/api/admin/users').then(r=>r.status)")
    assert admin_status == 403, admin_status
    vault_status = page.evaluate(f"fetch('/api/bots/{bot_id}/secrets').then(r=>r.status)")
    assert vault_status == 403, vault_status
    expect(page.get_by_role("tab", name="Secrets")).to_have_count(0)
    shot(page, "13-member-read-only", "Member sees settings read-only and no Secrets tab; the server answers 403 to a direct PATCH, the vault and /api/admin")
    ctx.close()

    # 6. Outsider: self-registration; no access to another tenant's bot, in the dashboard or the chat
    ctx = new(); page = sign_in(ctx, "outsider@example.test")
    page.get_by_label("Organization name").fill("Oscar's Bakery")
    page.get_by_role("button", name="Register").click()
    expect(page.get_by_role("heading", name="Oscar's Bakery")).to_be_visible()
    shot(page, "14-self-registration", "A new user registers their own tenant and becomes its owner")
    page.goto(f"{BASE}/b/{bot_id}")
    expect(page.get_by_text("Not allowed")).to_be_visible()
    reply = page.evaluate(f"""fetch('/eve/v1/web', {{method:'POST', headers:{{'content-type':'application/json'}},
        body: JSON.stringify({{id:'{bot_id}.probe', messages:[{{id:'x1', role:'user', parts:[{{type:'text', text:'hi'}}]}}], trigger:'submit-message'}})}}).then(r=>r.text())""")
    assert "You don't have access to this bot." in reply and "Mock reply" not in reply, reply
    shot(page, "15-outsider-blocked", "Another tenant's bot: dashboard API 403, and web chat refuses the turn")
    ctx.close()

    # 7. Mobile chat layout
    ctx = browser.new_context(**p.devices["Pixel 7"]); page = sign_in(ctx, "owner@example.test")
    page.goto(f"{BASE}/b/{bot_id}")
    page.get_by_label("Message").fill("Is the office open on Dec 25?")
    page.get_by_role("button", name="Send").click()
    expect(page.get_by_text("Mock reply to:").last).to_be_visible(timeout=60000)
    shot(page, "16-mobile-chat", "Chat view on a phone-sized screen")
    ctx.close()
    browser.close()

with open(f"{OUT}/README.md", "w") as f:
    f.write("\n".join(["# Browser evidence", "", "Captured by `npm run test:browser` against the real web server, EVE server and PostgreSQL, with seeded test accounts and the mock model. Each step also asserts what the server returns.", ""] + [f"### {n}\n\n![{n}]({s}.png)\n" for s, n in log]))
print("ALL CHECKS PASSED")
