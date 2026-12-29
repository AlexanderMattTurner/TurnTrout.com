// TEMPORARY diagnostic: on the deployed page, what makes macOS WebKit drop the dark previews' posters?
const { webkit } = require("@playwright/test")
const { mkdirSync } = require("node:fs")

const URL_ = "https://pr-1985.turntrout.pages.dev/test-page"
const css = (text) => (page) => page.addStyleTag({ content: text })
const swap = (noAutoplay) => (page) =>
  page.evaluate(async (off) => {
    for (const v of document.querySelectorAll("video.pond-preview")) {
      v.querySelectorAll("source").forEach((s) => s.remove())
      if (off) v.removeAttribute("autoplay")
      const clone = v.cloneNode(true)
      v.replaceWith(clone)
      const poster = new Image()
      poster.src = clone.poster
      await poster.decode()
    }
  }, noAutoplay)
const variants = {
  "00-live": [],
  "01-swap": [swap(false)],
  "02-no-frame-filter": [css(".pond-frame{filter:none!important}"), swap(false)],
  "03-no-contain": [css(".theme-preview{contain:none!important}"), swap(false)],
  "04-frame-static": [css(".pond-frame{position:static!important}"), swap(false)],
  "05-no-links": [css(".pond-frame>:not(video){display:none!important}"), swap(false)],
  "06-no-text-shadow": [css(".theme-preview{text-shadow:none!important}"), swap(false)],
  "07-no-autoplay": [swap(true)],
  "08-no-filter-no-contain": [css(".pond-frame{filter:none!important}.theme-preview{contain:none!important}"), swap(false)],
  "09-video-composited": [css(".pond-preview{will-change:transform}"), swap(false)],
  "10-poster-only-reload": [swap(false), (page) => page.evaluate(() => document.querySelectorAll("video.pond-preview").forEach((v) => (v.poster += "?again")))],
  "11-reflow": [swap(false), (page) => page.setViewportSize({ width: 1390, height: 1200 })],
}
const only = process.argv.slice(2)
;(async () => {
  mkdirSync("diag-out", { recursive: true })
  const browser = await webkit.launch()
  for (const [name, steps] of Object.entries(variants)) {
    if (only.length && !only.includes(name)) continue
    const page = await browser.newPage({ viewport: { width: 1400, height: 1200 } })
    await page.goto(URL_, { waitUntil: "load" })
    const panes = page.locator(".theme-panes")
    await panes.first().scrollIntoViewIfNeeded()
    await page.waitForTimeout(1500)
    for (const step of steps) await step(page)
    await page.waitForTimeout(1500)
    await panes.first().screenshot({ path: `diag-out/${name}.png` })
    const state = await page.evaluate(() =>
      [...document.querySelectorAll("video.pond-preview")].slice(0, 2).map((v) => {
        const s = getComputedStyle(v)
        const f = getComputedStyle(v.parentElement)
        const r = v.getBoundingClientRect()
        return `${v.readyState}/${v.networkState} ${s.filter} ${s.mixBlendMode} ${s.opacity} ${s.visibility} ${r.width}x${r.height} frame:${f.filter}`
      }),
    )
    console.log("STATE", name, await panes.count(), state.join(" | "))
    await page.close()
  }
  await browser.close()
})()
