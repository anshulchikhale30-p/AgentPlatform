import { expect, test } from "@playwright/test";
import { authState, expectSignedIn } from "./helpers.ts";

test.describe("owner dashboard", () => {
  test.use({ storageState: authState("owner") });

  test("creates, edits and reloads a bot configuration", async ({ page }) => {
    await page.goto("/");
    await expectSignedIn(page, "browser-owner@example.invalid");
    await expect(page.getByRole("link", { name: "Platform administration" })).not.toBeVisible();
    await expect(page.getByRole("button", { name: "Seeded Owner Bot" })).toBeVisible();

    await page.getByRole("button", { name: "Create bot" }).click();
    await page.getByLabel("Bot name").fill("Owner Browser Bot");
    await page.getByLabel("System prompt").fill("Answer as the owner browser bot");
    await page.getByLabel("Allow attachments").check();
    await page.getByRole("button", { name: "Save bot" }).click();

    const created = page.getByRole("button", { name: "Owner Browser Bot" });
    await expect(created).toBeVisible();
    const createdItem = page.getByRole("listitem").filter({ has: created });
    await expect(createdItem).toContainText("Attachments: enabled");

    await page.reload();
    await expectSignedIn(page, "browser-owner@example.invalid");
    await expect(page.getByRole("button", { name: "Owner Browser Bot" })).toBeVisible();

    await page.getByRole("button", { name: "Owner Browser Bot" }).click();
    await expect(page.getByRole("heading", { name: "Edit bot" })).toBeVisible();
    await expect(page.getByLabel("Bot name")).toHaveValue("Owner Browser Bot");
    await page.getByLabel("Bot name").fill("Owner Renamed Bot");
    await page.getByRole("button", { name: "Save bot" }).click();

    await expect(page.getByRole("button", { name: "Owner Renamed Bot" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Owner Renamed Bot" })).toBeVisible();
  });

  test("saves, masks, reloads and removes vault entries", async ({ page }) => {
    const secretValue = "browser-secret-value";
    const origin = "https://service.example.invalid";

    await page.goto("/");
    await expectSignedIn(page, "browser-owner@example.invalid");
    await page.getByRole("button", { name: "Seeded Owner Bot" }).click();
    await expect(page.getByRole("heading", { name: "Bot secret vault" })).toBeVisible();

    await page.getByLabel("KEY=VALUE assignments").fill("BROWSER_SECRET=" + secretValue);
    await page.getByLabel("Approved HTTPS origin").fill(origin);
    await page.getByLabel("Access").selectOption("provider");
    await page.getByLabel("browser-provider").check();
    await page.getByRole("button", { name: "Save secrets" }).click();

    const entry = page.getByRole("row").filter({ hasText: "BROWSER_SECRET" });
    await expect(entry).toBeVisible();
    await expect(entry).toContainText(origin);
    await expect(entry).toContainText("browser-provider");
    await expect(entry).not.toContainText(secretValue);

    await page.reload();
    await expectSignedIn(page, "browser-owner@example.invalid");
    await page.getByRole("button", { name: "Seeded Owner Bot" }).click();
    await expect(page.getByRole("row").filter({ hasText: "BROWSER_SECRET" })).toBeVisible();

    page.once("dialog", (dialog) => void dialog.accept());
    await page
      .getByRole("row")
      .filter({ hasText: "BROWSER_SECRET" })
      .getByRole("button", { name: "Remove" })
      .click();
    await expect(page.getByRole("row").filter({ hasText: "BROWSER_SECRET" })).not.toBeVisible();

    await page.reload();
    await page.getByRole("button", { name: "Seeded Owner Bot" }).click();
    await expect(page.getByRole("row").filter({ hasText: "BROWSER_SECRET" })).not.toBeVisible();
  });

  test("surfaces a failed vault save without keeping the value", async ({ page }) => {
    await page.goto("/");
    await expectSignedIn(page, "browser-owner@example.invalid");
    await page.getByRole("button", { name: "Seeded Owner Bot" }).click();
    await expect(page.getByRole("heading", { name: "Bot secret vault" })).toBeVisible();

    await page.getByLabel("KEY=VALUE assignments").fill("BROWSER_SECRET");
    await page.getByLabel("Approved HTTPS origin").fill("https://service.example.invalid");
    await page.getByLabel("browser-provider").check();
    await page.getByRole("button", { name: "Save secrets" }).click();

    await expect(page.getByRole("alert")).toContainText("Secret save failed");
    await expect(page.getByRole("row").filter({ hasText: "BROWSER_SECRET" })).not.toBeVisible();
  });
});

test.describe("tenant administrator dashboard", () => {
  test.use({ storageState: authState("admin") });

  test("creates a bot for the tenant", async ({ page }) => {
    await page.goto("/");
    await expectSignedIn(page, "browser-admin@example.invalid");
    await expect(page.getByRole("button", { name: "Create bot" })).toBeVisible();

    await page.getByRole("button", { name: "Create bot" }).click();
    await page.getByLabel("Bot name").fill("Admin Browser Bot");
    await page.getByRole("button", { name: "Save bot" }).click();

    await expect(page.getByRole("button", { name: "Admin Browser Bot" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Admin Browser Bot" })).toBeVisible();
  });
});
