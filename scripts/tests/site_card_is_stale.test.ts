import { describe, expect, it } from "@jest/globals"

import { defaultCardUrl, simpleConstants } from "../../quartz/components/constants"
import { hasStaleCard } from "../site_card_is_stale"

const christmasUrl = simpleConstants.seasonalCards.christmas.url
const summer = new Date(2026, 6, 1)
const christmas = new Date(2026, 11, 25)

const pageWithCard = (url: string) => `<meta property="og:image" content="${url}">`

describe("hasStaleCard", () => {
  it.each([
    [defaultCardUrl, summer, false],
    [defaultCardUrl, christmas, true],
    [christmasUrl, christmas, false],
    [christmasUrl, summer, true],
  ])("with card %s on %s: %s", (url, today, expected) => {
    expect(hasStaleCard(pageWithCard(url), today)).toBe(expected)
  })

  it("rejects a page without a card", () => {
    expect(() => hasStaleCard("<title>Just a moment...</title>", summer)).toThrow("no og:image")
  })
})
