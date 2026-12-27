interface SeasonalTheme {
  /** Folder with the theme's own `pond.mov`, `pond.webm`, and `pond_frame.avif`. */
  readonly pond: string
  /** URL of a module to load once per visit. It can listen for `nav` to act on each page. */
  readonly script?: string
  readonly isInSeason: (today: Date) => boolean
}

/** December 18 through January 1: a week on either side of Christmas. `deploy.yaml` rebuilds at both ends. */
const isChristmasSeason = (today: Date): boolean =>
  (today.getMonth() === 11 && today.getDate() >= 18) ||
  (today.getMonth() === 0 && today.getDate() === 1)

export const seasonalThemes: ReadonlyMap<string, SeasonalTheme> = new Map([
  ["christmas", { pond: "/static/themes/christmas", isInSeason: isChristmasSeason }],
])
