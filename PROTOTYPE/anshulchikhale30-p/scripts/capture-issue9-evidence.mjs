/**
 * Capture #9 WhatsApp simulator evidence with a real headless Chromium.
 *
 * Drives the local WhatsApp Cloud API simulator through:
 *  - a signed inbound Meta webhook and the bot's outbound Graph API reply;
 *  - the GET verification challenge;
 *  - a wrong-secret signature and an unmapped phone number (both rejected);
 *  - a vault credential rotation, followed by a stale-secret rejection and a
 *    new-secret reply.
 *
 * Screenshots, a clip and a JSON result file land in docs/mvp-evidence.
 *
 * Run from the project root while the local stack is up:
 *   node scripts/capture-issue9-evidence.mjs
 */
import { chromium } from "playwright";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const SCREENS = path.join(ROOT, "docs", "mvp-evidence", "screens");
const CLIPS = path.join(ROOT, "docs", "mvp-evidence", "clips");
const RESULTS = path.join(ROOT, "docs", "mvp-evidence", "issue-9-validation.json");
const SIM = process.env.SIM_URL || "http://127.0.0.1:19091";
const FFMPEG = process.env.FFMPEG || "ffmpeg";
const ACCOUNTS_FILE =
  process.env.WHATSAPP_ACCOUNTS_FILE ??
  path.join(os.tmpdir(), "issue9-whatsapp-accounts.json");

fs.mkdirSync(SCREENS, { recursive: true });
fs.mkdirSync(CLIPS, { recursive: true });

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) throw new Error(`${name}: ${detail}`);
}

function readAccounts() {
  return JSON.parse(fs.readFileSync(ACCOUNTS_FILE, "utf8"));
}

async function reset() {
  const response = await fetch(`${SIM}/control/reset`, { method: "POST" });
  if (!response.ok) throw new Error(`simulator reset failed ${response.status}`);
}

async function shot(page, name) {
  const file = path.join(SCREENS, `issue-9-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

async function waitForStatus(page, pattern, timeout = 120_000) {
  await page.waitForFunction(
    (source) => {
      const status = document.querySelector("#status");
      return status instanceof HTMLElement && new RegExp(source).test(status.textContent || "");
    },
    pattern,
    { timeout },
  );
}

async function waitForOutbound(page, expected, timeout = 180_000) {
  await page.waitForFunction(
    (want) => document.querySelectorAll("#feed .msg.out").length >= want,
    expected,
    { timeout },
  );
}

/** Wait until the outbox has stopped producing new visible replies. */
async function waitForOutboundQuiet(page, quietMs = 2_500, timeout = 45_000) {
  const started = Date.now();
  let last = await page.locator("#feed .msg.out").count();
  let changedAt = started;
  while (Date.now() - started < timeout) {
    await page.waitForTimeout(400);
    const count = await page.locator("#feed .msg.out").count();
    if (count !== last) {
      last = count;
      changedAt = Date.now();
    } else if (Date.now() - changedAt >= quietMs) {
      return last;
    }
  }
  return last;
}

async function sendMessage(page, text) {
  await page.fill("#content", text);
  await page.click("#send");
  await waitForStatus(page, "Bridge returned 200");
}

async function main() {
  const initial = readAccounts();
  const account = initial.accounts?.[0];
  if (!account) throw new Error(`no account in ${ACCOUNTS_FILE}`);
  const customer = initial.customer ?? { waId: "15551234567", name: "Customer" };

  await reset();

  // This VM's chrome-headless-shell build segfaults; the full Chromium channel
  // launches reliably and is still a real headless Chromium.
  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  const context = await browser.newContext({
    viewport: { width: 1360, height: 940 },
    recordVideo: { dir: CLIPS, size: { width: 1360, height: 940 } },
  });
  const page = await context.newPage();
  const saved = [];

  await page.goto(SIM, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#feed");
  await page.waitForSelector("#send");
  check("simulator loads an active connection", (await page.locator("#account option").count()) >= 1, "account selector is populated");
  saved.push(await shot(page, "simulator-ready"));

  // 1. Signed inbound webhook -> agent -> outbound Graph API reply.
  await sendMessage(page, "Hello, what is the refund window?");
  await waitForOutbound(page, 1);
  const firstReply = await page.locator("#feed .msg.out").first().innerText();
  check("inbound webhook is accepted", (await page.locator("#feed .msg.in").count()) === 1, "one customer message recorded");
  check("agent replies through the Graph API", firstReply.length > 0, firstReply.replace(/\s+/gu, " ").slice(0, 120));
  const settledOutbound = await waitForOutboundQuiet(page);
  saved.push(await shot(page, "inbound-flow"));

  // 2. GET verification challenge.
  await page.click("#verify");
  await waitForStatus(page, "Verification challenge returned 200");
  const verifyBody = await page.locator("#status").innerText();
  check("webhook verification echoes the challenge", /challenge-/u.test(verifyBody), verifyBody);

  // 3. Wrong-secret and unmapped-number rejection. Neither payload is recorded
  //    as an accepted customer message; assert by reply content so a late reply
  //    to the earlier valid message cannot create a false failure.
  await page.click("#badSig");
  await waitForStatus(page, "Bad signature rejected with HTTP 401");
  check("wrong app secret is rejected", true, "HTTP 401");

  await page.click("#unknown");
  await waitForStatus(page, "Unknown number rejected with HTTP 401");
  check("unmapped phone number is rejected", true, "HTTP 401");
  await page.waitForTimeout(2_000);
  const replyTexts = await page.locator("#feed .msg.out").allInnerTexts();
  check(
    "rejected webhooks produce no reply",
    !replyTexts.some((reply) => /Signature isolation check|Unknown number check/u.test(reply)),
    "no rejected payload reached the agent",
  );
  check("rejected webhooks are not accepted as customer messages", (await page.locator("#feed .msg.in").count()) === 1, "only the signed valid message is in the conversation");
  await page.waitForFunction(() => document.querySelectorAll("#checks li").length >= 3);
  saved.push(await shot(page, "verification-and-isolation"));

  // 4. Vault credential rotation. The seed updates the encrypted row and the
  //    simulator account file; the adapter and outbox worker read both lazily.
  const suffix = `-rotated-${Date.now()}`;
  const seed = spawnSync(process.execPath, ["scripts/whatsapp-seed.mjs"], {
    cwd: ROOT,
    env: { ...process.env, WHATSAPP_CREDENTIAL_SUFFIX: suffix },
    encoding: "utf8",
  });
  if (seed.status !== 0) {
    throw new Error(`credential rotation seed failed: ${seed.stderr || seed.stdout}`);
  }
  const rotated = readAccounts().accounts?.[0];
  check("vault credential rotation changes the token", rotated?.accessToken !== account.accessToken, "new access token and app secret sealed");

  const staleResponse = await fetch(`${SIM}/control/incoming`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      phoneNumberId: account.phoneNumberId,
      from: customer.waId,
      name: customer.name,
      text: "This must be rejected after rotation",
      secret: account.appSecret,
      record: false,
    }),
  });
  const stale = await staleResponse.json();
  check("stale secret is rejected after rotation", stale.bridgeStatus === 401, `HTTP ${stale.bridgeStatus}`);

  await page.click("#verify");
  await waitForStatus(page, "Verification challenge returned 200");
  await sendMessage(page, "After rotation, confirm the refund window again.");
  const rotatedExpected = settledOutbound + 1;
  await waitForOutbound(page, rotatedExpected);
  await waitForOutboundQuiet(page);
  check("rotated credentials deliver a new reply", (await page.locator("#feed .msg.out").count()) === rotatedExpected, "new outbound Graph API call with rotated credentials");
  saved.push(await shot(page, "credential-rotation"));

  let videoPath = null;
  const video = page.video();
  await context.close();
  if (video) {
    videoPath = path.join(CLIPS, "issue-9-whatsapp.webm");
    await video.saveAs(videoPath);
  }
  await browser.close();

  if (videoPath) {
    const gifPath = path.join(CLIPS, "issue-9-whatsapp.gif");
    const filter =
      "fps=12,scale=1000:-1:flags=lanczos,split [a][b];[a] palettegen [p];[b][p] paletteuse";
    const conversion = spawnSync(FFMPEG, ["-y", "-i", videoPath, "-vf", filter, gifPath], {
      encoding: "utf8",
    });
    if (conversion.status !== 0) {
      console.log("gif conversion failed:", (conversion.stderr || "").slice(-300));
    } else {
      console.log("gif:", gifPath);
      if (process.env.KEEP_VIDEO !== "1") fs.unlinkSync(videoPath);
      videoPath = null;
    }
  }

  const summary = {
    at: new Date().toISOString(),
    source: "capture-issue9-evidence",
    simulator: SIM,
    phoneNumberId: account.phoneNumberId,
    customer: customer.waId,
    checks: results,
    screenshots: saved,
    videoPath,
  };
  fs.writeFileSync(RESULTS, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
