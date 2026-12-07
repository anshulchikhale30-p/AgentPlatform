import { expect, test } from "@playwright/test";
import {
  authState,
  fixtures,
  openWorkspace,
  saveClip,
  shot,
  switchUser,
  webThreadId,
} from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#16 authenticated web adapter and canonical chat threads", async ({ page, context }) => {
  await openWorkspace(page);
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.getByLabel("Conversation").selectOption({ label: fixtures.providerClientId });
  const answers = page.getByText(/Knowledge answer: KB-REFUND-30D/);
  await expect(answers.first()).toBeVisible();
  const priorAnswers = await answers.count();
  const first = page.waitForResponse(
    (response) =>
      response.url().includes(`/api/v1/bots/${fixtures.botId}/chat`) &&
      response.request().method() === "POST",
  );
  await page
    .getByLabel("Message")
    .fill("Hello through the authenticated web adapter: what is our refund policy?");
  await page.getByRole("button", { name: "Send message" }).click();
  expect((await first).status()).toBe(200);
  await expect(answers).toHaveCount(priorAnswers + 1);
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await page.getByRole("tab", { name: "Conversations" }).click();
  const expected = webThreadId(fixtures.providerClientId);
  await expect(page.getByText(expected, { exact: true })).toBeVisible();
  await shot(page, "16", "owner-canonical-thread");

  await test.step("an authenticated member gets a distinct canonical thread", async () => {
    await switchUser(context, page, "member");
    await openWorkspace(page);
    await page.getByRole("tab", { name: "Chat" }).click();
    await page.getByRole("button", { name: "New conversation" }).click();
    await page.getByLabel("Message").fill("Hello from the member web session");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
    await expect(page.getByText(/Hello! This is a real end-to-end reply/).last()).toBeVisible();
    const clientId = await page
      .getByLabel("Conversation")
      .locator("option:checked")
      .textContent();
    expect(clientId).toBeTruthy();
    await page.getByRole("tab", { name: "Conversations" }).click();
    await expect(
      page.getByText(webThreadId(clientId!.trim(), fixtures.userIds.member), { exact: true }),
    ).toBeVisible();
    await shot(page, "16", "member-canonical-thread");
  });

  await saveClip(page, "16");
});
