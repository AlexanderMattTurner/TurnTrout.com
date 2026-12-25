import type { Page } from "@playwright/test"

import { type Theme } from "../scripts/darkmode"
import { expect, test } from "./fixtures"
import {
  gotoPage,
  isDesktopViewport,
  openSearch,
  setTheme,
  triggerAndWaitForSPANav,
} from "./visual_utils"

const TEST_PAGE_URL = "http://localhost:8080/test-page"

/** Snow falls only in the margins, which pages this narrow don't have. */
const MAX_SNOWLESS_WIDTH = 1000

function hasSnow(page: Page): boolean {
  return (page.viewportSize()?.width ?? 0) > MAX_SNOWLESS_WIDTH
}

/** Top edges, in viewport pixels, of the layers that hold the snowflakes. */
function getSnowLayerTops(page: Page): Promise<number[]> {
  return page
    .locator(".snow-layer")
    .evaluateAll((layers) => layers.map((layer) => layer.getBoundingClientRect().top))
}

/** Waits until every snow layer has its flakes. */
async function waitForSnow(page: Page): Promise<void> {
  for (const layer of ["far", "middle", "near"]) {
    await expect(page.locator(`.snow-${layer}`)).toHaveCSS("background-image", /^url\(/)
  }
}

test.beforeEach(async ({ page }) => {
  await gotoPage(page, TEST_PAGE_URL)
})

test("the winter decorations sit on top of the pond", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  const decorations = page.locator("#pond-decorations")
  const pond = page.locator("#header-video-container")
  // The pond's blend mode must not mix in the snow falling behind it.
  await expect(pond).toHaveCSS("isolation", "isolate")
  await expect(decorations).toBeVisible()
  await expect(decorations).toHaveCSS("pointer-events", "none")
  expect(await decorations.boundingBox()).toEqual(await pond.boundingBox())
  // The theme mutes the video and the art on top of it alike.
  for (const [theme, filter] of [
    ["light", "none"],
    ["dark", "grayscale(0.5)"],
  ] as const) {
    await setTheme(page, theme)
    await expect(page.locator("#pond-video")).toHaveCSS("filter", filter)
    await expect(decorations).toHaveCSS("filter", filter)
  }

  // Both share a stack level, so DOM order is paint order.
  const layerIds = await page
    .locator("#pond-logo > *")
    .evaluateAll((layers) => layers.map((layer) => [layer.id, getComputedStyle(layer).position]))
  expect(layerIds).toEqual([
    ["header-video-container", "relative"],
    ["pond-decorations", "absolute"],
  ])
})

test("the decorations are hidden along with the pond on mobile", async ({ page }) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  await expect(page.locator("#pond-decorations")).toBeHidden()
})

test("no snow falls on narrow pages", async ({ page }) => {
  test.skip(hasSnow(page), "Narrow pages only")

  await waitForSnow(page)
  await expect(page.locator("#snowfall")).toBeHidden()
})

test.describe("snow in the margins", () => {
  test.beforeEach(({ page }) => {
    test.skip(!hasSnow(page), "Wide pages only")
  })

  for (const theme of ["light", "dark"] as const satisfies readonly Theme[]) {
    test(`snow stays out of the center column in ${theme} mode`, async ({ page }) => {
      await setTheme(page, theme)
      const column = await page.locator("#center-content").evaluate((content) => {
        const { x, width } = content.getBoundingClientRect()
        return { x, width }
      })
      const height = page.viewportSize()?.height ?? 0
      const center = { x: column.x, y: 0, width: column.width, height }
      const margin = { x: 0, y: 0, width: column.x, height }

      await waitForSnow(page)
      // Leaves only the snow on the page, holding still after its fade-in.
      await page.addStyleTag({
        content: "body * { visibility: hidden } #snowfall, #snowfall * { visibility: visible }",
      })
      await page.locator("#snowfall").evaluate((snowfall) => {
        for (const animation of snowfall.getAnimations({ subtree: true })) {
          animation.pause()
          animation.currentTime = 10_000
        }
      })
      const snowyCenter = await page.screenshot({ clip: center })
      const snowyMargin = await page.screenshot({ clip: margin })

      await page.addStyleTag({ content: ".snow-layer { visibility: hidden !important }" })
      expect(snowyCenter.equals(await page.screenshot({ clip: center }))).toBe(true)
      expect(snowyMargin.equals(await page.screenshot({ clip: margin }))).toBe(false)
    })
  }

  for (const theme of ["light", "dark"] as const satisfies readonly Theme[]) {
    test(`snow falls behind the page in ${theme} mode`, async ({ page }) => {
      await setTheme(page, theme)
      const snowfall = page.locator("#snowfall")
      await waitForSnow(page)
      await expect(snowfall).toBeVisible()
      await expect(snowfall).toHaveCSS("pointer-events", "none")
      await expect(snowfall).toHaveCSS("z-index", "-1")

      const initialTops = await getSnowLayerTops(page)
      expect(initialTops).toHaveLength(3)
      await expect
        .poll(async () => {
          const tops = await getSnowLayerTops(page)
          return tops.every((top, index) => top > initialTops[index])
        })
        .toBe(true)
    })
  }

  test("reduced motion keeps the snow out of the viewport", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await waitForSnow(page)
    await expect
      .poll(() =>
        page
          .locator(".snow-layer")
          .evaluateAll((layers) =>
            layers.every((layer) => layer.getBoundingClientRect().bottom <= 0),
          ),
      )
      .toBe(true)
  })

  test("snow keeps falling after an SPA navigation", async ({ page }) => {
    await waitForSnow(page)

    await triggerAndWaitForSPANav(page, () =>
      page.evaluate(() => window.spaNavigate(new URL("/about", window.location.origin))),
    )
    await expect(page).toHaveURL(/\/about/)
    await waitForSnow(page)
    await expect(page.locator("#snowfall")).toBeVisible()
  })

  test("starting the snow leaves the layers of the page in place", async ({ page }) => {
    await waitForSnow(page)
    await page.evaluate(() => {
      delete document.documentElement.dataset.snowfall
    })

    for (const layer of ["far", "middle", "near"]) {
      const snowLayer = page.locator(`.snow-${layer}`)
      await expect(snowLayer).toHaveCSS("background-image", "none")
      await expect(snowLayer).toHaveCSS("animation-name", "snowfall")
      await expect(snowLayer).toBeVisible()
    }
  })

  for (const [mode, isSmooth] of [
    ["smooth", true],
    ["stepped", false],
  ] as const) {
    test(`${mode} snow ${isSmooth ? "glides between" : "moves by"} whole pixels`, async ({
      page,
    }) => {
      await waitForSnow(page)
      await page.evaluate((flag) => {
        document.documentElement.dataset.snowfall = flag
      }, mode)

      // Pausing at a set time makes the sampled position exact. The far layer
      // falls 5px per second.
      const offset = await page.locator(".snow-far").evaluate((layer) => {
        const [animation] = layer.getAnimations()
        animation.pause()
        animation.currentTime = 1100
        return new DOMMatrix(getComputedStyle(layer).transform).m42
      })
      expect(offset).toBeCloseTo(isSmooth ? 5.5 : 5)
    })
  }

  test("the decorations hold still while search is open", async ({ page }) => {
    await waitForSnow(page)
    const animated = page.locator("#snowfall, .snow-layer, .holiday-bulbs")
    const getPlayStates = (): Promise<string[]> =>
      animated.evaluateAll((elements) => [
        ...new Set(elements.map((element) => getComputedStyle(element).animationPlayState)),
      ])
    expect(await getPlayStates()).toEqual(["running"])

    await openSearch(page)
    await expect.poll(getPlayStates).toEqual(["paused"])

    await page.keyboard.press("Escape")
    await expect.poll(getPlayStates).toEqual(["running"])
  })
})
