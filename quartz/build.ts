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

/** Stores parsed files in `contentMap` under their paths, replacing older parses. */
function storeContent(
  contentMap: Map<FilePath, ProcessedContent>,
  parsedFiles: readonly ProcessedContent[],
): void {
  for (const content of parsedFiles) {
    contentMap.set(getFilePath(content[1]), content)
  }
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
 * ignores .gitignore so gitignored content such as `drafts/` is discovered and
 * previewed locally.
 *
 * The per-section visual fixtures under `fixtures/` are gitignored (regenerated
 * from `test-page.md`, never committed), so the gitignore-aware glob skips them in
 * build mode. With `INCLUDE_FIXTURES=true`, they are globbed separately with
 * .gitignore disabled; `RemoveFixtures` still decides what publishes.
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
 * Writes the site-wide indexes that parsing reads: how often each favicon's links
 * occur (skipped offline), and every page's title.
 */
async function buildSiteIndexes(ctx: BuildCtx, filePaths: FilePath[]): Promise<void> {
  const perf = new PerfTimer()
  if (ctx.argv.offline) {
    console.log(chalk.yellow("Skipping link counting (offline mode)"))
  } else {
    await countAllFavicons(ctx, filePaths)
    console.log(`Counted links in ${perf.timeSince()}`)
  }

  perf.addEvent("title-index")
  await buildTitleIndex(ctx, filePaths)
  resetTitleIndexCache()
  console.log(`Built title index in ${perf.timeSince("title-index")}`)
}

/** Everything a dev server needs from the initial build. */
type InitialBuild = { parsedFiles: ProcessedContent[]; dependencies: Dependencies }

/** Replaces the output directory with a full build of the site. */
async function buildSite(ctx: BuildCtx): Promise<InitialBuild> {
  const { argv } = ctx
  const perf = new PerfTimer()

  await rimraf(path.join(argv.output, "*"), { glob: true })
  console.log(`Cleaned output directory \`${argv.output}\` in ${perf.timeSince()}`)

  perf.addEvent("glob")
  const allFiles = await discoverInputFiles(argv)
  const fps = allFiles.filter((fp) => fp.endsWith(".md")).sort()
  console.log(
    `Found ${fps.length} input files from \`${argv.directory}\` in ${perf.timeSince("glob")}`,
  )
  const filePaths = fps.map((fp) => joinSegments(argv.directory, fp) as FilePath)
  ctx.allSlugs = allFiles.map((fp) => slugifyFilePath(fp as FilePath))

  // Parsing reads the indexes, so they must be complete first.
  await buildSiteIndexes(ctx, filePaths)
  const parsedFiles = await parseMarkdown(ctx, filePaths)
  const filteredContent = filterContent(ctx, parsedFiles)

  // Only fast rebuilds use the dependency graphs
  const dependencies = argv.fastRebuild ? await buildDependencyGraphs(ctx, filteredContent) : {}

  await emitContent(ctx, filteredContent)
  console.log(chalk.green(`Done processing ${fps.length} files in ${perf.timeSince()} 🔔`))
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
  if (argv.verbose) logPlugins()

  const initialBuild = await mut.runExclusive(() => buildSite(ctx))
  if (argv.serve) {
    return startServing(ctx, mut, initialBuild, clientRefresh)
  }
  return () => {
    // No cleanup needed in build-only mode (no resources to clean up)
  }
}

/**
 * Watches the content directory and rebuilds on each change, starting from the
 * result of the initial build. Returns a function that closes the watcher.
 */
async function startServing(
  ctx: BuildCtx,
  mut: Mutex,
  { parsedFiles, dependencies }: InitialBuild,
  clientRefresh: () => void,
) {
  const { argv } = ctx

  const contentMap = new Map<FilePath, ProcessedContent>()
  storeContent(contentMap, parsedFiles)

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

  const watcher = watch(".", { persistent: true, cwd: argv.directory, ignoreInitial: true })

  const buildFromEntry = argv.fastRebuild ? partialRebuildFromEntrypoint : rebuildFromEntrypoint
  const rebuildOn = (action: FileEvent) => (fp: string) => {
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    void buildFromEntry(fp, action, clientRefresh, buildData)
  }
  watcher
    .on("add", rebuildOn("add"))
    .on("change", rebuildOn("change"))
    .on("unlink", rebuildOn("delete"))

  return () => watcher.close()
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

  const processedFiles = await parseMarkdown(ctx, [fp])
  storeContent(contentMap, processedFiles)

  // Only content files can gain or lose dependencies (through transclusions).
  if (action === "change" && path.extname(fp) !== ".md") return

  for (const emitter of cfg.plugins.emitters) {
    const emitterGraph =
      (await emitter.getDependencyGraph?.(ctx, processedFiles, staticResources)) ?? null
    if (!emitterGraph) continue

    if (action === "add") {
      const existingGraph = dependencies[emitter.name]
      if (existingGraph !== null) {
        existingGraph.mergeGraph(emitterGraph)
      } else {
        // Might be the first time a Markdown file is added
        dependencies[emitter.name] = emitterGraph
      }
    } else if (emitterGraph.hasNode(fp)) {
      // Only emitters that use the changed file need their graph updated.
      // E.g. the Assets plugin ignores md files, so its graph stays as is.
      dependencies[emitter.name]?.updateIncomingEdgesForNode(emitterGraph, fp)
    }
  }
}

/** The live files to pass to an emitter when `fp` changes; null if `fp` doesn't affect it. */
function filesForEmitter(
  emitterName: string,
  fp: FilePath,
  buildData: BuildData,
): ProcessedContent[] | null {
  const { ctx, dependencies, contentMap, toRemove } = buildData
  const depGraph = dependencies[emitterName]

  if (depGraph === null) {
    // Without a dependency graph, the emitter gets every live file.
    if (ctx.argv.verbose) {
      console.log(
        `Emitter ${emitterName} doesn't define a dependency graph. Calling it with all files...`,
      )
    }
    return [...contentMap.values()].filter(
      ([, vfile]) => vfile.data.filePath && !toRemove.has(vfile.data.filePath),
    )
  }
  if (!depGraph.hasNode(fp)) return null

  // The emitter needs every live input upstream of the outputs `fp` feeds.
  // E.g. if a.md and b.md both feed contentIndex.json, a change to a.md
  // re-emits contentIndex.json from [a.md, b.md].
  return (
    [...depGraph.getLeafNodeAncestors(fp)]
      // Skip deleted files so the emitter doesn't see stale paths
      .filter((file) => !toRemove.has(file))
      .flatMap((file) => {
        const content = contentMap.get(file)
        return content ? [content] : []
      })
  )
}

/**
 * Re-emits files affected by the changed file `fp` and returns the number emitted.
 */
async function emitChangedFiles(
  fp: FilePath,
  buildData: BuildData,
  staticResources: StaticResources,
): Promise<number> {
  const { ctx } = buildData
  let emittedFiles = 0

  for (const emitter of ctx.cfg.plugins.emitters) {
    const files = filesForEmitter(emitter.name, fp, buildData)
    if (files === null) continue

    const emittedFps = await emitter.emit(ctx, files, staticResources)
    if (ctx.argv.verbose) {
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

/** Re-emits the outputs that depend on `fp` and deletes the outputs it orphaned. */
async function rebuildAffectedOutputs(
  fp: FilePath,
  action: FileEvent,
  buildData: BuildData,
): Promise<void> {
  const { argv } = buildData.ctx
  const perf = new PerfTimer()
  const staticResources = getStaticResourcesFromPlugins(buildData.ctx)

  await updateDependencyGraphForAction(action, fp, buildData, staticResources)
  if (argv.verbose) {
    console.log(`Updated dependency graphs in ${perf.timeSince()}`)
  }

  perf.addEvent("rebuild")
  const emittedFiles = await emitChangedFiles(fp, buildData, staticResources)
  console.log(`Emitted ${emittedFiles} files to \`${argv.output}\` in ${perf.timeSince("rebuild")}`)

  await cleanupDeletedFiles(buildData)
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
  if (isIgnoredChange(filepath, buildData)) return

  const buildStart = new Date().getTime()
  const release = await buildData.mut.acquire()
  try {
    if (buildData.lastBuildMs > buildStart) return
    buildData.lastBuildMs = buildStart

    const perf = new PerfTimer()
    console.log(chalk.yellow("Detected change, rebuilding..."))
    const fp = joinSegments(buildData.ctx.argv.directory, toPosixPath(filepath)) as FilePath
    await rebuildAffectedOutputs(fp, action, buildData)
    console.log(chalk.green(`Done rebuilding in ${perf.timeSince()} 🔔`))
    beep.default(1)

    buildData.toRemove.clear()
  } finally {
    release()
  }
  clientRefresh()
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

  // Watcher events add to `toRebuild` while this function awaits, so the files
  // to parse are fixed before the first await.
  const filesToRebuild = [...toRebuild].filter((fp) => !toRemove.has(fp))

  const trackedSlugs = liveFiles(buildData, trackedAssets).map((fp) =>
    slugifyFilePath(path.posix.relative(argv.directory, fp) as FilePath),
  )
  ctx.allSlugs = [...new Set([...initialSlugs, ...trackedSlugs])]

  // Rebuild the title index over all tracked Markdown so `@title` links resolve
  // against current titles, then drop the cache so workers re-read it.
  const trackedMarkdown = liveFiles(buildData).filter((fp) => fp.endsWith(".md"))
  await buildTitleIndex(ctx, trackedMarkdown)
  resetTitleIndexCache()

  storeContent(contentMap, await parseMarkdown(ctx, filesToRebuild))
  for (const fp of toRemove) {
    contentMap.delete(fp)
  }

  const filteredContent = filterContent(ctx, [...contentMap.values()])
  await rimraf(path.join(argv.output, ".*"), { glob: true })
  await emitContent(ctx, filteredContent)
}

/** Reports a failed rebuild; the server keeps running so the next change can fix it. */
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

/** Rebuilds the whole site with every queued change, unless a newer event supersedes this one. */
async function rebuildUnlessSuperseded(
  clientRefresh: () => void,
  buildData: BuildData,
): Promise<void> {
  const buildStart = new Date().getTime()
  buildData.lastBuildMs = buildStart
  const release = await buildData.mut.acquire()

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
    logRebuildError(err, buildData.ctx.argv.verbose)
  }

  release()
  clientRefresh()
  buildData.toRebuild.clear()
  buildData.toRemove.clear()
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
  const { ctx, toRebuild, toRemove, trackedAssets } = buildData
  if (isIgnoredChange(fp, buildData)) return

  const filePath = joinSegments(ctx.argv.directory, toPosixPath(fp)) as FilePath
  if (path.extname(filePath) !== ".md") {
    if (action === "delete") {
      trackedAssets.delete(filePath)
    } else {
      trackedAssets.add(filePath)
    }
    clientRefresh()
    return
  }

  if (action === "delete") {
    toRemove.add(filePath)
  } else {
    toRebuild.add(filePath)
  }
  await rebuildUnlessSuperseded(clientRefresh, buildData)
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
