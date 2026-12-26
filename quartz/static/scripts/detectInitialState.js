/* global SAVED_THEME_KEY, AUTOPLAY_STORAGE_KEY, DROPCAP_COLORS, COLOR_DROPCAP_PROBABILITY -- injected at build time by Static emitter (see buildStaticScriptDefines) */
;(function applyTheme() {
  const themeMode = localStorage.getItem(SAVED_THEME_KEY) || "auto"
  document.documentElement.setAttribute("data-theme-mode", themeMode)

  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
  const actualTheme = themeMode === "auto" ? systemTheme : themeMode
  document.documentElement.setAttribute("data-theme", actualTheme)

  // Set theme label content in CSS custom property - show the mode, not the resolved theme
  document.documentElement.style.setProperty(
    "--theme-label-content",
    `"${themeMode[0].toUpperCase()}${themeMode.slice(1)}"`,
  )
})()
;(function fixPictureSources() {
  // When the manual theme disagrees with system preference, the browser's
  // <picture> source selection would show the wrong variant during parse.
  // Intercept <source> elements as they're added and fix them before paint.
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
  const actualTheme = document.documentElement.getAttribute("data-theme")
  if (actualTheme === systemTheme) return

  /** Points a themed <picture> <source> at the variant for `actualTheme`. */
  const fixSource = (el) => {
    if (!el.matches('picture > source[media*="prefers-color-scheme"]')) return
    if (actualTheme === "light") {
      el.setAttribute(
        "srcset",
        (el.getAttribute("srcset") || "").replace(/-inverted(\.[^.]+)$/, "$1"),
      )
    } else {
      el.removeAttribute("media")
    }
  }

  const srcObs = new MutationObserver((muts) => {
    for (const node of muts.flatMap((mutation) => [...mutation.addedNodes])) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue
      fixSource(node)
      node.querySelectorAll("picture > source[media]").forEach(fixSource)
    }
  })
  srcObs.observe(document.documentElement, { childList: true, subtree: true })
  document.addEventListener("DOMContentLoaded", () => srcObs.disconnect(), { once: true })
})()
;(function setUpRandomDropcapColor() {
  // Random chance of a colored dropcap (keep in sync with --dropcap-background-* in colors.scss)
  // Re-rolls on every SPA navigation via the "nav" event listener below.
  function rollDropcapColor() {
    if (Math.random() >= COLOR_DROPCAP_PROBABILITY) {
      document.documentElement.style.removeProperty("--random-dropcap-color")
      return
    }
    const color = DROPCAP_COLORS[Math.floor(Math.random() * DROPCAP_COLORS.length)]
    document.documentElement.style.setProperty(
      "--random-dropcap-color",
      `var(--dropcap-background-${color})`,
    )
  }
  rollDropcapColor()
  // Skip the first "nav" event (initial page load) since we already
  // rolled above. Only re-roll on subsequent SPA navigations.
  let isInitialNav = true
  document.addEventListener("nav", () => {
    if (isInitialNav) {
      isInitialNav = false
      return
    }
    rollDropcapColor()
  })
})()
;(function applyVideoAutoplayState() {
  // Set video autoplay button state in CSS custom properties
  const autoplayEnabled = localStorage.getItem(AUTOPLAY_STORAGE_KEY) === "true"
  document.documentElement.style.setProperty(
    "--video-play-display",
    autoplayEnabled ? "none" : "block",
  )
  document.documentElement.style.setProperty(
    "--video-pause-display",
    autoplayEnabled ? "block" : "none",
  )
})()
;(function preloadBooleanStates() {
  // Pre-load boolean states from localStorage into Maps
  const loadBooleanStates = (keyPattern) => {
    const states = new Map()
    for (const key of Object.keys(localStorage)) {
      if (key.includes(keyPattern)) states.set(key, localStorage.getItem(key) === "true")
    }
    return states
  }
  window.__quartz_checkbox_states = loadBooleanStates("-checkbox-")
  window.__quartz_collapsible_states = loadBooleanStates("-collapsible-")
})()
;(function defineCollapsibleIds() {
  /** djb2 hash → 8-char hex. */
  const hash = (str) => {
    let h = 5381
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h) ^ str.charCodeAt(i)
    return (h >>> 0).toString(16).padStart(8, "0")
  }

  const hashCounts = new Map()
  window.__quartz_reset_collapsible_counts = () => hashCounts.clear()

  /** Generates collapsible ID from content hash with index tiebreaker for duplicates. */
  window.__quartz_collapsible_id = (slug, content) => {
    const contentHash = hash(content || "empty")
    const key = `${slug}-${contentHash}`
    const index = hashCounts.get(key) || 0
    hashCounts.set(key, index + 1)
    return `${slug}-collapsible-${contentHash}-${index}`
  }
})()
;(function restoreCollapsibleStates() {
  /** Applies saved state immediately when element added to DOM (prevents layout shift). */
  function applyCollapsibleState(element) {
    if (element.dataset.collapsibleId) return // Already processed
    const slug = document.body?.dataset?.slug
    if (!slug) return
    // During streaming parse, the MutationObserver fires when the <blockquote>
    // is added but before its .admonition-title child is parsed. An empty title
    // produces a wrong hash, causing the Map lookup to miss and the default
    // is-collapsed class to persist. Defer to setupAdmonition() on "nav" instead.
    const title = element.querySelector(".admonition-title")?.textContent?.trim()
    if (!title) return
    const id = window.__quartz_collapsible_id(slug, title)
    element.dataset.collapsibleId = id
    const states = window.__quartz_collapsible_states
    if (states.has(id)) element.classList.toggle("is-collapsed", states.get(id))
  }

  // MutationObserver applies saved state before first paint
  const collapsibleObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue
        if (node.classList?.contains("is-collapsible")) applyCollapsibleState(node)
        node.querySelectorAll?.(".admonition.is-collapsible").forEach(applyCollapsibleState)
      }
    }
  })
  collapsibleObserver.observe(document.documentElement, { childList: true, subtree: true })
  window.addEventListener("load", () => collapsibleObserver.disconnect(), { once: true })
})()
;(function restoreCheckboxStates() {
  // Restore checkbox states as soon as they appear in the DOM (before first paint).
  // Reads from the pre-loaded cache first, then falls back to localStorage directly
  // (handles edge cases where the cache was populated before values were available).
  const restoreCheckboxState = (checkbox, index) => {
    const slug = document.body?.dataset?.slug
    if (!slug) return
    const checkboxId = `${slug}-checkbox-${index}`
    let savedState = window.__quartz_checkbox_states.get(checkboxId)
    if (savedState === undefined) {
      const raw = localStorage.getItem(checkboxId)
      if (raw !== null) {
        savedState = raw === "true"
        window.__quartz_checkbox_states.set(checkboxId, savedState)
      }
    }
    if (savedState !== undefined) checkbox.checked = savedState
  }

  const restoreAllCheckboxes = () => {
    document.querySelectorAll("input.checkbox-toggle").forEach(restoreCheckboxState)
  }

  const checkboxObserver = new MutationObserver(restoreAllCheckboxes)
  checkboxObserver.observe(document.documentElement, { childList: true, subtree: true })

  // WebKit may batch MutationObserver callbacks during parsing, so the observer
  // might not fire before `load` disconnects it. DOMContentLoaded guarantees all
  // DOM nodes exist and gives us a reliable fallback to restore any missed checkboxes.
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      restoreAllCheckboxes()
      checkboxObserver.disconnect()
    },
    { once: true },
  )
})()
