/* global INSTANT_SCROLL_RESTORE_KEY, SCROLL_POSITION_KEY_PREFIX, SCROLL_POSITION_TIMESTAMP_KEY_PREFIX, SCROLL_POSITION_MAX_AGE_MS -- injected at build time by Static emitter (see buildStaticScriptDefines) */
;(function () {
  if ("scrollRestoration" in window.history) {
    window.history.scrollRestoration = "manual"
  }

  const MAX_ATTEMPTS = 180 // 3 seconds @ 60fps

  // Safari at Retina DPRs snaps scrollTo's result to a half-pixel boundary,
  // leaving a structural 1px gap between target and actual scrollY. The
  // initial loop accepts a delta within this tolerance ('<='), and the
  // post-restoration drift monitor only re-corrects strictly beyond it
  // ('>'), so the monitor never fights its own subpixel rounding.
  const SUBPIXEL_TOLERANCE_PX = 1

  // Scroll deltas from the restored position: at most SMALL is layout noise;
  // beyond LARGE without prior interaction is either Safari settling or the user.
  const SMALL_DELTA_THRESHOLD = 10 // px
  const LARGE_DELTA_THRESHOLD = 60 // px

  /** Scroll position saved in history state for this entry, or null. */
  function readHistoryScroll() {
    return typeof history.state?.scroll === "number" ? history.state.scroll : null
  }

  /** Firefox sometimes loses history.state on reload, so SPA scrolls also go to sessionStorage. Consumed on read. */
  function readSessionScroll() {
    const parsed = parseInt(sessionStorage.getItem(INSTANT_SCROLL_RESTORE_KEY), 10)
    if (isNaN(parsed)) return null
    console.debug("[InstantScrollRestoration] Using sessionStorage fallback:", parsed)
    sessionStorage.removeItem(INSTANT_SCROLL_RESTORE_KEY)
    return parsed
  }

  /**
   * Cross-session fallback: the scroll position persisted in localStorage.
   * Positions older than SCROLL_POSITION_MAX_AGE_MS are stale—a reader returning
   * a week later expects a fresh top-of-page view—so evict them instead of restoring.
   */
  function readLocalScroll() {
    const scrollKey = SCROLL_POSITION_KEY_PREFIX + location.pathname
    const timestampKey = SCROLL_POSITION_TIMESTAMP_KEY_PREFIX + location.pathname
    const localScroll = localStorage.getItem(scrollKey)
    const parsed = localScroll ? parseInt(localScroll, 10) : NaN

    const savedAtRaw = localStorage.getItem(timestampKey)
    const savedAt = savedAtRaw ? parseInt(savedAtRaw, 10) : NaN
    if (!isNaN(savedAt) && Date.now() - savedAt > SCROLL_POSITION_MAX_AGE_MS) {
      localStorage.removeItem(scrollKey)
      localStorage.removeItem(timestampKey)
      console.debug("[InstantScrollRestoration] Evicted stale localStorage scroll position")
      return null
    }
    if (isNaN(parsed) || parsed <= 0) return null
    console.debug("[InstantScrollRestoration] Using localStorage cross-session fallback:", parsed)
    return parsed
  }

  const savedScroll = readHistoryScroll() ?? readSessionScroll() ?? readLocalScroll()

  console.debug("[InstantScrollRestoration] savedScroll:", savedScroll, "hash:", location.hash)

  // Don't restore hash if we have a saved scroll position - user manually scrolled away
  const shouldRestoreHash = !savedScroll && location.hash.length > 1

  // When we have a saved scroll AND a hash, the browser will try to hash-scroll
  // after our restoration (WebKit fires this especially late). We extend monitoring
  // to win the race via RAF re-application rather than mutating the URL.
  const expectHashConflict = savedScroll !== null && location.hash.length > 1

  // WebKit's native hash-scroll can fire much later than ordinary layout drift.
  const MAX_MONITOR_FRAMES = expectHashConflict ? 60 : 15

  /** The element's computed scroll-margin-top in px, or 0 if unparsable. */
  function getScrollMarginTop(elt) {
    const style = window.getComputedStyle(elt)
    // Some browsers expose the camelCase property, others require the CSS name
    const raw = style.scrollMarginTop || style.getPropertyValue("scroll-margin-top")
    const parsed = parseFloat(raw)
    return Number.isFinite(parsed) ? parsed : 0
  }

  // Hash target is cached once the anchor element appears, since recomputing
  // getBoundingClientRect every RAF forces a synchronous layout.
  let cachedHashTarget = null

  /**
   * Target scroll from the saved position or the URL hash. Returns null while
   * the hash element is not yet in the DOM.
   */
  function computeTarget() {
    if (savedScroll !== null) return savedScroll
    if (cachedHashTarget !== null) return cachedHashTarget
    if (!shouldRestoreHash) return null

    const elt = document.getElementById(decodeURIComponent(location.hash.slice(1)))
    if (!elt) return null
    cachedHashTarget = elt.getBoundingClientRect().top + window.scrollY - getScrollMarginTop(elt)
    console.debug("[InstantScrollRestoration] Hash target found:", cachedHashTarget)
    return cachedHashTarget
  }

  // Marks programmatic scrolls so scroll listeners can ignore them
  let programmaticScroll = false

  /** Scrolls to `y`, flagged as programmatic until the next frame. */
  function scrollToProgrammatic(y) {
    programmaticScroll = true
    window.scrollTo(0, y)
    // Reset flag on next frame; scroll event fires before this
    requestAnimationFrame(() => (programmaticScroll = false))
  }

  /** Whether the page is scrolled to `y`, allowing for subpixel rounding. */
  const isScrolledTo = (y) => Math.abs(window.scrollY - y) <= SUBPIXEL_TOLERANCE_PX

  let attempts = 0

  /** Scrolls to the target each frame until it sticks, then watches for drift. */
  function tryScroll() {
    const target = computeTarget()
    console.debug(
      `[InstantScrollRestoration] Attempt ${attempts}, target:`,
      target,
      "current scrollY:",
      window.scrollY,
    )

    if (target !== null) {
      scrollToProgrammatic(target)
      // scrollY must be read here: the document may not yet be tall enough
      // to honor the requested target, in which case we retry next frame.
      if (isScrolledTo(target) || attempts >= MAX_ATTEMPTS) {
        console.debug(
          "[InstantScrollRestoration] Initial scroll complete, waiting for layout stability",
        )
        waitForLayoutStability(target)
        return
      }
    }

    attempts += 1
    if (attempts <= MAX_ATTEMPTS) {
      requestAnimationFrame(tryScroll)
    } else {
      console.debug("[InstantScrollRestoration] Max attempts reached, giving up")
    }
  }

  /**
   * Re-applies `targetPos` for a few frames to undo late layout drift (Firefox)
   * and late native hash-scrolls (WebKit), stopping as soon as the user scrolls.
   */
  function waitForLayoutStability(targetPos) {
    const monitoringStart = performance.now()
    let frameCount = 0
    let userInteracted = false
    let largeDriftForgiven = false

    // Owns every listener below. Aborted when the frames run out or the user scrolls.
    const monitoring = new AbortController()
    const { signal } = monitoring

    const stopForUser = () => {
      monitoring.abort()
      console.log("[InstantScrollRestoration] Monitoring canceled due to user input")
    }

    // Interaction is tracked separately from scroll events, because late layout
    // shifts (e.g. Safari after images load) also emit those.
    const markInteraction = () => {
      userInteracted = true
    }
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      window.addEventListener(event, markInteraction, { passive: true, once: true, signal })
    }

    /** Decides whether a scroll away from the target came from the user or from the browser. */
    const handleScroll = () => {
      if (programmaticScroll) return

      const delta = Math.abs(window.scrollY - targetPos)
      if (delta <= SMALL_DELTA_THRESHOLD) {
        largeDriftForgiven = false
        return
      }
      if (userInteracted) {
        stopForUser()
        return
      }
      if (delta <= LARGE_DELTA_THRESHOLD) return
      // With a saved scroll and a URL hash, large drifts without interaction come
      // from the browser's native hash-scroll, not the user.
      if (expectHashConflict) return

      // Safari can briefly jump by a large amount while layout settles after
      // reload, so one large drift within the first few frames is forgiven. A
      // repeated or later one counts as user input even with no recorded
      // interaction.
      const isSettling = frameCount < 3 && performance.now() - monitoringStart < 150
      if (isSettling && !largeDriftForgiven) {
        largeDriftForgiven = true
        return
      }
      stopForUser()
    }
    window.addEventListener("scroll", handleScroll, { passive: true, signal })

    const correctDrift = () => {
      if (signal.aborted || programmaticScroll) return

      if (!isScrolledTo(targetPos)) {
        // Scroll events fire after rAF callbacks, so handleScroll may not have
        // seen this drift yet—but the interaction flag is set synchronously.
        if (userInteracted) {
          stopForUser()
          return
        }
        console.debug(
          `[InstantScrollRestoration] Drift detected on frame ${frameCount}, correcting: ${window.scrollY} → ${targetPos}`,
        )
        scrollToProgrammatic(targetPos)
      }

      frameCount++
      if (frameCount < MAX_MONITOR_FRAMES) {
        requestAnimationFrame(correctDrift)
      } else {
        monitoring.abort()
        console.debug("[InstantScrollRestoration] Monitoring complete")
      }
    }
    requestAnimationFrame(correctDrift)
  }

  // Don't run during SPA navigation - let the SPA router handle scroll restoration
  if (window.__routerInitialized) {
    console.debug("[InstantScrollRestoration] SPA router detected, skipping instant restoration")
    return
  }

  // Only run restoration if we have something to restore
  if (savedScroll !== null || shouldRestoreHash) {
    tryScroll()
  } else {
    console.debug("[InstantScrollRestoration] Nothing to restore")
  }
})()
