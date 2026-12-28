import type { Mutex } from "async-mutex"

import type { FilePath } from "./util/path"

export type FileEvent = "add" | "change" | "delete"

/** The latest event for each changed file. */
export type ChangeBatch = ReadonlyMap<FilePath, FileEvent>

/**
 * Returns a function that queues a file event and rebuilds with every event
 * queued so far. It resolves to whether it ran a rebuild: when events pile up
 * behind a running build, the first to get `mutex` builds them all, and the
 * others find nothing left to do.
 *
 * A batch belongs to the build that takes it. Events that arrive during that
 * build wait for the next one. If `rebuild` throws, the returned function
 * throws, and the next event's batch includes the failed one.
 */
export function createRebuildQueue(
  mutex: Mutex,
  rebuild: (batch: ChangeBatch) => Promise<void>,
): (file: FilePath, event: FileEvent) => Promise<boolean> {
  const pending = new Map<FilePath, FileEvent>()
  let failedBatch: ChangeBatch = new Map()

  return (file, event) => {
    pending.set(file, event)
    return mutex.runExclusive(async () => {
      if (pending.size === 0) return false

      const batch = new Map([...failedBatch, ...pending])
      pending.clear()
      failedBatch = batch
      await rebuild(batch)
      failedBatch = new Map()
      return true
    })
  }
}
