// TEMPORARY diagnostic: does a resize lose the posters, and does a background survive it?
import type { Locator, Page } from "@playwright/test"

import { test } from "../fixtures"
import { gotoPage, preventMediaPlayback, showVideoPosters } from "../visual_utils"

type Step = (page: Page, article: Locator) => Promise<unknown>

const shoot =
  (name: string): Step =>
  (_page, article) =>
    article.screenshot({ path: `diag-out/${name}.png`, scale: "css", animations: "disabled" })
const swap: Step = (_page, article) => showVideoPosters(article)
const backgrounds =
  (clone: boolean): Step =>
  (_page, article) =>
    article.locator("video[poster]").evaluateAll(async (videos, copy) => {
      for (const original of videos as HTMLVideoElement[]) {
        const poster = new Image()
        poster.src = original.poster
        await poster.decode()
        original.querySelectorAll("source").forEach((source) => source.remove())
        const video = copy ? (original.cloneNode(true) as HTMLVideoElement) : original
        video.poster = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"
        video.style.background = `url("${poster.src}") center / contain no-repeat`
        video.style.aspectRatio = `${poster.naturalWidth} / ${poster.naturalHeight}`
        if (copy) original.replaceWith(video)
        else video.load()
      }
    }, clone)
const resize: Step = (page) => page.setViewportSize({ width: 1920, height: 4200 })
const wider: Step = (page) => page.setViewportSize({ width: 1900, height: 1080 })
const scroll: Step = (page) => page.evaluate(() => scrollTo(0, 1500))
const settle: Step = (page) => page.waitForTimeout(1000)

const cases: Record<string, Record<string, Step>> = {
  resize: { swap, resize, settle, shot: shoot("resize") },
  wider: { swap, wider, settle },
  scroll: { swap, scroll, settle },
  "resize-first": { resize, settle, swap, shot: shoot("resize-first") },
  "no-swap": { shot: shoot("no-swap"), settle },
  "background-clone": { swap: backgrounds(true), resize, settle, shot: shoot("background-clone") },
  "background-only": {
    swap: backgrounds(false),
    shot: shoot("background-only"),
    settle,
    shot2: shoot("background-only-2"),
  },
  "background-shot": { swap: backgrounds(true), shot: shoot("background-shot"), settle },
}

for (const [name, steps] of Object.entries(cases)) {
  test(`${name} (screenshot)`, async ({ page }) => {
    const article = page.locator("article").first()
    await preventMediaPlayback(page)
    await gotoPage(page, "/test-section-seasonal-themes")
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    for (const [label, step] of Object.entries(steps)) {
      await step(page, article)
      const heights = await article
        .locator("video")
        .evaluateAll((videos) => videos.slice(0, 4).map((video) => video.clientHeight))
      console.log("STATE", name, label, heights.join(" "))
    }
  })
}
