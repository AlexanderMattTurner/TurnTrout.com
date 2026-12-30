import { expect, test } from "./fixtures"
import { gotoPage } from "./visual_utils"

type Rgb = readonly [number, number, number]

const SWATCH_PX = 20
const MAX_CHANNEL_ERROR = 4

const COLORS: readonly Rgb[] = [
  [255, 255, 255],
  [0, 0, 0],
  [150, 150, 150],
  [200, 205, 50], // yellow
  [50, 205, 50], // green
  [0, 158, 115], // teal
  [213, 94, 0], // orange
  [122, 122, 224], // blue
  [200, 50, 50], // red
]

/** Mirrors `invert_lightness` in `scripts/generate_inverted_variants.py`. */
function invertLightness(color: Rgb): number[] {
  const shift = 255 - Math.max(...color) - Math.min(...color)
  return color.map((channel) => channel + shift)
}

test("the live inversion filter flips lightness and keeps each color's hue", async ({ page }) => {
  await gotoPage(page, "http://localhost:8080/test-page", "domcontentloaded")
  await page.evaluate(
    ({ colors, size }) => {
      const row = document.createElement("div")
      row.id = "swatches"
      row.style.cssText = `position: fixed; inset: 0 auto auto 0; z-index: 9999; display: flex; filter: url("#accurate-invert")`
      for (const color of colors) {
        const swatch = document.createElement("div")
        swatch.style.cssText = `width: ${size}px; height: ${size}px; background: rgb(${color.join()})`
        row.append(swatch)
      }
      document.body.append(row)
    },
    { colors: COLORS, size: SWATCH_PX },
  )

  const screenshot = await page.locator("#swatches").screenshot({ scale: "css" })
  const rendered = await page.evaluate(
    async ({ png, count, size }) => {
      const image = new Image()
      image.src = `data:image/png;base64,${png}`
      await image.decode()
      const canvas = document.createElement("canvas")
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext("2d")
      if (!context) throw new Error("2D canvas unavailable")
      context.drawImage(image, 0, 0)
      return Array.from({ length: count }, (_, i) =>
        Array.from(context.getImageData((i + 0.5) * size, size / 2, 1, 1).data.slice(0, 3)),
      )
    },
    { png: screenshot.toString("base64"), count: COLORS.length, size: SWATCH_PX },
  )

  COLORS.forEach((color, i) => {
    const expected = invertLightness(color)
    const error = Math.max(...expected.map((channel, c) => Math.abs(channel - rendered[i][c])))
    expect(
      error,
      `rgb(${color.join()}) rendered as rgb(${rendered[i].join()})`,
    ).toBeLessThanOrEqual(MAX_CHANNEL_ERROR)
  })
})
