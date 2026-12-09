import { expect, test } from "@playwright/test";
import {
  authState,
  fixtures,
  saveClip,
  shot,
  switchUser,
} from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#23 production security and tenant isolation", async ({ page, context }) => {
  await page.goto("/");
  const seeded = page.getByRole("listitem").filter({ hasText: fixtures.botName });
  await seeded.getByRole("button", { name: fixtures.botName, exact: true }).click();
  await expect(page.getByRole("heading", { name: "Bot secret vault" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "DEMO_TOKEN" })).toBeVisible();
  await expect(page.getByText("••••••••").first()).toBeVisible();
  await expect(page.getByText("mvp-executor-secret")).toHaveCount(0);
  await shot(page, "23", "vault-secret-redacted");

  await test.step("tenant administrators are not platform administrators", async () => {
    await switchUser(context, page, "admin");
    await page.goto("/admin/users");
    await expect(page.getByRole("alert")).toContainText("Operation not authorized");
    await shot(page, "23", "tenant-admin-denied");
  });

  await test.step("a verified user outside the tenant sees no tenant resources", async () => {
    await switchUser(context, page, "invite");
    await expect(page.getByRole("button", { name: "Register tenant" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: fixtures.botName })).toHaveCount(0);
    const direct = await page.request.get(
      `/api/v1/bots/${fixtures.botId}/workspace?tenantId=${fixtures.tenantId}`,
    );
    expect(direct.status()).toBe(403);
    await shot(page, "23", "outsider-no-tenant-access");
  });

  await test.step("platform administration is limited to the platform administrator", async () => {
    await switchUser(context, page, "platform");
    await page.goto("/admin/users");
    await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
    await expect(page.getByText(/\d+ matching users/)).toBeVisible();
    await page.getByLabel("Search name or email").fill(fixtures.users.invite);
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByText("1 matching users")).toBeVisible();
    const row = page.getByRole("row").filter({ hasText: fixtures.users.invite });
    await expect(row).toContainText("Verified");
    await shot(page, "23", "platform-admin-directory");
  });

  await saveClip(page, "23");
});
