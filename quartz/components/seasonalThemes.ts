interface SeasonalTheme {
  /** Folder with the theme's own `pond.mov`, `pond.webm`, and `pond_frame.avif`. */
  readonly pond: string
  /** URL of a module to load once per visit. It can listen for `nav` to act on each page. */
  readonly script?: string
  readonly isInSeason: (today: Date) => boolean
}

/** December 1 through the end of February. `getMonth` counts from 0. */
const isWinter = (today: Date): boolean => [0, 1, 11].includes(today.getMonth())

export const seasonalThemes: ReadonlyMap<string, SeasonalTheme> = new Map([
  ["christmas", { pond: "/static/themes/christmas", isInSeason: isWinter }],
])
