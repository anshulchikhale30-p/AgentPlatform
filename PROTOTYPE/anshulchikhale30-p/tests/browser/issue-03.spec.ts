import { expect, test } from "@playwright/test";
import { authState, openWorkspace, saveClip, shot } from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#3 bot configuration and connection lifecycle", async ({ page }) => {
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Connections" }).click();
  await expect(page.getByRole("heading", { name: "Connections" })).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: "Browser chat (MVP)" }),
  ).toContainText("active");
  await shot(page, "03", "connections-active");

  await test.step("external adapters require a bot-scoped credential", async () => {
    await page.getByLabel("Adapter").selectOption({ label: "Discord" });
    await page.getByLabel("Provider identity").fill(`mvp-discord-${Date.now()}`);
    await page.getByRole("button", { name: "Add connection" }).click();
    await expect(page.getByRole("alert")).toContainText("requires a bot-scoped credential");
    await shot(page, "03", "credential-required");
  });

  await test.step("a new web connection starts pending, verifies, and is terminal after revoke", async () => {
    const identity = `mvp-lifecycle-${Date.now()}`;
    await page.getByLabel("Adapter").selectOption({ label: "Built-in web chat" });
    await page.getByLabel("Provider identity").fill(identity);
    await page.getByLabel("Label").fill("Browser lifecycle");
    await page.getByRole("button", { name: "Add connection" }).click();
    const row = page.getByRole("listitem").filter({ hasText: identity });
    await expect(row).toBeVisible();
    await expect(row).toContainText("pending");
    await shot(page, "03", "connection-pending");

    await row.getByRole("button", { name: "Verify" }).click();
    await expect(row).toContainText("active");
    await shot(page, "03", "connection-active");

    await row.getByRole("button", { name: "Revoke" }).click();
    await expect(row).toContainText("revoked");
    await row.getByRole("button", { name: "Verify" }).click();
    await expect(page.getByRole("alert")).toContainText("cannot be reactivated");
    await expect(row).toContainText("revoked");
    await shot(page, "03", "connection-revoked-terminal");
  });

  await saveClip(page, "03");
});
