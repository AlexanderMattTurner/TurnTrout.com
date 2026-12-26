// TEMPORARY diagnostic: captures both videos as stills under candidate fixes.
import { test } from "@playwright/test"
import { mkdirSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"

import { preventMediaPlayback, setTheme, takeRegressionScreenshot } from "../visual_utils"

const OUT = process.env.DIAG_OUT ?? "diag-out"
const SMALL = `data:image/avif;base64,${readFileSync(join(import.meta.dirname, "small.avif"), "base64")}`
const ORIGIN = "https://pr-1950.turntrout.pages.dev"

for (const variant of ["current", "integerbox", "nocontrols", "displaysize"] as const) {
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
    await page.addInitScript(
      ({ fix, small }) => {
        const clone = Node.prototype.cloneNode
        Node.prototype.cloneNode = function (deep) {
          const copy = clone.call(this, deep)
          if (!(copy instanceof HTMLVideoElement)) return copy
          copy.dataset.copy = copy.controls ? "B" : "A"
          if (fix === "integerbox") {
            copy.style.height = copy.controls ? "422px" : "391px"
            copy.style.objectFit = "fill"
          }
          if (fix === "displaysize" && copy.controls) {
            const poster = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, "poster")
            Object.defineProperty(copy, "poster", {
              get: () => poster?.get?.call(copy),
              set: () => poster?.set?.call(copy, small),
            })
          }
          if (fix === "nocontrols") copy.controls = false
          return copy
        }
      },
      { fix: variant, small: SMALL },
    )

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
    const log = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLVideoElement>("video[data-copy]"), (v) => {
        const { x, y, width, height } = v.getBoundingClientRect()
        return [v.dataset.copy, x, y, width, height, v.controls, v.poster.length]
      }),
    )
    if (png) writeFileSync(`${OUT}/${id}.png`, png)
    writeFileSync(`${OUT}/${id}.json`, JSON.stringify({ error, log }))
  })
}
