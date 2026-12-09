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

test("#19 authorized attachment processing and retention", async ({ page }) => {
  const filename = `refund-policy-${Date.now()}.txt`;
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Attachments" }).click();
  await page
    .getByLabel("Conversation")
    .selectOption({ label: webThreadId(fixtures.providerClientId) });
  await page.getByLabel("Retain the original file").check();
  await page.locator('input[type="file"]').setInputFiles({
    name: filename,
    mimeType: "text/plain",
    buffer: Buffer.from("Customer asked about the 30 day refund policy."),
  });
  const link = page.getByRole("link", { name: filename });
  await expect(link).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: filename });
  await expect(row).toContainText("text/plain");
  await expect(row).toContainText("retained");
  await shot(page, "19", "attachment-retained");

  const href = await link.getAttribute("href");
  expect(href).toBeTruthy();
  const content = await page.request.get(href!);
  expect(content.status()).toBe(200);
  expect(await content.text()).toContain("30 day refund policy");

  const removed = await page.evaluate(async (url) => {
    const r = await fetch(url, { method: "DELETE" });
    return { status: r.status, body: await r.text() };
  }, href!);
  expect(removed.status).toBe(200);

  const after = await page.request.get(href!);
  expect(after.status()).toBe(404);

  await openWorkspace(page);
  await page.getByRole("tab", { name: "Attachments" }).click();
  await page
    .getByLabel("Conversation")
    .selectOption({ label: webThreadId(fixtures.providerClientId) });
  await expect(page.getByRole("link", { name: filename })).toHaveCount(0);
  await shot(page, "19", "attachment-retention-removed");

  await saveClip(page, "19");
});
