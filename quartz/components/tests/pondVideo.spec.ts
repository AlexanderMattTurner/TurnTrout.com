import { errors, type Locator, type Page } from "@playwright/test"

import { simpleConstants } from "../constants"
import { expect, test } from "./fixtures"
import {
  gotoPage,
  isDesktopViewport,
  reloadPage,
  triggerAndWaitForSPANav,
  WAIT_POLL_INTERVAL_MS,
} from "./visual_utils"

const { pondVideoId } = simpleConstants

// These tests exercise real video playback (readyState, currentTime), which
// requires the actual pond video bytes from the CDN.
test.use({ stubCdnAssets: false })

interface VideoElements {
  video: Locator
  autoplayToggle: Locator
  playIcon: Locator
  pauseIcon: Locator
}

function getVideoElements(page: Page): VideoElements {
  return {
    video: page.locator(`video#${pondVideoId}`),
    autoplayToggle: page.locator("#video-toggle"),
    playIcon: page.locator("#play-icon"),
    pauseIcon: page.locator("#pause-icon"),
  }
}

function isPaused(video: Locator): Promise<boolean> {
  return video.evaluate((videoElement: HTMLVideoElement) => videoElement.paused)
}

// WebKit's decode pipeline can stall at readyState HAVE_METADATA after play()
// is requested: the file is fully downloaded but currentTime never advances and
// no error surfaces. Re-issuing play() unsticks it, so playback is awaited in
// bounded windows with a play() retry between them. The full retry budget
// (attempts × timeout) must leave room for the pause-point and post-navigation waits
// inside the tightest caller's test timeout (60s in the refresh test).
const VIDEO_PLAYBACK_ATTEMPT_TIMEOUT_MS = 10_000
const VIDEO_PLAYBACK_MAX_ATTEMPTS = 3

async function ensureVideoPlaying(videoElements: VideoElements): Promise<void> {
  const { video } = videoElements

  // If video is paused, click toggle to enable autoplay
  const isCurrentlyPaused = await isPaused(video)
  if (isCurrentlyPaused) {
    await videoElements.autoplayToggle.click()
  }

  // Wait for video to actually be playing (not just !paused, but actively playing)
  for (let attempt = 1; attempt <= VIDEO_PLAYBACK_MAX_ATTEMPTS; attempt++) {
    try {
      await video.page().waitForFunction(
        (id: string) => {
          const videoElement = document.querySelector<HTMLVideoElement>(`#${id}`)
          return (
            videoElement &&
            !videoElement.paused &&
            videoElement.readyState >= 3 &&
            videoElement.currentTime > 0
          )
        },
        pondVideoId,
        { timeout: VIDEO_PLAYBACK_ATTEMPT_TIMEOUT_MS, polling: WAIT_POLL_INTERVAL_MS },
      )
      break
    } catch (error) {
      // Only a stalled wait is recoverable; a crashed page or destroyed
      // execution context must fail loudly and immediately.
      if (!(error instanceof errors.TimeoutError) || attempt === VIDEO_PLAYBACK_MAX_ATTEMPTS) {
        throw error
      }
      await video.evaluate((videoElement: HTMLVideoElement) => {
        videoElement.play().catch(() => {
          // Retried on the next attempt below.
        })
      })
    }
  }

  // Wait for enough data to play through to the end (HAVE_ENOUGH_DATA = 4).
  // readyState >= 3 (canplay) is insufficient for seeking: Safari may only
  // have a few hundred ms buffered at that point.  canplaythrough guarantees
  // the browser has enough data to seek to any position without stalling.
  // This must come AFTER playback starts: WebKit suspends buffering of
  // paused muted videos once it reaches canplay, so a paused element can
  // sit below HAVE_ENOUGH_DATA indefinitely — only an active playback
  // request forces the remaining fetch through.
  await video.evaluate((videoElement: HTMLVideoElement) => {
    if (videoElement.readyState < 4) {
      return new Promise<void>((resolve, reject) => {
        const deadline = setTimeout(() => {
          reject(
            new Error(
              `canplaythrough not reached: readyState=${videoElement.readyState}, paused=${videoElement.paused}, currentTime=${videoElement.currentTime}`,
            ),
          )
        }, 15_000)
        videoElement.addEventListener(
          "canplaythrough",
          () => {
            clearTimeout(deadline)
            resolve()
          },
          { once: true },
        )
      })
    }
    return undefined
  })
}

// Playhead position the timestamp tests pause at. It must sit well past the
// 0.5s tolerance of getTimestampAfterNavigation, so a restore that leaves the
// playhead at 0 cannot pass.
const minPreservedTimestamp = 1.5

/**
 * Prepares a paused video at a known non-zero timestamp for tests that verify
 * timestamp preservation. Playback, not a seek, carries the playhead to the
 * pause point: WebKit on macOS CI can leave a seek on the playing video
 * pending indefinitely, with no `seeked` event even when the target is
 * buffered.
 *
 * @param videoElements - The video element locators
 * @returns The timestamp the video is paused at (for comparison in tests)
 */
async function setupVideoForTimestampTest(videoElements: VideoElements): Promise<number> {
  await ensureVideoPlaying(videoElements)

  const { video } = videoElements

  // The video loops every few seconds, so the page clicks the toggle in the same
  // step that sees it pass the minimum, and reports where the pause took effect.
  const pausedAt = await video.page().waitForFunction(
    ([id, minTimestamp]) => {
      const videoElement = document.querySelector<HTMLVideoElement>(`#${id}`)
      if (!videoElement || videoElement.currentTime < minTimestamp) return false
      document.getElementById("video-toggle")?.click()
      // Trigger timeupdate to ensure sessionStorage is saved
      videoElement.dispatchEvent(new Event("timeupdate"))
      return videoElement.currentTime
    },
    [pondVideoId, minPreservedTimestamp] as const,
    { timeout: VIDEO_PLAYBACK_ATTEMPT_TIMEOUT_MS, polling: WAIT_POLL_INTERVAL_MS },
  )
  await expect(isPaused(video)).resolves.toBe(true)

  const timestamp = Number(await pausedAt.jsonValue())
  expect(timestamp).toBeGreaterThanOrEqual(minPreservedTimestamp)

  return timestamp
}

// The pond video is on every page. The fixture page has no media of its own to
// compete with the video for the CI runner's CPU.
test.beforeEach(async ({ page }) => {
  await gotoPage(page, "http://localhost:8080/popover-fixture", "domcontentloaded")
})

test("Video toggle button is visible and functional", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  const { autoplayToggle, playIcon, pauseIcon } = getVideoElements(page)

  await expect(autoplayToggle).toBeVisible()
  await expect(playIcon).toBeVisible()
  await expect(pauseIcon).toBeHidden()
  await expect(autoplayToggle).toHaveAttribute("aria-label", "Enable video autoplay")
})

test("Video toggle changes autoplay behavior", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  const { video, autoplayToggle, playIcon, pauseIcon } = getVideoElements(page)

  await expect(video).toBeVisible()
  await expect(playIcon).toBeVisible()
  await expect(pauseIcon).toBeHidden()

  await autoplayToggle.click()

  // Video should play and icons should switch
  await page.waitForFunction(
    (id) => {
      const videoElement = document.querySelector<HTMLVideoElement>(`#${id}`)
      return videoElement && !videoElement.paused && videoElement.readyState >= 3
    },
    pondVideoId,
    { polling: WAIT_POLL_INTERVAL_MS },
  )
  await expect(pauseIcon).toBeVisible()
  await expect(playIcon).toBeHidden()
  await expect(autoplayToggle).toHaveAttribute("aria-label", "Disable video autoplay")

  await autoplayToggle.click()

  await page.waitForFunction(
    (id) => document.querySelector<HTMLVideoElement>(`#${id}`)?.paused,
    pondVideoId,
    { polling: WAIT_POLL_INTERVAL_MS },
  )
  await expect(playIcon).toBeVisible()
  await expect(pauseIcon).toBeHidden()
  await expect(autoplayToggle).toHaveAttribute("aria-label", "Enable video autoplay")
})

test("Video autoplay preference persists across page reloads", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")
  // Video decode after a fresh reload competes with other parallel Playwright
  // workers for CPU, so a contended CI runner can leave readyState at 0 well
  // past a tight deadline even though the video eventually buffers.
  test.slow()

  const { video, autoplayToggle, playIcon, pauseIcon } = getVideoElements(page)

  await autoplayToggle.click()
  await expect(pauseIcon).toBeVisible()
  await expect(playIcon).toBeHidden()

  // Video readiness is awaited explicitly below, so the reload only needs the
  // DOM and its deferred scripts.
  await reloadPage(page, "domcontentloaded")

  await expect(pauseIcon).toBeVisible()
  await expect(playIcon).toBeHidden()
  await expect(autoplayToggle).toHaveAttribute("aria-label", "Disable video autoplay")

  // Wait for video to have enough data loaded, then verify it starts playing.
  // Safari can report readyState=4 and paused=false before currentTime advances,
  // so use timeupdate (which fires on every frame) without { once: true }.
  await video.evaluate((videoElement: HTMLVideoElement) => {
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(
          new Error(
            `Video failed to reach playable state: readyState=${videoElement.readyState}, paused=${videoElement.paused}, currentTime=${videoElement.currentTime}`,
          ),
        )
      }, 30_000)

      const checkPlayable = () => {
        if (videoElement.readyState >= 3 && !videoElement.paused && videoElement.currentTime > 0) {
          clearTimeout(timeout)
          videoElement.removeEventListener("timeupdate", checkPlayable)
          resolve()
        }
      }

      if (videoElement.readyState >= 3 && !videoElement.paused && videoElement.currentTime > 0) {
        clearTimeout(timeout)
        resolve()
      } else {
        // Use timeupdate without once — it fires each frame, giving us
        // repeated chances to check currentTime after it advances.
        videoElement.addEventListener("timeupdate", checkPlayable)
        videoElement.addEventListener("canplay", checkPlayable, { once: true })
        videoElement.addEventListener("playing", checkPlayable, { once: true })
      }
    })
  })
  await expect(isPaused(video)).resolves.toBe(false)
})

test("A stalled video is asked to play until it moves", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  const { video, autoplayToggle } = getVideoElements(page)
  // Playback starts but the playhead stays at 0, as in WebKit's stalls
  await video.evaluate((videoElement: HTMLVideoElement) => {
    videoElement.dataset.playCalls = "0"
    videoElement.play = () => {
      videoElement.dataset.playCalls = String(Number(videoElement.dataset.playCalls) + 1)
      return Promise.resolve()
    }
    Object.defineProperty(videoElement, "paused", { value: false })
    Object.defineProperty(videoElement, "currentTime", { value: 0, configurable: true })
  })
  const getPlayCalls = async () => Number(await video.getAttribute("data-play-calls"))

  // An installed clock keeps running. Once paused, only runFor() moves it.
  await page.clock.install({ time: 0 })
  await page.clock.pauseAt(60 * 60 * 1000)
  await autoplayToggle.click()
  await page.clock.runFor(30_000)
  const callsWhileStalled = await getPlayCalls()
  await page.clock.runFor(30_000)
  const callsAfterLongerStall = await getPlayCalls()
  expect(callsAfterLongerStall).toBeGreaterThan(callsWhileStalled)

  await video.evaluate((videoElement) => {
    Object.defineProperty(videoElement, "currentTime", { value: 1 })
  })
  await page.clock.runFor(30_000)
  expect(await getPlayCalls()).toBe(callsAfterLongerStall)
})

test("Video autoplay works correctly after SPA navigation", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  const { video, autoplayToggle } = getVideoElements(page)

  await autoplayToggle.click()
  // The pond video only begins loading when play() runs (the click above), so
  // assert on actual playback — the playhead advancing — rather than look-ahead
  // buffer depth. currentTime > 0 confirms autoplay works as soon as the first
  // frame renders, independent of how long the CDN takes to buffer future data
  // (readyState >= 3), which under CI contention can lag far behind playback.
  await page.waitForFunction(
    (id) => {
      const videoElement = document.querySelector<HTMLVideoElement>(`#${id}`)
      return videoElement && !videoElement.paused && videoElement.currentTime > 0
    },
    pondVideoId,
    { polling: WAIT_POLL_INTERVAL_MS },
  )

  await page.evaluate(() => window.spaNavigate(new URL("/design", window.location.origin)))
  await expect(page).toHaveURL(/\/design/)

  // Setting should persist and video should still be playing
  await expect(isPaused(video)).resolves.toBe(false)

  await autoplayToggle.click()
  await page.waitForFunction(
    (id) => document.querySelector<HTMLVideoElement>(`#${id}`)?.paused,
    pondVideoId,
    { polling: WAIT_POLL_INTERVAL_MS },
  )
})

async function getTimestampAfterNavigation(page: Page, expectedTimestamp: number): Promise<number> {
  // The muted navbar video can autoplay from 0 before the sessionStorage
  // restore applies, so a bare "currentTime > 0" can sample the pre-restore
  // playhead. Wait until the playhead is within the assertion's tolerance of
  // the saved timestamp; a restore that never applies hits the timeout and
  // fails loudly.
  const handle = await page.waitForFunction(
    ({ id, expected }) => {
      const videoEl = document.querySelector<HTMLVideoElement>(`#${id}`)
      return videoEl && Math.abs(videoEl.currentTime - expected) < 0.5 ? videoEl.currentTime : null
    },
    { id: pondVideoId, expected: expectedTimestamp },
    { timeout: 45_000, polling: WAIT_POLL_INTERVAL_MS },
  )
  return (await handle.jsonValue()) as number
}

test("Video timestamp is preserved during SPA navigation", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")

  const videoElements = getVideoElements(page)
  const timestampBeforeNavigation = await setupVideoForTimestampTest(videoElements)

  const localLink = page.locator("a:not(.skip-to-content)").first()
  await triggerAndWaitForSPANav(page, () => localLink.click())

  const timestampAfterNavigation = await getTimestampAfterNavigation(
    page,
    timestampBeforeNavigation,
  )
  expect(timestampAfterNavigation).toBeCloseTo(timestampBeforeNavigation, 0)
})

test("Video timestamp is preserved during refresh", async ({ page }) => {
  test.skip(!isDesktopViewport(page), "Desktop-only test")
  // reloadPage + video timestamp restoration can exceed the default 30s in Firefox
  test.setTimeout(60_000)

  const videoElements = getVideoElements(page)
  const timestampBeforeRefresh = await setupVideoForTimestampTest(videoElements)

  await reloadPage(page)

  const timestampAfterRefresh = await getTimestampAfterNavigation(page, timestampBeforeRefresh)
  expect(timestampAfterRefresh).toBeCloseTo(timestampBeforeRefresh, 0)
})
