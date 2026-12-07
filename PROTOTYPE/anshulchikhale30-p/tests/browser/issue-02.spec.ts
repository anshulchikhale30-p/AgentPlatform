import { expect, test } from "@playwright/test";
import {
  authState,
  fixtures,
  openWorkspace,
  saveClip,
  shot,
  switchUser,
} from "./helpers.ts";

test.use({ storageState: authState("owner") });

test("#2 tenant authentication, roles and administrative authorization", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("paragraph").filter({ hasText: fixtures.users.owner }).first(),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Platform administration" })).toHaveCount(0);
  await expect(page.getByRole("cell", { name: fixtures.users.member })).toBeVisible();
  await shot(page, "02", "owner-members");

  await test.step("owner adds a verified user, changes the role and removes the member", async () => {
    await page.getByLabel("Verified user email").fill(fixtures.users.invite);
    await page.getByRole("combobox", { name: "Role", exact: true }).selectOption("admin");
    await page.getByRole("button", { name: "Add member" }).click();
    await expect(page.getByRole("status")).toContainText("Member added");
    const row = page.getByRole("row").filter({ hasText: fixtures.users.invite });
    await expect(row).toBeVisible();
    await row.getByRole("combobox").selectOption("member");
    await expect(page.getByRole("status")).toContainText(
      `Role updated for ${fixtures.users.invite}`,
    );
    await expect(row.getByRole("combobox")).toHaveValue("member");
    await shot(page, "02", "member-role-updated");
    await row.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("status")).toContainText(`Removed ${fixtures.users.invite}`);
    await expect(page.getByRole("cell", { name: fixtures.users.invite })).toHaveCount(0);
  });

  await test.step("the last owner cannot be demoted", async () => {
    const ownerRow = page.getByRole("row").filter({ hasText: fixtures.users.owner });
    await ownerRow.getByRole("combobox").selectOption("member");
    await expect(page.getByRole("alert")).toContainText("A tenant must keep at least one owner");
    await expect(ownerRow.getByRole("combobox")).toHaveValue("owner");
    await shot(page, "02", "last-owner-protected");
  });

  await test.step("member is read-only and cannot mutate connections", async () => {
    await switchUser(context, page, "member");
    await expect(page.getByRole("link", { name: "Platform administration" })).toHaveCount(0);
    await expect(page.getByRole("row").filter({ hasText: fixtures.users.owner })).toContainText(
      "owner",
    );
    await expect(page.getByRole("button", { name: "Add member" })).toHaveCount(0);
    await openWorkspace(page);
    await page.getByRole("tab", { name: "Connections" }).click();
    const connection = page
      .getByRole("listitem")
      .filter({ hasText: "Browser chat (MVP)" });
    await expect(connection).toContainText("active");
    await connection.getByRole("button", { name: "Revoke" }).click();
    await expect(page.getByRole("alert")).toContainText("Operation not authorized");
    await expect(connection).toContainText("active");
    await shot(page, "02", "member-write-denied");
  });

  await test.step("platform administrator directory is separate from tenant administration", async () => {
    await switchUser(context, page, "platform");
    await expect(page.getByRole("link", { name: "Platform administration" })).toBeVisible();
    await page.getByRole("link", { name: "Platform administration" }).click();
    await expect(page.getByRole("heading", { name: "Platform administration" })).toBeVisible();
    await page.getByRole("link", { name: "Users" }).click();
    await expect(page.getByText(/\d+ matching users/)).toBeVisible();
    await page.getByLabel("Search name or email").fill(fixtures.users.owner);
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByText("1 matching users")).toBeVisible();
    const ownerRow = page.getByRole("row").filter({ hasText: fixtures.users.owner });
    await expect(ownerRow).toContainText(`${fixtures.tenantName} (owner)`);
    await expect(ownerRow).toContainText("Verified");
    await shot(page, "02", "platform-directory");
  });

  await saveClip(page, "02");
});
