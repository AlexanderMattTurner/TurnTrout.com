// TEMPORARY diagnostic: which styles make macOS WebKit drop a video's poster?
const { webkit } = require("@playwright/test")
const { mkdirSync, readFileSync } = require("node:fs")

const themes = "quartz/static/themes/valentine"
const files = { "p.avif": ["pond_frame.avif", "image/avif"], "v.mov": ["pond.mov", "video/mp4"], "v.webm": ["pond.webm", "video/webm"] }
const video = (attrs = "", poster = "p.avif") =>
  `<video ${attrs} autoplay loop muted playsinline poster="${poster}"><source src="v.mov" type="video/mp4; codecs=hvc1"><source src="v.webm" type="video/webm"></video>`
const cells = [
  ["1 plain", video()],
  ["2 plain again", video()],
  ["3 filter video", video('class="g"')],
  ["4 filter frame", `<div class="g">${video()}</div>`],
  ["5 frame contain", `<div class="g">${video()}</div>`, "contain:paint"],
  ["6 frame dark", `<div class="g">${video()}</div>`, "background:#000;color:#fff"],
  ["7 plain dark", video(), "background:#000;color:#fff"],
  ["8 plain dark contain", video(), "background:#000;color:#fff;contain:paint"],
  ["9 blend normal!", `<div class="g">${video('style="mix-blend-mode:normal!important"')}</div>`],
  ["10 blend screen", video('style="mix-blend-mode:screen"'), "background:#000;color:#fff"],
  ["11 frame isolate", `<div class="g" style="isolation:isolate">${video()}</div>`],
  ["12 frame opacity .99", `<div style="opacity:.99">${video()}</div>`],
  ["13 frame composited", `<div class="g" style="will-change:transform">${video()}</div>`],
  ["14 video composited", `<div class="g">${video('style="will-change:transform"')}</div>`],
  ["15 saturate video", video('style="filter:saturate(85%)"')],
  ["16 css background", `<div class="g">${video('style="background:url(p.avif) 0 0/100% 100%"')}</div>`],
  ["17 filter cell", video(), "filter:grayscale(50%)"],
  ["18 img", `<img class="g" src="p.avif">`],
  ["19 no attrs", `<video class="g" poster="p.avif"></video>`],
  ["20 backdrop", `<div style="position:relative">${video()}<div style="position:absolute;inset:0;backdrop-filter:grayscale(50%)"></div></div>`],
]
const html = (sources) => `<!DOCTYPE html><style>body{margin:0;font:13px sans-serif}.c{display:inline-block;width:200px;height:230px;vertical-align:top;background:#ccc;margin:4px}video,img{display:block;width:190px;height:auto}.g{filter:grayscale(50%)}</style>${cells
  .map(([name, body, style = ""]) => `<div class="c" style="${style}">${name}${sources ? body : body.replace(/<source[^>]*>/g, "")}</div>`)
  .join("")}`

;(async () => {
  mkdirSync("diag-out", { recursive: true })
  const browser = await webkit.launch()
  for (const mode of ["poster-only", "playing", "swapped"]) {
    const page = await browser.newPage({ viewport: { width: 1060, height: 1000 } })
    await page.route("http://localhost/**", (route) => {
      const name = new URL(route.request().url()).pathname.slice(1)
      if (!files[name]) return route.fulfill({ contentType: "text/html", body: html(mode !== "poster-only") })
      const [file, contentType] = files[name]
      const body = readFileSync(`${themes}/${file}`)
      const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range ?? "")
      if (!range) return route.fulfill({ body, contentType })
      const end = Math.min(Number(range[2] || Infinity), body.length - 1)
      return route.fulfill({ status: 206, contentType, body: body.subarray(+range[1], end + 1), headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes ${range[1]}-${end}/${body.length}` } })
    })
    await page.goto("http://localhost/", { waitUntil: "domcontentloaded" })
    await page.waitForTimeout(4000)
    console.log(mode, await page.evaluate(() => [...document.querySelectorAll("video")].map((v) => `${v.readyState}@${v.currentTime.toFixed(1)}`).join(" ")))
    if (mode === "swapped") {
      await page.evaluate(() => {
        for (const v of document.querySelectorAll("video")) {
          v.querySelectorAll("source").forEach((s) => s.remove())
          v.replaceWith(v.cloneNode(true))
        }
      })
      await page.waitForTimeout(1500)
    }
    await page.screenshot({ path: `diag-out/${mode}.png` })
    await page.waitForTimeout(500)
    await page.screenshot({ path: `diag-out/${mode}-again.png` })
    await page.close()
  }
  await browser.close()
})()
