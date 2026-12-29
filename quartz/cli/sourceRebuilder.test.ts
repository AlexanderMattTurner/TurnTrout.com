/**
 * @jest-environment node
 */
import { beforeEach, describe, expect, it } from "@jest/globals"

import { createSourceRebuilder } from "./sourceRebuilder"

describe("createSourceRebuilder", () => {
  let liveWatchers: Set<number>
  /** Settles each started build, in order: with a watcher, or with an error. */
  let builds: { finish: () => void; fail: (error: Error) => void }[]
  let rebuild: () => Promise<void>

  beforeEach(() => {
    liveWatchers = new Set()
    builds = []
    rebuild = createSourceRebuilder(async (stopLastBuild) => {
      await stopLastBuild?.()
      const watcher = builds.length + 1
      await new Promise<void>((finish, fail) => {
        builds.push({ finish, fail })
      })
      liveWatchers.add(watcher)
      return () => {
        liveWatchers.delete(watcher)
        return Promise.resolve()
      }
    })
  })

  /** Lets every promise that can settle do so. */
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  const finishBuild = async (index: number) => {
    await settle()
    builds[index].finish()
    await settle()
  }

  it("leaves one watcher running after overlapping rebuilds", async () => {
    const initial = rebuild()
    await finishBuild(0)
    await initial

    const first = rebuild()
    await settle()
    const second = rebuild()
    await settle()
    expect(builds).toHaveLength(2)

    await finishBuild(1)
    await finishBuild(2)
    await Promise.all([first, second])
    expect([...liveWatchers]).toEqual([3])

    const third = rebuild()
    await finishBuild(3)
    await third
    expect([...liveWatchers]).toEqual([4])
  })

  it("runs only the latest of the rebuilds waiting behind another", async () => {
    const calls = [rebuild(), rebuild(), rebuild()]
    await finishBuild(0)
    await Promise.all(calls)
    expect(builds).toHaveLength(1)

    const running = rebuild()
    await settle()
    const waiting = [rebuild(), rebuild()]
    await finishBuild(1)
    await finishBuild(2)
    await Promise.all([running, ...waiting])
    expect(builds).toHaveLength(3)
    expect([...liveWatchers]).toEqual([3])
  })

  it("rebuilds again after a failed build", async () => {
    const failed = rebuild()
    await settle()
    builds[0].fail(new Error("syntax error"))
    await expect(failed).rejects.toThrow("syntax error")

    const retry = rebuild()
    await finishBuild(1)
    await retry
    expect([...liveWatchers]).toEqual([2])
  })
})
