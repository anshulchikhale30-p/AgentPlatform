import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";

// Capture reviewable screenshots of the dashboard workflows covered by issue #14.
// Requires the disposable stack used by scripts/browser-smoke.sh and a seeded auth
// directory (PLAYWRIGHT_AUTH_DIR). Run: node scripts/capture-browser-evidence.ts
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:13000";
const authDirectory = process.env.PLAYWRIGHT_AUTH_DIR ?? "evidence/browser-auth";
const outputDirectory = "docs/browser-evidence/issue-14";

await mkdir(outputDirectory, { recursive: true });
const browser = await chromium.launch();

async function capture(name: string, role: string, run: (page: Page) => Promise<void>) {
  const context = await browser.newContext({
    baseURL,
    storageState: join(authDirectory, `${role}.json`),
    viewport: { width: 1280, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  await page.goto("/");
  await run(page);
  await page.screenshot({ path: join(outputDirectory, `${name}.png`), fullPage: true });
  await context.close();
}

try {
  await capture("01-tenant-registration", "outsider", async (page) => {
    await page.getByLabel("Tenant name").fill("Browser Registered Tenant");
    await page.getByRole("button", { name: "Register tenant" }).waitFor();
  });

  await capture("02-tenant-dashboard-after-reload", "outsider", async (page) => {
    await page.getByLabel("Tenant name").fill("Browser Registered Tenant");
    await page.getByRole("button", { name: "Register tenant" }).click();
    await page.getByRole("combobox", { name: "Tenant" }).waitFor();
    await page.reload();
    await page.getByRole("combobox", { name: "Tenant" }).waitFor();
  });

  await capture("03-platform-user-directory", "platform", async (page) => {
    await page.getByRole("link", { name: "Platform administration" }).click();
    await page.getByRole("link", { name: "Users" }).click();
    await page.getByLabel("Search name or email").fill("Directory Pagination");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.getByText("30 matching users").waitFor();
  });

  await capture("04-platform-copy-visible-emails", "platform", async (page) => {
    await page.getByRole("link", { name: "Platform administration" }).click();
    await page.getByRole("link", { name: "Users" }).click();
    await page.getByLabel("Search name or email").fill("Directory Pagination");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.getByText("30 matching users").waitFor();
    await page.getByRole("button", { name: "Copy visible emails" }).click();
    await page.getByText("Copied 25 visible email addresses").waitFor();
  });

  await capture("05-tenant-administrator-denied-directory", "admin", async (page) => {
    await page.goto("/admin/users");
    await page.getByRole("alert").waitFor();
  });

  await capture("06-owner-create-bot", "owner", async (page) => {
    await page.getByRole("button", { name: "Create bot" }).click();
    await page.getByLabel("Bot name").fill("Owner Browser Bot");
    await page.getByLabel("System prompt").fill("Answer as the owner browser bot");
    await page.getByLabel("Allow attachments").check();
  });

  await capture("07-owner-bot-saved", "owner", async (page) => {
    await page.getByRole("button", { name: "Create bot" }).click();
    await page.getByLabel("Bot name").fill("Owner Browser Bot");
    await page.getByLabel("Allow attachments").check();
    await page.getByRole("button", { name: "Save bot" }).click();
    await page.getByRole("button", { name: "Owner Browser Bot" }).waitFor();
  });

  await capture("08-owner-vault-masked-entry", "owner", async (page) => {
    await page.getByRole("button", { name: "Seeded Owner Bot" }).click();
    await page.getByRole("heading", { name: "Bot secret vault" }).waitFor();
    await page.getByLabel("KEY=VALUE assignments").fill("BROWSER_SECRET=browser-secret-value");
    await page.getByLabel("Approved HTTPS origin").fill("https://service.example.invalid");
    await page.getByLabel("Access").selectOption("provider");
    await page.getByLabel("browser-provider").check();
    await page.getByRole("button", { name: "Save secrets" }).click();
    await page.getByRole("row").filter({ hasText: "BROWSER_SECRET" }).waitFor();
  });

  console.log(`Browser evidence written to ${outputDirectory}`);
} finally {
  await browser.close();
}
