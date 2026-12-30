import { expect, test } from "./fixtures"
import { gotoPage, setTheme } from "./visual_utils"

const LABEL_COLORS = [
  {
    theme: "light",
    color: "color-mix(in srgb, var(--midground-faintest) 50%, var(--background))",
  },
  { theme: "dark", color: "var(--midground-fainter)" },
] as const

for (const { theme, color } of LABEL_COLORS) {
  test(`edge labels sit on ${color} in ${theme} mode`, async ({ page }) => {
    await gotoPage(page, "http://localhost:8080/test-page", "domcontentloaded")
    await setTheme(page, theme)

    const { expected, labels } = await page.evaluate((cssColor) => {
      const probe = document.createElement("div")
      probe.style.backgroundColor = cssColor
      document.body.append(probe)
      const expected = getComputedStyle(probe).backgroundColor
      probe.remove()

      const labels = [...document.querySelectorAll('svg[id^="mermaid"] span.edgeLabel')]
        .filter((label) => label.textContent?.trim())
        .map((label) => {
          const box = label.firstElementChild
          if (!box) throw new Error(`edge label "${label.textContent}" has no inner box`)
          const { backgroundColor, display } = getComputedStyle(box)
          return { backgroundColor, isInline: display === "inline" }
        })
      return { expected, labels }
    }, color)

    expect(labels.length).toBeGreaterThan(0)
    // An inline box would leave Mermaid's own light-gray background showing.
    expect(labels).toEqual(labels.map(() => ({ backgroundColor: expected, isInline: false })))
  })
}
