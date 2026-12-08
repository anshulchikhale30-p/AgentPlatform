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
  await shot(page, "17", "override-restored");

  // Runtime proof: send a chat turn through the authenticated bridge and confirm
  // the per-bot override model answers with the knowledge-backed response.
  const result = await page.evaluate(async ({ botId, tenantId }) => {
    const r = await fetch(`/api/v1/bots/${botId}/chat?tenantId=${tenantId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: `issue17-${Date.now()}`,
        messages: [
          {
            id: `m-${Date.now()}`,
            role: "user",
            parts: [{ type: "text", text: "hello after AI override: what is our refund policy?" }],
          },
        ],
      }),
    });
    return { status: r.status, body: await r.text() };
  }, { botId: fixtures.botId, tenantId: fixtures.tenantId });

  expect(result.status, result.body.slice(0, 500)).toBe(200);
  expect(result.body).toContain("Knowledge answer: KB-REFUND-30D");
  await shot(page, "17", "override-runtime");

  await saveClip(page, "17");
});
