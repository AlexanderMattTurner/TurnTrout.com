// TEMPORARY diagnostic: do both previews now show their posters?
import type { Page } from "@playwright/test"

import { test } from "../fixtures"
import { gotoPage, preventMediaPlayback, setTheme, showVideoPosters } from "../visual_utils"

const refilter = (page: Page) =>
  page.evaluate(() => {
    for (const frame of document.querySelectorAll<HTMLElement>(".dark-mode .pond-frame")) {
      frame.style.setProperty("filter", "none", "important")
      frame
        .querySelector<HTMLElement>("video")
        ?.style.setProperty("filter", "grayscale(50%)", "important")
    }
  })

for (const theme of ["light", "dark"] as const) {
  for (const filterOnVideo of [false, true]) {
    for (const attempt of [1, 2, 3]) {
      const name = `${theme}-${filterOnVideo ? "video" : "frame"}-${attempt}`
      test(`${name} (screenshot)`, async ({ page }) => {
        await preventMediaPlayback(page)
        await gotoPage(page, "/test-page")
        await setTheme(page, theme)
        if (filterOnVideo) await refilter(page)
        await page.emulateMedia({ reducedMotion: "reduce" })
        await showVideoPosters(page.locator("figure:has(.theme-panes)"))
        await page.waitForTimeout(700)
        for (const [i, panes] of (await page.locator(".theme-panes").all()).entries()) {
          await panes.screenshot({
            path: `diag-out/${name}-${i}.png`,
            scale: "css",
            animations: "disabled",
          })
        }
      })
    }
  }
}
// Also runs the poster tests against both helpers
