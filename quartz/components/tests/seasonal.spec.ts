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

/** The whole site's snow, rather than a preview's. */
const SITE_SNOWFALL = "html > .snowfall"

/** Top edges, in viewport pixels, of the layers that hold the snowflakes. */
function getSnowLayerTops(page: Page): Promise<number[]> {
  return page
    .locator(`${SITE_SNOWFALL} > .snow-layer`)
    .evaluateAll((layers) => layers.map((layer) => layer.getBoundingClientRect().top))
}

/** Waits until every snow layer has its flakes. */
async function waitForSnow(page: Page): Promise<void> {
  for (const layer of ["far", "middle", "near"]) {
    await expect(page.locator(`${SITE_SNOWFALL} > .snow-${layer}`)).toHaveCSS(
      "background-image",
      /^url\(/,
    )
  }
}

/** The pond's poster and sources, and the source the browser chose. */
function getPond(page: Page): Promise<{ urls: (string | null)[]; playing: string }> {
  return page.locator("#pond-video").evaluate((video: HTMLVideoElement) => ({
    urls: [
      video.getAttribute("poster"),
      ...Array.from(video.querySelectorAll("source"), (source) => source.getAttribute("src")),
    ],
    playing: video.currentSrc,
  }))
}

function pondUrls(folder: string): string[] {
  return ["pond_frame.avif", "pond.mov", "pond.webm"].map((file) => `${folder}/${file}`)
}

const CHRISTMAS_FOLDER = "/static/themes/christmas"

test("the ordinary site has no trace of a theme", async ({ page }) => {
  await gotoPage(page, TEST_PAGE_URL)
  expect((await getPond(page)).urls).toEqual(pondUrls("/static"))
  await expect(page.locator(SITE_SNOWFALL)).toHaveCount(0)
})

test.describe("on the season's first and last days", () => {
  test.use({ pinSeasonalTheme: false })

  for (const [today, isChristmas] of [
    ["2026-12-17T12:00:00", false],
    ["2026-12-18T12:00:00", true],
    ["2027-01-01T12:00:00", true],
    ["2027-01-02T12:00:00", false],
  ] as const) {
    test(`on ${today.slice(0, 10)} the site ${isChristmas ? "shows" : "drops"} its Christmas theme`, async ({
      page,
    }) => {
      await page.clock.setFixedTime(new Date(today))
      await gotoPage(page, TEST_PAGE_URL)
      expect((await getPond(page)).urls).toEqual(
        pondUrls(isChristmas ? CHRISTMAS_FOLDER : "/static"),
      )
      await expect(page.locator(SITE_SNOWFALL)).toHaveCount(isChristmas ? 1 : 0)
    })
  }
})

for (const theme of ["light", "dark"] as const satisfies readonly Theme[]) {
  test(`the previews simulate both modes on a ${theme} page`, async ({ page }) => {
    await gotoPage(page, TEST_PAGE_URL)
    await setTheme(page, theme)

    const layerColors: string[] = []
    for (const [mode, filter] of [
      ["light", "none"],
      ["dark", "grayscale(0.5)"],
    ] as const) {
      const pane = page.locator(`.theme-preview.${mode}-mode`).first()
      await pane.scrollIntoViewIfNeeded()
      await expect(pane.locator("video")).toHaveCSS("filter", filter)
      await expect(pane.locator("video")).toHaveCSS("mix-blend-mode", "normal")

      const snow = pane.locator(".snowfall")
      await expect(snow).toHaveCount(1)
      const layer = snow.locator(".snow-far")
      await expect(layer).toHaveCSS("background-image", /^url\(/)
      await expect(layer).toHaveCSS("animation-name", "snowfall")
      layerColors.push(await layer.evaluate((element) => getComputedStyle(element).backgroundImage))
      // The snow covers its pane and nothing else
      const paneBox = await pane.evaluate(({ clientWidth, clientHeight }) => [
        clientWidth,
        clientHeight,
      ])
      expect(
        await snow.evaluate((element) => {
          const { width, height } = element.getBoundingClientRect()
          return [width, height].map(Math.round)
        }),
      ).toEqual(paneBox)
    }
    expect(new Set(layerColors).size).toBe(2)
  })
}

test("previewing a theme leaves the page around it alone", async ({ page }) => {
  await gotoPage(page, TEST_PAGE_URL)
  await expect(page.locator(".theme-preview .snowfall")).toHaveCount(2)
  await expect(page.locator(SITE_SNOWFALL)).toHaveCount(0)
  await expect(page.locator("#header-video-container")).toHaveCSS("isolation", "auto")
})

test("previews fill in after an SPA navigation", async ({ page }) => {
  await gotoPage(page, "http://localhost:8080/about")
  await triggerAndWaitForSPANav(page, () =>
    page.evaluate(() => window.spaNavigate(new URL("/test-page", window.location.origin))),
  )
  await expect(page.locator(".theme-preview .snowfall")).toHaveCount(2)
})

test.describe("Christmas", () => {
  test.beforeEach(async ({ page }) => {
    await gotoPage(page, `${TEST_PAGE_URL}?theme=christmas`)
    await expect(page.locator(SITE_SNOWFALL)).toBeAttached()
  })

  test("the winter pond plays with a transparent background", async ({ page }) => {
    test.skip(!isDesktopViewport(page), "Desktop-only test")

    const video = page.locator("#pond-video")
    await expect
      .poll(() => video.evaluate(({ readyState }: HTMLVideoElement) => readyState))
      .toBeGreaterThanOrEqual(2)
    expect((await getPond(page)).playing).toContain(CHRISTMAS_FOLDER)

    // The top left corner is empty and the lake fills the middle of the frame
    const [corner, lake] = await video.evaluate((element: HTMLVideoElement) => {
      const canvas = document.createElement("canvas")
      const { videoWidth, videoHeight } = element
      canvas.width = videoWidth
      canvas.height = videoHeight
      const context = canvas.getContext("2d")
      if (!context) throw new Error("No 2D canvas")
      context.drawImage(element, 0, 0)
      const alphaAt = (x: number, y: number) => context.getImageData(x, y, 1, 1).data[3]
      return [alphaAt(2, 2), alphaAt(videoWidth / 2, videoHeight * 0.6)]
    })
    expect(corner).toBeLessThan(10)
    expect(lake).toBeGreaterThan(245)
  })

  test("the winter pond and the snow survive an SPA navigation", async ({ page }) => {
    await triggerAndWaitForSPANav(page, () =>
      page.evaluate(() => window.spaNavigate(new URL("/about", window.location.origin))),
    )
    await expect(page).toHaveURL(/\/about/)
    expect((await getPond(page)).urls).toEqual(pondUrls(CHRISTMAS_FOLDER))
    await expect(page.locator(SITE_SNOWFALL)).toHaveCSS("position", "fixed")
  })

  test("the pond's blend mode leaves out the snow behind it", async ({ page }) => {
    await expect(page.locator("#header-video-container")).toHaveCSS("isolation", "isolate")
  })

  test("no snow falls on narrow pages", async ({ page }) => {
    test.skip(hasSnow(page), "Narrow pages only")

    await waitForSnow(page)
    await expect(page.locator(SITE_SNOWFALL)).toBeHidden()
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
          content: `body * { visibility: hidden } ${SITE_SNOWFALL}, ${SITE_SNOWFALL} * { visibility: visible }`,
        })
        await page.locator(SITE_SNOWFALL).evaluate((snowfall) => {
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
        const snowfall = page.locator(SITE_SNOWFALL)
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
            .locator(`${SITE_SNOWFALL} > .snow-layer`)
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
      await expect(page.locator(SITE_SNOWFALL)).toBeVisible()
    })

    test("starting the snow leaves the layers of the page in place", async ({ page }) => {
      await waitForSnow(page)
      await page.evaluate(() => {
        delete document.documentElement.dataset.snowfall
      })

      for (const layer of ["far", "middle", "near"]) {
        const snowLayer = page.locator(`${SITE_SNOWFALL} > .snow-${layer}`)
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
        const offset = await page.locator(`${SITE_SNOWFALL} > .snow-far`).evaluate((layer) => {
          const [animation] = layer.getAnimations()
          animation.pause()
          animation.currentTime = 1100
          return new DOMMatrix(getComputedStyle(layer).transform).m42
        })
        expect(offset).toBeCloseTo(isSmooth ? 5.5 : 5)
      })
    }

    test("the snow holds still while search is open", async ({ page }) => {
      await waitForSnow(page)
      const animated = page.locator(".snowfall, .snow-layer")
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
})
