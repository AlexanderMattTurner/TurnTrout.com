import { savedThemeKey } from "../constants"
import { prepareForThemeChange } from "./accurateInvert"

export type Theme = "light" | "dark" | "auto"

/** The toggle cycles auto → light → dark → auto. */
const NEXT_THEME: Readonly<Record<Theme, Theme>> = { auto: "light", light: "dark", dark: "auto" }

/** The stored theme preference, defaulting to auto. */
function getSavedTheme(): Theme {
  return (localStorage.getItem(savedThemeKey) || "auto") as Theme
}

/** The system's preferred color scheme. */
/* istanbul ignore next: Browser API, tested in darkmode.spec.ts */
export function getSystemTheme(): Theme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
}

/** Shows the theme's name in the toggle, via a custom property its CSS `::after` displays. */
/* istanbul ignore next: DOM manipulation, tested in darkmode.spec.ts */
function updateThemeLabel(theme: Theme) {
  const themeLabel = theme.charAt(0).toUpperCase() + theme.slice(1)
  document.documentElement.style.setProperty("--theme-label-content", `"${themeLabel}"`)
}

/** Records the chosen mode on the root and applies the light or dark theme it resolves to. */
/* istanbul ignore next: DOM manipulation, tested in darkmode.spec.ts */
function setThemeClassOnRoot(theme: Theme) {
  document.documentElement.setAttribute("data-theme-mode", theme)
  const themeToApply = theme === "auto" ? getSystemTheme() : theme
  document.documentElement.setAttribute("data-theme", themeToApply)
}

/**
 * Saves and applies `theme`. Swaps invert-labeled image srcs and waits for
 * decode before flipping `data-theme`, so CSS filters and new pixels land in
 * the same paint frame.
 */
/* istanbul ignore next: localStorage API, tested in darkmode.spec.ts */
export async function handleThemeUpdate(theme: Theme): Promise<void> {
  localStorage.setItem(savedThemeKey, theme)
  const themeToApply = theme === "auto" ? getSystemTheme() : theme
  await prepareForThemeChange(themeToApply === "dark")
  setThemeClassOnRoot(theme)
  updateThemeLabel(theme)
}

/** Advances to the next theme in the cycle; an unrecognized stored theme restarts at auto. */
export const rotateTheme = () => {
  const nextTheme = NEXT_THEME[getSavedTheme()] ?? "auto"
  // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
  void handleThemeUpdate(nextTheme)
}

/** In auto mode, follows a change in the system's color scheme. */
/* istanbul ignore next: localStorage API, tested in darkmode.spec.ts */
function followSystemPreference(e: MediaQueryListEvent): void {
  if (localStorage.getItem(savedThemeKey) !== "auto") return
  document.documentElement.setAttribute("data-theme", e.matches ? "dark" : "light")
}

/**
 * Applies the saved theme, wires the toggle, follows system preference changes
 * in auto mode, and re-applies the theme after each SPA navigation.
 */
/* istanbul ignore next: localStorage API, tested in darkmode.spec.ts */
export function setupDarkMode() {
  // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
  void handleThemeUpdate(getSavedTheme())

  document.querySelector("#theme-toggle")?.addEventListener("click", rotateTheme)
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", followSystemPreference)

  document.addEventListener("nav", () => {
    const currentTheme = getSavedTheme()
    setThemeClassOnRoot(currentTheme)
    updateThemeLabel(currentTheme)
  })

  setupPrintThemeOverride()
}

// Printing forces the light theme so dark-mode readers don't waste ink.
let themeBeforePrint: Theme | null = null

function onBeforePrint() {
  themeBeforePrint = document.documentElement.getAttribute("data-theme") as Theme | null
  document.documentElement.setAttribute("data-theme", "light")
}

function onAfterPrint() {
  /* istanbul ignore next -- print events not available in jsdom */
  if (themeBeforePrint) {
    document.documentElement.setAttribute("data-theme", themeBeforePrint)
  }
}

/**
 * Wires the print-time light theme. The handlers are named module functions,
 * so a repeated call replaces the listeners instead of duplicating them.
 */
/* istanbul ignore next: DOM manipulation, tested in darkmode.test.ts */
export function setupPrintThemeOverride() {
  window.removeEventListener("beforeprint", onBeforePrint)
  window.removeEventListener("afterprint", onAfterPrint)
  window.addEventListener("beforeprint", onBeforePrint)
  window.addEventListener("afterprint", onAfterPrint)
}
