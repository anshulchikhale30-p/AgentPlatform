import { expect, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..", "..");
export const SCREENS = path.join(ROOT, "docs", "mvp-evidence", "screens");
export const CLIPS = path.join(ROOT, "docs", "mvp-evidence", "clips");

export type Fixtures = {
  tenantName: string;
  tenantId: string;
  botName: string;
  botId: string;
  connectionId: string;
  providerDestinationId: string;
  providerConversationId: string;
  providerIncomingMessageId: string;
  providerClientId: string;
  privateClientId: string;
  users: Record<"owner" | "admin" | "member" | "invite" | "platform", string>;
  userIds: Record<"owner" | "admin" | "member" | "invite" | "platform", string>;
  knowledge: string;
};

export function webThreadId(clientConversationId: string, userId = fixtures.userIds.owner) {
  const principal = `ap_${Buffer.from(
    `${userId}|${fixtures.tenantId}|${fixtures.botId}`,
    "utf8",
  ).toString("base64url")}`;
  return `web:${principal}:${clientConversationId}`;
}

export const fixtures = JSON.parse(
  fs.readFileSync(path.join(here, "fixtures.json"), "utf8"),
) as Fixtures;

export function authState(key: keyof Fixtures["users"]): string {
  return path.join(here, ".auth", `${key}.json`);
}

export function authCookies(key: keyof Fixtures["users"]) {
  const state = JSON.parse(fs.readFileSync(authState(key), "utf8")) as {
    cookies: {
      name: string;
      value: string;
      domain: string;
      path: string;
      expires: number;
      httpOnly: boolean;
      secure: boolean;
      sameSite: "Lax" | "Strict" | "None";
    }[];
  };
  return state.cookies;
}

export async function switchUser(
  context: BrowserContext,
  page: Page,
  key: keyof Fixtures["users"],
) {
  await context.clearCookies();
  await context.addCookies(authCookies(key));
  await page.goto("/");
  await expect(
    page.getByRole("paragraph").filter({ hasText: fixtures.users[key] }).first(),
  ).toBeVisible();
}

export async function openWorkspace(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Tenant dashboard" })).toBeVisible();
  const tenant = page.getByLabel("Tenant");
  if (await tenant.isVisible()) {
    await tenant.selectOption({ label: fixtures.tenantName });
  }
  const row = page.getByRole("listitem").filter({ hasText: fixtures.botName });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Open workspace" }).click();
  await expect(
    page.getByRole("heading", { name: `${fixtures.botName} workspace` }),
  ).toBeVisible();
}

export async function goTab(page: Page, name: string) {
  await page.getByRole("tab", { name, exact: true }).click();
}

export async function shot(page: Page, issue: string, name: string) {
  fs.mkdirSync(SCREENS, { recursive: true });
  await page.screenshot({
    path: path.join(SCREENS, `issue-${issue}-${name}.png`),
    fullPage: true,
  });
}

export async function saveClip(page: Page, issue: string) {
  const video = page.video();
  if (!video) return;
  await page.close();
  fs.mkdirSync(CLIPS, { recursive: true });
  await video.saveAs(path.join(CLIPS, `issue-${issue}.webm`));
}

export function issueTestTitle(issue: string, title: string) {
  return `#${issue} ${title}`;
}

export function resultPath(testInfo: TestInfo) {
  return testInfo.outputPath("result.json");
}
