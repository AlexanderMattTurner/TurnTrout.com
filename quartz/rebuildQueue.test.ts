/**
 * @jest-environment node
 */
import { beforeEach, describe, expect, it } from "@jest/globals"
import { Mutex } from "async-mutex"

import type { FilePath } from "./util/path"

import { type ChangeBatch, createRebuildQueue, type FileEvent } from "./rebuildQueue"

const a = "content/a.md" as FilePath
const b = "content/b.md" as FilePath

/** A rebuild that stays running until the test settles it. */
interface RunningBuild {
  batch: Record<string, FileEvent>
  finish: () => void
  fail: (error: Error) => void
}

describe("createRebuildQueue", () => {
  let builds: RunningBuild[]
  let mutex: Mutex
  let queueChange: ReturnType<typeof createRebuildQueue>

  beforeEach(() => {
    builds = []
    mutex = new Mutex()
    queueChange = createRebuildQueue(
      mutex,
      (batch: ChangeBatch) =>
        new Promise((finish, fail) => {
          builds.push({ batch: Object.fromEntries(batch), finish, fail })
        }),
    )
  })

  const batches = () => builds.map(({ batch }) => batch)
  /** Lets every promise that can settle do so. */
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  it("builds a file edited while another file's build is running", async () => {
    const first = queueChange(a, "change")
    await settle()
    const second = queueChange(b, "change")
    await settle()
    expect(batches()).toEqual([{ [a]: "change" }])

    builds[0].finish()
    await expect(first).resolves.toBe(true)
    await settle()
    expect(batches()).toEqual([{ [a]: "change" }, { [b]: "change" }])

    builds[1].finish()
    await expect(second).resolves.toBe(true)
  })

  it("rebuilds a file edited again during its own build", async () => {
    const first = queueChange(a, "change")
    await settle()
    const second = queueChange(a, "change")
    builds[0].finish()
    await first
    await settle()
    builds[1].finish()
    await second
    expect(batches()).toEqual([{ [a]: "change" }, { [a]: "change" }])
  })

  it.each<{ name: string; events: FileEvent[]; expected: FileEvent }>([
    { name: "deleted then recreated", events: ["delete", "add"], expected: "add" },
    { name: "edited then deleted", events: ["change", "delete"], expected: "delete" },
    { name: "edited repeatedly", events: ["change", "change"], expected: "change" },
  ])("builds events that wait together once, with the last one: $name", async (testCase) => {
    const release = await mutex.acquire()
    const waiting = testCase.events.map((event) => queueChange(a, event))
    const other = queueChange(b, "change")
    release()
    await settle()
    expect(batches()).toEqual([{ [a]: testCase.expected, [b]: "change" }])

    builds[0].finish()
    await expect(Promise.all([...waiting, other])).resolves.toEqual([true, false, false])
    expect(builds).toHaveLength(1)
  })

  it("retries a failed batch with the next event, letting newer events win", async () => {
    const release = await mutex.acquire()
    const failing = queueChange(a, "change")
    const superseded = queueChange(b, "change")
    release()
    await settle()
    builds[0].fail(new Error("bad Markdown"))
    await expect(failing).rejects.toThrow("bad Markdown")
    await expect(superseded).resolves.toBe(false)
    expect(builds).toHaveLength(1)

    const retry = queueChange(a, "delete")
    await settle()
    builds[1].finish()
    await retry
    expect(batches()[1]).toEqual({ [a]: "delete", [b]: "change" })

    const next = queueChange(b, "change")
    await settle()
    builds[2].finish()
    await next
    expect(batches()[2]).toEqual({ [b]: "change" })
  })

  it("adds a failed batch to events that arrived while it was building", async () => {
    const failing = queueChange(a, "change")
    await settle()
    const waiting = queueChange(b, "change")
    builds[0].fail(new Error("bad Markdown"))
    await expect(failing).rejects.toThrow("bad Markdown")
    await settle()
    expect(batches()[1]).toEqual({ [a]: "change", [b]: "change" })

    builds[1].finish()
    await expect(waiting).resolves.toBe(true)
  })
})
