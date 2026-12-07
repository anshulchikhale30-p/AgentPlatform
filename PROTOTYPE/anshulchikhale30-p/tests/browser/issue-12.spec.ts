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

test("#12 organizational SME assistant with shared knowledge isolation", async ({ page }) => {
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Chat" }).click();
  const panel = page.locator("section").filter({ hasText: "Browser chat" });

  await page.getByLabel("Conversation").selectOption({ label: fixtures.providerClientId });
  await page.getByLabel("Message").fill("Use the knowledge base: what is our refund policy?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await expect(panel.getByText(/Knowledge answer: KB-REFUND-30D/).last()).toBeVisible();
  await shot(page, "12", "shared-knowledge-answer");

  await page.getByLabel("Conversation").selectOption({ label: fixtures.privateClientId });
  await expect(panel.getByText(/Private note/).first()).toBeVisible();
  await page.getByLabel("Message").fill("Use the knowledge base: what is our refund policy?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await expect(panel.getByText(/Refund policy: refunds are available/).last()).toBeVisible();
  await expect(panel.getByText(/KB-REFUND-30D/)).toHaveCount(0);
  await shot(page, "12", "private-conversation-no-leak");

  await page.getByRole("tab", { name: "Knowledge" }).click();
  await page
    .getByLabel("Provider conversation")
    .selectOption({ label: webThreadId(fixtures.privateClientId) });
  await page
    .getByLabel("Knowledge")
    .fill("KB-PRIVATE: must not become shared knowledge");
  await page.getByRole("button", { name: "Remember" }).click();
  await expect(page.getByRole("alert")).toContainText("authorized provider destination");
  await expect(page.getByText(fixtures.knowledge).first()).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "KB-PRIVATE" })).toHaveCount(0);
  await shot(page, "12", "private-knowledge-rejected");

  await saveClip(page, "12");
});
