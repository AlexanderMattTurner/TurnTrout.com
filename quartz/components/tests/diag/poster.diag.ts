// TEMPORARY diagnostic: what, besides scrolling, makes WebKit drop a poster?
import type { Page } from "@playwright/test"

import { test } from "../fixtures"
import { gotoPage, preventMediaPlayback } from "../visual_utils"

type Setup = (page: Page) => Promise<unknown>

const nothing: Setup = () => Promise.resolve()
const oldSwap: Setup = (page) =>
  page.locator("video[poster]").evaluateAll(async (videos) => {
    for (const video of videos as HTMLVideoElement[]) {
      video.querySelectorAll("source").forEach((source) => source.remove())
      const poster = new Image()
      poster.src = video.poster
      await poster.decode()
      video.replaceWith(video.cloneNode(true))
    }
  })
const measure = async (page: Page, name: string): Promise<void> => {
  const heights = () =>
    page
      .locator(".pond-preview")
      .evaluateAll((videos) => videos.slice(0, 4).map((video) => video.clientHeight))
  const before = await heights()
  await page.waitForTimeout(500)
  await page.evaluate(() => scrollTo(0, 1500))
  await page.waitForTimeout(500)
  console.log("STATE", name.padEnd(28), before.join(" "), "->", (await heights()).join(" "))
}
const edit =
  (change: (video: HTMLVideoElement) => void): Setup =>
  (page) =>
    page.evaluate(`document.querySelectorAll(".pond-preview").forEach(${change.toString()})`)

const real: Record<string, { before?: Setup; after?: Setup; plays?: boolean }> = {
  baseline: {},
  plays: { plays: true },
  "no-scripts": { before: (page) => page.route("**/*.js", (route) => route.abort()) },
  "no-styles": {
    after: (page) =>
      page.evaluate(() => {
        for (const sheet of document.styleSheets) sheet.disabled = true
      }),
  },
  "no-autoplay": { after: edit((video) => video.removeAttribute("autoplay")) },
  "no-loop": { after: edit((video) => video.removeAttribute("loop")) },
  "no-filter": { after: edit((video) => video.style.setProperty("filter", "none", "important")) },
  "no-navbar-pond": {
    after: (page) => page.evaluate("document.querySelector('#pond-video').remove()"),
  },
  "unique-posters": {
    after: (page) =>
      page.evaluate(
        "document.querySelectorAll('.pond-preview').forEach((v, i) => { v.poster += '?' + i })",
      ),
  },
}
for (const [name, { before = nothing, after = nothing, plays }] of Object.entries(real)) {
  test(`real ${name} (screenshot)`, async ({ page }) => {
    if (!plays) await preventMediaPlayback(page)
    await before(page)
    await gotoPage(page, "/test-section-seasonal-themes")
    await after(page)
    await oldSwap(page)
    await measure(page, `real ${name}`)
  })
}

const pond = "http://localhost:8080/static/themes/spring"
const sources = `<source src="${pond}/pond.mov" type="video/mp4; codecs=hvc1"><source src="${pond}/pond.webm" type="video/webm">`
const bare = (attributes: string, children: string, top = 0) =>
  `<div style="height: ${top}px"></div><video class="pond-preview" muted ${attributes} style="width: 200px" poster="${pond}/pond_frame.avif">${children}</video><div style="height: 5000px"></div>`
const plain: Record<string, string> = {
  "served poster": bare("", ""),
  "with sources": bare("", sources),
  "autoplay sources": bare("autoplay loop playsinline", sources),
  "autoplay sources below": bare("autoplay loop playsinline", sources, 1200),
  "autoplay below": bare("autoplay loop playsinline", "", 1200),
  below: bare("", "", 1200),
}
for (const [name, html] of Object.entries(plain)) {
  test(`plain ${name} (screenshot)`, async ({ page }) => {
    await preventMediaPlayback(page)
    await page.setContent(html)
    await page.waitForTimeout(500)
    await oldSwap(page)
    await measure(page, `plain ${name}`)
  })
}
