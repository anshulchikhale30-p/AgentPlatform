/**
 * Capture #25 OIDC validation with a real headless Chromium.
 *
 * Exercises the actual Better Auth sign-in/sign-out flow against a local OIDC
 * provider, then proves session expiry, revocation, and verified-identity
 * enforcement through the running app and PostgreSQL. This is local OIDC
 * validation, not a claim that Google itself or OKE was used.
 *
 * Run from the project root while the app, mock OIDC provider, and PostgreSQL
 * are up, with GOOGLE_OIDC_DISCOVERY_URL pointing at the provider:
 *   node scripts/capture-issue25-evidence.mjs
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const ROOT = process.cwd();
const SCREENS = path.join(ROOT, "docs", "mvp-evidence", "screens");
const CLIPS = path.join(ROOT, "docs", "mvp-evidence", "clips");
const BASE = (process.env.BASE_URL || "http://localhost:13000").replace(/\/+$/u, "");
const OIDC = (process.env.OIDC_URL || "http://127.0.0.1:18081").replace(/\/+$/u, "");
const DATABASE_URL = process.env.DATABASE_URL;
const FFMPEG = process.env.FFMPEG || "ffmpeg";
const EMAIL = process.env.OIDC_EMAIL || "oidc.owner@example.com";
const UNVERIFIED_EMAIL = process.env.OIDC_UNVERIFIED_EMAIL || "oidc.unverified@example.com";

if (!DATABASE_URL) throw new Error("DATABASE_URL is required to expire and revoke sessions");
fs.mkdirSync(SCREENS, { recursive: true });
fs.mkdirSync(CLIPS, { recursive: true });

// Remove Playwright's raw recordings from an interrupted run so they are never
// mistaken for evidence or committed.
for (const name of fs.readdirSync(CLIPS)) {
  if (name.startsWith("page@") && name.endsWith(".webm")) {
    fs.unlinkSync(path.join(CLIPS, name));
  }
}

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
  assert.ok(ok, `${name}: ${detail ?? "failed"}`);
}

async function oidc(pathname, init) {
  const response = await fetch(`${OIDC}${pathname}`, init);
  if (!response.ok) throw new Error(`${pathname} returned ${response.status}`);
  return response.json();
}

function psql(sql) {
  return execFileSync("psql", [DATABASE_URL, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql], {
    encoding: "utf8",
  }).trim();
}

function sessionsFor(email) {
  return Number(
    psql(
      `SELECT count(*) FROM ap_auth_session s JOIN ap_auth_user u ON u.id = s.user_id WHERE u.email = '${email.replaceAll("'", "''")}'`,
    ),
  );
}

async function shot(page, name) {
  const file = path.join(SCREENS, `issue-25-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  return path.relative(ROOT, file);
}

async function signIn(page) {
  await page.getByRole("button", { name: "Sign in with Google" }).click({ timeout: 60_000 });
  await page.waitForURL(/\/authorize\?/, { timeout: 60_000 });
  await page.waitForSelector("text=Local OIDC test provider");
  return page;
}

async function approve(page) {
  await page.getByRole("button", { name: /^Continue as / }).click({ timeout: 60_000, force: true });
  await page.waitForURL((url) => url.origin === new URL(BASE).origin && url.pathname === "/", {
    timeout: 60_000,
  });
  await page.waitForSelector(`text=${EMAIL}`, { timeout: 60_000 });
}

async function signOut(page) {
  await page.getByRole("button", { name: "Sign out" }).click({ timeout: 60_000 });
  await page.getByRole("button", { name: "Sign in with Google" }).waitFor({ timeout: 60_000 });
}

async function sessionOf(page) {
  return page.evaluate(async () => {
    const response = await fetch("/api/auth/get-session", { cache: "no-store" });
    return { status: response.status, body: await response.json() };
  });
}

async function tenantsStatus(page) {
  return page.evaluate(async () => {
    const response = await fetch("/api/v1/tenants", { cache: "no-store" });
    return { status: response.status, body: await response.json() };
  });
}

async function main() {
  await oidc("/control/reset", { method: "POST" });
  await oidc("/control/user", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sub: "local-oidc-owner",
      email: EMAIL,
      emailVerified: true,
      name: "OIDC Owner",
    }),
  });
  // Repeat runs start from a clean session state for the two test identities.
  psql(
    `DELETE FROM ap_auth_session WHERE user_id IN (SELECT id FROM ap_auth_user WHERE email IN ('${EMAIL.replaceAll("'", "''")}', '${UNVERIFIED_EMAIL.replaceAll("'", "''")}'))`,
  );

  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    recordVideo: { dir: CLIPS, size: { width: 1280, height: 900 } },
  });
  const page = await context.newPage();
  const screenshots = [];

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Sign in with Google" }).waitFor();
  const initial = await sessionOf(page);
  check("no session before sign-in", initial.body === null, JSON.stringify(initial.body));
  check("protected API rejects anonymous access", (await tenantsStatus(page)).status === 401);
  screenshots.push(await shot(page, "sign-in"));

  // 1. Real authorization-code + PKCE sign-in through the OIDC provider.
  await signIn(page);
  const identityShown = await page.locator("text=Verified email").count();
  check("OIDC consent shows a verified identity", identityShown === 1);
  screenshots.push(await shot(page, "oidc-identity"));
  await approve(page);

  const signedIn = await sessionOf(page);
  check(
    "session created after OIDC sign-in",
    signedIn.body?.user?.email === EMAIL,
    JSON.stringify(signedIn.body),
  );
  check("verified session email is reported", signedIn.body?.user?.emailVerified === true);
  const allowed = await tenantsStatus(page);
  check("verified session may read tenant data", allowed.status === 200, JSON.stringify(allowed));
  check("one durable session row exists", sessionsFor(EMAIL) === 1, `count=${sessionsFor(EMAIL)}`);
  screenshots.push(await shot(page, "signed-in"));

  // 2. Sign-out clears the session and protected access.
  await signOut(page);
  const afterSignOut = await sessionOf(page);
  check(
    "sign-out clears the session",
    afterSignOut.body === null,
    JSON.stringify(afterSignOut.body),
  );
  check("sign-out revokes protected access", (await tenantsStatus(page)).status === 401);
  check("sign-out removes the session row", sessionsFor(EMAIL) === 0);
  screenshots.push(await shot(page, "signed-out"));

  // 3. Expiry: a real session row is aged past its expiry and stops working.
  await signIn(page);
  await approve(page);
  check("second sign-in creates a session", sessionsFor(EMAIL) === 1);
  psql(
    `UPDATE ap_auth_session SET expires_at = now() - interval '1 minute' WHERE user_id IN (SELECT id FROM ap_auth_user WHERE email = '${EMAIL.replaceAll("'", "''")}')`,
  );
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Sign in with Google" }).waitFor({ timeout: 60_000 });
  const expired = await sessionOf(page);
  check("expired session is not returned", expired.body === null, JSON.stringify(expired.body));
  check("expired session is denied protected access", (await tenantsStatus(page)).status === 401);
  screenshots.push(await shot(page, "expired-session"));

  // 4. Revocation: deleting the server-side row ends an otherwise valid session.
  await signIn(page);
  await approve(page);
  check("third sign-in creates a session", sessionsFor(EMAIL) === 1);
  psql(
    `DELETE FROM ap_auth_session WHERE user_id IN (SELECT id FROM ap_auth_user WHERE email = '${EMAIL.replaceAll("'", "''")}')`,
  );
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Sign in with Google" }).waitFor({ timeout: 60_000 });
  check("revoked session is denied protected access", (await tenantsStatus(page)).status === 401);
  screenshots.push(await shot(page, "revoked-session"));

  // 5. Verified-identity enforcement: an unverified OIDC email gets a session
  // but is refused authorization.
  await oidc("/control/user", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sub: "local-oidc-unverified",
      email: UNVERIFIED_EMAIL,
      name: "OIDC Unverified",
      emailVerified: false,
    }),
  });
  await signIn(page);
  await page.getByRole("button", { name: /^Continue as / }).click({ timeout: 60_000, force: true });
  await page.waitForURL((url) => url.origin === new URL(BASE).origin && url.pathname === "/", {
    timeout: 60_000,
  });
  await page.getByText(UNVERIFIED_EMAIL).waitFor({ timeout: 60_000 });
  const unverifiedSession = await sessionOf(page);
  check(
    "unverified identity still has a session, marked unverified",
    unverifiedSession.body?.user?.email === UNVERIFIED_EMAIL &&
      unverifiedSession.body?.user?.emailVerified === false,
    JSON.stringify(unverifiedSession.body),
  );
  const unverified = await tenantsStatus(page);
  check(
    "unverified identity is denied protected access",
    unverified.status === 401,
    JSON.stringify(unverified),
  );
  screenshots.push(await shot(page, "unverified-denied"));
  await signOut(page);
  await oidc("/control/user", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sub: "local-oidc-owner",
      email: EMAIL,
      name: "OIDC Owner",
      emailVerified: true,
    }),
  });

  let videoPath = null;
  const video = page.video();
  await context.close();
  let videoFile = null;
  if (video) {
    videoFile = path.join(CLIPS, "issue-25-google-oidc.webm");
    await video.saveAs(videoFile);
  }
  await browser.close();

  // Playwright also leaves its own page@*.webm recording in the video directory.
  for (const name of fs.readdirSync(CLIPS)) {
    if (name.startsWith("page@") && name.endsWith(".webm")) {
      fs.unlinkSync(path.join(CLIPS, name));
    }
  }

  if (videoFile) {
    const gifFile = path.join(CLIPS, "issue-25-google-oidc.gif");
    const filter =
      "fps=8,scale=1000:-1:flags=lanczos,split [a][b];[a] palettegen=max_colors=128 [p];[b][p] paletteuse=dither=bayer";
    const converted = spawnSync(FFMPEG, ["-y", "-i", videoFile, "-vf", filter, gifFile], {
      encoding: "utf8",
    });
    if (converted.status === 0) {
      if (process.env.KEEP_VIDEO !== "1") fs.unlinkSync(videoFile);
      videoPath = path.relative(ROOT, gifFile);
    } else {
      console.log("gif conversion failed:", (converted.stderr || "").slice(-300));
      videoPath = path.relative(ROOT, videoFile);
    }
  }

  const report = {
    issue: 25,
    mode: "local-oidc",
    base: BASE,
    oidc: OIDC,
    email: EMAIL,
    checks,
    screenshots,
    videoPath,
  };
  fs.writeFileSync(
    path.join(ROOT, "docs", "mvp-evidence", "issue-25-validation.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
