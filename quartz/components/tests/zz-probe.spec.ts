import { simpleConstants } from "../constants"
import { expect, test } from "./fixtures"
import { gotoPage } from "./visual_utils"

const { pondVideoId } = simpleConstants
test.use({ stubCdnAssets: false })
test.describe.configure({ mode: "parallel" })

for (const fixed of [false, true]) {
  test(`pond probe fixed=${fixed}`, async ({ page }) => {
    const budgetMs = Number(process.env.PROBE_BUDGET ?? 90_000)
    test.setTimeout(budgetMs + 80_000)
    await gotoPage(page, "http://localhost:8080/test-page", "domcontentloaded")
    const result = await page.evaluate(
      async ({ id, isFixed, budget }) => {
        const video = document.querySelector<HTMLVideoElement>(`#${id}`)
        const toggle = document.getElementById("video-toggle")
        if (!video || !toggle) throw new Error("missing elements")
        const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
        let frame = -1
        const onFrame = (_now: number, meta: { mediaTime: number }) => {
          frame = meta.mediaTime
          video.requestVideoFrameCallback(onFrame)
        }
        video.requestVideoFrameCallback(onFrame)
        const deadline = performance.now() + budget
        const ignored: unknown[] = []
        let cycles = 0
        let unheld = 0
        while (performance.now() < deadline) {
          if (isFixed) toggle.click()
          else void video.play().catch(() => undefined)
          const playedFrom = performance.now()
          while (video.currentTime === 0 && performance.now() - playedFrom < 10_000) await sleep(50)
          await sleep(100 + Math.random() * 900)
          if (isFixed) toggle.click()
          else video.pause()
          const pausedAt = video.currentTime
          let drift = 0
          for (let i = 0; i < 25; i++) {
            await sleep(100)
            drift = Math.max(drift, Math.abs(frame - pausedAt))
          }
          cycles += 1
          const frameAtEnd = frame
          await sleep(700)
          const stillMoving = Math.abs(frame - frameAtEnd) > 0.15
          const off = Math.abs(video.currentTime - pausedAt)
          if (drift > 0.3) ignored.push([pausedAt, drift, frame, video.currentTime, stillMoving])
          if (stillMoving || off > 0.3) unheld += 1
        }
        return { cycles, unheld, ignored }
      },
      { id: pondVideoId, isFixed: fixed, budget: budgetMs },
    )
    console.log(`[probe] ${JSON.stringify({ fixed, ...result })}`)
    if (fixed) expect(result.unheld).toBe(0)
  })
}
