import { expect, test } from "@playwright/test";
import { authState, copyVisibleEmails, expectSignedIn, visibleEmails } from "./helpers.ts";

test.describe("platform administration", () => {
  test.use({ storageState: authState("platform") });

  test("filters the user directory and copies exactly the visible emails", async ({ page }) => {
    await page.goto("/");
    await expectSignedIn(page, "browser-platform@example.invalid");
    await page.getByRole("link", { name: "Platform administration" }).click();
    await expect(page.getByRole("heading", { name: "Platform administration" })).toBeVisible();
    await page.getByRole("link", { name: "Users" }).click();

    await page.getByLabel("Search name or email").fill("browser-admin@example.invalid");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByText("1 matching users")).toBeVisible();
    const adminRow = page.getByRole("row").filter({ hasText: "browser-admin@example.invalid" });
    await expect(adminRow).toBeVisible();
    await expect(adminRow).toContainText("Browser Owner Tenant (admin)");

    await page.getByRole("button", { name: "Copy visible emails" }).click();
    await expect(page.getByText("Copied 1 visible email addresses")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "browser-admin@example.invalid",
    );

    await page.getByLabel("Search name or email").fill("Directory Pagination");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByText("30 matching users")).toBeVisible();
    await expect(page.locator("tbody").getByRole("row")).toHaveCount(25);

    const firstPage = await visibleEmails(page);
    expect(firstPage).toHaveLength(25);
    expect(new Set(await copyVisibleEmails(page).then((text) => text.split(/\r?\n/)))).toEqual(
      new Set(firstPage),
    );
    await expect(page.getByText("Copied 25 visible email addresses")).toBeVisible();

    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.locator("tbody").getByRole("row")).toHaveCount(5);
    const secondPage = await visibleEmails(page);
    expect(secondPage).toHaveLength(5);
    expect(secondPage.some((email) => firstPage.includes(email))).toBe(false);
    expect(new Set(await copyVisibleEmails(page).then((text) => text.split(/\r?\n/)))).toEqual(
      new Set(secondPage),
    );
    await expect(page.getByText("Copied 5 visible email addresses")).toBeVisible();

    await page.getByRole("button", { name: "Previous" }).click();
    await expect(page.locator("tbody").getByRole("row")).toHaveCount(25);
  });
});

test.describe("tenant access denial", () => {
  test.use({ storageState: authState("admin") });

  test("cannot open platform administration or copy the user directory", async ({ page }) => {
    await page.goto("/");
    await expectSignedIn(page, "browser-admin@example.invalid");
    await expect(page.getByRole("link", { name: "Platform administration" })).not.toBeVisible();
    await expect(page.getByRole("button", { name: "Seeded Owner Bot" })).toBeVisible();

    await page.goto("/admin");
    await expect(page.getByRole("alert")).toContainText("Request failed (403)");
    await expect(page.getByText("Browser Owner Tenant")).not.toBeVisible();

    await page.goto("/admin/users");
    await expect(page.getByRole("alert")).toContainText("Request failed (403)");
    await expect(page.getByRole("button", { name: "Copy visible emails" })).not.toBeVisible();
    await expect(page.locator("tbody")).toHaveCount(0);
  });
});
