import { describe, expect, it } from "@jest/globals"

import { isInSeason, seasonalThemes } from "./seasonalThemes"

describe("seasonal themes", () => {
  it.each([
    ["christmas", new Date(2026, 11, 17, 23, 59), false],
    ["christmas", new Date(2026, 11, 18), true],
    ["christmas", new Date(2027, 0, 1, 23, 59), true],
    ["christmas", new Date(2027, 0, 2), false],
    ["christmas", new Date(2026, 6, 25), false],
    ["birthday", new Date(2026, 7, 5, 23, 59), false],
    ["birthday", new Date(2026, 7, 6), true],
    ["birthday", new Date(2026, 7, 6, 23, 59), true],
    ["birthday", new Date(2026, 7, 7), false],
    ["spring", new Date(2028, 1, 29, 23, 59), false],
    ["spring", new Date(2028, 2, 1), true],
    ["spring", new Date(2027, 4, 31, 23, 59), true],
    ["spring", new Date(2027, 5, 1), false],
    ["fall", new Date(2026, 8, 13, 23, 59), false],
    ["fall", new Date(2026, 8, 14), true],
    ["fall", new Date(2026, 10, 30, 23, 59), true],
    ["fall", new Date(2026, 11, 1), false],
  ])("%s on %s is in season: %s", (theme, today, expected) => {
    const inSeason = [...seasonalThemes].filter(([, theme]) => isInSeason(theme, today))
    expect(inSeason.some(([id]) => id === theme)).toBe(expected)
  })
})
