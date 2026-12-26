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

/** The theme named by a container: <html> or a preview pane. */
function getTheme({ dataset: { seasonalTheme: id } }: HTMLElement): SeasonalTheme | null {
  return id && isThemeId(id) ? seasonalThemes[id] : null
}

/** The theme settled by `chooseTheme`, if any. */
export function getActiveTheme(): SeasonalTheme | null {
  return getTheme(document.documentElement)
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

/** Loads the scripts of the active theme and of the themes which the page previews. */
export function loadThemeScripts(): void {
  for (const container of document.querySelectorAll<HTMLElement>("[data-seasonal-theme]")) {
    const theme = getTheme(container)
    if (!theme || document.querySelector(`script[src="${theme.script}"]`)) continue

    const script = document.createElement("script")
    script.src = theme.script
    script.dataset.spaPreserve = ""
    document.head.appendChild(script)
  }
}

/**
 * Decorates <html> if the theme is active, and the theme's preview panes on every
 * page.
 *
 * @param decorate - Adds the theme's elements to one of these containers.
 */
export function runTheme(id: SeasonalThemeId, decorate: (container: HTMLElement) => void): void {
  const decorateAll = (): void => {
    const containers = `[data-seasonal-theme="${id}"]:not([data-decorated])`
    for (const container of document.querySelectorAll<HTMLElement>(containers)) {
      container.dataset.decorated = ""
      decorate(container)
    }
  }
  decorateAll()
  document.addEventListener("nav", decorateAll)
}
