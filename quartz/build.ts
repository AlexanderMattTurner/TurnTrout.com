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
  toRebuild: Set<FilePath>
  toRemove: Set<FilePath>
  lastBuildMs: number
  dependencies: Dependencies
}

type FileEvent = "add" | "change" | "delete"

function getFilePath(vfile: ProcessedContent[1]): FilePath {
  if (!vfile.data.filePath) {
    throw new Error(`Parsed file missing filePath: ${vfile.path ?? "unknown"}`)
  }
  return vfile.data.filePath
}

/** Logs the loaded plugins by stage. */
function logPlugins(): void {
  const pluginNames = (key: "transformers" | "filters" | "emitters") =>
    cfg.plugins[key].map((plugin) => plugin.name).join(", ")
  console.log(`Loaded ${Object.values(cfg.plugins).flat().length} plugins`)
  console.log(`  Transformers: ${pluginNames("transformers")}`)
  console.log(`  Filters: ${pluginNames("filters")}`)
  console.log(`  Emitters: ${pluginNames("emitters")}`)
}

/**
 * Lists every file in the content directory, relative to it. Serve (dev) mode
 * ignores .gitignore so gitignored drafts are previewed locally. With
 * `INCLUDE_FIXTURES=true`, also lists the gitignored visual-test fixtures under
 * `fixtures/`; `RemoveFixtures` still decides what publishes.
 */
async function discoverInputFiles(argv: Argv): Promise<FilePath[]> {
  const { ignorePatterns } = cfg.configuration
  const trackedFiles = await glob("**/*.*", argv.directory, ignorePatterns, !argv.serve)
  if (process.env.INCLUDE_FIXTURES !== "true") return trackedFiles

  const fixtures = await glob("fixtures/**/*.*", argv.directory, ignorePatterns, false)
  return [...new Set([...trackedFiles, ...fixtures])]
}

/** Asks every emitter which outputs depend on which inputs, for fast rebuilds. */
async function buildDependencyGraphs(
  ctx: BuildCtx,
  content: ProcessedContent[],
): Promise<Dependencies> {
  const staticResources = getStaticResourcesFromPlugins(ctx)
  const dependencies: Dependencies = {}
  for (const emitter of cfg.plugins.emitters) {
    dependencies[emitter.name] =
      (await emitter.getDependencyGraph?.(ctx, content, staticResources)) ?? null
  }
  return dependencies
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
  if (argv.verbose) logPlugins()

  let parsedFiles: ProcessedContent[]
  let dependencies: Dependencies = {}

  const release = await mut.acquire()
  try {
    perf.addEvent("clean")
    await rimraf(path.join(output, "*"), { glob: true })
    console.log(`Cleaned output directory \`${output}\` in ${perf.timeSince("clean")}`)

    perf.addEvent("glob")
    const allFiles = await discoverInputFiles(argv)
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

    if (argv.fastRebuild) {
      dependencies = await buildDependencyGraphs(ctx, filteredContent)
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
    toRebuild: new Set<FilePath>(),
    toRemove: new Set<FilePath>(),
    trackedAssets: new Set<FilePath>(),
    lastBuildMs: 0,
  }

  const watcher = watch(".", {
    persistent: true,
    cwd: argv.directory,
    ignoreInitial: true,
  })

  const buildFromEntry = argv.fastRebuild ? partialRebuildFromEntrypoint : rebuildFromEntrypoint
  watcher
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    .on("add", (fp) => void buildFromEntry(fp, "add", clientRefresh, buildData))
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    .on("change", (fp) => void buildFromEntry(fp, "change", clientRefresh, buildData))
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    .on("unlink", (fp) => void buildFromEntry(fp, "delete", clientRefresh, buildData))

  return async () => {
    await watcher.close()
  }
}

type StaticResources = ReturnType<typeof getStaticResourcesFromPlugins>

/**
 * True for watcher events to skip: gitignored files, except drafts, which live
 * under a gitignored `drafts/` directory but must hot-rebuild in serve mode.
 */
function isIgnoredChange(filepath: string, buildData: BuildData): boolean {
  const { ignored, ctx } = buildData
  return ignored(filepath) && !(ctx.argv.serve && isDraftPath(toPosixPath(filepath)))
}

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

  if (action === "delete") {
    toRemove.add(fp)
    return
  }
  if (action !== "add" && action !== "change") {
    throw new Error(`Unknown action: ${action}`)
  }

  const processedFiles = await parseMarkdown(ctx, [fp])
  processedFiles.forEach(([tree, vfile]) => contentMap.set(getFilePath(vfile), [tree, vfile]))

  // Only content files can gain or lose dependencies (through transclusions).
  if (action === "change" && path.extname(fp) !== ".md") return

  for (const emitter of cfg.plugins.emitters) {
    const emitterGraph =
      (await emitter.getDependencyGraph?.(ctx, processedFiles, staticResources)) ?? null
    if (!emitterGraph) continue

    if (action === "add") {
      // An emitter may get its first graph when the first Markdown file is added.
      const existingGraph = dependencies[emitter.name]
      if (existingGraph !== null) {
        existingGraph.mergeGraph(emitterGraph)
      } else {
        dependencies[emitter.name] = emitterGraph
      }
    } else if (emitterGraph.hasNode(fp)) {
      // Only emitters that use the changed file need their graph updated.
      dependencies[emitter.name]?.updateIncomingEdgesForNode(emitterGraph, fp)
    }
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
    let files: ProcessedContent[]

    if (depGraph === null) {
      // Without a dependency graph, the emitter gets every live file.
      if (argv.verbose) {
        console.log(
          `Emitter ${emitter.name} doesn't define a dependency graph. Calling it with all files...`,
        )
      }
      files = [...contentMap.values()].filter(
        ([, vfile]) => vfile.data.filePath && !toRemove.has(vfile.data.filePath),
      )
    } else if (depGraph.hasNode(fp)) {
      // The emitter needs every live input upstream of the outputs `fp` feeds.
      // E.g. if a.md and b.md both feed contentIndex.json, a change to a.md
      // re-emits contentIndex.json from [a.md, b.md].
      files = [...depGraph.getLeafNodeAncestors(fp)]
        .filter((file) => !toRemove.has(file as FilePath))
        .flatMap((file) => {
          const content = contentMap.get(file as FilePath)
          return content ? [content] : []
        })
    } else {
      continue
    }

    const emittedFps = await emitter.emit(ctx, files, staticResources)
    if (argv.verbose) {
      for (const file of emittedFps) {
        console.log(`[emit:${emitter.name}] ${file}`)
      }
    }
    emittedFiles += emittedFps.length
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

/**
 * Performs a partial rebuild of the site when a file is changed, added, or deleted.
 * @param filepath - The path to the file that was changed.
 * @param action - The type of file change.
 * @param clientRefresh - A function to refresh the client.
 * @param buildData - The build data.
 */
async function partialRebuildFromEntrypoint(
  filepath: string,
  action: FileEvent,
  clientRefresh: () => void,
  buildData: BuildData, // note: this function mutates buildData
) {
  const { ctx, mut, toRemove } = buildData
  const { argv } = ctx

  if (isIgnoredChange(filepath, buildData)) return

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

/**
 * Performs a full rebuild of the site when a file is changed, added, or deleted.
 * @param fp - The path to the file that was changed.
 * @param action - The type of file change.
 * @param clientRefresh - A function to refresh the client.
 * @param buildData - The build data.
 */
async function rebuildFromEntrypoint(
  fp: string,
  action: FileEvent,
  clientRefresh: () => void,
  buildData: BuildData, // note: this function mutates buildData
) {
  const { ctx, mut, initialSlugs, contentMap, toRebuild, toRemove, trackedAssets } = buildData
  const { argv } = ctx

  if (isIgnoredChange(fp, buildData)) return

  // dont bother rebuilding for non-content files, just track and refresh
  fp = toPosixPath(fp)
  const filePath = joinSegments(argv.directory, fp) as FilePath
  if (path.extname(fp) !== ".md") {
    if (action === "add" || action === "change") {
      trackedAssets.add(filePath)
    } else if (action === "delete") {
      trackedAssets.delete(filePath)
    }
    clientRefresh()
    return
  }

  if (action === "add" || action === "change") {
    toRebuild.add(filePath)
  } else if (action === "delete") {
    toRemove.add(filePath)
  }

  const buildStart = new Date().getTime()
  buildData.lastBuildMs = buildStart
  const release = await mut.acquire()

  // there's another build after us, release and let them do it
  if (buildData.lastBuildMs > buildStart) {
    release()
    return
  }

  const perf = new PerfTimer()
  console.log(chalk.yellow("Detected change, rebuilding..."))
  try {
    const filesToRebuild = [...toRebuild].filter((fp) => !toRemove.has(fp))

    const trackedSlugs = [...new Set([...contentMap.keys(), ...toRebuild, ...trackedAssets])]
      .filter((fp) => !toRemove.has(fp))
      .map((fp) => slugifyFilePath(path.posix.relative(argv.directory, fp) as FilePath))

    ctx.allSlugs = [...new Set([...initialSlugs, ...trackedSlugs])]

    // Rebuild the title index over all tracked Markdown so `@title` links resolve
    // against current titles, then drop the cache so workers re-read it.
    const trackedMarkdown = [...new Set([...contentMap.keys(), ...toRebuild])].filter(
      (fp) => !toRemove.has(fp) && fp.endsWith(".md"),
    )
    await buildTitleIndex(ctx, trackedMarkdown)
    resetTitleIndexCache()

    const parsedContent = await parseMarkdown(ctx, filesToRebuild)
    for (const content of parsedContent) {
      const [, vfile] = content
      contentMap.set(getFilePath(vfile), content)
    }

    for (const fp of toRemove) {
      contentMap.delete(fp)
    }

    const parsedFiles = [...contentMap.values()]
    const filteredContent = filterContent(ctx, parsedFiles)

    await rimraf(path.join(argv.output, ".*"), { glob: true })
    await emitContent(ctx, filteredContent)
    console.log(chalk.green(`Done rebuilding in ${perf.timeSince()}`))
  } catch (err) {
    console.log(chalk.yellow("Rebuild failed. Waiting on a change to fix the error..."))
    if (err instanceof Error) {
      console.log(chalk.red(err.message))
      if (argv.verbose && err.stack) {
        console.log(chalk.red(err.stack))
      }
    } else if (argv.verbose) {
      console.log(chalk.red(err))
    }
  }

  release()
  clientRefresh()
  toRebuild.clear()
  toRemove.clear()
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
