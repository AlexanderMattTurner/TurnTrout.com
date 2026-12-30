interface SeasonalTheme {
  readonly title: string
  /** Folder with the theme's own `pond.mov`, `pond.webm`, and `pond_frame.avif`. */
  readonly pond: string
  /** A link over parts of the pond, each given as a CSS `inset` within the video. */
  readonly link?: {
    readonly href: string
    readonly label: string
    readonly areas: readonly string[]
  }
  /** URL of a module to load once per visit. It can listen for `nav` to act on each page. */
  readonly script?: string
  /** First and last day of the season that starts in `year`. */
  readonly season: (year: number) => readonly [Date, Date]
}

export const seasons: ReadonlyMap<string, SeasonalTheme> = new Map([
  [
    "spring",
    {
      title: "Spring",
      pond: "/static/themes/spring",
      link: {
        href: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        label: "Easter egg",
        // The eggs on the island, by the left bush, and by the right bush
        areas: ["72.5% 56.5% 20.5% 36.5%", "82.5% 29.5% 10.5% 63.5%", "75.5% 6.5% 17.5% 86.5%"],
      },
      season: (year: number) => [new Date(year, 2, 1), new Date(year, 4, 31)] as const,
    },
  ],
  [
    "summer",
    {
      title: "Summer",
      pond: "/static",
      season: (year: number) => [new Date(year, 5, 1), new Date(year, 8, 13)] as const,
    },
  ],
  [
    "fall",
    {
      title: "Fall",
      pond: "/static/themes/fall",
      season: (year: number) => [new Date(year, 8, 14), new Date(year, 10, 30)] as const,
    },
  ],
  [
    "christmas",
    {
      title: "Christmas",
      pond: "/static/themes/christmas",
      // Day 0 of March is the last day of February
      season: (year: number) => [new Date(year, 11, 1), new Date(year + 1, 2, 0)] as const,
    },
  ],
])

/** Themes for a single date, which override the season's. */
export const specialDays: ReadonlyMap<string, SeasonalTheme> = new Map([
  [
    "valentine",
    {
      title: "Valentine’s Day",
      pond: "/static/themes/valentine",
      // The roses
      link: { href: "/date-me", label: "Date me", areas: ["59% 45% 21% 29%"] },
      season: (year: number) => [new Date(year, 1, 14), new Date(year, 1, 14)] as const,
    },
  ],
  [
    "independence",
    {
      title: "Fourth of July",
      pond: "/static/themes/independence",
      season: (year: number) => [new Date(year, 6, 4), new Date(year, 6, 4)] as const,
    },
  ],
  [
    "birthday",
    {
      title: "My birthday",
      pond: "/static/themes/birthday",
      season: (year: number) => [new Date(year, 7, 6), new Date(year, 7, 6)] as const,
    },
  ],
  [
    "halloween",
    {
      title: "Halloween",
      pond: "/static/themes/halloween",
      season: (year: number) => [new Date(year, 9, 31), new Date(year, 9, 31)] as const,
    },
  ],
])

export const seasonalThemes: ReadonlyMap<string, SeasonalTheme> = new Map([
  ...seasons,
  ...specialDays,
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

/** IDs of the themes in season on `day`, special days first. The first one applies. */
export function themesOn(day: Date): readonly string[] {
  return [...specialDays, ...seasons]
    .filter(([, theme]) => isInSeason(theme, day))
    .map(([id]) => id)
}

/** Midnight, in the local time zone, of the current date in Pacific time. */
export function pacificToday(): Date {
  return new Date(new Date().toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" }))
}
