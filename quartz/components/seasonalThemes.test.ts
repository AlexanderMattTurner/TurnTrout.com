import { describe, expect, it, jest } from "@jest/globals"

import { isInSeason, pacificToday, seasonalThemes, themesOn } from "./seasonalThemes"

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
    ["spring", new Date(2028, 1, 29, 23, 59), false],
    ["spring", new Date(2028, 2, 1), true],
    ["spring", new Date(2027, 4, 31, 23, 59), true],
    ["spring", new Date(2027, 5, 1), false],
    ["summer", new Date(2026, 4, 31, 23, 59), false],
    ["summer", new Date(2026, 5, 1), true],
    ["summer", new Date(2026, 8, 13, 23, 59), true],
    ["summer", new Date(2026, 8, 14), false],
    ["fall", new Date(2026, 8, 13, 23, 59), false],
    ["fall", new Date(2026, 8, 14), true],
    ["fall", new Date(2026, 10, 30, 23, 59), true],
    ["fall", new Date(2026, 11, 1), false],
  ])("%s on %s is in season: %s", (theme, today, expected) => {
    const inSeason = [...seasonalThemes].filter(([, theme]) => isInSeason(theme, today))
    expect(inSeason.some(([id]) => id === theme)).toBe(expected)
  })

  it.each([
    [new Date(2027, 1, 14), ["valentine", "christmas"]],
    [new Date(2026, 7, 6), ["birthday", "summer"]],
  ])("puts a special day before the season it falls in: %s", (day, themes) => {
    expect(themesOn(day)).toEqual(themes)
  })

  it.each([
    ["2026-08-06T06:59:00Z", new Date(2026, 7, 5)],
    ["2026-08-06T07:00:00Z", new Date(2026, 7, 6)],
    ["2026-08-07T06:59:00Z", new Date(2026, 7, 6)],
    ["2026-02-14T07:59:00Z", new Date(2026, 1, 13)],
    ["2026-02-14T08:00:00Z", new Date(2026, 1, 14)],
  ])("at %s, the Pacific date is %s", (now, expected) => {
    jest.useFakeTimers({ now: new Date(now) })
    expect(pacificToday()).toEqual(expected)
    jest.useRealTimers()
  })
})
