/**
 * @jest-environment jest-fixed-jsdom
 */

import { afterEach, describe, expect, it, jest } from "@jest/globals"

import { addSnowfall, hasGpu, startSnowfall } from "./snowfall"

const RENDERER = 1
const UNMASKED_RENDERER_WEBGL = 2
const loseContext = jest.fn()

/** Makes canvases report a renderer, or no WebGL at all when it is null. */
function mockRenderer(renderer: string | null, exposesDebugInfo = true): void {
  const extensions: Readonly<Record<string, unknown>> = {
    WEBGL_debug_renderer_info: exposesDebugInfo ? { UNMASKED_RENDERER_WEBGL } : null,
    WEBGL_lose_context: exposesDebugInfo ? { loseContext } : null,
  }
  const parameter = exposesDebugInfo ? UNMASKED_RENDERER_WEBGL : RENDERER
  const context = renderer && {
    RENDERER,
    getExtension: (name: string) => extensions[name],
    getParameter: (name: number) => (name === parameter ? renderer : "wrong parameter"),
  }
  jest
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(context as unknown as RenderingContext)
}

afterEach(() => {
  jest.restoreAllMocks()
  loseContext.mockClear()
  delete document.documentElement.dataset.snowfall
})

describe("hasGpu", () => {
  it.each([
    ["Apple GPU", true],
    ["ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11)", true],
    ["ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)", false],
    ["llvmpipe, or similar", false],
    ["ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)", false],
    [null, false],
  ])("for renderer %s returns %s", (renderer, expected) => {
    mockRenderer(renderer)
    expect(hasGpu()).toBe(expected)
    expect(loseContext).toHaveBeenCalledTimes(renderer ? 1 : 0)
  })

  it("reads the plain renderer when the browser hides the debug details", () => {
    mockRenderer("llvmpipe, or similar", false)
    expect(hasGpu()).toBe(false)
  })
})

describe("addSnowfall", () => {
  it("puts three hidden layers after the body", () => {
    addSnowfall(document.documentElement)
    const snowfall = document.body.nextElementSibling
    expect(snowfall?.className).toBe("snowfall")
    expect(snowfall?.getAttribute("aria-hidden")).toBe("true")
    expect(Array.from(snowfall?.children ?? [], (layer) => layer.className)).toEqual([
      "snow-layer snow-far",
      "snow-layer snow-middle",
      "snow-layer snow-near",
    ])
    snowfall?.remove()
  })
})

describe("startSnowfall", () => {
  it.each([
    ["Apple GPU", "smooth"],
    ["llvmpipe, or similar", "stepped"],
  ])("on %s falls %s", (renderer, expected) => {
    mockRenderer(renderer)
    startSnowfall()
    expect(document.documentElement.dataset.snowfall).toBe(expected)
  })
})
