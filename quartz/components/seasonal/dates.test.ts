import { describe, expect, it } from "@jest/globals"

import { christmas, easter, isInSeason, thanksgiving, weekEitherSideOf } from "./dates"

const formatDay = (date: Date): string => date.toISOString().slice(0, 10)

describe("holidays", () => {
  it.each([
    "1954-04-18",
    "1981-04-19",
    "2008-03-23",
    "2024-03-31",
    "2025-04-20",
    "2026-04-05",
    "2027-03-28",
    "2038-04-25",
  ])("Easter is on %s", (expected) => {
    expect(formatDay(easter(Number(expected.slice(0, 4))))).toBe(expected)
  })

  it.each(["2024-11-28", "2025-11-27", "2026-11-26", "2029-11-22"])(
    "Thanksgiving is on %s",
    (expected) => {
      expect(formatDay(thanksgiving(Number(expected.slice(0, 4))))).toBe(expected)
    },
  )
})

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
