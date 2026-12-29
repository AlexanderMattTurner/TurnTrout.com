// TEMPORARY diagnostic: which step after the swap loses the dark previews' posters?
import type { Locator, Page } from "@playwright/test"

import { test } from "../fixtures"
import { gotoPage, preventMediaPlayback, rebreakLines, showVideoPosters } from "../visual_utils"

interface Steps {
  reduceBefore?: boolean
  darkFilter?: string
  lightFilter?: string
  swapLast?: boolean
  skipRebreak?: boolean
  play?: boolean
  animations?: "allow" | "disabled"
}

const cases: Record<string, Steps> = {
  real: { reduceBefore: true },
  "no-reduce": {},
  "dark-unfiltered": { reduceBefore: true, darkFilter: "none" },
  "light-filtered": { reduceBefore: true, lightFilter: "grayscale(50%)" },
  "swap-last": { reduceBefore: true, swapLast: true },
  "skip-rebreak": { reduceBefore: true, skipRebreak: true },
  "skip-rebreak-animated": { reduceBefore: true, skipRebreak: true, animations: "allow" },
  play: { reduceBefore: true, play: true },
}

const setFilter = (page: Page, pane: string, filter: string) =>
  page.locator(`.${pane}-mode .pond-preview`).evaluateAll((videos, value) => {
    for (const video of videos as HTMLVideoElement[]) {
      video.style.setProperty("filter", value, "important")
    }
  }, filter)

async function capture(page: Page, name: string, steps: Steps): Promise<void> {
  const article: Locator = page.locator("article").first()
  const measure = async (step: string): Promise<void> => {
    const heights = await article
      .locator("video")
      .evaluateAll((videos) => videos.slice(0, 4).map((video) => video.clientHeight))
    console.log("STATE", name, step, heights.join(" "))
  }
  const swap = async (): Promise<void> => {
    await showVideoPosters(article)
    await measure("swap")
  }
  if (!steps.play) await preventMediaPlayback(page)
  await gotoPage(page, "/test-section-seasonal-themes")
  if (steps.reduceBefore) await page.emulateMedia({ reducedMotion: "reduce" })
  if (steps.darkFilter) await setFilter(page, "dark", steps.darkFilter)
  if (steps.lightFilter) await setFilter(page, "light", steps.lightFilter)
  if (!steps.swapLast) await swap()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await page.waitForTimeout(500)
  await measure("wait")
  if (!steps.skipRebreak) {
    await rebreakLines(page)
    await measure("rebreak")
  }
  if (steps.swapLast) await swap()
  for (const shot of [1, 2]) {
    await article.screenshot({
      path: `diag-out/${name}-${shot}.png`,
      scale: "css",
      animations: steps.animations ?? "disabled",
    })
    await measure(`shot${shot}`)
  }
}

for (const [name, steps] of Object.entries(cases)) {
  test(`${name} (screenshot)`, ({ page }) => capture(page, name, steps))
}
