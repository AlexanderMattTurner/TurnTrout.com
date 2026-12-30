import type { Locator, Page } from "@playwright/test"

import { seasonalThemes } from "../seasonalThemes"
import { expect, test } from "./fixtures"
import { gotoPage, isDesktopViewport, setTheme, triggerAndWaitForSPANav } from "./visual_utils"

const TEST_PAGE_URL = "http://localhost:8080/test-page"
/** Previews every theme. */
const DESIGN_URL = "http://localhost:8080/design"

/** The pond's poster and sources. */
function getPondUrls(video: Locator): Promise<(string | null)[]> {
  return video.evaluate((element) => [
    element.getAttribute("poster"),
    ...Array.from(element.querySelectorAll("source"), (source) => source.getAttribute("src")),
  ])
}

function pondUrls(folder: string): string[] {
  return ["pond_frame.avif", "pond.mov", "pond.webm"].map((file) => `${folder}/${file}`)
}

/** Makes the pages loaded from now on show a theme. */
async function pinTheme(page: Page, theme: string): Promise<void> {
  await page.addInitScript((id) => {
    window.__seasonalTheme = id
  }, theme)
}

/** `content` of the page's own snow, which is "none" when no snow falls. */
function getSnowContent(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.documentElement, "::before").content)
}

test("out of season, the pond is the ordinary one and no snow falls", async ({ page }) => {
  await gotoPage(page, TEST_PAGE_URL)
  expect(await getPondUrls(page.locator("#pond-video"))).toEqual(pondUrls("/static"))
  expect(await getSnowContent(page)).toBe("none")
})

for (const mode of ["light", "dark"] as const) {
  test(`snow falls on both Christmas previews on a ${mode} page`, async ({ page }) => {
    await gotoPage(page, DESIGN_URL)
    await setTheme(page, mode)
    for (const [pane, filter] of [
      ["light", "none"],
      ["dark", "grayscale(0.5)"],
    ]) {
      const preview = page.locator(`.${pane}-mode[data-seasonal-theme="christmas"]`)
      const pond = preview.locator("video")
      await expect(pond).toHaveCSS("filter", filter)
      await expect(pond).toHaveCSS("mix-blend-mode", "normal")
      const animation = await preview.evaluate(
        (element) => getComputedStyle(element, "::before").animationName,
      )
      expect(animation).toBe("snowfall")
    }
  })
}

test("theme previews hold their square size before their ponds load", async ({ page }) => {
  // Without posters or videos, nothing gives the previews an intrinsic size
  await page.route(/\/pond(_frame\.avif|\.mov|\.webm)$/, (route) => route.abort())
  await gotoPage(page, DESIGN_URL)
  const sizes = await page
    .locator("video.pond-preview")
    .evaluateAll((videos) =>
      videos.map((video) => [video.clientWidth, video.clientHeight] as const),
    )
  expect(sizes).toHaveLength(2 * seasonalThemes.size)
  for (const [width, height] of sizes) {
    expect(width).toBeGreaterThan(0)
    expect(height).toBe(width)
  }
})

/** Selectors of the previews of a theme and, except on phones, of the page's own pond. */
function getPonds(page: Page, theme: string): string[] {
  const previews = ["light", "dark"].map((mode) => `.${mode}-mode[data-seasonal-theme="${theme}"]`)
  return isDesktopViewport(page) ? ["#header-video-container", ...previews] : previews
}

/** The parts of the ponds under `scope` that link somewhere. */
function getLinkAreas(page: Page, scope: string): Locator {
  return page.locator(`${scope} .pond-link span`)
}

for (const [id, { link }] of seasonalThemes) {
  test(`the ${id} pond and its previews link to ${link?.href ?? "nothing"}`, async ({ page }) => {
    await pinTheme(page, id)
    await gotoPage(page, DESIGN_URL)
    for (const pond of getPonds(page, id)) {
      const areas = getLinkAreas(page, pond).filter({ visible: true })
      const areaCount = link?.areas.length ?? 0
      await expect(areas).toHaveCount(areaCount)
      // One call per pond, because each takes WebKit seconds while every preview plays
      const reachableHrefs = await areas.evaluateAll((elements) =>
        elements.map((element) => {
          element.scrollIntoView({ block: "center", behavior: "instant" })
          const { x, y, width, height } = element.getBoundingClientRect()
          const topmost = document.elementFromPoint(x + width / 2, y + height / 2)
          return topmost === element ? element.closest("a")?.getAttribute("href") : null
        }),
      )
      expect(reachableHrefs).toEqual(Array(areaCount).fill(link?.href))
    }
  })
}

test("the pond's link survives in-site navigation", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Phones hide the pond")
  await pinTheme(page, "valentine")
  await gotoPage(page, TEST_PAGE_URL)
  await triggerAndWaitForSPANav(page, () =>
    page.evaluate(() => window.spaNavigate(new URL("/about", window.location.origin))),
  )
  await expect(page).toHaveURL(/about/)
  await expect(getLinkAreas(page, "#header-video-container").filter({ visible: true })).toHaveCount(
    1,
  )
})

test("an extension's link beside the pond doesn't reload it on navigation", async ({ page }) => {
  await gotoPage(page, TEST_PAGE_URL)
  const pond = await page.locator("#pond-video").elementHandle()
  await page.evaluate(() => {
    document.querySelector("#header-video-container")?.prepend(document.createElement("a"))
  })
  await triggerAndWaitForSPANav(page, () =>
    page.evaluate(() => window.spaNavigate(new URL("/about", window.location.origin))),
  )
  await expect(page).toHaveURL(/about/)
  const isSamePond = await page
    .locator("#pond-video")
    .evaluate((element, original) => element === original, pond)
  expect(isSamePond).toBe(true)
})

test.describe("with the real video", () => {
  test.use({ stubCdnAssets: false })

  test("at Christmas, the winter pond has a transparent background", async ({ page }) => {
    test.skip(!isDesktopViewport(page), "Desktop-only test")
    // A small page, so that the video isn't competing with the test page's load
    await pinTheme(page, "christmas")
    await gotoPage(page, "http://localhost:8080/popover-fixture")

    // The top left corner is empty and the lake fills the middle of the frame
    const video = page.locator("#pond-video")
    const [corner, lake] = await video.evaluate(async (element: HTMLVideoElement) => {
      if (element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        await new Promise((resolve) => {
          element.addEventListener("loadeddata", resolve, { once: true })
        })
      }
      const { videoWidth: width, videoHeight: height } = element
      const context = new OffscreenCanvas(width, height).getContext("2d")
      if (!context) throw new Error("No 2D canvas")
      context.drawImage(element, 0, 0)
      const alphaAt = (x: number, y: number) => context.getImageData(x, y, 1, 1).data[3]
      return [alphaAt(2, 2), alphaAt(width / 2, height * 0.6)]
    })
    expect(corner).toBeLessThan(10)
    expect(lake).toBeGreaterThan(245)
  })
})

test.describe("at Christmas", () => {
  test.beforeEach(async ({ page }) => {
    await pinTheme(page, "christmas")
    await gotoPage(page, TEST_PAGE_URL)
  })

  test("the pond is wintry, also after an SPA navigation", async ({ page }) => {
    expect(await getPondUrls(page.locator("#pond-video"))).toEqual(
      pondUrls("/static/themes/christmas"),
    )
    await triggerAndWaitForSPANav(page, () =>
      page.evaluate(() => window.spaNavigate(new URL("/about", window.location.origin))),
    )
    await expect(page).toHaveURL(/about/)
    await expect
      .poll(() => getPondUrls(page.locator("#pond-video")))
      .toEqual(pondUrls("/static/themes/christmas"))
  })

  test("the summer preview keeps the summer pond", async ({ page }) => {
    await gotoPage(page, DESIGN_URL)
    const preview = page.locator('.light-mode[data-seasonal-theme="summer"] video')
    expect(await getPondUrls(preview)).toEqual(pondUrls("/static"))
  })

  test("snow falls only in the margins", async ({ page }) => {
    const { width, height } = page.viewportSize() ?? { width: 0, height: 0 }
    test.skip(width <= 1000, "Narrow pages have no snow")

    const column = await page.locator("#center-content").evaluate((content) => {
      const { x, width: columnWidth } = content.getBoundingClientRect()
      return { x, width: columnWidth }
    })
    // Leaves only the snow on the page, holding still
    await page.addStyleTag({ content: "body { visibility: hidden }" })
    await page.evaluate(() => {
      for (const animation of document.getAnimations()) animation.pause()
    })
    const center = { ...column, y: 0, height }
    const margin = { x: 0, y: 0, width: column.x, height }
    const snowyCenter = await page.screenshot({ clip: center })
    const snowyMargin = await page.screenshot({ clip: margin })

    await page.addStyleTag({
      content: "html::before, html::after { visibility: hidden }",
    })
    expect(snowyCenter.equals(await page.screenshot({ clip: center }))).toBe(true)
    expect(snowyMargin.equals(await page.screenshot({ clip: margin }))).toBe(false)
  })

  test("snow shows around the pond but not over the metadata", async ({ page }) => {
    test.skip(!isDesktopViewport(page), "Desktop-only test")

    // Solid snow, holding still, shows wherever it isn't covered
    await page.addStyleTag({
      content: `#pond-video { visibility: hidden }
        #table-of-contents { display: none } /* Can push the metadata off screen */
        html::before, html::after { animation: none !important }
        html.snowed-in::before { background: red !important }`,
    })
    // A small square a quarter of the way down the element, `inset` from its left
    const getSquare = (selector: string, inset: number) =>
      page.locator(selector).evaluate((element, left) => {
        const { x, y, height } = element.getBoundingClientRect()
        return { x: x + left, y: y + height / 4, width: 10, height: 10 }
      }, inset)
    const metadata = await getSquare("#post-statistics", 10)
    const besidePond = await getSquare("#header-video-container", 0)
    const clearMetadata = await page.screenshot({ clip: metadata })
    const clearPond = await page.screenshot({ clip: besidePond })

    await page.evaluate(() => document.documentElement.classList.add("snowed-in"))
    expect(clearMetadata.equals(await page.screenshot({ clip: metadata }))).toBe(true)
    expect(clearPond.equals(await page.screenshot({ clip: besidePond }))).toBe(false)
  })

  test("snow fades out around the sidebars' text", async ({ page }) => {
    test.skip(!isDesktopViewport(page), "Desktop-only test")

    for (const selector of ["#navbar-left h2", "#navbar-right", "#toc-title", "#toc-content"]) {
      await expect(page.locator(selector)).toHaveCSS("filter", /drop-shadow/)
    }
  })

  test("?snowfall=none stops the snow and keeps the wintry pond", async ({ page }) => {
    await gotoPage(page, `${DESIGN_URL}?snowfall=none`)
    expect(await getPondUrls(page.locator("#pond-video"))).toEqual(
      pondUrls("/static/themes/christmas"),
    )
    expect(await getSnowContent(page)).toBe("none")
    const preview = page.locator('.light-mode[data-seasonal-theme="christmas"]')
    expect(await preview.evaluate((element) => getComputedStyle(element, "::before").content)).toBe(
      "none",
    )
  })

  test("reduced motion turns the snow off", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    expect(await getSnowContent(page)).toBe("none")
  })

  test("narrow pages have no snow", async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) > 1000, "Narrow pages only")
    expect(await getSnowContent(page)).toBe("none")
  })
})
