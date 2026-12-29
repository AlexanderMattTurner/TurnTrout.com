import { isInSeason, seasonalThemes } from "../seasonalThemes"

// `?theme=christmas` previews a theme and `?theme=none` turns themes off
const requested = new URLSearchParams(location.search).get("theme") ?? window.__seasonalTheme

for (const [id, theme] of seasonalThemes) {
  const isActive = requested ? requested === id : isInSeason(theme, new Date())
  if (!isActive) continue

  const { pond, script } = theme
  document.documentElement.dataset.seasonalTheme = id
  if (script) void import(script)

  // Runs before the ordinary pond can paint, on page load and on each SPA navigation
  const observer = new MutationObserver(() => {
    for (const attribute of ["poster", "src"]) {
      for (const element of document.querySelectorAll(`[${attribute}^="/static/pond"]`)) {
        const url = element.getAttribute(attribute) ?? ""
        element.setAttribute(attribute, url.replace("/static", pond))
      }
    }
  })
  observer.observe(document.documentElement, { attributes: true, childList: true, subtree: true })
}
