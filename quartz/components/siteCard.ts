import { simpleConstants } from "./constants"
import { isInSeason, seasonalThemes } from "./seasonalThemes"

const { defaultCardAlt, defaultCardUrl } = simpleConstants

interface Card {
  readonly url: string
  readonly alt: string
}

export const defaultCard: Card = { url: defaultCardUrl, alt: defaultCardAlt }

/** Cards by theme ID. */
export const seasonalCards: ReadonlyMap<string, Card> = new Map(
  Object.entries(simpleConstants.seasonalCards),
)

/**
 * Card for pages without their own: the in-season theme's, else the site default.
 * Link-preview crawlers don't run scripts, so the build date decides.
 */
export function siteCardOn(today: Date): Card {
  const seasonal = [...seasonalCards].find(([themeId]) => {
    const theme = seasonalThemes.get(themeId)
    return theme && isInSeason(theme, today)
  })
  return seasonal?.[1] ?? defaultCard
}
