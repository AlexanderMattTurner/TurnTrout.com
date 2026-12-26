// TEMPORARY diagnostic: captures both videos as stills, with and without the
// still copies loading their media first.
import { test } from "@playwright/test"
import { mkdirSync, writeFileSync } from "fs"

import { preventMediaPlayback, setTheme, takeRegressionScreenshot } from "../visual_utils"

const OUT = process.env.DIAG_OUT ?? "diag-out"
const ORIGIN = "https://pr-1950.turntrout.pages.dev"

for (const variant of ["current", "preload-none"] as const) {
  test(`stills ${variant}`, async ({ page, request }, testInfo) => {
    mkdirSync(OUT, { recursive: true })
    const html = await (await request.get(`${ORIGIN}/test-page`)).text()
    const start = html.search(/<article[^>]*>/)
    const open = /<article[^>]*>/.exec(html)?.[0] ?? "<article>"
    const end = html.lastIndexOf("</article>")
    const videos = [
      ...html.slice(start, end).matchAll(/<video(?![^>]*pond-video)[\s\S]*?<\/video>/g),
    ].map((m) => m[0])
    const body = `${html.slice(0, start)}${open}<h1>Video</h1><p>${videos[0]}</p><p>${videos[1]}</p>${html.slice(end)}`
    await page.route(`${ORIGIN}/diag`, (r) => r.fulfill({ contentType: "text/html", body }))
    await page.addInitScript((noPreload) => {
      const log: unknown[] = []
      Object.assign(window, { __log: log })
      const clone = Node.prototype.cloneNode
      Node.prototype.cloneNode = function (deep) {
        const copy = clone.call(this, deep)
        if (copy instanceof HTMLVideoElement) {
          copy.dataset.copy = "1"
          if (noPreload) copy.preload = "none"
        }
        return copy
      }
      for (const type of ["loadstart", "loadedmetadata", "loadeddata", "emptied", "resize"]) {
        document.addEventListener(
          type,
          (e) => {
            const el = e.target
            if (!(el instanceof HTMLVideoElement) || !el.dataset.copy) return
            const { width, height } = el.getBoundingClientRect()
            log.push([Math.round(performance.now()), el.controls ? "B" : "A", type, width, height])
          },
          { capture: true },
        )
      }
    }, variant === "preload-none")

    await preventMediaPlayback(page)
    await page.goto(`${ORIGIN}/diag`, { waitUntil: "domcontentloaded" })
    const theme = testInfo.repeatEachIndex % 2 ? "dark" : "light"
    await setTheme(page, theme)
    const id = `${variant}-${theme}-${testInfo.repeatEachIndex.toString().padStart(3, "0")}`
    let error = ""
    const png = await takeRegressionScreenshot(page, testInfo, `diag-${id}`, {
      elementToScreenshot: page.locator("article").first(),
    }).catch((e: Error) => {
      error = e.message.slice(0, 300)
      return null
    })
    const log = await page.evaluate(() => (window as unknown as { __log: unknown[] }).__log)
    if (png) writeFileSync(`${OUT}/${id}.png`, png)
    writeFileSync(`${OUT}/${id}.json`, JSON.stringify({ error, log }))
  })
}
