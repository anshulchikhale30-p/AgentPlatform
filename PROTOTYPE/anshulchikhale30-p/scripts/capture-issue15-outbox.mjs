/**
 * Capture evidence that a durable ap_outbox row is delivered by the Discord
 * outbox worker. The caller inserts a pending row first; this script waits for
 * the worker to deliver it, then screenshots the simulator feed.
 *
 * The delivered message has no matching inbound event, so it stands apart from
 * the live chat flow captured by capture-issue15-evidence.mjs.
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SCREENS = path.join(ROOT, "docs", "mvp-evidence", "screens");
const SIM = process.env.SIM_URL || "http://127.0.0.1:19090";
const EXPECTED =
  process.env.OUTBOX_BODY || "Owner-initiated durable outbox message from ap_outbox (#15)";

fs.mkdirSync(SCREENS, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: "chromium" });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();

await page.goto(SIM, { waitUntil: "networkidle" });
await page.waitForSelector("#feed .msg .tag.bot", { timeout: 30_000 });
await page.waitForFunction(
  (want) =>
    Array.from(document.querySelectorAll("#feed .msg")).some(
      (row) => row.querySelector(".tag.bot") && (row.textContent || "").includes(want),
    ),
  EXPECTED,
  { timeout: 30_000 },
);
const replies = await page.locator("#feed .msg .tag.bot").count();
const inbound = await page.locator("#inbound li:not(.empty)").count();
if (replies !== 1) throw new Error(`expected exactly one outbox delivery, saw ${replies}`);
if (inbound !== 0) throw new Error(`expected no inbound events for the outbox run, saw ${inbound}`);

const file = path.join(SCREENS, "issue-15-outbox-delivery.png");
await page.screenshot({ path: file, fullPage: true });
await browser.close();
console.log(JSON.stringify({ file, replies, inbound, expected: EXPECTED }));
