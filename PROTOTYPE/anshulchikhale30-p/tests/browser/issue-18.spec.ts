import { expect, test } from "@playwright/test";
import { authState, fixtures, openWorkspace, saveClip, shot } from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#18 trusted secret-bearing API execution", async ({ page }) => {
  // The first outbound TLS connection from this host can time out while DNS and
  // IPv6 fallback settle. Warm the app's server-side connection once so the UI
  // assertion measures the executor, not the network path.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const warm = await page.request.post(
      `http://localhost:13000/api/v1/bots/${fixtures.botId}/executor?tenantId=${fixtures.tenantId}`,
      {
        headers: { origin: "http://localhost:13000" },
        data: {
          conversationId: fixtures.providerConversationId,
          url: "https://httpbin.org/headers",
          method: "GET",
          headers: { "X-Api-Key": "${DEMO_TOKEN}" },
        },
      },
    );
    if (warm.ok()) break;
  }
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Executor" }).click();
  await expect(page.getByRole("heading", { name: "Trusted API executor" })).toBeVisible();
  await expect(page.getByLabel("Secret reference")).toHaveValue("${DEMO_TOKEN}");
  await page.getByRole("button", { name: "Run request" }).click();
  await expect(page.getByRole("status")).toContainText("HTTPS status 200");
  await expect(page.getByRole("status")).toContainText("resolved DEMO_TOKEN");
  await expect(page.locator("pre")).toContainText('"X-Api-Key": "[redacted]"');
  await expect(page.getByText("mvp-executor-secret")).toHaveCount(0);
  await shot(page, "18", "trusted-executor-redacted");

  await page.getByLabel("HTTPS URL").fill("http://example.com/");
  await page.getByRole("button", { name: "Run request" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Trusted execution requires an HTTPS endpoint",
  );
  await shot(page, "18", "non-https-rejected");

  await saveClip(page, "18");
});
