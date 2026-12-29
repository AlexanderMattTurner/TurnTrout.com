import { pacificToday, seasonalThemes, themesOn } from "../seasonalThemes"

// `?snowfall=none` stops the snow
const snowfall = new URLSearchParams(location.search).get("snowfall")
if (snowfall) document.documentElement.dataset.snowfall = snowfall

const id = window.__seasonalTheme ?? themesOn(pacificToday())[0]
const theme = seasonalThemes.get(id)

if (theme) {
  const { pond, script } = theme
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
    document.querySelector(`.pond-link[data-theme-id="${id}"][hidden]`)?.removeAttribute("hidden")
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
