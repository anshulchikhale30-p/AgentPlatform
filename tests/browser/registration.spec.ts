import { expect, test } from "@playwright/test";
import { authState, expectSignedIn } from "./helpers.ts";

test.use({ storageState: authState("outsider") });

test("registers a tenant and keeps it after reload", async ({ page }) => {
  await page.goto("/");
  await expectSignedIn(page, "browser-outsider@example.invalid");
  await expect(page.getByRole("heading", { name: "Tenant dashboard" })).toBeVisible();
  await expect(page.getByLabel("Tenant name")).toBeVisible();

  await page.getByLabel("Tenant name").fill("Browser Registered Tenant");
  await page.getByRole("button", { name: "Register tenant" }).click();

  const tenant = page.getByRole("combobox", { name: "Tenant" });
  await expect(tenant).toContainText("Browser Registered Tenant");
  await expect(page.getByLabel("Tenant name")).not.toBeVisible();

  await page.reload();
  await expectSignedIn(page, "browser-outsider@example.invalid");
  await expect(page.getByRole("combobox", { name: "Tenant" })).toContainText(
    "Browser Registered Tenant",
  );
  await expect(page.getByLabel("Tenant name")).not.toBeVisible();
});
