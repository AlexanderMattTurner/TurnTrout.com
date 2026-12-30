import type { Locator } from "@playwright/test"
import type { Buffer } from "node:buffer"

import { expect, test } from "./fixtures"
import { gotoPage, waitForFontsReady } from "./visual_utils"

// Fira Code substitutes glyphs without changing its fixed advance, so neither
// the DOM text nor an element's width reveals whether a ligature rendered. These
// tests compare each sample's pixels against the same sample with ligatures off.

/** Pins `sample` over the page, so page layout cannot move it between captures. */
async function pinToViewport(sample: Locator): Promise<void> {
  await sample.evaluate((element: HTMLElement) => {
    element.style.cssText +=
      "position: fixed; top: 0; left: 0; z-index: 9999; font-size: 40px; background: Canvas;"
  })
}

const capture = (sample: Locator): Promise<Buffer> => sample.screenshot({ animations: "disabled" })

async function captureWithoutLigatures(sample: Locator): Promise<Buffer> {
  await sample.evaluate((element: HTMLElement) => {
    element.style.fontVariantLigatures = "none"
  })
  const plain = await capture(sample)
  await sample.evaluate((element: HTMLElement) => {
    element.style.removeProperty("font-variant-ligatures")
  })
  return plain
}

test.describe("inline code ligatures", () => {
  for (const { name, text, index, ligates } of [
    { name: "the plain `<=` sample stays two characters", text: "<=", index: 0, ligates: false },
    { name: "the ligature `<=` sample is one glyph", text: "<=", index: 1, ligates: true },
    { name: "`FlTl` is aligned", text: "FlTl", index: 0, ligates: true },
  ]) {
    test(`design page: ${name}`, async ({ page }) => {
      await gotoPage(page, "http://localhost:8080/design")
      const sample = page.locator("figcaption code").getByText(text, { exact: true }).nth(index)
      await pinToViewport(sample)
      await waitForFontsReady(page)

      const rendered = await capture(sample)
      const plain = await captureWithoutLigatures(sample)

      // Equal captures of an unchanged sample make any difference below the ligature's.
      expect((await capture(sample)).equals(rendered)).toBe(true)
      expect(rendered.equals(plain)).toBe(!ligates)
    })
  }

  test("code sample: only ligatures that help reading are drawn", async ({ page }) => {
    await gotoPage(page, "http://localhost:8080/test-page")
    const sample = page.locator("article p code").first()
    await pinToViewport(sample)
    await waitForFontsReady(page)

    for (const { text, ligates } of [
      { text: "#{$var} #( #[ ]# #_( ## && </ www", ligates: false },
      ...["0xFF", ">=", "!=", "===", "=>", "->"].map((kept) => ({ text: kept, ligates: true })),
    ]) {
      await sample.evaluate((element, newText) => (element.textContent = newText), text)
      const isPlain = (await capture(sample)).equals(await captureWithoutLigatures(sample))
      expect(isPlain, text).toBe(!ligates)
    }
  })
})
