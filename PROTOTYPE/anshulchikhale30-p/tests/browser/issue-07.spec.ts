import { expect, test } from "@playwright/test";
import { authState, openWorkspace, saveClip, shot } from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#7 linked interaction routing, response correlation and resolution", async ({ page }) => {
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Interactions" }).click();
  const row = page
    .getByRole("listitem")
    .filter({ hasText: "MVP supervisor callback" })
    .filter({ hasText: "open" })
    .first();
  await expect(row).toBeVisible();
  await shot(page, "07", "interaction-open");

  await row.getByRole("button", { name: "Route to provider" }).click();
  const waiting = page
    .getByRole("listitem")
    .filter({ hasText: "MVP supervisor callback" })
    .filter({ hasText: "waiting-for-response" })
    .first();
  await expect(waiting).toBeVisible();
  await shot(page, "07", "interaction-routed");

  await page.getByRole("tab", { name: "Outbox" }).click();
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: "MVP supervisor callback" })
      .filter({ hasText: "pending" })
      .last(),
  ).toBeVisible();
  await shot(page, "07", "handoff-queued");

  await page.getByRole("tab", { name: "Interactions" }).click();
  const waitingAgain = page
    .getByRole("listitem")
    .filter({ hasText: "MVP supervisor callback" })
    .filter({ hasText: "waiting-for-response" })
    .first();
  await waitingAgain.getByRole("button", { name: "Load response candidates" }).click();
  const candidate = waitingAgain
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: "Use as response" }) })
    .first();
  await expect(candidate).toBeVisible();
  await shot(page, "07", "response-candidates");
  await candidate.getByRole("button", { name: "Use as response" }).click();

  const received = page
    .getByRole("listitem")
    .filter({ hasText: "MVP supervisor callback" })
    .filter({ hasText: "response-received" })
    .first();
  await expect(received).toBeVisible();
  await received.getByRole("button", { name: "Resume" }).click();
  const resumed = page
    .getByRole("listitem")
    .filter({ hasText: "MVP supervisor callback" })
    .filter({ hasText: "resumed" })
    .first();
  await expect(resumed).toBeVisible();
  await resumed.getByRole("button", { name: "Resolve" }).click();
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: "MVP supervisor callback" })
      .filter({ hasText: "resolved" })
      .first(),
  ).toBeVisible();
  await shot(page, "07", "interaction-resolved");

  await saveClip(page, "07");
});
