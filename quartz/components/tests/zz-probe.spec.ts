import { simpleConstants } from "../constants"
import { test } from "./fixtures"
import { gotoPage } from "./visual_utils"

const { pondVideoId } = simpleConstants
test.use({ stubCdnAssets: false })
test.describe.configure({ mode: "parallel" })

for (const strategy of ["plain", "hold", "holdKick"]) {
  test(`pond probe ${strategy}`, async ({ page }) => {
    const budgetMs = Number(process.env.PROBE_BUDGET ?? 90_000)
    test.setTimeout(budgetMs + 80_000)
    await gotoPage(page, "http://localhost:8080/test-page", "domcontentloaded")
    const result = await page.evaluate(
      async ({ id, how, budget }) => {
        const video = document.querySelector<HTMLVideoElement>(`#${id}`)
        if (!video) throw new Error("missing video")
        const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
        const round = (value: number) => Math.round(value * 100) / 100
        let log: unknown[][] = []
        let zero = 0
        let frame = -1
        let ownSeek = false
        let loops = 0
        const note = (label: string) =>
          log.push([
            Math.round(performance.now() - zero),
            label,
            round(video.currentTime),
            round(frame),
          ])
        const onFrame = (_now: number, meta: { mediaTime: number }) => {
          frame = meta.mediaTime
          if (video.paused) note("frame")
          video.requestVideoFrameCallback(onFrame)
        }
        video.requestVideoFrameCallback(onFrame)
        video.addEventListener("seeking", () => {
          note(ownSeek ? "own seeking" : "seeking")
          if (!ownSeek && video.paused) loops += 1
        })
        video.addEventListener("seeked", () => {
          note("seeked")
          ownSeek = false
        })
        let pausedAt = 0
        let holding = false
        const correct = (mediaTime: number) => {
          if (!holding || !video.paused) return
          const drift = Math.max(
            Math.abs(mediaTime - pausedAt),
            Math.abs(video.currentTime - pausedAt),
          )
          if (drift <= 0.3) return
          note("correct")
          if (how === "holdKick") void video.play().catch(() => undefined)
          video.pause()
          ownSeek = true
          video.currentTime = pausedAt
        }
        const guard = (_now: number, meta: { mediaTime: number }) => {
          if (!holding) return
          correct(meta.mediaTime)
          video.requestVideoFrameCallback(guard)
        }
        for (const type of ["seeking", "timeupdate"])
          video.addEventListener(type, () => correct(video.currentTime))
        const deadline = performance.now() + budget
        const faults: unknown[] = []
        let cycles = 0
        let ran = 0
        let unheld = 0
        let wrongClock = 0
        let stillMoving = 0
        while (performance.now() < deadline) {
          holding = false
          void video.play().catch(() => undefined)
          const from = video.currentTime
          const playedAt = performance.now()
          while (video.currentTime === from && performance.now() - playedAt < 10_000)
            await sleep(20)
          await sleep(50 + Math.random() * 600)
          log = []
          zero = performance.now()
          loops = 0
          video.pause()
          pausedAt = video.currentTime
          note("pause")
          if (how !== "plain") {
            holding = true
            video.requestVideoFrameCallback(guard)
          }
          await sleep(2000)
          const early = frame
          const earlyLoops = loops
          await sleep(1500)
          const overrun = log.some(
            (entry) => entry[1] === "frame" && Math.abs(Number(entry[3]) - pausedAt) > 0.35,
          )
          const moving = Math.abs(frame - early) > 0.15 || loops > earlyLoops
          const off = Math.abs(video.currentTime - pausedAt)
          if (off > 0.45) wrongClock += 1
          if (moving) stillMoving += 1
          cycles += 1
          note("end")
          if (overrun || loops > 0) ran += 1
          if (moving || off > 0.45) unheld += 1
          if (overrun || loops > 0 || moving || off > 0.45) {
            if (faults.length < 4)
              faults.push([round(pausedAt), moving, round(off), log.slice(0, 14), log.slice(-6)])
          }
        }
        return { cycles, ran, unheld, wrongClock, stillMoving, faults }
      },
      { id: pondVideoId, how: strategy, budget: budgetMs },
    )
    console.log(`[probe] ${JSON.stringify({ strategy, ...result })}`)
  })
}
