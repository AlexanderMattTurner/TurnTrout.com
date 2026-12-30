import examples from "../../../config/lightness_inversion_examples.json" with { type: "json" }
import { expect, test } from "./fixtures"
import { gotoPage } from "./visual_utils"

const SWATCH_PX = 20
const MAX_CHANNEL_ERROR = 4
const ALPHAS = [1, 0.5] as const

for (const alpha of ALPHAS) {
  test(`the live inversion filter flips lightness and keeps hue at opacity ${alpha}`, async ({
    page,
  }) => {
    await gotoPage(page, "http://localhost:8080/test-page", "domcontentloaded")
    await page.evaluate(
      ({ colors, size, alpha }) => {
        const backdrop = document.createElement("div")
        backdrop.id = "swatches"
        backdrop.style.cssText =
          "position: fixed; inset: 0 auto auto 0; z-index: 9999; background: black"
        const row = document.createElement("div")
        row.style.cssText = 'display: flex; filter: url("#accurate-invert")'
        for (const color of colors) {
          const swatch = document.createElement("div")
          swatch.style.cssText = `width: ${size}px; height: ${size}px; background: rgb(${color.join(" ")} / ${alpha})`
          row.append(swatch)
        }
        backdrop.append(row)
        document.body.append(backdrop)
      },
      { colors: examples.map(({ color }) => color), size: SWATCH_PX, alpha },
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
      { png: screenshot.toString("base64"), count: examples.length, size: SWATCH_PX },
    )

    examples.forEach(({ color, inverted }, i) => {
      const expected = inverted.map((channel) => channel * alpha)
      const error = Math.max(...expected.map((channel, c) => Math.abs(channel - rendered[i][c])))
      expect(
        error,
        `rgb(${color.join()}) rendered as rgb(${rendered[i].join()})`,
      ).toBeLessThanOrEqual(MAX_CHANNEL_ERROR)
    })
  })
}
