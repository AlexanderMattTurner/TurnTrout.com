// TEMPORARY diagnostic: what blanks the posters on the real section page?
import type { Locator, Page } from "@playwright/test"

import { test } from "../fixtures"
import {
  addStillPosters,
  gotoPage,
  pauseMediaElements,
  preventMediaPlayback,
  rebreakLines,
  restoreVideoSources,
  setTheme,
  showVideoPosters,
} from "../visual_utils"

declare global {
  interface Window {
    pageLog: string[]
  }
}

type Swap = (article: Locator) => Promise<unknown>

const swapFirst: Swap = (article) =>
  article.locator("video[poster]").evaluateAll(async (videos) => {
    for (const video of videos as HTMLVideoElement[]) {
      const stash = document.createElement("template")
      stash.content.append(...video.querySelectorAll("source"))
      video.append(stash)
      video.replaceWith(video.cloneNode(true))
      const poster = new Image()
      poster.src = video.poster
      await poster.decode()
    }
  })

const embed: Swap = async (article) => {
  await article.locator("video[poster]").evaluateAll(async (videos) => {
    for (const video of videos as HTMLVideoElement[]) {
      const blob = await (await fetch(video.poster)).blob()
      const reader = new FileReader()
      const read = new Promise((resolve) => (reader.onload = resolve))
      reader.readAsDataURL(blob)
      await read
      video.poster = String(reader.result)
    }
  })
  await showVideoPosters(article)
}

const describeVideos = (article: Locator) =>
  article
    .locator("video")
    .evaluateAll((videos) =>
      (videos as HTMLVideoElement[])
        .map((v) => `${v.clientHeight}/${v.readyState}/${v.querySelectorAll("source").length}`)
        .join(" "),
    )

async function capture(page: Page, name: string, swap: Swap, settle: number): Promise<void> {
  const say = (text: string) => console.log("STATE", name, text)
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) say(`navigated ${frame.url()}`)
  })
  page.on("response", (response) => {
    const { pathname } = new URL(response.url())
    if (/spring\/pond_frame/.test(pathname)) say(`poster ${response.status()}`)
  })
  page.on("requestfailed", (request) => {
    const { pathname } = new URL(request.url())
    if (/pond/.test(pathname)) say(`failed ${pathname} ${request.failure()?.errorText}`)
  })
  await page.addInitScript(() => {
    window.pageLog = []
    const log = (text: string) => window.pageLog.push(`${Math.round(performance.now())} ${text}`)
    addEventListener("DOMContentLoaded", () => log("DOMContentLoaded"))
    addEventListener("load", () => log("load"))
    new MutationObserver((records) => {
      for (const { removedNodes, target } of records) {
        for (const node of removedNodes) {
          if (!(node instanceof HTMLElement)) continue
          if (!node.matches("video") && !node.querySelector("video")) continue
          log(`removed ${node.tagName}.${node.className} from ${(target as Element).className}`)
        }
      }
    }).observe(document as unknown as Node, { childList: true, subtree: true })
  })
  await preventMediaPlayback(page)
  await gotoPage(page, "/test-section-seasonal-themes")
  await setTheme(page, "light")
  await page.waitForTimeout(settle)
  const article = page.locator("article").first()
  await page.emulateMedia({ reducedMotion: "reduce" })
  await addStillPosters(article)
  await swap(article)
  say(`after swap ${await describeVideos(article)}`)
  await pauseMediaElements(page, article)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await rebreakLines(page)
  for (const shot of [1, 2]) {
    await article.screenshot({
      path: `diag-out/${name}-${shot}.png`,
      scale: "css",
      animations: "disabled",
    })
    await page.waitForTimeout(600)
  }
  say(`after shots ${await describeVideos(article)}`)
  say(`log ${(await page.evaluate(() => window.pageLog)).join(" | ")}`)
  await restoreVideoSources(page)
}

const swaps: Record<string, Swap> = { old: swapFirst, new: showVideoPosters, embed }
for (const [name, swap] of Object.entries(swaps)) {
  for (const settle of [0, 3000]) {
    const title = `${name}-${settle}`
    test(`${title} (screenshot)`, ({ page }) => capture(page, title, swap, settle))
  }
}
