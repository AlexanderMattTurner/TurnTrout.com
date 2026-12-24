// TEMPORARY diagnostic: records every media event while the real capture runs.
import { test } from "@playwright/test"
import { mkdirSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"

import {
  pauseMediaElements,
  preventMediaPlayback,
  setTheme,
  takeRegressionScreenshot,
} from "../visual_utils"

const OUT = process.env.DIAG_OUT ?? "diag-out"
const ORIGIN = "https://pr-1837.turntrout.pages.dev"
void pauseMediaElements

const stills = ["a", "b"].map(
  (n) => `data:image/avif;base64,${readFileSync(join(import.meta.dirname, `${n}.avif`)).toString("base64")}`,
)

for (const variant of ["detach", "keep"] as const) {
  test(`video capture ${variant}`, async ({ page, request }, testInfo) => {
    mkdirSync(OUT, { recursive: true })
    const html = await (await request.get(`${ORIGIN}/test-page`)).text()
    const start = html.search(/<article[^>]*>/)
    const open = /<article[^>]*>/.exec(html)?.[0] ?? "<article>"
    const end = html.lastIndexOf("</article>")
    const videos = [
      ...html.slice(start, end).matchAll(/<video(?![^>]*pond-video)[\s\S]*?<\/video>/g),
    ]
      .map((m) => m[0])
      .slice(0, 2)
    const body = `${html.slice(0, start)}${open}<h1>Video</h1><p>${videos[0]}</p><p>${videos[1]}</p>${html.slice(end)}`
    await page.route(`${ORIGIN}/diag`, (r) => r.fulfill({ contentType: "text/html", body }))

    await page.addInitScript(() => {
      const log: unknown[] = []
      ;(window as unknown as { __log: unknown[] }).__log = log
      const add = (el: HTMLMediaElement, what: string, extra?: string): void => {
        if (el.id === "pond-video" || el.tagName !== "VIDEO") return
        log.push([
          Math.round(performance.now()),
          el.controls ? "B" : "A",
          what,
          +el.currentTime.toFixed(3),
          el.paused ? "P" : "-",
          el.autoplay ? "auto" : "",
          el.seeking ? "seek" : "",
          el.readyState,
          el.played.length ? +el.played.end(el.played.length - 1).toFixed(2) : 0,
          extra ?? "",
        ])
      }
      for (const type of [
        "play",
        "playing",
        "pause",
        "seeking",
        "seeked",
        "loadstart",
        "emptied",
        "abort",
        "loadedmetadata",
        "loadeddata",
        "canplay",
        "canplaythrough",
        "ended",
        "waiting",
        "stalled",
        "suspend",
        "error",
      ]) {
        document.addEventListener(type, (e) => add(e.target as HTMLMediaElement, type), {
          capture: true,
        })
      }
      const stack = (): string =>
        (new Error().stack ?? "")
          .split("\n")
          .slice(2, 6)
          .map((l) => l.trim().slice(-70))
          .join(" < ")
      const proto = HTMLMediaElement.prototype
      for (const name of ["play", "pause", "load"] as const) {
        const original = proto[name] as () => unknown
        Object.defineProperty(proto, name, {
          configurable: true,
          writable: true,
          value(this: HTMLMediaElement) {
            add(this, `CALL ${name}`, stack())
            return original.call(this)
          },
        })
      }
      const desc = Object.getOwnPropertyDescriptor(proto, "currentTime")
      if (desc?.get && desc.set) {
        const { get, set } = desc
        Object.defineProperty(proto, "currentTime", {
          configurable: true,
          get,
          set(this: HTMLMediaElement, v: number) {
            add(this, `SET currentTime=${v}`, stack())
            set.call(this, v)
          },
        })
      }
      const rvfc = HTMLVideoElement.prototype.requestVideoFrameCallback
      if (rvfc) {
        HTMLVideoElement.prototype.requestVideoFrameCallback = function (cb) {
          add(this, "rVFC request")
          return rvfc.call(this, (now, meta) => {
            add(this, "rVFC fired", `mediaTime=${meta.mediaTime}`)
            cb(now, meta)
          })
        }
      }
      for (const type of [
        "visibilitychange",
        "click",
        "scroll",
        "mouseover",
        "touchstart",
        "nav",
      ]) {
        document.addEventListener(
          type,
          () => log.push([Math.round(performance.now()), "-", `DOC ${type}`]),
          { capture: true },
        )
      }
      setInterval(
        () =>
          document
            .querySelectorAll("article video")
            .forEach((v) => add(v as HTMLMediaElement, "tick")),
        150,
      )
    })

    await preventMediaPlayback(page)
    await page.goto(`${ORIGIN}/diag`, { waitUntil: "domcontentloaded" })
    await setTheme(page, testInfo.repeatEachIndex % 2 ? "dark" : "light")
    const mark = (m: string): Promise<void> =>
      page.evaluate((text) => {
        ;(window as unknown as { __log: unknown[] }).__log.push([
          Math.round(performance.now()),
          "-",
          `MARK ${text}`,
        ])
      }, m)
    await mark("capture start")
    await page.locator("article video").first().waitFor()
    await page.evaluate(
      async ({ urls, detach }) => {
        const videos = Array.from(document.querySelectorAll<HTMLVideoElement>("article video"))
        await Promise.all(
          videos.map(async (v, i) => {
            const img = new Image()
            img.src = urls[i]
            await img.decode()
            v.removeAttribute("autoplay")
            v.poster = urls[i]
            if (detach) v.querySelectorAll("source").forEach((x) => x.remove())
            v.load()
            if (!detach && v.readyState < 1)
              await new Promise((ok) => v.addEventListener("loadedmetadata", ok, { once: true }))
          }),
        )
      },
      { urls: stills, detach: variant === "detach" },
    )
    const id = `${variant}-${testInfo.repeatEachIndex.toString().padStart(3, "0")}`
    let error = ""
    const png = await takeRegressionScreenshot(page, testInfo, `diag-${id}`, {
      elementToScreenshot: page.locator("article").first(),
    skipMediaPause: true,
    }).catch((e: Error) => {
      error = e.message.slice(0, 300)
      return null
    })
    await mark("capture end")
    const log = await page.evaluate(() => (window as unknown as { __log: unknown[] }).__log)
    if (png) writeFileSync(`${OUT}/${id}.png`, png)
    writeFileSync(`${OUT}/${id}.json`, JSON.stringify({ error, log }))
  })
}
