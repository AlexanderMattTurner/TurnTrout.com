import { describe, expect, it } from "@jest/globals"

import { seasonalThemes } from "./seasonalThemes"

describe("the Christmas theme", () => {
  it.each([
    [new Date(2026, 11, 17, 23, 59), false],
    [new Date(2026, 11, 18), true],
    [new Date(2027, 0, 1, 23, 59), true],
    [new Date(2027, 0, 2), false],
    [new Date(2026, 6, 25), false],
  ])("on %s is in season: %s", (today, expected) => {
    expect(seasonalThemes.get("christmas")?.isInSeason(today)).toBe(expected)
  })
})
