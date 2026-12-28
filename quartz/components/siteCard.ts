import { simpleConstants } from "./constants"
import { isInSeason, seasonalThemes } from "./seasonalThemes"

const { defaultCardAlt, defaultCardUrl, seasonalCards } = simpleConstants

interface Card {
  readonly url: string
  readonly alt: string
}

/**
 * Card for pages without their own: the in-season theme's, else the site default.
 * Link-preview crawlers don't run scripts, so the build date decides.
 */
export function siteCardOn(today: Date): Card {
  const seasonal = Object.entries(seasonalCards).find(([themeId]) => {
    const theme = seasonalThemes.get(themeId)
    return theme && isInSeason(theme, today)
  })
  return seasonal?.[1] ?? { url: defaultCardUrl, alt: defaultCardAlt }
}
