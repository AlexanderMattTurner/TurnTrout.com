import { Mutex } from "async-mutex"

/** Stops the file watcher that a build left running. */
export type BuildCleanup = () => Promise<void>

/**
 * Returns a function that rebuilds after a source change. Rebuilds run one at a
 * time, from stopping the last build's watcher until the new build's cleanup is
 * known, so every watcher has an owner that stops it. When calls pile up behind
 * a running rebuild, only the latest one runs.
 *
 * `rebuild` must stop the last build with the cleanup it receives (null on the
 * first build), then resolve to its own.
 */
export function createSourceRebuilder(
  rebuild: (stopLastBuild: BuildCleanup | null) => Promise<BuildCleanup>,
): () => Promise<void> {
  const queue = new Mutex()
  let latestCall = 0
  let stopLastBuild: BuildCleanup | null = null

  return () => {
    const call = ++latestCall
    return queue.runExclusive(async () => {
      if (call !== latestCall) return
      stopLastBuild = await rebuild(stopLastBuild)
    })
  }
}
