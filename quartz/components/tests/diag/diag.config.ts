import { defineConfig } from "@playwright/test"

export default defineConfig({
  testMatch: "*.diag.ts",
  timeout: 45_000,
  workers: 3,
  fullyParallel: true,
  reporter: "line",
  use: {
    baseURL: "http://localhost:8080",
    browserName: "webkit",
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
  },
})
