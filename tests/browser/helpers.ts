import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

export type BrowserRole = "owner" | "admin" | "platform" | "outsider";

export function authState(role: BrowserRole) {
  return join(process.env.PLAYWRIGHT_AUTH_DIR ?? "evidence/browser-auth", role + ".json");
}

export async function expectSignedIn(page: Page, email: string) {
  await expect(page.getByText(email, { exact: true })).toBeVisible();
}

export async function visibleEmails(page: Page) {
  const rows = page.locator("tbody").getByRole("row");
  const emails: string[] = [];
  for (let index = 0; index < (await rows.count()); index++) {
    const value = await rows.nth(index).getByRole("cell").nth(1).textContent();
    if (value?.includes("@")) emails.push(value.trim());
  }
  return emails;
}

export async function copyVisibleEmails(page: Page) {
  await page.getByRole("button", { name: "Copy visible emails" }).click();
  return page.evaluate(() => navigator.clipboard.readText());
}
