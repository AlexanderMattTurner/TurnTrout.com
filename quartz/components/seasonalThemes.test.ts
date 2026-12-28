import { describe, expect, it } from "@jest/globals"

import { isInSeason, seasonalThemes } from "./seasonalThemes"

describe("seasonal themes", () => {
  it.each([
    ["christmas", new Date(2026, 10, 30, 23, 59), false],
    ["christmas", new Date(2026, 11, 1), true],
    ["christmas", new Date(2027, 0, 15), true],
    ["christmas", new Date(2027, 1, 28, 23, 59), true],
    ["christmas", new Date(2028, 1, 29, 23, 59), true],
    ["christmas", new Date(2027, 2, 1), false],
    ["christmas", new Date(2026, 6, 25), false],
    ["birthday", new Date(2026, 7, 5, 23, 59), false],
    ["birthday", new Date(2026, 7, 6), true],
    ["birthday", new Date(2026, 7, 6, 23, 59), true],
    ["birthday", new Date(2026, 7, 7), false],
  ])("%s on %s is in season: %s", (theme, today, expected) => {
    const inSeason = [...seasonalThemes].filter(([, theme]) => isInSeason(theme, today))
    expect(inSeason.some(([id]) => id === theme)).toBe(expected)
  })
})
