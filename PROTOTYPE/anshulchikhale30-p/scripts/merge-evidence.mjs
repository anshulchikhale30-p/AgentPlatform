import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
const root = process.cwd();
const workDir = path.join(root, "docs", "mvp-evidence", "work");
const outDir = path.join(root, "docs", "mvp-evidence");
const pages = [
  "index.html",
  ...fs
    .readdirSync(workDir)
    .filter((f) => f.startsWith("issue-") && f.endsWith(".html"))
    .sort(),
];
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  recordVideo: { dir: workDir, size: { width: 1280, height: 720 } },
});
const page = await context.newPage();
for (const name of pages) {
  await page.goto("file:///" + path.join(workDir, name).replaceAll("\\", "/"));
  await page.waitForTimeout(1200);
  await page.mouse.wheel(0, 450);
  await page.waitForTimeout(900);
  await page.mouse.wheel(0, -450);
  await page.waitForTimeout(800);
  await page.evaluate(() =>
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }),
  );
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await page.waitForTimeout(800);
}
const video = page.video();
await context.close();
const src = await video.path();
const dest = path.join(outDir, "mvp-all-issues.webm");
fs.copyFileSync(src, dest);
try {
  fs.unlinkSync(src);
} catch {}
await browser.close();
console.log("merged:", dest);
