import { describe, expect, it } from "@jest/globals"

import { christmas, isInSeason, weekEitherSideOf } from "./dates"

const formatDay = (date: Date): string => date.toISOString().slice(0, 10)

describe("weekEitherSideOf", () => {
  it("spans the week on both sides, across the new year", () => {
    const { start, end } = weekEitherSideOf(christmas)(2026)
    expect([start, end].map(formatDay)).toEqual(["2026-12-18", "2027-01-01"])
  })
})

describe("isInSeason", () => {
  // Without a zone, these are the visitor's local times
  it.each([
    ["2026-12-17T23:59:59", false],
    ["2026-12-18T00:00:00", true],
    ["2026-12-25T12:00:00", true],
    ["2027-01-01T23:59:59", true],
    ["2027-01-02T00:00:00", false],
    ["2026-07-01T12:00:00", false],
  ])("at %s Christmas is in season: %s", (now, expected) => {
    expect(isInSeason(weekEitherSideOf(christmas), new Date(now))).toBe(expected)
  })
})
