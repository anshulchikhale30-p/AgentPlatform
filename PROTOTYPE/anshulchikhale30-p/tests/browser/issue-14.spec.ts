import { expect, test } from "@playwright/test";
import {
  authState,
  fixtures,
  saveClip,
  shot,
  switchUser,
} from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#14 dashboard workflows with a real browser", async ({ page, context }) => {
  const botName = `Browser Evidence ${Date.now()}`;

  await test.step("tenant registration persists across reload", async () => {
    await switchUser(context, page, "invite");
    await expect(page.getByRole("heading", { name: "Tenant dashboard" })).toBeVisible();
    await expect(page.getByLabel("Tenant name")).toBeVisible();
    const registeredTenant = `Browser Registered ${Date.now()}`;
    await page.getByLabel("Tenant name").fill(registeredTenant);
    await page.getByRole("button", { name: "Register tenant" }).click();
    const tenant = page.getByRole("combobox", { name: "Tenant", exact: true });
    await expect(tenant).toContainText(registeredTenant);
    await expect(page.getByRole("button", { name: "Register tenant" })).toHaveCount(0);
    await shot(page, "14", "tenant-registered");

    await page.reload();
    await expect(page.getByRole("combobox", { name: "Tenant", exact: true })).toContainText(
      registeredTenant,
    );
    await expect(page.getByRole("button", { name: "Register tenant" })).toHaveCount(0);
    await shot(page, "14", "tenant-registered-after-reload");
  });

  await switchUser(context, page, "owner");
  await page
    .getByRole("combobox", { name: "Tenant", exact: true })
    .selectOption({ label: fixtures.tenantName });
  await page.getByRole("button", { name: "Create bot" }).click();
  await page.getByLabel("Bot name").fill(botName);
  await page.getByLabel("System prompt").fill("Answer as the browser evidence bot");
  await page.getByLabel("Allow attachments").check();
  await page.getByRole("button", { name: "Save bot" }).click();
  const created = page.getByRole("listitem").filter({ hasText: botName });
  await expect(created).toContainText("Attachments: enabled");
  await shot(page, "14", "bot-created");

  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: botName })).toBeVisible();
  await shot(page, "14", "bot-persisted-after-reload");

  await test.step("vault entries are masked and tenant-scoped", async () => {
    const seeded = page.getByRole("listitem").filter({ hasText: fixtures.botName });
    await seeded.getByRole("button", { name: fixtures.botName, exact: true }).click();
    await expect(page.getByRole("heading", { name: "Bot secret vault" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "DEMO_TOKEN" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "https://httpbin.org" })).toBeVisible();
    await expect(page.getByText("mvp-executor-secret")).toHaveCount(0);
    await shot(page, "14", "vault-masked");
  });

  await test.step("member access is denied for admin directory (role separation)", async () => {
    await switchUser(context, page, "member");
    await page.goto("/admin/users");
    await expect(page.getByRole("alert")).toContainText("403");
    await expect(page.getByRole("alert")).toContainText("not authorized");
    await expect(page.getByText(/matching users/)).toHaveCount(0);
    await shot(page, "14", "member-admin-denied");
  });

  await test.step("platform directory filters, paginates, and copies exactly visible emails", async () => {
    await switchUser(context, page, "platform");
    await page.goto("/admin/users");
    await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
    await expect(page.getByText(/\d+ matching users/)).toBeVisible();

    await page.getByLabel("Search name or email").fill(fixtures.users.owner);
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByText("1 matching users")).toBeVisible();
    const row = page.getByRole("row").filter({ hasText: fixtures.users.owner });
    await expect(row).toContainText(`${fixtures.tenantName} (owner)`);
    await expect(row).toContainText("Verified");
    await shot(page, "14", "platform-user-filtered");

    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy visible emails" }).click();
    await expect(page.getByRole("status")).toContainText("Copied 1 visible email addresses");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(fixtures.users.owner);
    await shot(page, "14", "copy-visible-emails");

    await page.getByLabel("Search name or email").fill("");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByText(/\d+ matching users/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Next" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled();
    await shot(page, "14", "platform-user-directory");
  });

  await saveClip(page, "14");
});
