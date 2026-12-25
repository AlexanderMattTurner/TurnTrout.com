import { simpleConstants } from "../constants"

// Animating full-page layers competes with the first paints, so the snow waits
// for the page to settle. The flag lives on <html> because SPA navigation
// morphs <body> and would strip it there.
setTimeout(() => {
  document.documentElement.dataset.snowfall = "true"
}, simpleConstants.snowfallDelayMs)
