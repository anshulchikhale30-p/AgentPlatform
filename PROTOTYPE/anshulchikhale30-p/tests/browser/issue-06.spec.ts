import { expect, test } from "@playwright/test";
import { authState, openWorkspace, saveClip, shot } from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#6 durable task execution state", async ({ page }) => {
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Tasks" }).click();
  await expect(page.getByRole("heading", { name: "Durable tasks" })).toBeVisible();
  const queued = page
    .getByRole("listitem")
    .filter({ hasText: "mvp-evidence" })
    .filter({ hasText: "queued" });
  const running = page
    .getByRole("listitem")
    .filter({ hasText: "mvp-evidence" })
    .filter({ hasText: "running" });
  await expect(queued).toContainText("attempts 0/3");
  await expect(running).toContainText("attempts 1/3");
  await shot(page, "06", "durable-tasks");
  await saveClip(page, "06");
});
