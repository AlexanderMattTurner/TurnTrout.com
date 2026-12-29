// TEMPORARY diagnostic: on the deployed page, what makes macOS WebKit drop the dark previews' posters?
const { webkit } = require("@playwright/test")
const { mkdirSync } = require("node:fs")

const URL_ = "https://pr-1985.turntrout.pages.dev/test-page"
const css = (text) => (page) => page.addStyleTag({ content: text })
const stash = (page) =>
  page.evaluate(() => {
    for (const v of document.querySelectorAll("video.pond-preview")) {
      const t = document.createElement("template")
      t.content.append(...v.querySelectorAll("source"))
      v.append(t)
      v.replaceWith(v.cloneNode(true))
    }
  })
const isolate = (page) =>
  page.evaluate(() => {
    document.querySelector("#gallery").setAttribute("data-iso", "")
    const style = document.createElement("style")
    style.textContent = "body *:not(:has([data-iso])):not([data-iso]):not([data-iso] *){display:none!important}"
    document.head.append(style)
  })
const rebreak = (page) =>
  page.evaluate(() => {
    const style = document.createElement("style")
    style.textContent = "* { text-wrap-style: auto !important; }"
    document.head.append(style)
    document.body.getBoundingClientRect()
    style.remove()
    document.body.getBoundingClientRect()
  })
const noFilter = css("html body .theme-preview.dark-mode .pond-frame{filter:none!important}")
const all = { dpr: 2, tall: true, scale: "css", animations: "disabled" }
const variants = {
  "00-panes": [{}, stash],
  "01-dpr2": [{ dpr: 2 }, stash],
  "02-dpr2-css": [{ dpr: 2, scale: "css" }, stash],
  "03-tall": [{ tall: true }, stash],
  "04-isolated": [{}, stash, isolate],
  "05-anim-disabled": [{ animations: "disabled" }, stash],
  "06-all": [all, stash, rebreak, isolate],
  "07-all-live": [all, isolate],
  "08-all-no-filter": [all, noFilter, stash, rebreak, isolate],
  "09-all-video-composited": [all, css(".pond-preview{will-change:transform}"), stash, rebreak, isolate],
  "10-all-frame-composited": [all, css(".pond-frame{will-change:transform}"), stash, rebreak, isolate],
  "11-all-video-filter": [all, noFilter, css("html body .theme-preview.dark-mode .pond-preview{filter:grayscale(50%)!important}"), stash, rebreak, isolate],
}
;(async () => {
  mkdirSync("diag-out", { recursive: true })
  const browser = await webkit.launch()
  const run = async ([name, [opts, ...steps]]) => {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: opts.dpr ?? 1 })
    await page.goto(URL_, { waitUntil: "load" })
    const panes = page.locator(".theme-panes").first()
    await panes.scrollIntoViewIfNeeded()
    await page.evaluate(() => {
      let el = document.querySelector(".theme-panes")
      while (el.querySelectorAll(".theme-panes").length < 6) el = el.parentElement
      const range = document.createRange()
      const top = (n) => { while (n.parentElement !== el) n = n.parentElement; return n }
      const all = document.querySelectorAll(".theme-panes")
      range.setStartBefore(top(all[0]))
      range.setEndAfter(top(all[all.length - 1]))
      const box = document.createElement("div")
      box.id = "gallery"
      box.append(range.extractContents())
      range.insertNode(box)
    })
    await page.waitForTimeout(1500)
    for (const step of steps) await step(page)
    await page.waitForTimeout(1500)
    const target = opts.tall ? page.locator("#gallery") : panes
    await target.screenshot({ path: `diag-out/${name}.png`, scale: opts.scale ?? "device", animations: opts.animations ?? "allow" })
    console.log("STATE", name, JSON.stringify(await target.boundingBox()))
    await page.close()
  }
  for (const entry of Object.entries(variants)) await run(entry).catch((e) => console.log("STATE", entry[0], "FAILED", e.message.slice(0, 200)))
  await browser.close()
})()
