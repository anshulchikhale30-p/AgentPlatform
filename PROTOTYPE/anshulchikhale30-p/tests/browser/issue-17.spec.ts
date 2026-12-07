import { expect, test } from "@playwright/test";
import { authState, fixtures, openWorkspace, saveClip, shot } from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#17 per-bot AI provider configuration with encrypted credentials", async ({ page }) => {
  await openWorkspace(page);
  await page.getByRole("tab", { name: "AI" }).click();
  const panel = page.locator("section").filter({ hasText: "AI configuration" });
  await expect(panel).toContainText("Using bot override at http://localhost:18080/v1");
  await expect(panel).toContainText("key stored");
  await expect(page.getByLabel(/API key/)).toHaveAttribute("type", "password");
  await expect(page.getByLabel(/API key/)).toHaveValue("");
  await shot(page, "17", "override-configured");

  await page.getByLabel(/API key/).fill("rotated-test-key");
  await page.getByRole("button", { name: "Save override" }).click();
  await expect(page.getByRole("status")).toContainText("Per-bot AI configuration saved");
  await expect(page.getByLabel(/API key/)).toHaveValue("");
  await shot(page, "17", "override-saved");

  await page.getByRole("button", { name: "Remove override" }).click();
  await expect(page.getByRole("status")).toContainText(
    "Per-bot override removed; the shared configuration is used",
  );
  await expect(panel).toContainText("No bot override");
  await shot(page, "17", "shared-fallback");

  await page.getByLabel("OpenAI-compatible base URL").fill("http://localhost:18080/v1");
  await page.getByLabel("Model").fill("mock-model");
  await page.getByLabel(/API key/).fill("test-key");
  await page.getByRole("button", { name: "Save override" }).click();
  await expect(page.getByRole("status")).toContainText("Per-bot AI configuration saved");
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.getByLabel("Conversation").selectOption({ label: fixtures.providerClientId });
  const answers = page.getByText(/Knowledge answer: KB-REFUND-30D/);
  await expect(answers.first()).toBeVisible();
  const priorAnswers = await answers.count();
  await page.getByLabel("Message").fill("hello after AI override: what is our refund policy?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(answers).toHaveCount(priorAnswers + 1);
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await shot(page, "17", "override-runtime");

  await saveClip(page, "17");
});
