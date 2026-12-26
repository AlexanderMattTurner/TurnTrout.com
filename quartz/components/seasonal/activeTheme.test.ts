/**
 * @jest-environment jest-fixed-jsdom
 */

import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals"

import { type FullSlug } from "../../util/path"
import {
  chooseTheme,
  getActiveTheme,
  loadThemeScripts,
  runTheme,
  swapPond,
  swapPondWhileParsing,
} from "./activeTheme"
import { seasonalThemes } from "./themes"

const CHRISTMAS_DAY = new Date("2026-12-25T12:00:00")
const { christmas } = seasonalThemes
const POND = `
  <video id="pond-video" poster="/static/pond_frame.avif">
    <source src="/static/pond.mov" /><source src="/static/pond.webm" /><source />
  </video>`

function getPondUrls(): (string | null | undefined)[] {
  return [
    document.querySelector("video")?.getAttribute("poster"),
    ...Array.from(document.querySelectorAll("source"), (source) => source.getAttribute("src")),
  ]
}

const WINTER_URLS = [
  "/static/themes/christmas/pond_frame.avif",
  "/static/themes/christmas/pond.mov",
  "/static/themes/christmas/pond.webm",
  null,
]

beforeEach(() => {
  document.body.innerHTML = ""
  window.history.replaceState(null, "", "/")
})

afterEach(() => {
  delete document.documentElement.dataset.seasonalTheme
  delete document.documentElement.dataset.decorated
  delete window.__seasonalTheme
})

describe("chooseTheme", () => {
  it.each([
    { search: "", pinned: undefined, expected: christmas },
    { search: "", pinned: "none", expected: null },
    { search: "?theme=none", pinned: undefined, expected: null },
    { search: "?theme=christmas", pinned: "none", expected: christmas },
  ])("on Christmas with '$search' and $pinned pinned", ({ search, pinned, expected }) => {
    window.history.replaceState(null, "", `/${search}`)
    window.__seasonalTheme = pinned
    chooseTheme(CHRISTMAS_DAY)
    expect(getActiveTheme()).toBe(expected)
  })
})

it("getActiveTheme ignores an unknown theme", () => {
  document.documentElement.dataset.seasonalTheme = "unknown"
  expect(getActiveTheme()).toBeNull()
})

describe("swapPond", () => {
  it("replaces the poster and every source, once", async () => {
    document.body.innerHTML = POND
    swapPond(document, christmas)
    expect(getPondUrls()).toEqual(WINTER_URLS)

    const observer = new MutationObserver(() => undefined)
    observer.observe(document.body, { attributes: true, subtree: true })
    swapPond(document, christmas)
    expect(observer.takeRecords()).toEqual([])
    observer.disconnect()
  })

  it("does nothing on a page without the pond", () => {
    document.body.innerHTML = '<video poster="/static/pond_frame.avif"></video>'
    swapPond(document, christmas)
    expect(getPondUrls()).toEqual(["/static/pond_frame.avif"])
  })
})

describe("swapPondWhileParsing", () => {
  it("swaps a pond when it appears, until the page is parsed", async () => {
    swapPondWhileParsing(christmas)
    document.body.innerHTML = POND
    await Promise.resolve()
    expect(getPondUrls()).toEqual(WINTER_URLS)

    document.dispatchEvent(new CustomEvent<undefined>("DOMContentLoaded"))
    document.body.innerHTML = POND
    await Promise.resolve()
    expect(getPondUrls()[0]).toBe("/static/pond_frame.avif")
  })
})

describe("loadThemeScripts", () => {
  const selector = `script[src="${christmas.script}"]`
  afterEach(() => document.querySelector(selector)?.remove())

  it.each([
    { active: "christmas", body: "", expected: 1 },
    { active: "", body: '<div data-seasonal-theme="christmas"></div>'.repeat(2), expected: 1 },
    { active: "christmas", body: '<div data-seasonal-theme="christmas"></div>', expected: 1 },
    { active: "", body: '<div data-seasonal-theme="unknown"></div>', expected: 0 },
    { active: "", body: "", expected: 0 },
  ])("with '$active' active and '$body' adds $expected", ({ active, body, expected }) => {
    document.documentElement.dataset.seasonalTheme = active
    document.body.innerHTML = body
    loadThemeScripts()
    loadThemeScripts()
    expect(document.querySelectorAll(selector)).toHaveLength(expected)
  })
})

describe("runTheme", () => {
  // Each run listens for `nav` for good, so the listeners are dropped between tests
  const addListener = jest.spyOn(document, "addEventListener")
  afterEach(() => {
    addListener.mock.calls.forEach(([type, listener]) =>
      document.removeEventListener(type as string, listener as EventListener),
    )
  })

  const PANES = '<div data-seasonal-theme="christmas"></div><div data-seasonal-theme="other"></div>'

  it.each([
    { active: "christmas", expected: ["HTML", "DIV"] },
    { active: "", expected: ["DIV"] },
  ])("with '$active' active decorates $expected", ({ active, expected }) => {
    document.documentElement.dataset.seasonalTheme = active
    document.body.innerHTML = PANES
    const decorated: string[] = []
    runTheme("christmas", ({ tagName }) => decorated.push(tagName))
    expect(decorated).toEqual(expected)
  })

  it("decorates each new pane once after navigating", () => {
    const decorate = jest.fn()
    runTheme("christmas", decorate)
    document.body.innerHTML = PANES
    const nav = new CustomEvent("nav", { detail: { url: "design" as FullSlug } })
    document.dispatchEvent(nav)
    document.dispatchEvent(nav)
    expect(decorate).toHaveBeenCalledTimes(1)
  })
})
