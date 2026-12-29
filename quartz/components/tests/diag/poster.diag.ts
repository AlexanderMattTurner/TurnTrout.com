// TEMPORARY diagnostic: does the real capture now keep every poster?
import { test } from "../fixtures"
import { gotoPage, preventMediaPlayback, setTheme, takeRegressionScreenshot } from "../visual_utils"

for (const theme of ["light", "dark"] as const) {
  test(`gallery-${theme} (screenshot)`, async ({ page }, testInfo) => {
    await preventMediaPlayback(page)
    await gotoPage(page, "/test-section-seasonal-themes")
    await setTheme(page, theme)
    await takeRegressionScreenshot(page, testInfo, `gallery-${theme}`, {
      elementToScreenshot: page.locator("article").first(),
    })
  })
}
