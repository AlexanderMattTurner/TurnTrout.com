import { describe, expect, it } from "@jest/globals"
import fs from "fs"

import { isInSeason } from "./dates"
import { seasonalThemes, selectTheme } from "./themes"

const CHRISTMAS_DAY = new Date("2026-12-25T12:00:00")
const MIDSUMMER = new Date("2026-06-21T12:00:00")

describe("selectTheme", () => {
  it.each([
    { requests: [], now: CHRISTMAS_DAY, expected: "christmas" },
    { requests: [], now: MIDSUMMER, expected: null },
    { requests: ["christmas"], now: MIDSUMMER, expected: "christmas" },
    { requests: ["none"], now: CHRISTMAS_DAY, expected: null },
    { requests: ["christmas", "none"], now: MIDSUMMER, expected: "christmas" },
    { requests: [null, undefined, "unknown"], now: CHRISTMAS_DAY, expected: "christmas" },
    { requests: ["toString"], now: MIDSUMMER, expected: null },
  ])("with requests $requests on $now picks $expected", ({ requests, now, expected }) => {
    expect(selectTheme(requests, now)).toBe(expected)
  })
})

describe("seasonalThemes", () => {
  it("never puts two themes in season on the same day", () => {
    for (let day = new Date(2025, 0, 1); day.getFullYear() < 2035; day.setDate(day.getDate() + 1)) {
      const inSeason = Object.values(seasonalThemes).filter(({ dates }) => isInSeason(dates, day))
      expect(inSeason.length).toBeLessThanOrEqual(1)
    }
  })

  it.each(Object.entries(seasonalThemes))("%s has every pond file", (_id, { pond }) => {
    for (const file of ["pond.mov", "pond.webm", "pond_frame.avif"]) {
      expect(fs.existsSync(`quartz${pond}/${file}`)).toBe(true)
    }
  })
})
