// TEMPORARY diagnostic: which attributes make WebKit drop a scrolled poster?
import { test } from "../fixtures"

const poster =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='8' height='8'><rect width='8' height='8' fill='red'/></svg>"
const variants = ["muted", "muted autoplay", "muted autoplay loop playsinline", "muted loop"]

for (const attributes of variants) {
  for (const cloned of [false, true]) {
    test(`${attributes} ${cloned} (screenshot)`, async ({ page }) => {
      await page.setContent(
        `<video ${attributes} style="width: 80px" poster="${poster}"></video><div style="height: 5000px"></div>`,
      )
      if (cloned) {
        await page.locator("video").evaluate((el) => el.replaceWith(el.cloneNode(true)))
      }
      const height = () => page.locator("video").evaluate((el) => el.clientHeight)
      await page.waitForTimeout(500)
      const before = await height()
      await page.evaluate(() => scrollTo(0, 3000))
      await page.waitForTimeout(500)
      const away = await height()
      await page.evaluate(() => scrollTo(0, 0))
      await page.waitForTimeout(500)
      console.log("STATE", attributes, cloned, before, away, await height())
    })
  }
}
