import { defineConfig } from "@playwright/test"

process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1"
export default defineConfig({
  testDir: ".",
  testMatch: /.*\.diag\.ts/,
  fullyParallel: true,
  workers: 3,
  timeout: 45_000,
  reporter: "dot",
  updateSnapshots: "all",
  use: {
    browserName: (process.env.DIAG_BROWSER ?? "webkit") as "chromium" | "webkit",
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    launchOptions: process.env.DIAG_EXE ? { executablePath: process.env.DIAG_EXE } : {},
  },
})
