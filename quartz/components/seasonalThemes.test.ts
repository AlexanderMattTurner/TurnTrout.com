import { describe, expect, it } from "@jest/globals"

import { seasonalThemes } from "./seasonalThemes"

describe("the Christmas theme", () => {
  it.each([
    [new Date(2026, 10, 30, 23, 59), false],
    [new Date(2026, 11, 1), true],
    [new Date(2027, 0, 15), true],
    [new Date(2027, 1, 28, 23, 59), true],
    [new Date(2028, 1, 29, 23, 59), true],
    [new Date(2027, 2, 1), false],
    [new Date(2026, 6, 25), false],
  ])("on %s is in season: %s", (today, expected) => {
    expect(seasonalThemes.get("christmas")?.isInSeason(today)).toBe(expected)
  })
})
