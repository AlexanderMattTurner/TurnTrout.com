import { urlBarScrollTolerance } from "../constants"
import { type Theme } from "../scripts/darkmode"
import { expect, test } from "./fixtures"
import {
  clickTocTitle,
  gotoPage,
  isDesktopViewport,
  moveMouseToSafePosition,
  reloadPage,
  setTheme,
  takeRegressionScreenshot,
  triggerAndWaitForSPANav,
  WAIT_POLL_INTERVAL_MS,
} from "./visual_utils"

// The sidebar screenshots show the pond video, which comes from the CDN.
test.use({ stubCdnAssets: false })

test.beforeEach(async ({ page }) => {
  await gotoPage(page, "http://localhost:8080/test-page", "domcontentloaded")

  await page.evaluate(() => window.scrollTo(0, 0))
})

test("Clicking away closes the menu (screenshot)", async ({ page }, testInfo) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  const menuButton = page.locator("#menu-button")
  const navbarRightMenu = page.locator("#navbar-right .menu")
  await expect(menuButton).toBeVisible()

  await menuButton.click()
  await expect(navbarRightMenu).toBeVisible()
  await expect(navbarRightMenu).toHaveClass(/visible/)
  // Move mouse away
  await moveMouseToSafePosition(page)
  await takeRegressionScreenshot(page, testInfo, "visible-menu", {
    elementToScreenshot: navbarRightMenu,
  })

  const body = page.locator("body")
  await body.click()
  await expect(navbarRightMenu).toBeHidden()
  await expect(navbarRightMenu).not.toHaveClass(/visible/)
})

test("Menu button makes menu visible (screenshot)", async ({ page }, testInfo) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  const menuButton = page.locator("#menu-button")
  const navbarRightMenu = page.locator("#navbar-right .menu")

  // Test initial state
  const originalMenuButtonState = await menuButton.screenshot()
  await expect(navbarRightMenu).toBeHidden()
  await expect(navbarRightMenu).not.toHaveClass(/visible/)

  // Test opened state
  await menuButton.click()
  const openedMenuButtonState = await menuButton.screenshot()
  expect(openedMenuButtonState).not.toEqual(originalMenuButtonState)
  await expect(navbarRightMenu).toBeVisible()
  await expect(navbarRightMenu).toHaveClass(/visible/)

  // Move mouse away to avoid hover states
  await moveMouseToSafePosition(page)
  await takeRegressionScreenshot(page, testInfo, "visible-menu", {
    elementToScreenshot: navbarRightMenu,
  })

  // Test closed state
  await menuButton.click()
  await expect(navbarRightMenu).toBeHidden()
  await expect(navbarRightMenu).not.toHaveClass(/visible/)
})

for (const rootFontSize of ["16px", "20px", "24px"]) {
  test(`Open menu button is a symmetric X at ${rootFontSize} root font size`, async ({ page }) => {
    test.skip(isDesktopViewport(page), "Mobile-only test")

    await page.addStyleTag({
      content: `:root { font-size: ${rootFontSize} !important; } .bar { transition: none !important; }`,
    })
    await page.locator("#menu-button").click()

    const bars = page.locator("#menu-button .bar")
    await expect(bars.first()).toHaveClass(/\bx\b/)
    const [first, middle, last] = await bars.evaluateAll((elements) =>
      elements.map((element) => {
        const { x, y, width, height } = element.getBoundingClientRect()
        const slope = Math.sign(new DOMMatrix(getComputedStyle(element).transform).b)
        return { centerX: x + width / 2, centerY: y + height / 2, width, height, slope }
      }),
    )

    expect(middle.width).toBe(0)
    for (const arm of [first, last]) {
      expect(arm.width).toBeGreaterThan(0)
      expect(arm.width).toBeCloseTo(arm.height, 1)
      expect(arm.centerX).toBeCloseTo(middle.centerX, 1)
      expect(arm.centerY).toBeCloseTo(middle.centerY, 1)
    }
    expect(first.width).toBeCloseTo(last.width, 1)
    expect([first.slope, last.slope]).toEqual([1, -1])
  })
}

test("Pressing Escape closes the menu and returns focus to button", async ({ page }) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  const menuButton = page.locator("#menu-button")
  const navbarRightMenu = page.locator("#navbar-right .menu")

  await menuButton.click()
  await expect(navbarRightMenu).toBeVisible()
  await expect(menuButton).toHaveAttribute("aria-expanded", "true")

  await page.keyboard.press("Escape")
  await expect(navbarRightMenu).toBeHidden()
  await expect(menuButton).toHaveAttribute("aria-expanded", "false")

  // Focus should return to the hamburger button
  const focused = page.locator(":focus")
  await expect(focused).toHaveId("menu-button")
})

test("Menu button has aria-controls pointing to nav-menu", async ({ page }) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  const menuButton = page.locator("#menu-button")
  await expect(menuButton).toHaveAttribute("aria-controls", "nav-menu")

  const navMenu = page.locator("#nav-menu")
  await expect(navMenu).toBeAttached()
})

test("Can't see the menu at desktop size", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  const menuButton = page.locator("#menu-button")
  await expect(menuButton).toBeHidden()
})

// Test scrolling down, seeing the menu disappears, and then reappears when scrolling back up
test("Menu disappears when scrolling down and reappears when scrolling up", async ({ page }) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  const navbar = page.locator("#navbar")

  await expect(navbar).toBeVisible()
  await expect(navbar).not.toHaveClass(/hide-above-screen/)

  await page.evaluate(() => {
    window.scrollTo({
      top: 250,
      behavior: "instant",
    })
  })

  await expect(navbar).toHaveClass(/hide-above-screen/)
  await expect(navbar).toHaveCSS("opacity", "1")

  await page.evaluate(() => {
    window.scrollTo({
      top: 0,
      behavior: "instant",
    })
  })

  await expect(navbar).not.toHaveClass(/hide-above-screen/)
  await expect(navbar).toBeVisible()
})

test("Content behind hidden navbar is clickable on mobile", async ({ page }) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  const navbar = page.locator("#navbar")
  const leftSidebar = page.locator("#left-sidebar")

  // Navbar visible: sidebar should not intercept, navbar should intercept
  await expect(leftSidebar).toHaveCSS("pointer-events", "none")
  await expect(navbar).toHaveCSS("pointer-events", "auto")

  // Scroll down to hide navbar
  await page.evaluate(() => window.scrollTo({ top: 250, behavior: "instant" }))
  await expect(navbar).toHaveClass(/hide-above-screen/)

  // When hidden, navbar should also not intercept clicks
  await expect(navbar).toHaveCSS("pointer-events", "none")

  // Verify a link in the content area is clickable despite the sticky sidebar
  const firstVisibleLink = page.locator("article a.internal[href]").first()
  await firstVisibleLink.scrollIntoViewIfNeeded()
  const href = firstVisibleLink
  await expect(href).toHaveAttribute("href")

  const initialUrl = page.url()
  await triggerAndWaitForSPANav(page, () => firstVisibleLink.click())
  await expect(page).not.toHaveURL(initialUrl)
})

test("Menu slides out of view without fading when scrolling down", async ({ page }) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  const navbar = page.locator("#navbar")
  const sidebar = page.locator("#left-sidebar")
  await expect(navbar).toHaveCSS("opacity", "1")

  const height = (await navbar.boundingBox())?.height
  expect(height).toBeGreaterThan(0)

  // Scroll down past the 50px threshold. scrollTo dispatches a scroll event
  // which the scroll handler picks up via requestAnimationFrame. Using
  // "instant" behavior to avoid smooth-scroll timing issues across browsers.
  // Note: mouse.wheel() is not supported in mobile WebKit.
  await page.evaluate(() => window.scrollTo({ top: 200, behavior: "instant" }))

  // The bar travels a full height upward while staying opaque, so it is never
  // translucent over the article it passes. The sidebar behind it must not
  // paint a backdrop that would linger once the bar has gone.
  await expect(navbar).toHaveClass(/hide-above-screen/)
  await expect(async () => {
    const box = await navbar.boundingBox()
    expect(box?.y ?? 0).toBeLessThanOrEqual(-(height as number) + 1)
  }).toPass()
  await expect(navbar).toHaveCSS("opacity", "1")
  await expect(sidebar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
})

test("Navbar shows shadow when scrolling down (screenshot)", async ({ page }, testInfo) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  const navbar = page.locator("#navbar")

  const takeNavbarScreenshot = async (suffix: string) => {
    await expect(navbar).toBeVisible()
    const box = await navbar.boundingBox()
    test.fail(!box, "Could not find navbar")
    // skipcq: JS-0339 - box is checked for nullability above
    await takeRegressionScreenshot(page, testInfo, suffix, {
      clip: {
        // skipcq: JS-0339
        x: box!.x,
        // skipcq: JS-0339
        y: box!.y,
        // skipcq: JS-0339
        width: box!.width,
        // skipcq: JS-0339
        height: box!.height + 12,
      },
    })
  }

  await expect(navbar).not.toHaveClass(/shadow/)
  await takeNavbarScreenshot("navbar-no-shadow")

  // Scroll down slightly to trigger shadow
  await page.evaluate(() => {
    window.scrollTo({
      top: 50,
      behavior: "instant",
    })
  })

  await expect(navbar).toHaveClass(/shadow/)
  await takeNavbarScreenshot("navbar-with-shadow")

  await page.evaluate(() => {
    window.scrollTo({
      top: 0,
      behavior: "instant",
    })
  })

  await expect(navbar).not.toHaveClass(/shadow/)
})

for (const theme of ["light", "dark", "auto"]) {
  test(`Left sidebar is visible on desktop in ${theme} mode (screenshot)`, async ({
    page,
  }, testInfo) => {
    test.skip(!isDesktopViewport(page), "Desktop-only test")

    const leftSidebar = page.locator("#left-sidebar")
    await expect(leftSidebar).toBeVisible()
    await setTheme(page, theme as Theme)
    await takeRegressionScreenshot(page, testInfo, `left-sidebar-${theme}`, {
      elementToScreenshot: leftSidebar,
    })
  })
}

test("Right sidebar is visible on desktop on page load", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const sidebar = document.querySelector<HTMLElement>("#right-sidebar")
      // @ts-expect-error - test instrumentation
      window.initialSidebarDisplayStyle = sidebar
        ? window.getComputedStyle(sidebar).display
        : "not-found"
    })
  })

  // The assertion only reads a value captured at DOMContentLoaded.
  await reloadPage(page, "domcontentloaded")

  const initialDisplayStyle = await page.evaluate(() => {
    // @ts-expect-error - test instrumentation
    return window.initialSidebarDisplayStyle
  })
  expect(initialDisplayStyle).toBe("flex")
})

test("Clicking TOC title scrolls to top", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  await page.evaluate(() => window.scrollTo({ top: 500, behavior: "instant" }))
  await page.waitForFunction(
    (tolerance) => Math.abs(window.scrollY - 500) < tolerance,
    urlBarScrollTolerance,
    { polling: WAIT_POLL_INTERVAL_MS },
  )

  await clickTocTitle(page)

  await page.waitForFunction((tolerance) => window.scrollY < tolerance, urlBarScrollTolerance, {
    polling: WAIT_POLL_INTERVAL_MS,
  })
})

test("Random post link is visible on desktop", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  await expect(page.locator("#random-post-link")).toBeVisible()
})

test("Random post link is visible in mobile hamburger menu", async ({ page }) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  await page.locator("#menu-button").click()
  await expect(page.locator("#random-post-link")).toBeVisible()
})

test("Random post link navigates to a different page on desktop", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  const initialUrl = page.url()
  await triggerAndWaitForSPANav(page, () => page.locator("#random-post-link").click())
  await expect(page).not.toHaveURL(initialUrl)
})

test("Random post link navigates to a different page on mobile", async ({ page }) => {
  test.skip(isDesktopViewport(page), "Mobile-only test")

  await page.locator("#menu-button").click()
  const initialUrl = page.url()
  await triggerAndWaitForSPANav(page, () => page.locator("#random-post-link").click())
  await expect(page).not.toHaveURL(initialUrl)
})
