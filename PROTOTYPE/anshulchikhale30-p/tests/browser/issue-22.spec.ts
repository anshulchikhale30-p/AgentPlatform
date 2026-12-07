import { expect, test } from "@playwright/test";
import { authState, openWorkspace, saveClip, shot } from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#22 durable event processing and outbound delivery", async ({ page }) => {
  const body = `MVP outbound evidence ${Date.now()}`;
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Outbox" }).click();
  await expect(page.getByRole("heading", { name: "Outbound delivery" })).toBeVisible();
  await page.getByLabel("Message").fill(body);
  await page.getByRole("button", { name: "Queue message" }).click();
  await expect(page.getByRole("status")).toContainText("Outbound message queued");
  const row = page.getByRole("listitem").filter({ hasText: body });
  await expect(row).toContainText("pending");
  await shot(page, "22", "owner-message-queued");
  await saveClip(page, "22");
});
