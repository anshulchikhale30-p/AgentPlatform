import { expect, test } from "@playwright/test";
import { authState, openWorkspace, saveClip, shot } from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#21 durable scheduled execution", async ({ page }) => {
  const prompt = `MVP scheduled digest ${Date.now()}`;
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Schedules" }).click();
  await page.getByLabel("Kind").selectOption("interval");
  await page.getByLabel("Prompt").fill(prompt);
  await page.getByLabel("Interval seconds").fill("3600");
  await page.getByRole("button", { name: "Create schedule" }).click();
  const row = page.getByRole("listitem").filter({ hasText: prompt });
  await expect(row).toContainText("interval");
  await expect(row).toContainText("active");
  await expect(row).toContainText("next");
  await expect(row).not.toContainText("next none");
  await shot(page, "21", "schedule-active");

  await row.getByRole("button", { name: "Pause" }).click();
  await expect(row).toContainText("paused");
  await shot(page, "21", "schedule-paused");

  await row.getByRole("button", { name: "Resume" }).click();
  await expect(row).toContainText("active");
  await row.getByRole("button", { name: "Deactivate" }).click();
  await expect(row).toContainText("paused");
  await expect(row).toContainText("next none");
  await shot(page, "21", "schedule-deactivated");

  await saveClip(page, "21");
});
