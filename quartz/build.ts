import { Mutex } from "async-mutex"

const beep = await import("beepbeep")

import chalk from "chalk"
import { watch } from "chokidar"
import { type GlobbyFilterFunction, isGitIgnored } from "globby"
import path from "path"
import { rimraf } from "rimraf"
import { install } from "source-map-support"

import type { ProcessedContent } from "./plugins/vfile"
import type { Argv, BuildCtx } from "./util/ctx"
import type { FilePath, FullSlug } from "./util/path"

import cfg from "../config/quartz/quartz.config"
import DepGraph from "./depgraph"
import { getStaticResourcesFromPlugins } from "./plugins"
import { isDraftPath } from "./plugins/filters/draft"
import { resetTitleIndexCache } from "./plugins/transformers/bindLinkTitles"
import { countAllFavicons } from "./plugins/transformers/countFavicons"
import { buildTitleIndex } from "./processors/buildTitleIndex"
import { emitContent } from "./processors/emit"
import { filterContent } from "./processors/filter"
import { parseMarkdown } from "./processors/parse"
import { type ChangeBatch, createRebuildQueue, type FileEvent } from "./rebuildQueue"
import { glob, toPosixPath } from "./util/glob"
import { setLogLevelFromArgv } from "./util/log"
import { joinSegments, slugifyFilePath } from "./util/path"
import { PerfTimer } from "./util/perf"
import { options } from "./util/sourcemap"
import { trace } from "./util/trace"

install(options)

type Dependencies = Record<string, DepGraph<FilePath> | null>

type BuildData = {
  ctx: BuildCtx
  ignored: GlobbyFilterFunction
  mut: Mutex
  initialSlugs: FullSlug[]
  contentMap: Map<FilePath, ProcessedContent>
  trackedAssets: Set<FilePath>
  toRemove: Set<FilePath>
  lastBuildMs: number
  dependencies: Dependencies
}

function getFilePath(vfile: ProcessedContent[1]): FilePath {
  if (!vfile.data.filePath) {
    throw new Error(`Parsed file missing filePath: ${vfile.path ?? "unknown"}`)
  }
  return vfile.data.filePath
}

/**
 * Builds the Quartz site.
 * @param argv - The command-line arguments.
 * @param mut - A mutex to ensure only one build is running at a time.
 * @param clientRefresh - A function to refresh the client.
 * @returns A function to clean up the build, or an empty function if not serving.
 */
async function buildQuartz(argv: Argv, mut: Mutex, clientRefresh: () => void) {
  setLogLevelFromArgv(argv)

  const ctx: BuildCtx = {
    argv,
    cfg,
    allSlugs: [],
  }

  const perf = new PerfTimer()
  const output = argv.output

  const pluginCount = Object.values(cfg.plugins).flat().length
  const pluginNames = (key: "transformers" | "filters" | "emitters") =>
    cfg.plugins[key].map((plugin) => plugin.name)
  if (argv.verbose) {
    console.log(`Loaded ${pluginCount} plugins`)
    console.log(`  Transformers: ${pluginNames("transformers").join(", ")}`)
    console.log(`  Filters: ${pluginNames("filters").join(", ")}`)
    console.log(`  Emitters: ${pluginNames("emitters").join(", ")}`)
  }

  let parsedFiles: ProcessedContent[]
  const dependencies: Record<string, DepGraph<FilePath> | null> = {}

  const release = await mut.acquire()
  try {
    perf.addEvent("clean")
    await rimraf(path.join(output, "*"), { glob: true })
    console.log(`Cleaned output directory \`${output}\` in ${perf.timeSince("clean")}`)

    perf.addEvent("glob")
    // In serve (dev) mode, ignore .gitignore so gitignored content such as
    // `drafts/` is discovered and previewed locally.
    const trackedFiles = await glob(
      "**/*.*",
      argv.directory,
      cfg.configuration.ignorePatterns,
      !argv.serve,
    )
    // The per-section visual fixtures under `fixtures/` are gitignored
    // (regenerated from `test-page.md`, never committed), so the
    // gitignore-aware glob above skips them in build mode. When building
    // fixtures for the test suites, discover the `fixtures/` tree separately
    // with .gitignore disabled; `RemoveFixtures` still decides what publishes.
    const allFiles =
      process.env.INCLUDE_FIXTURES === "true"
        ? [
            ...new Set([
              ...trackedFiles,
              ...(await glob(
                "fixtures/**/*.*",
                argv.directory,
                cfg.configuration.ignorePatterns,
                false,
              )),
            ]),
          ]
        : trackedFiles
    const fps = allFiles.filter((fp) => fp.endsWith(".md")).sort()
    console.log(
      `Found ${fps.length} input files from \`${argv.directory}\` in ${perf.timeSince("glob")}`,
    )

    const filePaths = fps.map((fp) => joinSegments(argv.directory, fp) as FilePath)
    ctx.allSlugs = allFiles.map((fp) => slugifyFilePath(fp as FilePath))

    // Count links across all files before any HTML processing (skip if offline)
    if (!argv.offline) {
      perf.addEvent("count-links")
      await countAllFavicons(ctx, filePaths)
      console.log(`Counted links in ${perf.timeSince("count-links")}`)
    } else {
      console.log(chalk.yellow("Skipping link counting (offline mode)"))
    }

    perf.addEvent("title-index")
    await buildTitleIndex(ctx, filePaths)
    resetTitleIndexCache()
    console.log(`Built title index in ${perf.timeSince("title-index")}`)

    parsedFiles = await parseMarkdown(ctx, filePaths)
    const filteredContent = filterContent(ctx, parsedFiles)

    // Only build dependency graphs if we're doing a fast rebuild
    if (argv.fastRebuild) {
      const staticResources = getStaticResourcesFromPlugins(ctx)
      for (const emitter of cfg.plugins.emitters) {
        dependencies[emitter.name] =
          (await emitter.getDependencyGraph?.(ctx, filteredContent, staticResources)) ?? null
      }
    }

    await emitContent(ctx, filteredContent)
    console.log(chalk.green(`Done processing ${fps.length} files in ${perf.timeSince()} 🔔`))
    beep.default(1)
  } finally {
    release()
  }

  if (argv.serve) {
    return startServing(ctx, mut, parsedFiles, clientRefresh, dependencies)
  }
  return () => {
    // No cleanup needed in build-only mode (no resources to clean up)
  }
}

/**
 * Starts a web server and sets up a file watcher for rebuilds.
 * @param ctx - The build context.
 * @param mut - A mutex to ensure only one build is running at a time.
 * @param initialContent - The initial content of the site.
 * @param clientRefresh - A function to refresh the client.
 * @param dependencies - The dependency graph for the site.
 * @returns A function to close the file watcher.
 */
async function startServing(
  ctx: BuildCtx,
  mut: Mutex,
  initialContent: ProcessedContent[],
  clientRefresh: () => void,
  dependencies: Dependencies, // emitter name: dep graph
) {
  const { argv } = ctx

  // cache file parse results
  const contentMap = new Map<FilePath, ProcessedContent>()
  for (const content of initialContent) {
    const [, vfile] = content
    contentMap.set(getFilePath(vfile), content)
  }

  const buildData: BuildData = {
    ctx,
    mut,
    dependencies,
    contentMap,
    ignored: await isGitIgnored(),
    initialSlugs: ctx.allSlugs,
    toRemove: new Set<FilePath>(),
    trackedAssets: new Set<FilePath>(),
    lastBuildMs: 0,
  }

  const watcher = watch(".", {
    persistent: true,
    cwd: argv.directory,
    ignoreInitial: true,
  })

  const onFileEvent = argv.fastRebuild
    ? (fp: string, action: FileEvent) =>
        partialRebuildFromEntrypoint(fp, action, clientRefresh, buildData)
    : createFullRebuilder(clientRefresh, buildData)
  watcher
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    .on("add", (fp) => void onFileEvent(fp, "add"))
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    .on("change", (fp) => void onFileEvent(fp, "change"))
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    .on("unlink", (fp) => void onFileEvent(fp, "delete"))

  return async () => {
    await watcher.close()
  }
}

/**
 * Performs a partial rebuild of the site when a file is changed, added, or deleted.
 * @param filepath - The path to the file that was changed.
 * @param action - The type of file change.
 * @param clientRefresh - A function to refresh the client.
 * @param buildData - The build data.
 */
type StaticResources = ReturnType<typeof getStaticResourcesFromPlugins>

/**
 * Updates the dependency graphs in `buildData` to reflect a single file change.
 * Mutates `buildData.contentMap`, `buildData.dependencies`, and `buildData.toRemove`.
 */
async function updateDependencyGraphForAction(
  action: FileEvent,
  fp: FilePath,
  buildData: BuildData,
  staticResources: StaticResources,
): Promise<void> {
  const { ctx, dependencies, contentMap, toRemove } = buildData
  const { cfg } = ctx

  switch (action) {
    case "add": {
      // add to cache when new file is added
      const processedFiles = await parseMarkdown(ctx, [fp])
      processedFiles.forEach(([tree, vfile]) => contentMap.set(getFilePath(vfile), [tree, vfile]))

      // update the dep graph by asking all emitters whether they depend on this file
      for (const emitter of cfg.plugins.emitters) {
        const emitterGraph =
          (await emitter.getDependencyGraph?.(ctx, processedFiles, staticResources)) ?? null

        if (emitterGraph) {
          const existingGraph = dependencies[emitter.name]
          if (existingGraph !== null) {
            existingGraph.mergeGraph(emitterGraph)
          } else {
            // might be the first time we're adding a markdown file
            dependencies[emitter.name] = emitterGraph
          }
        }
      }
      break
    }
    case "change": {
      // invalidate cache when file is changed
      const processedFiles = await parseMarkdown(ctx, [fp])
      processedFiles.forEach(([tree, vfile]) => contentMap.set(getFilePath(vfile), [tree, vfile]))

      // only content files can have added/removed dependencies because of transclusions
      if (path.extname(fp) === ".md") {
        for (const emitter of cfg.plugins.emitters) {
          const emitterGraph =
            (await emitter.getDependencyGraph?.(ctx, processedFiles, staticResources)) ?? null

          // only update the graph if the emitter plugin uses the changed file
          // eg. Assets plugin ignores md files, so we skip updating the graph
          if (emitterGraph?.hasNode(fp)) {
            // merge the new dependencies into the dep graph
            dependencies[emitter.name]?.updateIncomingEdgesForNode(emitterGraph, fp)
          }
        }
      }
      break
    }
    case "delete":
      toRemove.add(fp)
      break
    default:
      throw new Error(`Unknown action: ${action}`)
  }
}

/**
 * Re-emits files affected by the changed file `fp` and returns the number emitted.
 */
async function emitChangedFiles(
  fp: FilePath,
  buildData: BuildData,
  staticResources: StaticResources,
): Promise<number> {
  const { ctx, dependencies, contentMap, toRemove } = buildData
  const { argv, cfg } = ctx
  let emittedFiles = 0

  for (const emitter of cfg.plugins.emitters) {
    const depGraph = dependencies[emitter.name]

    // emitter hasn't defined a dependency graph. call it with all processed files
    if (depGraph === null) {
      if (argv.verbose) {
        console.log(
          `Emitter ${emitter.name} doesn't define a dependency graph. Calling it with all files...`,
        )
      }

      const files = [...contentMap.values()].filter(
        ([, vfile]) => vfile.data.filePath && !toRemove.has(vfile.data.filePath),
      )

      const emittedFps = await emitter.emit(ctx, files, staticResources)

      if (ctx.argv.verbose) {
        for (const file of emittedFps) {
          console.log(`[emit:${emitter.name}] ${file}`)
        }
      }

      emittedFiles += emittedFps.length
      continue
    }

    // only call the emitter if it uses this file
    if (depGraph.hasNode(fp)) {
      // re-emit using all files that are needed for the downstream of this file
      // eg. for ContentIndex, the dep graph could be:
      // a.md --> contentIndex.json
      // b.md ------^
      //
      // if a.md changes, we need to re-emit contentIndex.json,
      // and supply [a.md, b.md] to the emitter
      const upstreams = [...depGraph.getLeafNodeAncestors(fp)] as FilePath[]

      const upstreamContent = upstreams
        .filter((file) => contentMap.has(file))
        // skip deleted files so the emitter doesn't see stale paths
        .filter((file) => !toRemove.has(file))
        .map((file) => contentMap.get(file) || [])
        .filter((content) => content.length > 0)

      const emittedFps = await emitter.emit(
        ctx,
        upstreamContent as ProcessedContent[],
        staticResources,
      )

      if (ctx.argv.verbose) {
        for (const file of emittedFps) {
          console.log(`[emit:${emitter.name}] ${file}`)
        }
      }

      emittedFiles += emittedFps.length
    }
  }

  return emittedFiles
}

/**
 * Removes deleted files from the cache and deletes their orphaned output artifacts.
 */
async function cleanupDeletedFiles(buildData: BuildData): Promise<void> {
  const { ctx, dependencies, contentMap, toRemove } = buildData
  const { argv } = ctx

  const destinationsToDelete = new Set<FilePath>()
  // remove from cache
  for (const file of toRemove) {
    contentMap.delete(file)
  }
  // Iterate each dependency graph once, removing every deleted file's node,
  // then collecting orphans. eg if a.md is deleted, a.html is orphaned and
  // should be removed.
  Object.values(dependencies).forEach((depGraph) => {
    if (!depGraph) return
    for (const file of toRemove) {
      depGraph.removeNode(file)
    }
    const orphanNodes = depGraph.removeOrphanNodes()
    orphanNodes.forEach((node) => {
      // only delete files that are in the output directory
      if (node.startsWith(argv.output)) {
        destinationsToDelete.add(node)
      }
    })
  })
  await rimraf([...destinationsToDelete])
}

async function partialRebuildFromEntrypoint(
  filepath: string,
  action: FileEvent,
  clientRefresh: () => void,
  buildData: BuildData, // note: this function mutates buildData
) {
  const { ctx, ignored, mut, toRemove } = buildData
  const { argv } = ctx

  // Drafts live under a gitignored `drafts/` directory but must still hot-rebuild
  // in serve (dev) mode so the preview reflects edits; everything else that is
  // gitignored stays ignored.
  if (ignored(filepath) && !(argv.serve && isDraftPath(toPosixPath(filepath)))) {
    return
  }

  const buildStart = new Date().getTime()
  const release = await mut.acquire()
  if (buildData.lastBuildMs > buildStart) {
    release()
    return
  }
  buildData.lastBuildMs = buildStart

  const perf = new PerfTimer()
  console.log(chalk.yellow("Detected change, rebuilding..."))

  try {
    const fp = joinSegments(argv.directory, toPosixPath(filepath)) as FilePath
    const staticResources = getStaticResourcesFromPlugins(ctx)

    await updateDependencyGraphForAction(action, fp, buildData, staticResources)

    if (argv.verbose) {
      console.log(`Updated dependency graphs in ${perf.timeSince()}`)
    }

    perf.addEvent("rebuild")
    const emittedFiles = await emitChangedFiles(fp, buildData, staticResources)
    console.log(
      `Emitted ${emittedFiles} files to \`${argv.output}\` in ${perf.timeSince("rebuild")}`,
    )

    await cleanupDeletedFiles(buildData)

    console.log(chalk.green(`Done rebuilding in ${perf.timeSince()} 🔔`))
    beep.default(1)

    toRemove.clear()
  } finally {
    release()
  }
  clientRefresh()
}

/** Rebuilds the whole site, re-parsing only the files in `batch`. */
async function rebuildSite(batch: ChangeBatch, buildData: BuildData): Promise<void> {
  const { ctx, initialSlugs, contentMap, trackedAssets } = buildData
  const { argv } = ctx
  const perf = new PerfTimer()
  console.log(chalk.yellow("Detected change, rebuilding..."))

  const filesToRebuild: FilePath[] = []
  for (const [fp, event] of batch) {
    if (event === "delete") contentMap.delete(fp)
    else filesToRebuild.push(fp)
  }

  const trackedMarkdown = [...new Set([...contentMap.keys(), ...filesToRebuild])]
  const trackedSlugs = [...trackedMarkdown, ...trackedAssets].map((fp) =>
    slugifyFilePath(path.posix.relative(argv.directory, fp) as FilePath),
  )
  ctx.allSlugs = [...new Set([...initialSlugs, ...trackedSlugs])]

  // Rebuild the title index over all tracked Markdown so `@title` links resolve
  // against current titles, then drop the cache so workers re-read it.
  await buildTitleIndex(ctx, trackedMarkdown)
  resetTitleIndexCache()

  const parsedContent = await parseMarkdown(ctx, filesToRebuild)
  for (const content of parsedContent) {
    const [, vfile] = content
    contentMap.set(getFilePath(vfile), content)
  }
  const filteredContent = filterContent(ctx, [...contentMap.values()])

  await rimraf(path.join(argv.output, ".*"), { glob: true })
  await emitContent(ctx, filteredContent)
  console.log(chalk.green(`Done rebuilding in ${perf.timeSince()}`))
}

function logRebuildError(err: unknown, verbose: boolean): void {
  console.log(chalk.yellow("Rebuild failed. Waiting on a change to fix the error..."))
  if (err instanceof Error) {
    console.log(chalk.red(err.message))
    if (verbose && err.stack) {
      console.log(chalk.red(err.stack))
    }
  } else if (verbose) {
    console.log(chalk.red(err))
  }
}

/** Returns a file-event handler that rebuilds the whole site when Markdown changes. */
function createFullRebuilder(clientRefresh: () => void, buildData: BuildData) {
  const { ctx, ignored, mut, trackedAssets } = buildData
  const { argv } = ctx
  const queueChange = createRebuildQueue(mut, (batch) => rebuildSite(batch, buildData))

  return async (filepath: string, action: FileEvent): Promise<void> => {
    // Drafts live under a gitignored `drafts/` directory but must still hot-rebuild
    // in serve (dev) mode so the preview reflects edits; everything else that is
    // gitignored stays ignored.
    if (ignored(filepath) && !(argv.serve && isDraftPath(toPosixPath(filepath)))) {
      return
    }

    // dont bother rebuilding for non-content files, just track and refresh
    const fp = joinSegments(argv.directory, toPosixPath(filepath)) as FilePath
    if (path.extname(fp) !== ".md") {
      if (action === "delete") trackedAssets.delete(fp)
      else trackedAssets.add(fp)
      clientRefresh()
      return
    }

    try {
      const rebuilt = await queueChange(fp, action)
      if (!rebuilt) return
    } catch (err) {
      logRebuildError(err, argv.verbose)
    }
    clientRefresh()
  }
}

export default async (argv: Argv, mut: Mutex, clientRefresh: () => void) => {
  try {
    return await buildQuartz(argv, mut, clientRefresh)
  } catch (err) {
    trace("\nExiting Quartz due to a fatal error", err)
    return () => {
      // No cleanup needed on fatal error (process will exit)
    }
  }
}
