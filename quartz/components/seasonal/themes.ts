import { christmas, type DateRange, isInSeason, weekEitherSideOf } from "./dates"

export interface SeasonalTheme {
  /** Folder with the pond's replacement: `pond.mov`, `pond.webm`, and `pond_frame.avif`. */
  readonly pond: string
  /**
   * URL of the theme's script. It runs once per visit and passes `runTheme` a
   * function that decorates a container: the whole site, or a preview pane.
   */
  readonly script: string
  /** When the theme shows, given the year of the holiday. */
  readonly dates: (year: number) => DateRange
}

export const seasonalThemes = {
  christmas: {
    pond: "/static/themes/christmas",
    script: "/static/themes/christmas.js",
    dates: weekEitherSideOf(christmas),
  },
} as const satisfies Readonly<Record<string, SeasonalTheme>>

export type SeasonalThemeId = keyof typeof seasonalThemes

/** Names the ordinary site in place of a theme. */
export const NO_THEME = "none"

export function isThemeId(id: string): id is SeasonalThemeId {
  return Object.hasOwn(seasonalThemes, id)
}

/**
 * Picks the theme to show: the first valid request, or else whichever is in season.
 *
 * @param requests - Theme IDs or `"none"`, most important first.
 */
export function selectTheme(
  requests: readonly (string | null | undefined)[],
  now: Date,
): SeasonalThemeId | null {
  for (const request of requests) {
    if (request === NO_THEME) return null
    if (request && isThemeId(request)) return request
  }
  const ids = Object.keys(seasonalThemes).filter(isThemeId)
  return ids.find((id) => isInSeason(seasonalThemes[id].dates, now)) ?? null
}
