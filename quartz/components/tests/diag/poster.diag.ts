// TEMPORARY diagnostic: which step of the section screenshots blanks the dark previews?
import type { Page } from "@playwright/test"

import { test } from "../fixtures"
import { gotoPage, preventMediaPlayback, setTheme, showVideoPosters } from "../visual_utils"

interface Steps {
  prevent?: boolean
  reduced?: boolean
  posters?: boolean
  dark?: boolean
  wait?: number
  css?: string
  after?: (page: Page) => Promise<unknown>
}
const pane = "html body .theme-preview.dark-mode"
const base = { prevent: true, reduced: true, posters: true }
const repaint = (page: Page) =>
  page.evaluate(() => {
    for (const video of document.querySelectorAll<HTMLElement>("video.pond-preview")) {
      video.style.display = "none"
      video.getBoundingClientRect()
      video.style.display = ""
    }
  })
const cases: Record<string, Steps> = {
  "00-real": base,
  "01-prevent-only": { prevent: true },
  "02-prevent-posters": { prevent: true, posters: true },
  "03-posters-only": { posters: true },
  "04-reduced-posters": { reduced: true, posters: true },
  "05-real-wait": { ...base, wait: 4000 },
  "06-real-no-filter": { ...base, css: `${pane} .pond-frame{filter:none!important}` },
  "07-real-video-filter": {
    ...base,
    css: `${pane} .pond-frame{filter:none!important}${pane} .pond-preview{filter:grayscale(50%)!important}`,
  },
  "08-real-frame-composited": { ...base, css: ".pond-frame{will-change:transform}" },
  "09-real-video-composited": { ...base, css: ".pond-preview{will-change:transform}" },
  "10-real-repaint": { ...base, after: repaint },
  "11-real-no-contain": { ...base, css: ".theme-preview{contain:none!important}" },
  "12-real-dark": { ...base, dark: true },
  "13-prevent-reduced": { prevent: true, reduced: true },
}

for (const [name, steps] of Object.entries(cases)) {
  test(`${name} (screenshot)`, async ({ page }) => {
    if (steps.prevent) await preventMediaPlayback(page)
    await gotoPage(page, "/test-page")
    await setTheme(page, steps.dark ? "dark" : "light")
    if (steps.css) await page.addStyleTag({ content: steps.css })
    const figure = page.locator("figure:has(.theme-panes)").first()
    if (steps.reduced) await page.emulateMedia({ reducedMotion: "reduce" })
    if (steps.posters) await showVideoPosters(figure)
    if (steps.after) await steps.after(page)
    await page.waitForTimeout(steps.wait ?? 700)
    await figure.screenshot({ path: `diag-out/${name}.png`, scale: "css", animations: "disabled" })
  })
}
