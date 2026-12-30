/* global SAVED_THEME_KEY, AUTOPLAY_STORAGE_KEY, DROPCAP_COLORS, COLOR_DROPCAP_PROBABILITY -- injected at build time by Static emitter (see buildStaticScriptDefines) */
;(() => {
  const root = document.documentElement

  const themeMode = localStorage.getItem(SAVED_THEME_KEY) || "auto"
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
  const actualTheme = themeMode === "auto" ? systemTheme : themeMode
  root.setAttribute("data-theme-mode", themeMode)
  root.setAttribute("data-theme", actualTheme)
  // The label shows the mode, not the resolved theme
  root.style.setProperty(
    "--theme-label-content",
    `"${themeMode[0].toUpperCase()}${themeMode.slice(1)}"`,
  )

  // When the manual theme disagrees with system preference, the browser's
  // <picture> source selection would show the wrong variant during parse.
  // Intercept <source> elements as they're added and fix them before paint.
  if (actualTheme !== systemTheme) {
    const fixSource = (source) => {
      if (actualTheme === "light") {
        source.setAttribute(
          "srcset",
          (source.getAttribute("srcset") || "").replace(/-inverted(\.[^.]+)$/, "$1"),
        )
      } else {
        source.removeAttribute("media")
      }
    }
    const themedSource = 'picture > source[media*="prefers-color-scheme"]'
    const sourceObserver = new MutationObserver((mutations) => {
      for (const node of mutations.flatMap((mutation) => [...mutation.addedNodes])) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue
        if (node.matches(themedSource)) fixSource(node)
        node.querySelectorAll(themedSource).forEach(fixSource)
      }
    })
    sourceObserver.observe(root, { childList: true, subtree: true })
    document.addEventListener("DOMContentLoaded", () => sourceObserver.disconnect(), { once: true })
  }

  // Random chance of a colored dropcap (keep in sync with --dropcap-background-* in colors.scss)
  // Re-rolls on every SPA navigation via the "nav" event listener below.
  function rollDropcapColor() {
    if (Math.random() < COLOR_DROPCAP_PROBABILITY) {
      const color = DROPCAP_COLORS[Math.floor(Math.random() * DROPCAP_COLORS.length)]
      root.style.setProperty("--random-dropcap-color", `var(--dropcap-background-${color})`)
    } else {
      root.style.removeProperty("--random-dropcap-color")
    }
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

  // Set video autoplay button state in CSS custom properties
  const autoplayEnabled = localStorage.getItem(AUTOPLAY_STORAGE_KEY) === "true"
  root.style.setProperty("--video-play-display", autoplayEnabled ? "none" : "block")
  root.style.setProperty("--video-pause-display", autoplayEnabled ? "block" : "none")

  // Pre-load boolean states from localStorage into Maps, shared with the
  // checkbox and admonition scripts
  const loadBooleanStates = (keyPattern) => {
    const states = new Map()
    for (const key of Object.keys(localStorage)) {
      if (key.includes(keyPattern)) states.set(key, localStorage.getItem(key) === "true")
    }
    return states
  }
  const checkboxStates = loadBooleanStates("-checkbox-")
  const collapsibleStates = loadBooleanStates("-collapsible-")
  window.__quartz_checkbox_states = checkboxStates
  window.__quartz_collapsible_states = collapsibleStates

  /** djb2 hash → 8-char hex. */
  const hashText = (text) => {
    let hash = 5381
    for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash) ^ text.charCodeAt(i)
    return (hash >>> 0).toString(16).padStart(8, "0")
  }

  const hashCounts = new Map()
  window.__quartz_reset_collapsible_counts = () => hashCounts.clear()

  /** Generates collapsible ID from content hash with index tiebreaker for duplicates. */
  window.__quartz_collapsible_id = (slug, content) => {
    const hash = hashText(content || "empty")
    const key = `${slug}-${hash}`
    const index = hashCounts.get(key) || 0
    hashCounts.set(key, index + 1)
    return `${slug}-collapsible-${hash}-${index}`
  }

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
    if (collapsibleStates.has(id)) {
      element.classList.toggle("is-collapsed", collapsibleStates.get(id))
    }
  }

  // MutationObserver applies saved state before first paint
  const collapsibleObserver = new MutationObserver((mutations) => {
    for (const node of mutations.flatMap((mutation) => [...mutation.addedNodes])) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue
      if (node.classList.contains("is-collapsible")) applyCollapsibleState(node)
      node.querySelectorAll(".admonition.is-collapsible").forEach(applyCollapsibleState)
    }
  })
  collapsibleObserver.observe(root, { childList: true, subtree: true })
  window.addEventListener("load", () => collapsibleObserver.disconnect(), { once: true })

  // Restore checkbox states as soon as they appear in the DOM (before first paint).
  // Reads from the pre-loaded cache first, then falls back to localStorage directly
  // (handles edge cases where the cache was populated before values were available).
  const restoreCheckboxState = (checkbox, index) => {
    const slug = document.body?.dataset?.slug
    if (!slug) return
    const checkboxId = `${slug}-checkbox-${index}`
    if (!checkboxStates.has(checkboxId)) {
      const saved = localStorage.getItem(checkboxId)
      if (saved === null) return
      checkboxStates.set(checkboxId, saved === "true")
    }
    checkbox.checked = checkboxStates.get(checkboxId)
  }
  const restoreAllCheckboxes = () => {
    document.querySelectorAll("input.checkbox-toggle").forEach(restoreCheckboxState)
  }

  const checkboxObserver = new MutationObserver(restoreAllCheckboxes)
  checkboxObserver.observe(root, { childList: true, subtree: true })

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
