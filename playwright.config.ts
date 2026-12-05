import { mkdirSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

mkdirSync("evidence/browser", { recursive: true });

export default defineConfig({
  testDir: "./tests/browser",
  outputDir: "evidence/browser/artifacts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ["list"],
    ["json", { outputFile: "evidence/browser/results.json" }],
    ["html", { outputFolder: "evidence/browser/html", open: "never" }],
  ],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:13000",
    permissions: ["clipboard-read", "clipboard-write"],
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
