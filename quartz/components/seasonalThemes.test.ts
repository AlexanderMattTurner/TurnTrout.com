import { describe, expect, it } from "@jest/globals"

import { isInSeason, seasonalThemes } from "./seasonalThemes"

describe("seasonal themes", () => {
  it.each([
    ["christmas", new Date(2026, 11, 17, 23, 59), false],
    ["christmas", new Date(2026, 11, 18), true],
    ["christmas", new Date(2027, 0, 1, 23, 59), true],
    ["christmas", new Date(2027, 0, 2), false],
    ["christmas", new Date(2026, 6, 25), false],
    ["birthday", new Date(2026, 7, 2, 23, 59), false],
    ["birthday", new Date(2026, 7, 3), true],
    ["birthday", new Date(2026, 7, 9, 23, 59), true],
    ["birthday", new Date(2026, 7, 10), false],
  ])("%s on %s is in season: %s", (theme, today, expected) => {
    const inSeason = [...seasonalThemes].filter(([, theme]) => isInSeason(theme, today))
    expect(inSeason.some(([id]) => id === theme)).toBe(expected)
  })
})
