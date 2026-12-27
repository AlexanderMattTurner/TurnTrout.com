import { type ChildProcess, spawn } from "child_process"

import { simpleConstants } from "../constants"
import { expect, test } from "./fixtures"
import { gotoPage, triggerAndWaitForSPANav } from "./visual_utils"

const { pondVideoId } = simpleConstants
test.use({ stubCdnAssets: false })

interface Sample {
  at: number
  clock: number
  frame: number
  paused: boolean
}

for (const hogs of [0, 6, 14]) {
  for (const gated of [false, true]) {
    test(`pond probe hogs=${hogs} gated=${gated}`, async ({ page }) => {
      test.setTimeout(Number(process.env.PROBE_TIMEOUT ?? 150_000))
      const load: ChildProcess[] = Array.from({ length: hogs }, () =>
        spawn(process.execPath, ["-e", "for(;;);"]),
      )
      try {
        await gotoPage(page, "http://localhost:8080/test-page", "domcontentloaded")
        await page.evaluate((id) => {
          const video = document.querySelector<HTMLVideoElement>(`#${id}`)
          if (!video) throw new Error("no video")
          const samples: Sample[] = []
          let frame = -1
          const onFrame = (_now: number, meta: { mediaTime: number }) => {
            frame = meta.mediaTime
            video.requestVideoFrameCallback(onFrame)
          }
          video.requestVideoFrameCallback(onFrame)
          setInterval(() => {
            samples.push({
              at: Math.round(performance.now()),
              clock: Number(video.currentTime.toFixed(2)),
              frame: Number(frame.toFixed(2)),
              paused: video.paused,
            })
          }, 50)
          Object.assign(window, { probeSamples: samples })
        }, pondVideoId)
        await page.locator("#video-toggle").click()
        const atPause = await page.locator(`#${pondVideoId}`).evaluate(
          (element, isGated) =>
            new Promise<Record<string, number>>((resolve) => {
              const video = element as HTMLVideoElement
              const finish = (frame: number) => {
                const before = video.currentTime
                video.pause()
                resolve({ at: performance.now(), before, after: video.currentTime, frame })
              }
              if (isGated) {
                const onFrame = (_now: number, meta: { mediaTime: number }) => {
                  if (meta.mediaTime >= 1.5 && Math.abs(video.currentTime - meta.mediaTime) < 0.25) {
                    finish(meta.mediaTime)
                  } else {
                    video.requestVideoFrameCallback(onFrame)
                  }
                }
                video.requestVideoFrameCallback(onFrame)
              } else {
                const timer = setInterval(() => {
                  if (video.currentTime < 1.5) return
                  clearInterval(timer)
                  finish(-1)
                }, 100)
              }
            }),
          gated,
        )
        await page.locator("#video-toggle").click()
        const read = () =>
          page
            .locator(`#${pondVideoId}`)
            .evaluate((element) => [performance.now(), (element as HTMLVideoElement).currentTime])
        const expected = await read()
        await page.waitForTimeout(1500)
        const beforeNav = await read()
        await triggerAndWaitForSPANav(page, () =>
          page.locator("a:not(.skip-to-content)").first().click(),
        )
        await page.waitForTimeout(3000)
        const afterNav = await read()
        const samples = await page.evaluate(
          () => (window as unknown as { probeSamples: Sample[] }).probeSamples,
        )
        const changes = samples.filter(
          (sample, index) =>
            index === 0 ||
            sample.paused !== samples[index - 1].paused ||
            (sample.paused
              ? sample.clock !== samples[index - 1].clock || sample.frame !== samples[index - 1].frame
              : Math.abs(sample.clock - sample.frame) > 0.3),
        )
        const drift = Math.abs(afterNav[1] - expected[1])
        console.log(
          `[probe] ${JSON.stringify({ hogs, gated, bad: drift >= 0.5, atPause, expected, beforeNav, afterNav, changes: changes.slice(-25).map((c) => [c.at, c.clock, c.frame, c.paused ? "P" : "-"]) })}`,
        )
        expect(drift).toBeLessThan(0.5)
      } finally {
        load.forEach((child) => child.kill("SIGKILL"))
      }
    })
  }
}
