import { pondVideoId } from "../constants"
import {
  isThemeId,
  type SeasonalTheme,
  type SeasonalThemeId,
  seasonalThemes,
  selectTheme,
} from "./themes"

declare global {
  interface Window {
    /** Theme to show whatever the date, so that tests don't depend on the season. */
    __seasonalTheme?: string
  }
}

/**
 * Settles which theme this visit shows. `?theme=christmas` previews a theme and
 * `?theme=none` turns it off. The choice lives on <html>, which SPA navigation
 * leaves alone.
 */
export function chooseTheme(now: Date): void {
  const previewed = new URLSearchParams(window.location.search).get("theme")
  const id = selectTheme([previewed, window.__seasonalTheme], now)
  if (id) {
    document.documentElement.dataset.seasonalTheme = id
  }
}

/** The theme settled by `chooseTheme`, if any. */
export function getActiveTheme(): SeasonalTheme | null {
  const id = document.documentElement.dataset.seasonalTheme
  return id && isThemeId(id) ? seasonalThemes[id] : null
}

/** Points the pond's video and poster in `root` at the theme's own files. */
export function swapPond(root: Document, theme: SeasonalTheme): void {
  const video = root.getElementById(pondVideoId)
  if (!video) return

  const swap = (element: Element, attribute: string): void => {
    const filename = element.getAttribute(attribute)?.split("/").pop()
    const url = `${theme.pond}/${filename}`
    if (filename && element.getAttribute(attribute) !== url) {
      element.setAttribute(attribute, url)
    }
  }
  swap(video, "poster")
  video.querySelectorAll("source").forEach((source) => swap(source, "src"))
}

/** Swaps the pond as soon as it is parsed, so that the ordinary one never shows. */
export function swapPondWhileParsing(theme: SeasonalTheme): void {
  const observer = new MutationObserver(() => swapPond(document, theme))
  observer.observe(document.documentElement, { childList: true, subtree: true })
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      observer.disconnect()
      swapPond(document, theme)
    },
    { once: true },
  )
}

/** Loads the theme's script unless the page already has it. */
function loadThemeScript(theme: SeasonalTheme): void {
  if (document.querySelector(`script[src="${theme.script}"]`)) return

  const script = document.createElement("script")
  script.src = theme.script
  script.dataset.spaPreserve = ""
  document.head.appendChild(script)
}

/** Loads the scripts of the active theme and of the themes which the page previews. */
export function loadThemeScripts(): void {
  const activeTheme = getActiveTheme()
  if (activeTheme) {
    loadThemeScript(activeTheme)
  }
  for (const pane of document.querySelectorAll<HTMLElement>("[data-theme-preview]")) {
    const id = pane.dataset.themePreview
    if (id && isThemeId(id)) {
      loadThemeScript(seasonalThemes[id])
    }
  }
}

/**
 * Decorates the site if the theme is active, and the theme's preview panes on
 * every page.
 *
 * @param decorate - Adds the theme's elements to <html> or to a preview pane.
 */
export function runTheme(id: SeasonalThemeId, decorate: (container: HTMLElement) => void): void {
  if (getActiveTheme() === seasonalThemes[id]) {
    decorate(document.documentElement)
  }
  const decoratePanes = (): void => {
    const panes = `[data-theme-preview="${id}"]:not([data-decorated])`
    for (const pane of document.querySelectorAll<HTMLElement>(panes)) {
      pane.dataset.decorated = ""
      decorate(pane)
    }
  }
  decoratePanes()
  document.addEventListener("nav", decoratePanes)
}
