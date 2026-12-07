import { expect, test } from "@playwright/test";
import { authState, fixtures, openWorkspace, saveClip, shot } from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#4 shared EVE runtime and Chat SDK gateway", async ({ page }) => {
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(page.getByRole("heading", { name: "Browser chat" })).toBeVisible();
  await page.getByLabel("Conversation").selectOption({ label: fixtures.providerClientId });

  const proxied = page.waitForResponse(
    (response) =>
      response.url().includes(`/api/v1/bots/${fixtures.botId}/chat`) &&
      response.request().method() === "POST",
  );
  await page.getByLabel("Message").fill("What is our refund policy?");
  await page.getByRole("button", { name: "Send message" }).click();
  const response = await proxied;
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"] ?? "").toContain("text/event-stream");

  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await expect(page.getByText("What is our refund policy?").last()).toBeVisible();
  await expect(page.getByText(/Knowledge answer: KB-REFUND-30D/).last()).toBeVisible();
  await expect(page.getByText(/unavailable/i)).toHaveCount(0);
  await shot(page, "04", "chat-sse-reply");

  await page.getByRole("tab", { name: "Conversations" }).click();
  const canonical = page
    .getByRole("listitem")
    .filter({ hasText: fixtures.providerClientId })
    .filter({ hasText: "web:ap_" });
  await expect(canonical).toBeVisible();
  await shot(page, "04", "canonical-thread");
  await saveClip(page, "04");
});
