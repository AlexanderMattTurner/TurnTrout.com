import { defineConfig } from "@playwright/test"

export default defineConfig({
  testMatch: "*.diag.ts",
  timeout: 45_000,
  workers: 3,
  fullyParallel: true,
  reporter: "line",
  use: {
    baseURL: "https://pr-1985.turntrout.pages.dev",
    browserName: "webkit",
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
  },
})
