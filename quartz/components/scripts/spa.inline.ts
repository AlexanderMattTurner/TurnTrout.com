// Handles navigation between pages without full page reloads.

// @ts-expect-error: micromorph types not properly exported with bundler resolution
import micromorph from "micromorph"
import { escape } from "validator"

import { type SpaNavigateOptions } from "../../../globals"
import { type FullSlug, getFullSlug, normalizeRelativeURLs } from "../../util/path"
import {
  debounceWaitMs,
  instantScrollRestoreKey,
  sessionStoragePondVideoKey,
  simpleConstants,
} from "../constants"
import { debounce } from "./component_script_utils"
import { isPrinting } from "./printState"
import {
  extractMetaRefreshUrl,
  getNavigationOpts,
  handleNavigationScroll,
  isLocalUrl,
  saveScrollToLocalStorage,
  scrollToUrlTarget,
  updateHeadElements,
} from "./spa_utils"

const { pondVideoId, spaFetchTimeoutMs } = simpleConstants

// SPA accessibility announcement for screen readers
const announcer = document.createElement("route-announcer")

let lastKnownPathname = window.location.pathname

/** The current scroll position, rounded to an integer. */
function getScrollPosition(): number {
  return Math.round(window.scrollY)
}

/**
 * Records `scroll` in the current history entry, and in sessionStorage for
 * reloads where Firefox drops history.state.
 */
function saveScrollToHistory(scroll: number): void {
  history.replaceState({ ...history.state, scroll }, "")
  sessionStorage.setItem(instantScrollRestoreKey, scroll.toString())
}

const updateScrollState = debounce(() => {
  if (isPrinting()) return

  const currentScroll = getScrollPosition()
  console.debug(
    `[updateScrollState] replaceState scroll: ${currentScroll}, current state:`,
    history.state,
  )
  saveScrollToHistory(currentScroll)
  saveScrollToLocalStorage(window.location.pathname, currentScroll)
}, debounceWaitMs)

/** Dispatches the `nav` CustomEvent so listeners can react to client-side navigation. */
function dispatchNavEvent(url: FullSlug) {
  const event: CustomEventMap["nav"] = new CustomEvent("nav", { detail: { url } })
  document.dispatchEvent(event)
}

/**
 * Strips every non-video sibling of the pond video in both the live page and
 * the incoming one, so micromorph compares them positionally as [video] vs
 * [video] and MODIFIES (keeps) the loaded element. Otherwise whitespace text
 * nodes or extension-injected elements cause a position mismatch that
 * REPLACEs the video, losing its readyState/currentTime.
 */
function isolatePondVideo(html: Document): void {
  const videoElement = document.getElementById(pondVideoId)
  if (!videoElement?.parentElement) return

  const containerId = videoElement.parentElement.id
  for (const root of [document, html]) {
    const container = root.getElementById(containerId)
    const video = container?.querySelector(`#${pondVideoId}`)
    if (!container || !video) continue
    Array.from(container.childNodes).forEach((node) => {
      if (node !== video) container.removeChild(node)
    })
  }
}

/** Morphs the parsed page into the live document and announces its title. */
async function updatePage(html: Document, url: URL): Promise<void> {
  normalizeRelativeURLs(html, url)

  const title =
    html.querySelector("title")?.textContent ??
    html.querySelector("h1")?.textContent ??
    url.pathname

  if (announcer.textContent !== title) {
    announcer.textContent = title
  }
  announcer.dataset.persist = ""
  // Append announcer to the *new* body; micromorph merges it into the existing DOM.
  html.body.appendChild(announcer)

  isolatePondVideo(html)

  console.debug(`[updatePage] Starting DOM update for ${url.pathname}`)
  try {
    // Only morph the body to preserve data-spa-preserve elements in head
    await micromorph(document.body, html.body)
    // Update head elements AFTER morphing to ensure browser recognizes changes
    // This is especially important for Safari/Firefox which cache head state
    updateHeadElements(html)
    console.debug(`[updatePage] DOM update finished for ${url.pathname}`)
  } catch (e) {
    console.error(`[updatePage] DOM update error for ${url.pathname}:`, e)
  }
}

/**
 * Fetches `url` as HTML. On a failed, timed-out, or non-HTML response, falls
 * back to a full page load and returns null.
 */
async function fetchHtml(url: URL): Promise<string | null> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), spaFetchTimeoutMs)

  try {
    const res = await fetch(url.toString(), { signal: controller.signal })
    clearTimeout(timeoutId)
    const contentType = res.headers.get("content-type")
    if (res.ok && contentType?.startsWith("text/html")) {
      return await res.text()
    }

    const sanitizedContentType = contentType ? escape(contentType) : "unknown"
    const sanitizedResponseStatus = res.status ? escape(res.status.toString()) : "unknown"
    console.warn(
      `[fetchContent] Fetch failed or non-HTML. Status: ${sanitizedResponseStatus}, Type: ${sanitizedContentType}. Triggering fallback.`,
    )
  } catch (e) {
    clearTimeout(timeoutId)
    console.error(`[fetchContent] Fetch error for ${url.toString()}:`, e)
  }
  window.location.href = url.toString()
  return null
}

interface FetchedPage {
  content: string
  finalUrl: URL
}

/**
 * Follows a fetched page's meta refresh to `target`. An off-origin target
 * gets a full browser navigation instead, so cross-origin content never
 * enters the in-place DOM morph. Returns null after any fallback.
 */
async function followMetaRefresh(target: string, fromUrl: URL): Promise<FetchedPage | null> {
  let redirectUrl: URL
  try {
    redirectUrl = new URL(target, fromUrl)
  } catch (e) {
    console.error(
      `[handleRedirect] Error processing meta refresh from ${fromUrl.pathname} to ${target}:`,
      e,
    )
    window.location.href = fromUrl.toString()
    return null
  }

  if (!isLocalUrl(redirectUrl.href)) {
    window.location.href = redirectUrl.toString()
    return null
  }

  const content = await fetchHtml(redirectUrl)
  if (content === null) {
    console.warn(
      `[handleRedirect] Failed to fetch redirect target ${redirectUrl.toString()}. Propagating fallback.`,
    )
    return null
  }
  return { content, finalUrl: redirectUrl }
}

/** Removes any rendered popover elements from the page. */
function removePopovers() {
  const existingPopovers = document.querySelectorAll(".popover")
  existingPopovers.forEach((popover) => popover.remove())
}

/**
 * Fetches `url`, following a meta refresh if the page has one. Returns null
 * once a fallback full page load has been triggered.
 */
async function fetchAndProcessContent(url: URL): Promise<FetchedPage | null> {
  const content = await fetchHtml(url)
  if (content === null) return null

  const redirectTarget = extractMetaRefreshUrl(content)
  if (!redirectTarget) return { content, finalUrl: url }
  return followMetaRefresh(redirectTarget, url)
}

/**
 * Parses `htmlContent` and morphs it into the page. On failure, falls back to
 * a full load of `originalUrl` and returns false.
 */
async function updateDOM(htmlContent: string, originalUrl: URL): Promise<boolean> {
  const html = new DOMParser().parseFromString(htmlContent, "text/html")

  console.debug(`[updateDOM] Calling updatePage for ${originalUrl.pathname}`)
  try {
    await updatePage(html, originalUrl)
    console.debug(`[updateDOM] updatePage finished for ${originalUrl.pathname}`)
    return true
  } catch (e) {
    console.error(`[updateDOM] Error during updatePage for ${originalUrl.pathname}:`, e)
    window.location.href = originalUrl.toString()
    return false
  }
}

/**
 * Fetches `url` and morphs it into the page. Returns the URL the content came
 * from (after any meta refresh), or null once a fallback full load has begun.
 */
async function loadPage(url: URL): Promise<URL | null> {
  const fetched = await fetchAndProcessContent(url)
  if (!fetched) return null
  if (!(await updateDOM(fetched.content, url))) return null
  return fetched.finalUrl
}

/**
 * Handles navigation triggered by clicking a link or programmatic call.
 * Updates history, maybe fetches new content, updates DOM, and handles scrolling.
 */
async function navigate(url: URL, opts?: SpaNavigateOptions): Promise<void> {
  removePopovers()

  // Save video timestamp before DOM morph so it survives navigation.
  // The timeupdate listener in navbar.inline.ts saves periodically, but if the
  // video is paused the last saved value may be stale.
  const videoElement = document.getElementById(pondVideoId) as HTMLVideoElement | null
  if (videoElement) {
    sessionStorage.setItem(sessionStoragePondVideoKey, videoElement.currentTime.toString())
  }

  // Persist the scroll position in the *existing* history entry so that
  // navigating back restores it (e.g. top-of-page before an in-page anchor).
  saveScrollToHistory(getScrollPosition())

  // The new entry starts without a scroll position; `updateScrollState`
  // records one after any subsequent scrolling.
  if (url.toString() !== window.location.href) {
    history.pushState({}, "", url)
  }

  let finalUrl = url
  if (opts?.fetch ?? true) {
    const loadedUrl = await loadPage(url)
    if (!loadedUrl) return
    finalUrl = loadedUrl
    lastKnownPathname = finalUrl.pathname
  }

  // Scroll *after* the DOM update, based on the final URL
  handleNavigationScroll(finalUrl, opts)
  dispatchNavEvent(getFullSlug(window))
}
window.spaNavigate = navigate

/**
 * Restores the scroll position saved in history state, else scrolls to the
 * URL hash.
 */
function restoreScrollPosition(targetUrl: URL): void {
  // Some browsers may deliver null event.state on popstate in headless/mobile modes.
  // Use history.state as the source of truth.
  const historyState = history.state as { scroll?: number } | null | undefined
  const scrollTarget = historyState?.scroll

  if (typeof scrollTarget === "number") {
    console.debug(`[restoreScrollPosition] Restoring scroll from state: ${scrollTarget}`)
    window.scrollTo({ top: scrollTarget, behavior: "instant" })

    // Safari/WebKit fires its own native hash-scroll after our restoration when
    // the URL contains a hash, overriding the saved position. Monitor for drift
    // and re-apply for several frames to win the race.
    if (targetUrl.hash) {
      guardScrollAgainstHashDrift(scrollTarget)
    }
  } else if (targetUrl.hash) {
    console.debug(`[restoreScrollPosition] Scrolling to hash: ${targetUrl.hash}`)
    scrollToUrlTarget(targetUrl.hash)
  }
}

/**
 * Monitors scroll position for a number of frames and corrects any drift caused
 * by the browser's native hash-scroll overriding our programmatic restoration.
 * Cancels immediately if the user interacts (wheel/touch/pointer/key).
 */
function guardScrollAgainstHashDrift(targetPos: number): void {
  let frameCount = 0
  const MAX_FRAMES = 60
  let cancelled = false

  const cancelEvents = ["wheel", "touchstart", "pointerdown", "keydown"] as const

  const cancel = () => {
    cancelled = true
    for (const event of cancelEvents) {
      window.removeEventListener(event, cancel)
    }
  }
  for (const event of cancelEvents) {
    window.addEventListener(event, cancel, { passive: true, once: true })
  }

  const monitor = () => {
    if (cancelled || frameCount >= MAX_FRAMES) {
      cancel()
      return
    }
    if (Math.abs(window.scrollY - targetPos) > 2) {
      window.scrollTo({ top: targetPos, behavior: "instant" })
    }
    frameCount++
    requestAnimationFrame(monitor)
  }
  requestAnimationFrame(monitor)
}

/**
 * Handles the popstate event triggered by browser back/forward buttons.
 * Fetches content for the target URL, updates DOM, and restores scroll position from state.
 */
async function handlePopstate(event: PopStateEvent): Promise<void> {
  updateScrollState.cancel()

  const targetUrl = new URL(window.location.toString())
  console.debug(
    `[handlePopstate] Navigating to ${targetUrl.pathname}, received state:`,
    event.state,
  )

  // On the same page, only the scroll position changes
  if (targetUrl.pathname !== lastKnownPathname) {
    if (!(await loadPage(targetUrl))) return
    lastKnownPathname = targetUrl.pathname
  }

  // Restore scroll position *after* DOM update
  restoreScrollPosition(targetUrl)
  dispatchNavEvent(getFullSlug(window))
}

/**
 * Intercepts in-app link clicks and performs SPA navigation, falling back to a
 * full page load if navigation fails.
 */
async function handleClickNavigation(event: Event): Promise<void> {
  // getNavigationOpts returns undefined for external links, modified clicks,
  // download/target anchors, and anything else the browser should handle.
  const opts = getNavigationOpts(event)
  if (!opts || !opts.url || event.defaultPrevented) {
    return
  }

  event.preventDefault() // Prevent default link behavior

  const targetUrl = opts.url
  const currentUrl = new URL(window.location.toString())
  const shouldFetch =
    targetUrl.pathname !== currentUrl.pathname || targetUrl.search !== currentUrl.search

  try {
    console.debug(`[Router] Click navigation to ${opts.url.toString()}`)
    await navigate(opts.url, { scroll: opts.scroll, fetch: shouldFetch })
  } catch (e) {
    console.error("Click navigation error:", e)
    // Fallback to standard navigation if spa navigation fails
    window.location.assign(opts.url)
  }
}

/** Saves scroll position on scroll and intercepts link clicks and back/forward navigation. */
function createRouter() {
  window.addEventListener(
    "scroll",
    () => {
      if (isPrinting()) return
      console.debug("Scroll event fired")
      updateScrollState()
    },
    { passive: true },
  )

  document.addEventListener("click", (event) => {
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    void handleClickNavigation(event)
  })

  window.addEventListener("popstate", (event) => {
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    void handlePopstate(event)
  })

  window.__routerInitialized = true
}

if (typeof window !== "undefined" && !window.__routerInitialized) {
  createRouter()

  // Initial-load scroll restoration lives in instantScrollRestoration.js in <head>.
  const onReady = () => {
    dispatchNavEvent(getFullSlug(window))
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onReady)
  } else {
    onReady()
  }
}

if (!customElements.get("route-announcer")) {
  const attrs = {
    "aria-live": "assertive", // Announce changes immediately
    "aria-atomic": "true", // Read entirety of changes
    style:
      "position: absolute; left: 0; top: 0; clip: rect(0 0 0 0); clip-path: inset(50%); overflow: hidden; white-space: nowrap; width: 1px; height: 1px",
  }

  customElements.define(
    "route-announcer",
    class RouteAnnouncer extends HTMLElement {
      /** Applies the visually-hidden ARIA-live attributes when the announcer mounts. */
      connectedCallback() {
        for (const [key, value] of Object.entries(attrs)) {
          this.setAttribute(key, value)
        }
      }
    },
  )
}
