interface SeasonalTheme {
  /** Folder with the theme's own `pond.mov`, `pond.webm`, and `pond_frame.avif`. */
  readonly pond: string
  /** URL of a module to load once per visit. It can listen for `nav` to act on each page. */
  readonly script?: string
  /** First and last day of the season that starts in `year`. */
  readonly season: (year: number) => readonly [Date, Date]
}

/** The first theme in season applies, so shorter seasons come before the ones that contain them. */
export const seasonalThemes: ReadonlyMap<string, SeasonalTheme> = new Map([
  [
    "christmas",
    {
      pond: "/static/themes/christmas",
      // Day 0 of March is the last day of February
      season: (year: number) => [new Date(year, 11, 1), new Date(year + 1, 2, 0)] as const,
    },
  ],
  [
    "birthday",
    {
      pond: "/static/themes/birthday",
      season: (year: number) => [new Date(year, 7, 6), new Date(year, 7, 6)] as const,
    },
  ],
  [
    "spring",
    {
      pond: "/static/themes/spring",
      season: (year: number) => [new Date(year, 2, 1), new Date(year, 4, 31)] as const,
    },
  ],
  [
    "summer",
    {
      pond: "/static",
      season: (year: number) => [new Date(year, 5, 1), new Date(year, 8, 13)] as const,
    },
  ],
  [
    "fall",
    {
      pond: "/static/themes/fall",
      season: (year: number) => [new Date(year, 8, 14), new Date(year, 10, 30)] as const,
    },
  ],
])

export function isInSeason({ season }: SeasonalTheme, now: Date): boolean {
  const year = now.getFullYear()
  const today = new Date(year, now.getMonth(), now.getDate())
  // A season that spans New Year's started last year
  return [year - 1, year].some((startYear) => {
    const [first, last] = season(startYear)
    return first <= today && today <= last
  })
}
