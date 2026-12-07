import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/browser",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  outputDir: "tests/browser/.results",
  reporter: [
    ["list"],
    ["json", { outputFile: "docs/mvp-evidence/browser-results.json" }],
  ],
  use: {
    baseURL: process.env.BASE_URL || "http://localhost:13000",
    viewport: { width: 1440, height: 900 },
    video: "on",
    trace: "off",
    screenshot: "only-on-failure",
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
  },
});
