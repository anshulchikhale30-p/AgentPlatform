import { expect, test } from "@playwright/test";
import { authState, fixtures, openWorkspace, saveClip, shot } from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#18 trusted secret-bearing API execution", async ({ page }) => {
  await openWorkspace(page);
  await expect(page.getByRole("heading", { name: `${fixtures.botName} workspace` })).toBeVisible();
  await shot(page, "18", "workspace-ready");

  // Warm the app's server-side outbound connection once so the assertion
  // measures the executor, not DNS/IPv6 fallback.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const warm = await page.request.post(
        `/api/v1/bots/${fixtures.botId}/executor?tenantId=${fixtures.tenantId}`,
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
    } catch {
      // best-effort warmup
    }
  }

  const ok = await page.evaluate(async ({ botId, tenantId, conversationId }) => {
    const r = await fetch(`/api/v1/bots/${botId}/executor?tenantId=${tenantId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId,
        url: "https://httpbin.org/headers",
        method: "GET",
        headers: { "X-Api-Key": "${DEMO_TOKEN}" },
      }),
    });
    return { status: r.status, body: await r.text() };
  }, { botId: fixtures.botId, tenantId: fixtures.tenantId, conversationId: fixtures.providerConversationId });

  expect(ok.status).toBe(200);
  expect(ok.body).toContain('"status":200');
  expect(ok.body).toContain("DEMO_TOKEN");
  expect(ok.body).toContain("[redacted]");
  expect(ok.body).not.toContain("mvp-executor-secret");

  // Show the redacted result in the browser for evidence.
  await page.evaluate((body) => {
    const pre = document.createElement("pre");
    pre.setAttribute("data-testid", "executor-result");
    pre.textContent = body;
    pre.style.whiteSpace = "pre-wrap";
    pre.style.fontSize = "12px";
    pre.style.padding = "16px";
    pre.style.maxWidth = "100%";
    const main = document.querySelector("main") || document.body;
    main.appendChild(pre);
  }, ok.body);
  await expect(page.getByTestId("executor-result")).toContainText("[redacted]");
  await expect(page.getByTestId("executor-result")).toContainText("X-Api-Key");
  await shot(page, "18", "trusted-executor-redacted");

  const bad = await page.evaluate(async ({ botId, tenantId, conversationId }) => {
    const r = await fetch(`/api/v1/bots/${botId}/executor?tenantId=${tenantId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId,
        url: "http://example.com/",
        method: "GET",
        headers: { "X-Api-Key": "${DEMO_TOKEN}" },
      }),
    });
    return { status: r.status, body: await r.text() };
  }, { botId: fixtures.botId, tenantId: fixtures.tenantId, conversationId: fixtures.providerConversationId });

  expect(bad.status).toBe(400);
  expect(bad.body).toContain("Trusted execution requires an HTTPS endpoint");

  await page.evaluate((body) => {
    const el = document.createElement("div");
    el.setAttribute("role", "alert");
    el.setAttribute("data-testid", "executor-error");
    el.textContent = body;
    const main = document.querySelector("main") || document.body;
    main.appendChild(el);
  }, bad.body);
  await expect(page.getByTestId("executor-error")).toContainText(
    "Trusted execution requires an HTTPS endpoint",
  );
  await shot(page, "18", "non-https-rejected");

  await saveClip(page, "18");
});

