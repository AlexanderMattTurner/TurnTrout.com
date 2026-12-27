import { type ChildProcess, spawn } from "child_process"

import { simpleConstants } from "../constants"
import { expect, test } from "./fixtures"
import { gotoPage, triggerAndWaitForSPANav } from "./visual_utils"

const { pondVideoId } = simpleConstants
test.use({ stubCdnAssets: false })
test.describe.configure({ mode: "parallel" })

interface ProbeWindow {
  probe: { log: unknown[][]; frame: number; frames: number }
}

for (const hogs of [0, 3]) {
  for (const gated of [false, true]) {
    test(`pond probe hogs=${hogs} gated=${gated}`, async ({ page }) => {
      test.setTimeout(Number(process.env.PROBE_TIMEOUT ?? 170_000))
      const load: ChildProcess[] = Array.from({ length: hogs }, () =>
        spawn(process.execPath, ["-e", "for(;;);"]),
      )
      const result: Record<string, unknown> = { hogs, gated }
      try {
        await gotoPage(page, "http://localhost:8080/test-page", "domcontentloaded")
        await page.evaluate((id) => {
          const video = document.querySelector<HTMLVideoElement>(`#${id}`)
          if (!video) throw new Error("no video")
          const probe = { log: [] as unknown[][], frame: -1, frames: 0 }
          Object.assign(window, { probe })
          const onFrame = (_now: number, meta: { mediaTime: number }) => {
            probe.frame = meta.mediaTime
            probe.frames += 1
            video.requestVideoFrameCallback(onFrame)
          }
          video.requestVideoFrameCallback(onFrame)
          let last = ""
          const note = (label: string) => {
            const state = [
              video.currentTime.toFixed(1),
              probe.frame.toFixed(1),
              video.readyState,
              video.networkState,
              video.paused ? "P" : "-",
              video.seeking ? "S" : "",
            ]
            if (label === "." && state.join() === last) return
            last = state.join()
            probe.log.push([Math.round(performance.now()), label, ...state])
          }
          for (const name of [
            "play",
            "playing",
            "pause",
            "waiting",
            "stalled",
            "suspend",
            "seeking",
            "seeked",
            "emptied",
            "error",
            "loadedmetadata",
            "canplay",
          ]) {
            video.addEventListener(name, () => note(name))
          }
          document.addEventListener("nav", () => note("nav"))
          setInterval(() => note("."), 100)
        }, pondVideoId)
        await page.locator("#video-toggle").click()
        const atPause = await page.locator(`#${pondVideoId}`).evaluate(
          (element, isGated) =>
            new Promise<unknown>((resolve) => {
              const video = element as HTMLVideoElement
              const { probe } = window as unknown as ProbeWindow
              const started = performance.now()
              const tried: unknown[] = []
              const timer = setInterval(() => {
                const clock = video.currentTime
                const ready = isGated
                  ? probe.frame >= 1.5 && Math.abs(clock - probe.frame) < 0.25
                  : clock >= 1.5
                const waited = performance.now() - started
                if (ready || waited > 75_000) {
                  clearInterval(timer)
                  video.pause()
                  resolve({
                    ready,
                    waited,
                    clock,
                    after: video.currentTime,
                    frame: probe.frame,
                    tried,
                  })
                  return
                }
                const note = (what: string) =>
                  tried.push([
                    what,
                    Math.round(waited),
                    clock,
                    probe.frame,
                    video.readyState,
                    video.paused,
                  ])
                if (waited > 20_000 && tried.length === 0) {
                  note("play()")
                  video.play().catch((error: Error) => tried.push(error.message))
                } else if (waited > 35_000 && tried.length === 1) {
                  note("pause()+play()")
                  video.pause()
                  video.play().catch((error: Error) => tried.push(error.message))
                } else if (waited > 50_000 && tried.length === 2) {
                  note("seek")
                  video.currentTime = clock + 0.1
                }
              }, 50)
            }),
          gated,
        )
        result.atPause = atPause
        await page.locator("#video-toggle").click()
        const read = () =>
          page
            .locator(`#${pondVideoId}`)
            .evaluate((element) => (element as HTMLVideoElement).currentTime)
        const expected = await read()
        await triggerAndWaitForSPANav(page, () =>
          page.locator("a:not(.skip-to-content)").first().click(),
        )
        await page.waitForTimeout(4000)
        const after = await read()
        Object.assign(result, { expected, after, bad: Math.abs(after - expected) >= 0.5 })
        expect(Math.abs(after - expected)).toBeLessThan(0.5)
      } finally {
        load.forEach((child) => child.kill("SIGKILL"))
        const log = await page
          .evaluate(() => (window as unknown as ProbeWindow).probe.log)
          .catch((error: Error) => [[error.message]])
        const events = log.filter((entry) => entry[1] !== ".")
        console.log(
          `[probe] ${JSON.stringify({ ...result, events: events.slice(0, 40), tail: log.slice(-30) })}`,
        )
      }
    })
  }
}
