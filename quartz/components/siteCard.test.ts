import { describe, expect, it } from "@jest/globals"

import { defaultCardAlt, defaultCardUrl, simpleConstants } from "./constants"
import { siteCardOn } from "./siteCard"

const { christmas: christmasCard, spring, fall } = simpleConstants.seasonalCards

describe("siteCardOn", () => {
  const defaultCard = { url: defaultCardUrl, alt: defaultCardAlt }

  it.each([
    [new Date(2026, 11, 17), defaultCard],
    [new Date(2026, 11, 18), christmasCard],
    [new Date(2027, 0, 1), christmasCard],
    [new Date(2027, 0, 2), defaultCard],
    [new Date(2027, 2, 1), spring],
    [new Date(2027, 5, 1), defaultCard],
    [new Date(2027, 8, 14), fall],
    [new Date(2027, 11, 1), defaultCard],
  ])("on %s returns the card in season", (today, expected) => {
    expect(siteCardOn(today)).toEqual(expected)
  })
})
