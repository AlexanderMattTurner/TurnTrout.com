import { autoplayStorageKey, pondVideoId, sessionStoragePondVideoKey } from "../constants"
import { setupDarkMode } from "./darkmode"
import { setupHamburgerMenu } from "./hamburgerMenu"
import { setupRandomPostLink } from "./randomPost"
import { setupScrollHandler } from "./scrollHandler"
import { setupSearch } from "./search"

const VIDEO_TOGGLE_ID = "video-toggle"
const VIDEO_WATCHDOG_INTERVAL_MS = 500
// How long Firefox gets to finish source selection before a stalled loader is kicked.
const VIDEO_LOAD_KICK_DELAY_MS = 200
// A seek is close enough when the playhead lands within this many seconds of
// the target. Kept under the 0.5s tolerance the timestamp tests assert.
const SEEK_LANDING_TOLERANCE_S = 0.4
// WebKit can report a buffered range covering the target yet still clamp the
// applied seek, so the retry loop is bounded rather than trusting the buffer.
const MAX_SEEK_ATTEMPTS = 5

/** Autoplay is off unless the reader has turned it on. */
function getAutoplayEnabled(): boolean {
  return localStorage.getItem(autoplayStorageKey) === "true"
}

/**
 * Plays the video, re-issuing play() until the playhead advances: WebKit's
 * decode pipeline can accept a play() request, report no error, yet stay
 * frozen at 0. A stall can outlast any fixed number of retries on a busy
 * machine, so they go on until the playhead advances or the reader turns
 * autoplay off or pauses.
 */
function playVideoWithWatchdog(videoElement: HTMLVideoElement): void {
  videoElement.play().catch((error: Error) => {
    console.debug("[playVideoWithWatchdog] Play failed:", error)
  })
  setTimeout(() => {
    if (!getAutoplayEnabled() || videoElement.paused || videoElement.currentTime > 0) return
    playVideoWithWatchdog(videoElement)
  }, VIDEO_WATCHDOG_INTERVAL_MS)
}

/** Syncs the toggle's label and icon with the autoplay preference. */
function updatePlayPauseButton(): void {
  const button = document.getElementById(VIDEO_TOGGLE_ID)
  if (!button) return

  const autoplayEnabled = getAutoplayEnabled()
  button.setAttribute(
    "aria-label",
    autoplayEnabled ? "Disable video autoplay" : "Enable video autoplay",
  )

  // These custom properties control which icon is visible.
  const rootStyle = document.documentElement.style
  rootStyle.setProperty("--video-play-display", autoplayEnabled ? "none" : "block")
  rootStyle.setProperty("--video-pause-display", autoplayEnabled ? "block" : "none")
}

/** Flips the stored autoplay preference and plays or pauses the pond video to match. */
function handleVideoToggle(): void {
  const autoplayEnabled = getAutoplayEnabled()
  localStorage.setItem(autoplayStorageKey, (!autoplayEnabled).toString())
  updatePlayPauseButton()

  const videoElement = document.getElementById(pondVideoId) as HTMLVideoElement | null
  if (!videoElement) return

  if (autoplayEnabled) {
    videoElement.pause()
  } else {
    playVideoWithWatchdog(videoElement)
  }
}

/** Wires the autoplay toggle button. */
function setupAutoplayToggle(): void {
  const button = document.getElementById(VIDEO_TOGGLE_ID)
  if (!button) return

  // The button survives SPA navigation, so any previous listener is removed first.
  button.removeEventListener("click", handleVideoToggle)
  button.addEventListener("click", handleVideoToggle)
  updatePlayPauseButton()
}

function isTimestampBuffered(videoElement: HTMLVideoElement, target: number): boolean {
  const { buffered } = videoElement
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= target && target <= buffered.end(i)) return true
  }
  return false
}

function seekLanded(videoElement: HTMLVideoElement, target: number): boolean {
  return Math.abs(videoElement.currentTime - target) <= SEEK_LANDING_TOLERANCE_S
}

/**
 * Seeks a paused video to `target` without playing it, so visual snapshots
 * stay stable. Browsers that honor an in-buffer seek land immediately. WebKit
 * instead clamps a seek past the buffered range back to 0 and only applies a
 * paused seek after a play/pause nudge, so this retries as the buffer fills.
 * The retries stop the moment the playhead lands, so a later autoplay or loop
 * restart can't drag it back to the restored position.
 */
function restorePausedTimestamp(videoElement: HTMLVideoElement, target: number): void {
  videoElement.currentTime = target
  if (seekLanded(videoElement, target)) return

  const retries = new AbortController()
  const { signal } = retries

  let attempts = 0
  const applySeek = () => {
    if (seekLanded(videoElement, target) || attempts >= MAX_SEEK_ATTEMPTS) {
      retries.abort()
      return
    }
    if (!isTimestampBuffered(videoElement, target)) return
    attempts += 1
    videoElement.currentTime = target
    videoElement
      .play()
      .then(() => videoElement.pause())
      .catch((error: Error) => {
        // AbortError is expected when pause() interrupts the play() request;
        // anything else is a real playback failure worth surfacing.
        if (error.name !== "AbortError") {
          console.debug("[restorePausedTimestamp] Nudge play failed:", error)
        }
      })
  }

  videoElement.addEventListener("progress", applySeek, { signal })
  videoElement.addEventListener("canplay", applySeek, { signal })
  videoElement.addEventListener("seeked", applySeek, { signal })

  // A paused, autoplay-off video may stall at HAVE_METADATA without buffering to
  // the target; force loading so the events above can fire.
  if (videoElement.networkState !== HTMLMediaElement.NETWORK_LOADING) {
    videoElement.load()
  }
}

/**
 * Runs `onReady` once the video has metadata, which is enough to set
 * `currentTime`. Listens for several events because Safari may not reliably
 * fire the later ones after a page refresh. With `forceLoading`, also restarts
 * a loader that has stalled before fetching metadata.
 */
function whenVideoHasMetadata(
  videoElement: HTMLVideoElement,
  onReady: () => void,
  { forceLoading }: { forceLoading: boolean },
): void {
  if (videoElement.readyState >= HTMLMediaElement.HAVE_METADATA) {
    onReady()
    return
  }

  let ready = false
  const readyOnce = () => {
    if (ready) return
    ready = true
    onReady()
  }
  for (const eventName of ["loadedmetadata", "loadeddata", "canplay"]) {
    videoElement.addEventListener(eventName, readyOnce, { once: true })
  }

  // Safari/WebKit may not eagerly load video metadata after a full page reload
  // when autoplay is disabled, despite preload="auto"; load() makes the events
  // above fire. But load() while Firefox is mid-source-selection (iterating
  // hvc1→webm fallbacks) aborts that chain, so a kick during a load in progress
  // waits for Firefox to finish while still unblocking Safari's stalled loader.
  if (!forceLoading) return
  if (videoElement.networkState !== HTMLMediaElement.NETWORK_LOADING) {
    videoElement.load()
    return
  }
  setTimeout(() => {
    if (!ready && videoElement.readyState < HTMLMediaElement.HAVE_METADATA) {
      videoElement.load()
    }
  }, VIDEO_LOAD_KICK_DELAY_MS)
}

/**
 * Restores the pond video's saved position and keeps saving it. Runs once per
 * document load: SPA navigation keeps the `<video>` element (see spa.inline.ts),
 * so these listeners live as long as the document.
 */
function setupPondVideo(): void {
  const videoElement = document.getElementById(pondVideoId) as HTMLVideoElement | null
  if (!videoElement) return

  const savedTime = parseFloat(sessionStorage.getItem(sessionStoragePondVideoKey) ?? "")
  const hasSavedTime = !Number.isNaN(savedTime)
  const autoplayEnabled = getAutoplayEnabled()

  const restoreVideoState = () => {
    if (autoplayEnabled) {
      // Restore the timestamp first (safe while paused), then resume playback.
      if (hasSavedTime) {
        videoElement.currentTime = savedTime
      }
      playVideoWithWatchdog(videoElement)
    } else if (savedTime > 0) {
      // Only non-zero positions are restored: seeking to 0 needs no
      // buffer-aware restore, whose play/pause nudge briefly advances the video
      // (breaking visual tests).
      restorePausedTimestamp(videoElement, savedTime)
    }
  }

  whenVideoHasMetadata(videoElement, restoreVideoState, {
    forceLoading: hasSavedTime && !autoplayEnabled,
  })

  const saveTimestamp = () => {
    sessionStorage.setItem(sessionStoragePondVideoKey, videoElement.currentTime.toString())
  }
  window.addEventListener("beforeunload", saveTimestamp)
  window.addEventListener("pagehide", saveTimestamp)
  videoElement.addEventListener("timeupdate", saveTimestamp)
}

// Once per document load.
setupDarkMode()
setupHamburgerMenu()
setupSearch()
setupScrollHandler()
setupPondVideo()
setupAutoplayToggle()
setupRandomPostLink()

// Again on every page. Each replaces the listeners it attached before.
document.addEventListener("nav", () => {
  setupHamburgerMenu()
  setupAutoplayToggle()
})
