// TEMPORARY diagnostic: why do the poster copies stay blank only inside the test fixture?
import { type Page, test as plain } from "@playwright/test"

import { test as fixture } from "../fixtures"
import { gotoPage, showVideoPosters } from "../visual_utils"

interface Steps {
  settle?: boolean
  routed?: boolean
  inline?: boolean
}

const figure = "figure:has(.theme-panes)"

const inlinePosters = (page: Page) =>
  page.locator(`${figure} video[poster]`).evaluateAll(async (videos) => {
    for (const video of videos as HTMLVideoElement[]) {
      const response = await fetch(video.poster)
      video.poster = URL.createObjectURL(await response.blob())
    }
  })

async function capture(page: Page, name: string, steps: Steps): Promise<void> {
  if (steps.routed) await page.route("https://assets.turntrout.com/**", (route) => route.fallback())
  page.on("response", (response) => {
    if (!response.url().includes("/spring/pond_frame")) return
    const headers = response.request().headers()
    const conditional = Boolean(headers["if-none-match"] ?? headers["if-modified-since"])
    console.log("STATE", name, "response", response.status(), "conditional:", conditional)
  })
  page.on("requestfailed", (request) => {
    if (!request.url().includes("/spring/pond_frame")) return
    console.log("STATE", name, "failed", request.failure()?.errorText)
  })
  await gotoPage(page, "/test-page")
  if (steps.settle) {
    await page.locator(figure).first().scrollIntoViewIfNeeded()
    await page.waitForTimeout(3000)
  }
  if (steps.inline) await inlinePosters(page)
  console.log("STATE", name, "swap")
  await showVideoPosters(page.locator(figure).first())
  await page.waitForTimeout(1000)
  const panes = page.locator(".theme-panes").first()
  const heights = await panes
    .locator("video")
    .evaluateAll((videos) => videos.map((video) => video.clientHeight))
  console.log("STATE", name, "heights", heights.join(" "))
  await panes.screenshot({ path: `diag-out/${name}.png`, scale: "css", animations: "disabled" })
}

const cases: Record<string, Steps> = {
  now: {},
  settle: { settle: true },
  routed: { routed: true },
  "settle-routed": { settle: true, routed: true },
  inline: { inline: true },
  "inline-settle": { inline: true, settle: true },
}
for (const [name, steps] of Object.entries(cases)) {
  plain(`plain-${name} (screenshot)`, ({ page }) => capture(page, `plain-${name}`, steps))
  fixture(`fixture-${name} (screenshot)`, ({ page }) => capture(page, `fixture-${name}`, steps))
}
