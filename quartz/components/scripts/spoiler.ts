/**
 * Spoiler toggle functionality - reveals/hides spoiler content on click.
 * Uses event delegation so a single document-level listener handles every
 * `.spoiler-container`, including ones morphed in after SPA navigation.
 */

const REVEALED_CLASS = "revealed"

/**
 * Toggles a `.spoiler-container`'s revealed state and syncs the
 * aria-expanded / aria-hidden attributes on its overlay and content.
 */
export function toggleSpoiler(container: HTMLElement): void {
  const revealed = container.classList.toggle(REVEALED_CLASS)

  const overlay = container.querySelector(".spoiler-overlay")
  overlay?.setAttribute("aria-expanded", String(revealed))
  overlay?.setAttribute("aria-hidden", String(revealed))
  container.querySelector(".spoiler-content")?.setAttribute("aria-hidden", String(!revealed))
}

/** Document-level click handler that toggles the nearest spoiler container. */
export function handleSpoilerClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null
  const container = target?.closest<HTMLElement>(".spoiler-container")
  if (container) toggleSpoiler(container)
}

/**
 * Document-level keydown handler that toggles a spoiler when its overlay is
 * focused and the user presses Enter or Space.
 */
export function handleSpoilerKeydown(e: KeyboardEvent): void {
  if (e.key !== "Enter" && e.key !== " ") return

  const target = e.target as HTMLElement | null
  const overlay = target?.closest<HTMLElement>(".spoiler-overlay")
  if (!overlay) return

  const container = overlay.closest<HTMLElement>(".spoiler-container")
  if (!container) return
  e.preventDefault()
  toggleSpoiler(container)
}
