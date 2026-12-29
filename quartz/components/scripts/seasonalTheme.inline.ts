import { isInSeason, seasonalThemes } from "../seasonalThemes"

// `?snowfall=none` stops the snow
const snowfall = new URLSearchParams(location.search).get("snowfall")
if (snowfall) document.documentElement.dataset.snowfall = snowfall

const inSeason = [...seasonalThemes].find(([id, theme]) =>
  window.__seasonalTheme ? window.__seasonalTheme === id : isInSeason(theme, new Date()),
)

if (inSeason) {
  const [id, { pond, script }] = inSeason
  document.documentElement.dataset.seasonalTheme = id
  if (script) void import(script)

  // Runs before the ordinary pond can paint, on page load and on each SPA navigation
  const observer = new MutationObserver(() => {
    for (const attribute of ["poster", "src"]) {
      const ordinary = `[${attribute}^="/static/pond"]:not(.pond-preview, .pond-preview *)`
      for (const element of document.querySelectorAll(ordinary)) {
        const url = element.getAttribute(attribute) ?? ""
        element.setAttribute(attribute, url.replace("/static", pond))
      }
    }
  })
  // Summer's pond is the ordinary one
  if (id !== "summer") {
    observer.observe(document.documentElement, {
      attributes: true,
      childList: true,
      subtree: true,
    })
  }
}
