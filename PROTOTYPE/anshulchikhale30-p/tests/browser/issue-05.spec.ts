import { expect, test } from "@playwright/test";
import {
  authState,
  fixtures,
  openWorkspace,
  saveClip,
  shot,
  webThreadId,
} from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#5 canonical conversations, history search and shared knowledge", async ({ page }) => {
  const marker = `History marker ${Date.now()}`;
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.getByLabel("Conversation").selectOption({ label: fixtures.providerClientId });
  await page.getByLabel("Message").fill(`${marker}: what is our refund policy?`);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await expect(page.getByText(/Knowledge answer: KB-REFUND-30D/).last()).toBeVisible();

  await test.step("full-history search returns the persisted turn", async () => {
    await page.getByRole("tab", { name: "Conversations" }).click();
    await page.getByLabel("Conversation").selectOption({ label: fixtures.providerClientId });
    await page.getByLabel("Search full history").fill(marker);
    await page.getByRole("button", { name: "Search history" }).click();
    await expect(page.getByText(marker).last()).toBeVisible();
    await shot(page, "05", "history-search");
  });

  await test.step("only provider destinations may promote content to shared knowledge", async () => {
    await page.getByRole("tab", { name: "Knowledge" }).click();
    await expect(page.getByText(fixtures.knowledge).first()).toBeVisible();
    await page
      .getByLabel("Provider conversation")
      .selectOption({ label: webThreadId(fixtures.privateClientId) });
    await page
      .getByLabel("Knowledge")
      .fill("KB-PRIVATE: this note must stay in the private conversation");
    await page.getByRole("button", { name: "Remember" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "Shared bot knowledge may only be extracted from an authorized provider destination",
    );
    await expect(page.getByText(fixtures.knowledge).first()).toBeVisible();
    await shot(page, "05", "private-knowledge-denied");
  });

  await saveClip(page, "05");
});
