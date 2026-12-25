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

test("the tree stands behind the pond and the lights hang in front", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  const tree = page.locator("#christmas-tree")
  const lights = page.locator("#christmas-lights")
  const pond = page.locator("#header-video-container")
  // The pond's blend mode must not mix the tree into the water.
  await expect(pond).toHaveCSS("isolation", "isolate")
  await expect(tree).toBeVisible()
  await expect(lights).toBeVisible()
  const pondBox = await pond.boundingBox()
  expect(await tree.boundingBox()).toEqual(pondBox)
  expect(await lights.boundingBox()).toEqual(pondBox)

  // All three share a stack level, so DOM order is paint order.
  const layerIds = await page
    .locator("#pond-logo > *")
    .evaluateAll((layers) => layers.map((layer) => [layer.id, getComputedStyle(layer).position]))
  expect(layerIds).toEqual([
    ["christmas-tree", "absolute"],
    ["header-video-container", "relative"],
    ["christmas-lights", "absolute"],
  ])
})

test("the tree and lights are hidden along with the pond on mobile", async ({ page }) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  await expect(page.locator("#christmas-tree")).toBeHidden()
  await expect(page.locator("#christmas-lights")).toBeHidden()
})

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

test("the decorations hold still while search is open", async ({ page }) => {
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
