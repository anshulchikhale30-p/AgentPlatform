import { expect, test } from "@playwright/test";
import { authState, openWorkspace, saveClip, shot } from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#22 durable event processing and outbound delivery", async ({ page }) => {
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Outbox" }).click();
  await expect(page.getByRole("heading", { name: "Outbound delivery" })).toBeVisible();

  const row = page.getByRole("listitem").filter({ hasText: "MVP outbox evidence" }).first();
  await expect(row).toBeVisible();
  await expect(row).toContainText("pending");
  await expect(row).toContainText("owner");
  await expect(row).toContainText("attempts");
  await shot(page, "22", "owner-message-queued");
  await saveClip(page, "22");
});
