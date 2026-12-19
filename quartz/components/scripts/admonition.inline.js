/** Persists collapsed state to localStorage and in-memory cache. */
function saveCollapsibleState(id, isCollapsed) {
  localStorage.setItem(id, isCollapsed ? "true" : "false")
  ;(window.__quartz_collapsible_states ||= new Map()).set(id, isCollapsed)
}

/** Syncs ARIA attributes with collapsed state. */
function syncAriaState(admonition, isCollapsed) {
  const foldIcon = admonition.querySelector(".fold-admonition-icon")
  const content = admonition.querySelector(".admonition-content")
  if (foldIcon) foldIcon.setAttribute("aria-expanded", String(!isCollapsed))
  if (content) content.setAttribute("aria-hidden", String(isCollapsed))
}

/** Collapses or expands `admonition`, saving the state when it has an id. */
function setCollapsed(admonition, isCollapsed) {
  admonition.classList.toggle("is-collapsed", isCollapsed)
  syncAriaState(admonition, isCollapsed)
  const id = admonition.dataset.collapsibleId
  if (id) saveCollapsibleState(id, isCollapsed)
}

/** Opens a collapsed admonition on click. */
function openAdmonition(event) {
  const admonition = event.currentTarget
  if (!admonition.classList.contains("is-collapsed")) return
  setCollapsed(admonition, false)
}

/** Closes an admonition when its title is clicked. */
function closeAdmonition(event) {
  const admonition = event.currentTarget.parentElement
  if (admonition.classList.contains("is-collapsed")) return
  // Keeps the admonition's own click handler from reopening it.
  event.stopPropagation()
  setCollapsed(admonition, true)
}

/** Toggles admonition on Enter or Space keypress. */
function handleTitleKeydown(event) {
  if (event.key !== "Enter" && event.key !== " ") return
  event.preventDefault()
  event.currentTarget.click()
}

/**
 * Makes the fold icon the admonition's keyboard toggle. The icon, not the
 * title div, gets the role, because the title may contain links and nesting
 * interactive controls is an a11y violation.
 */
function makeFoldIconAButton(admonition) {
  const foldIcon = admonition.querySelector(".fold-admonition-icon")
  if (!foldIcon) return
  foldIcon.setAttribute("role", "button")
  foldIcon.setAttribute("tabindex", "0")
  foldIcon.setAttribute("aria-label", "Toggle admonition")
  foldIcon.removeEventListener("keydown", handleTitleKeydown)
  foldIcon.addEventListener("keydown", handleTitleKeydown)
}

/** Assigns `admonition` its id, restores its saved state, and wires its toggles. */
function setupOneAdmonition(admonition, states) {
  const title = admonition.querySelector(".admonition-title")?.textContent?.trim() || ""
  const slug = document.body?.dataset?.slug || ""
  // Keyed by title only, not body, to match the ID formula in detectInitialState.js,
  // which may run before .admonition-content has streamed into the DOM.
  const id = window.__quartz_collapsible_id(slug, title)
  admonition.dataset.collapsibleId = id
  if (states.has(id)) admonition.classList.toggle("is-collapsed", states.get(id))
  syncAriaState(admonition, admonition.classList.contains("is-collapsed"))

  admonition.removeEventListener("click", openAdmonition)
  admonition.addEventListener("click", openAdmonition)
  const titleEl = admonition.querySelector(".admonition-title")
  titleEl?.removeEventListener("click", closeAdmonition)
  titleEl?.addEventListener("click", closeAdmonition)
  makeFoldIconAButton(admonition)
}

/** Sets up click handlers and restores state for all collapsible admonitions. */
function setupAdmonition() {
  // Reset hash counts for consistent IDs (detectInitialState.js always runs first)
  window.__quartz_reset_collapsible_counts?.()

  const states = window.__quartz_collapsible_states || new Map()
  // Every admonition gets its ID afresh after the counter reset, even one that
  // already has an ID. During SPA back-navigation, micromorph may preserve some
  // elements (keeping stale IDs) and replace others (clearing IDs); skipping the
  // preserved ones would desynchronize the counter for the replaced ones.
  for (const admonition of document.getElementsByClassName("admonition is-collapsible")) {
    setupOneAdmonition(admonition, states)
  }
}

document.addEventListener("nav", setupAdmonition)
