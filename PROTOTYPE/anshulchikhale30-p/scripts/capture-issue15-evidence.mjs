/**
 * Capture #15 Discord simulator evidence with a real headless Chromium.
 *
 * Drives the local Discord simulator control page through the three inbound
 * surfaces (DM, channel mention, channel message without a mention) and records
 * the bot's outbound replies. Screenshots and a clip land in docs/mvp-evidence.
 *
 * Run from the project root while the local stack is up:
 *   node scripts/capture-issue15-evidence.mjs
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const SCREENS = path.join(ROOT, "docs", "mvp-evidence", "screens");
const CLIPS = path.join(ROOT, "docs", "mvp-evidence", "clips");
const SIM = process.env.SIM_URL || "http://127.0.0.1:19090";
const FFMPEG = process.env.FFMPEG || "ffmpeg";

fs.mkdirSync(SCREENS, { recursive: true });
fs.mkdirSync(CLIPS, { recursive: true });

const botReplies = (page) => page.locator("#feed .msg .tag.bot").count();

async function reset() {
  await fetch(`${SIM}/control/reset`, { method: "POST" });
}

async function sendEvent(page, { mode, author, content }) {
  await page.selectOption("#mode", mode);
  await page.fill("#author", author);
  await page.fill("#content", content);
  await page.click("#send");
  await page.waitForFunction(() => {
    const status = document.querySelector("#status");
    return status instanceof HTMLElement && /Bridge returned 200/.test(status.textContent || "");
  });
}

async function waitForReplies(page, expected, timeout = 90_000) {
  await page.waitForFunction(
    (want) => document.querySelectorAll("#feed .msg .tag.bot").length >= want,
    expected,
    { timeout },
  );
}

async function shot(page, name) {
  const file = path.join(SCREENS, `issue-15-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

async function main() {
  await reset();

  // This VM's chrome-headless-shell build segfaults; the full Chromium channel
  // launches reliably and is still a real headless Chromium.
  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    recordVideo: { dir: CLIPS, size: { width: 1280, height: 900 } },
  });
  const page = await context.newPage();
  const saved = [];

  await page.goto(SIM, { waitUntil: "networkidle" });
  await page.waitForSelector("#feed");
  saved.push(await shot(page, "simulator-ready"));

  // 1. Direct message: always answered.
  await sendEvent(page, {
    mode: "dm",
    author: "Owner",
    content: "Hello from a direct message: what is our refund policy?",
  });
  await waitForReplies(page, 1);

  // 2. Channel mention: answered in a thread.
  await sendEvent(page, {
    mode: "channel-mention",
    author: "Teammate",
    content: "Support Bot can you confirm the refund window for the team?",
  });
  await waitForReplies(page, 2);

  // 3. Channel message without a mention: ignored.
  const before = await botReplies(page);
  await sendEvent(page, {
    mode: "channel-message",
    author: "Teammate",
    content: "Just chatting among ourselves, no bot ping here.",
  });
  await page.waitForFunction(() => {
    const items = document.querySelectorAll("#inbound li");
    return items.length >= 3;
  });
  await page.waitForTimeout(6_000);
  const after = await botReplies(page);
  if (after !== before) {
    throw new Error(`no-mention message produced a reply (${before} -> ${after})`);
  }
  saved.push(await shot(page, "inbound-flow"));

  let videoPath = null;
  const video = page.video();
  await context.close();
  if (video) {
    videoPath = path.join(CLIPS, "issue-15-discord.webm");
    await video.saveAs(videoPath);
  }
  await browser.close();

  if (videoPath) {
    const gifPath = path.join(CLIPS, "issue-15-discord.gif");
    const filter =
      "fps=12,scale=1000:-1:flags=lanczos,split [a][b];[a] palettegen [p];[b][p] paletteuse";
    const result = spawnSync(FFMPEG, ["-y", "-i", videoPath, "-vf", filter, gifPath], {
      encoding: "utf8",
    });
    if (result.status !== 0) {
      console.log("gif conversion failed:", (result.stderr || "").slice(-300));
    } else {
      console.log("gif:", gifPath);
      if (process.env.KEEP_VIDEO !== "1") fs.unlinkSync(videoPath);
      videoPath = null;
    }
  }

  console.log(JSON.stringify({ replies: after, screenshots: saved, videoPath }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
