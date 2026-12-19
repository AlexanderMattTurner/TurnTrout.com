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

/** Each emitter's dependency graph, keyed by emitter name; null if it defines none. */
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

/** Empties the output directory. */
async function cleanOutput(output: string, perf: PerfTimer): Promise<void> {
  perf.addEvent("clean")
  await rimraf(path.join(output, "*"), { glob: true })
  console.log(`Cleaned output directory \`${output}\` in ${perf.timeSince("clean")}`)
}

/** Lists the markdown sources to build, recording every input file's slug on `ctx`. */
async function collectMarkdownPaths(ctx: BuildCtx, perf: PerfTimer): Promise<FilePath[]> {
  const { argv } = ctx
  perf.addEvent("glob")
  const allFiles = await discoverInputFiles(argv)
  const fps = allFiles.filter((fp) => fp.endsWith(".md")).sort()
  console.log(
    `Found ${fps.length} input files from \`${argv.directory}\` in ${perf.timeSince("glob")}`,
  )

  ctx.allSlugs = allFiles.map((fp) => slugifyFilePath(fp as FilePath))
  return fps.map((fp) => joinSegments(argv.directory, fp) as FilePath)
}

/** Counts links across all files before any HTML processing; skipped offline. */
async function countFaviconsUnlessOffline(
  ctx: BuildCtx,
  filePaths: FilePath[],
  perf: PerfTimer,
): Promise<void> {
  if (ctx.argv.offline) {
    console.log(chalk.yellow("Skipping link counting (offline mode)"))
    return
  }

  perf.addEvent("count-links")
  await countAllFavicons(ctx, filePaths)
  console.log(`Counted links in ${perf.timeSince("count-links")}`)
}

/** Builds the title index that link-title binding reads, clearing its cache. */
async function indexTitles(ctx: BuildCtx, filePaths: FilePath[], perf: PerfTimer): Promise<void> {
  perf.addEvent("title-index")
  await buildTitleIndex(ctx, filePaths)
  resetTitleIndexCache()
  console.log(`Built title index in ${perf.timeSince("title-index")}`)
}

/** What a full build hands to serve mode. */
type BuildResult = { parsedFiles: ProcessedContent[]; dependencies: Dependencies }

/**
 * Cleans the output, then parses, filters, and emits every markdown file. With
 * `--fastRebuild`, also returns each emitter's dependency graph.
 */
async function runBuild(ctx: BuildCtx, perf: PerfTimer): Promise<BuildResult> {
  await cleanOutput(ctx.argv.output, perf)
  const filePaths = await collectMarkdownPaths(ctx, perf)
  await countFaviconsUnlessOffline(ctx, filePaths, perf)
  await indexTitles(ctx, filePaths, perf)

  const parsedFiles = await parseMarkdown(ctx, filePaths)
  const filteredContent = filterContent(ctx, parsedFiles)
  const dependencies = ctx.argv.fastRebuild ? await buildDependencyGraphs(ctx, filteredContent) : {}

  await emitContent(ctx, filteredContent)
  console.log(chalk.green(`Done processing ${filePaths.length} files in ${perf.timeSince()} 🔔`))
  beep.default(1)
  return { parsedFiles, dependencies }
}

/**
 * Builds the site while holding `mut`. In serve mode, then watches for changes
 * and returns a function that stops watching.
 */
async function buildQuartz(argv: Argv, mut: Mutex, clientRefresh: () => void) {
  setLogLevelFromArgv(argv)
  const ctx: BuildCtx = { argv, cfg, allSlugs: [] }
  const perf = new PerfTimer()
  if (argv.verbose) logPlugins()

  let built: BuildResult
  const release = await mut.acquire()
  try {
    built = await runBuild(ctx, perf)
  } finally {
    release()
  }

  if (argv.serve) {
    return startServing(ctx, mut, built.parsedFiles, clientRefresh, built.dependencies)
  }
  return () => {
    // No cleanup needed in build-only mode (no resources to clean up)
  }
}

/**
 * Watches the content directory and rebuilds on each change, starting from the
 * already-parsed `initialContent`. Returns a function that closes the watcher.
 */
async function startServing(
  ctx: BuildCtx,
  mut: Mutex,
  initialContent: ProcessedContent[],
  clientRefresh: () => void,
  dependencies: Dependencies,
) {
  const { argv } = ctx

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

/** Merges the graph for a newly added file into the emitter's graph, creating it if absent. */
function mergeAddedGraph(
  dependencies: Dependencies,
  emitterName: string,
  addedGraph: DepGraph<FilePath>,
): void {
  // An emitter may get its first graph when the first Markdown file is added.
  const existingGraph = dependencies[emitterName]
  if (existingGraph !== null) {
    existingGraph.mergeGraph(addedGraph)
  } else {
    dependencies[emitterName] = addedGraph
  }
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
      mergeAddedGraph(dependencies, emitter.name, emitterGraph)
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
 * Re-emits only the outputs that depend on the added, changed, or deleted file,
 * using the emitters' dependency graphs. Mutates `buildData`.
 */
async function partialRebuildFromEntrypoint(
  filepath: string,
  action: FileEvent,
  clientRefresh: () => void,
  buildData: BuildData,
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

/** Records a file event in the rebuild queues: assets are only tracked, Markdown is queued. */
function queueFileEvent(filePath: FilePath, action: FileEvent, buildData: BuildData): void {
  const isAsset = path.extname(filePath) !== ".md"
  if (action === "delete") {
    if (isAsset) buildData.trackedAssets.delete(filePath)
    else buildData.toRemove.add(filePath)
    return
  }
  const queue = isAsset ? buildData.trackedAssets : buildData.toRebuild
  queue.add(filePath)
}

/** Parsed and queued inputs, plus `extra`, minus those queued for removal. */
function liveFiles(buildData: BuildData, extra: Iterable<FilePath> = []): FilePath[] {
  const { contentMap, toRebuild, toRemove } = buildData
  const files = new Set([...contentMap.keys(), ...toRebuild, ...extra])
  return [...files].filter((fp) => !toRemove.has(fp))
}

/** Re-parses queued Markdown, drops removed files, and re-emits the whole site. */
async function rebuildQueuedContent(buildData: BuildData): Promise<void> {
  const { ctx, initialSlugs, contentMap, toRebuild, toRemove, trackedAssets } = buildData
  const { argv } = ctx

  const trackedSlugs = liveFiles(buildData, trackedAssets).map((fp) =>
    slugifyFilePath(path.posix.relative(argv.directory, fp) as FilePath),
  )
  ctx.allSlugs = [...new Set([...initialSlugs, ...trackedSlugs])]

  // Rebuild the title index over all tracked Markdown so `@title` links resolve
  // against current titles, then drop the cache so workers re-read it.
  const trackedMarkdown = liveFiles(buildData).filter((fp) => fp.endsWith(".md"))
  await buildTitleIndex(ctx, trackedMarkdown)
  resetTitleIndexCache()

  const filesToRebuild = [...toRebuild].filter((fp) => !toRemove.has(fp))
  for (const content of await parseMarkdown(ctx, filesToRebuild)) {
    contentMap.set(getFilePath(content[1]), content)
  }
  for (const fp of toRemove) {
    contentMap.delete(fp)
  }

  const filteredContent = filterContent(ctx, [...contentMap.values()])
  await rimraf(path.join(argv.output, ".*"), { glob: true })
  await emitContent(ctx, filteredContent)
}

/** Reports a failed rebuild; serve mode keeps running until the next change. */
function logRebuildError(err: unknown, verbose: boolean | undefined): void {
  console.log(chalk.yellow("Rebuild failed. Waiting on a change to fix the error..."))
  if (err instanceof Error) {
    console.log(chalk.red(err.message))
    if (verbose && err.stack) console.log(chalk.red(err.stack))
  } else if (verbose) {
    console.log(chalk.red(err))
  }
}

/**
 * Rebuilds the whole site after a Markdown file is added, changed, or deleted.
 * Asset changes are only tracked, then the client is refreshed. Mutates `buildData`.
 */
async function rebuildFromEntrypoint(
  fp: string,
  action: FileEvent,
  clientRefresh: () => void,
  buildData: BuildData,
) {
  const { ctx, mut, toRebuild, toRemove } = buildData

  if (isIgnoredChange(fp, buildData)) return

  const filePath = joinSegments(ctx.argv.directory, toPosixPath(fp)) as FilePath
  queueFileEvent(filePath, action, buildData)
  if (path.extname(filePath) !== ".md") {
    clientRefresh()
    return
  }

  const buildStart = new Date().getTime()
  buildData.lastBuildMs = buildStart
  const release = await mut.acquire()

  // A later event is waiting on the mutex and will rebuild with our queued change.
  if (buildData.lastBuildMs > buildStart) {
    release()
    return
  }

  const perf = new PerfTimer()
  console.log(chalk.yellow("Detected change, rebuilding..."))
  try {
    await rebuildQueuedContent(buildData)
    console.log(chalk.green(`Done rebuilding in ${perf.timeSince()}`))
  } catch (err) {
    logRebuildError(err, ctx.argv.verbose)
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
