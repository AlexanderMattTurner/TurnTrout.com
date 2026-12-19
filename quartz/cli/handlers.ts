import type { CheerioAPI } from "cheerio"
import type { Element as CheerioElement } from "domhandler"

import { Mutex } from "async-mutex"
import chalk from "chalk"
import { load as cheerioLoad } from "cheerio"
import { watch } from "chokidar"
// @ts-expect-error no critical types
import { generate } from "critical"
import { randomUUID } from "crypto"
import {
  analyzeMetafile,
  type BuildContext,
  context,
  build as esBuild,
  type Metafile,
  type Plugin,
} from "esbuild"
import { sassPlugin } from "esbuild-sass-plugin"
import fs, { promises as fsPromises } from "fs"
import http from "http"
import path from "path"
import prettyBytes from "pretty-bytes"
import serveHandler from "serve-handler"
import { type WebSocket, WebSocketServer } from "ws"

import { generateCritical } from "../styles/generate-critical"
import { generatePalette, generateScss, generateScssRecord } from "../styles/generate-variables"
import { type FilePath, slugifyFilePath } from "../util/path"
import { launchCriticalCssBrowser } from "./browser"
// @ts-expect-error Importing from a JS file, no types
import { cacheFile, fp } from "./constants.js"

interface BuildArguments {
  serve?: boolean
  bundleInfo?: boolean
  output: string
  baseDir: string
  port: number
  wsPort: number
  directory: string
}
let cachedCriticalCSS = ""

/**
 * Resets the cached critical CSS (for testing purposes)
 */
export function resetCriticalCSSCache(): void {
  cachedCriticalCSS = ""
}

/**
 * Checks if a port is available by attempting to listen on it
 */
export async function checkPortAvailability(port: number): Promise<void> {
  const testServer = http.createServer()
  try {
    await new Promise<void>((resolve, reject) => {
      testServer.once("error", reject)
      testServer.once("listening", () => {
        testServer.close()
        resolve()
      })
      testServer.listen(port)
    })
  } catch {
    console.error(
      chalk.red(
        `\nError: Port ${port} is already in use. Please free the port or use a different one.`,
      ),
    )
    console.log(chalk.yellow(`Hint: Kill the process using: lsof -ti:${port} | xargs kill`))
    throw new Error(`Port ${port} is already in use`)
  }
}

/**
 * Bundles each `*.inline.ts` client script and imports it as a string, so the
 * build can inline it into pages.
 */
const inlineScriptLoader: Plugin = {
  name: "inline-script-loader",
  setup(build) {
    build.onLoad({ filter: /\.inline\.(?:ts|js)$/ }, async (args) => {
      let pathText: string = await fsPromises.readFile(args.path, "utf8")

      // Remove default exports that we manually inserted
      pathText = pathText.replace("export default", "")
      pathText = pathText.replace("export", "")

      const sourcefile: string = path.relative(path.resolve("."), args.path)
      const resolveDir: string = path.dirname(sourcefile)
      const transpiled = await esBuild({
        stdin: {
          contents: pathText,
          loader: "ts",
          resolveDir,
          sourcefile,
        },
        write: false,
        bundle: true,
        minify: true,
        platform: "browser",
        format: "esm",
      })
      const rawMod: string = transpiled.outputFiles[0].text
      return {
        contents: rawMod,
        loader: "text",
      }
    })
  },
}

/** Serves a request from `publicDir` under the build mutex, logging the response status. */
async function serveAndLog(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  publicDir: string,
  buildMutex: Mutex,
  baseDir: string,
): Promise<void> {
  const release = await buildMutex.acquire()
  try {
    await serveHandler(req, res, {
      public: publicDir,
      directoryListing: false,
      headers: [
        {
          source: "**/*.*",
          headers: [{ key: "Content-Disposition", value: "inline" }],
        },
      ],
    })
    const status: number = res.statusCode
    const statusString: string =
      status >= 200 && status < 300 ? chalk.green(`[${status}]`) : chalk.red(`[${status}]`)
    console.log(statusString + chalk.grey(` ${baseDir}${req.url}`))
  } finally {
    release()
  }
}

/**
 * Wikilinked staged assets arrive slug-cased (spaces → dashes), but files on
 * disk keep their original names. Returns the URL of the literal file when the
 * slugged path doesn't exist, else `url` unchanged.
 */
function resolveStagedAssetUrl(url: string, directory: string): string {
  const rawPath = decodeURIComponent(url.split("?")[0])
  if (fs.existsSync(path.posix.join(directory, rawPath))) return url

  const stagingDir = path.posix.join(directory, "asset_staging")
  const wanted = path.posix.basename(rawPath)
  try {
    const match = fs.readdirSync(stagingDir).find((f) => slugifyFilePath(f as FilePath) === wanted)
    return match ? `/asset_staging/${encodeURIComponent(match)}` : url
  } catch {
    // asset_staging missing or unreadable; serve() returns 404
    return url
  }
}

/** True if `urlPath` (with `.html` added when it has no extension) exists in `output`. */
function htmlExists(output: string, urlPath: string): boolean {
  const file = path.extname(urlPath) === "" ? `${urlPath}.html` : urlPath
  return fs.existsSync(path.posix.join(output, file))
}

/**
 * Resolves clean URLs: serves `/x` from `x.html` and `/x/` from `x/index.html`,
 * and redirects between `/x` and `/x/` when only the other form exists.
 * Returns `null` to serve the request as is.
 */
function routeCleanUrl(
  filepath: string,
  output: string,
): { serve: string } | { redirect: string } | null {
  const indexExists = fs.existsSync(path.posix.join(output, filepath, "index.html"))
  if (filepath.endsWith("/")) {
    if (indexExists) return { serve: filepath }
    const withoutSlash = filepath.slice(0, -1)
    if (htmlExists(output, withoutSlash)) return { redirect: withoutSlash }
    return null
  }
  if (htmlExists(output, filepath)) return { serve: filepath }
  if (indexExists) return { redirect: `${filepath}/` }
  return null
}

/**
 * An esbuild context that bundles the Quartz build script into the cache file,
 * recording a metafile when `bundleInfo` asks for the size breakdown.
 */
function createBundleContext(bundleInfo = false): Promise<BuildContext> {
  return context({
    metafile: bundleInfo,
    entryPoints: [fp],
    outfile: cacheFile,
    bundle: true,
    keepNames: true,
    minifyWhitespace: true,
    minifySyntax: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    jsxImportSource: "preact",
    packages: "external",
    sourcemap: true,
    sourcesContent: false,
    plugins: [
      sassPlugin({
        type: "css-text",
        cssImports: true,
      }),
      inlineScriptLoader,
    ],
  })
}

/** Logs the bundled build script's size and a per-input breakdown. */
async function logBundleInfo(metafile: Metafile | undefined): Promise<void> {
  if (!metafile) throw new Error("esbuild produced no metafile")
  const meta = metafile.outputs["quartz/.quartz-cache/transpiled-build.mjs"]
  console.log(
    `Successfully transpiled ${Object.keys(meta.inputs).length} files (${prettyBytes(meta.bytes)})`,
  )
  console.log(await analyzeMetafile(metafile, { color: true }))
}

/** Rebuilds on any source change, dropping the cached critical CSS when styles change. */
function watchSourceChanges(rebuild: () => Promise<void>): void {
  watch(["**/*.ts", "**/*.tsx", "**/*.scss", "package.json"], {
    ignoreInitial: true,
    ignored: [
      "**/test/**",
      "**/tests/**",
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.spec.ts",
      "**/*.spec.tsx",
    ],
  }).on("all", (_event, fp) => {
    if (fp.endsWith(".scss")) {
      cachedCriticalCSS = ""
      console.log(chalk.yellow("SCSS change detected, invalidating critical CSS cache."))
    }
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    void rebuild()
  })
}

/** Writes the generated SCSS variables, palette, and critical styles. */
async function generateStyles(): Promise<void> {
  await generateScss()
  await generatePalette()
  await generateCritical()
  console.log("SCSS files generated successfully!")
}

/**
 * Returns a function that re-bundles the build script and runs it. Calls hold
 * `buildMutex`; a call superseded by a newer one while waiting returns early.
 */
function createRebuilder(
  argv: BuildArguments,
  ctx: BuildContext,
  buildMutex: Mutex,
  clientRefresh: () => void,
): () => Promise<void> {
  let lastBuildMs = 0
  let cleanupBuild: (() => Promise<void>) | null = null

  return async () => {
    const buildStart = Date.now()
    lastBuildMs = buildStart
    const release = await buildMutex.acquire()
    let result: Awaited<ReturnType<typeof ctx.rebuild>>
    try {
      if (lastBuildMs > buildStart) return

      if (cleanupBuild) {
        await cleanupBuild()
        console.log(chalk.yellow("Detected a source code change, doing a hard rebuild..."))
      }

      result = await ctx.rebuild().catch((err: Error) => {
        throw new Error(`Couldn't parse turntrout.com configuration: ${fp}\nReason: ${err}`)
      })
    } finally {
      release()
    }

    if (argv.bundleInfo) {
      await logBundleInfo(result.metafile)
    }

    // The query string busts Node's module cache so each build loads the fresh bundle
    const modulePath = `../../${cacheFile}?update=${randomUUID()}`
    const { default: buildQuartz } = await import(modulePath)
    cleanupBuild = await buildQuartz(argv, buildMutex, clientRefresh)

    clientRefresh()
  }
}

/** Sends "rebuild" to every client; a socket that fails to send is dropped. */
function broadcastRebuild(connections: Set<WebSocket>): void {
  for (const conn of connections) {
    try {
      conn.send("rebuild")
    } catch (err) {
      console.warn(chalk.yellow(`Failed to notify a WebSocket client of rebuild: ${err}`))
      connections.delete(conn)
    }
  }
}

/** Tracks open WebSocket connections on `port` in `connections`. */
function startRefreshSocket(port: number, connections: Set<WebSocket>): void {
  const wss = new WebSocketServer({ port })
  wss.on("connection", (ws: WebSocket) => {
    connections.add(ws)
    ws.on("close", () => connections.delete(ws))
    ws.on("error", () => connections.delete(ws))
  })
}

/**
 * Serves the built site under `argv.baseDir`, plus staged assets from the
 * content tree, resolving clean URLs to their HTML files.
 */
function handleDevRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  argv: BuildArguments,
  buildMutex: Mutex,
): void {
  if (argv.baseDir && !req.url?.startsWith(argv.baseDir)) {
    console.log(
      chalk.red(`[404] ${req.url} (warning: link outside of site, this is likely a Quartz bug)`),
    )
    res.writeHead(404)
    res.end()
    return
  }

  req.url = req.url?.slice(argv.baseDir.length)

  const serve = (publicDir: string = argv.output) =>
    serveAndLog(req, res, publicDir, buildMutex, argv.baseDir)

  // Staged assets live under <contentDir>/asset_staging/ until the pre-push
  // pipeline uploads them to R2; serve them from the content tree so drafts preview in dev.
  if (req.url?.startsWith("/asset_staging/")) {
    req.url = resolveStagedAssetUrl(req.url, argv.directory)
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    void serve(argv.directory)
    return
  }

  const filepath: string = req.url?.split("?")[0] ?? "/"
  const route = routeCleanUrl(filepath, argv.output)
  if (route && "redirect" in route) {
    const location = argv.baseDir + route.redirect
    res.writeHead(302, { Location: location })
    console.log(chalk.yellow("[302]") + chalk.grey(` ${argv.baseDir}${req.url} -> ${location}`))
    res.end()
    return
  }
  if (route && "serve" in route) {
    req.url = route.serve
  }
  // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
  void serve()
}

/**
 * Handles `npx quartz build`: builds once, or with `--serve` builds, serves the
 * site, and rebuilds on source changes.
 */
export async function handleBuild(argv: BuildArguments): Promise<void> {
  console.log(chalk.bgGreen.black("\n turntrout.com \n"))

  if (argv.serve) {
    await checkPortAvailability(argv.port)
  }

  await generateStyles()
  const ctx = await createBundleContext(argv.bundleInfo)
  const buildMutex = new Mutex()

  if (!argv.serve) {
    // skipcq: JS-0321 — no clients to refresh in a one-off build
    await createRebuilder(argv, ctx, buildMutex, () => {})()
    await ctx.dispose()
    return
  }

  const connections = new Set<WebSocket>()
  const build = createRebuilder(argv, ctx, buildMutex, () => broadcastRebuild(connections))

  if (argv.baseDir !== "" && !argv.baseDir.startsWith("/")) {
    argv.baseDir = `/${argv.baseDir}`
  }

  await build()

  // skipcq: JS-0255
  const server = http.createServer((req, res) => handleDevRequest(req, res, argv, buildMutex))
  server.listen(argv.port)
  startRefreshSocket(argv.wsPort, connections)
  console.log(
    chalk.cyan(
      `Started a turntrout.com server listening at http://localhost:${argv.port}${argv.baseDir}`,
    ),
  )
  console.log("Hint: exit with Ctrl+C")

  watchSourceChanges(build)
}

/** Cheerio load settings for parsing HTML. */
export const loadSettings = {
  xml: false,
  decodeEntities: false,
  _useHtmlParser2: true,
}

/** Inlines the critical CSS into each HTML file's `<head>`, generating it first if needed. */
export async function injectCriticalCSSIntoHTMLFiles(
  htmlFiles: string[],
  outputDir: string,
): Promise<void> {
  await maybeGenerateCriticalCSS(outputDir)

  if (!cachedCriticalCSS) {
    throw new Error("Critical CSS generation failed. Build aborted.")
  }

  for (const file of htmlFiles) {
    try {
      const htmlContent: string = await fsPromises.readFile(file, "utf-8")
      const querier = cheerioLoad(htmlContent, loadSettings)
      querier("style#critical-css").remove()
      querier("head").append(`<style id="critical-css">${cachedCriticalCSS}</style>`)
      reorderHead(querier)
      await fsPromises.writeFile(file, querier.html(loadSettings))
    } catch (err) {
      // A failed injection ships a page with no critical CSS (FOUC), so abort
      // the build rather than continuing.
      throw new Error(`Failed to inject critical CSS into ${file}`, { cause: err })
    }
  }
}

const CRITICAL_CSS_MAX_ATTEMPTS = 5
const CRITICAL_CSS_RETRY_DELAY_MS = 2000

/** Extracts the CSS that test-page.html needs above the fold, using a headless browser. */
async function generatePenthouseCss(outputDir: string): Promise<string> {
  const { css } = await generate({
    inline: false,
    base: outputDir,
    src: "test-page.html",
    width: 1700,
    height: 900,
    css: [
      path.join(outputDir, "index.css"),
      path.join(outputDir, "static", "styles", "katex.min.css"),
    ],
    penthouse: {
      timeout: 120000,
      blockJSRequests: false,
      waitForStatus: "networkidle0",
      renderWaitTime: 2000,
      puppeteer: {
        getBrowser: launchCriticalCssBrowser,
      },
    },
  })
  return css
}

/** Replaces SCSS variables, written as `#{$var}` or bare `$var`, with their values. */
function fillScssVariables(scss: string): string {
  let css = scss
  for (const [key, value] of Object.entries(generateScssRecord())) {
    css = css.replaceAll(`#{$${key}}`, value)
    // Match `$key` only as a whole token: not followed by an identifier
    // continuation char, so replacing `$color` never touches `$color-light`.
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    css = css.replace(new RegExp(`\\$${escapedKey}(?![\\w-])`, "g"), value)
  }
  return css
}

/** Generates and caches critical CSS if not already cached, retrying on failure. */
export async function maybeGenerateCriticalCSS(outputDir: string): Promise<void> {
  if (cachedCriticalCSS !== "") {
    return
  }

  for (let attempt = 1; attempt <= CRITICAL_CSS_MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      console.log(
        `Retrying critical CSS generation (attempt ${attempt}/${CRITICAL_CSS_MAX_ATTEMPTS})...`,
      )
      await new Promise((resolve) => setTimeout(resolve, CRITICAL_CSS_RETRY_DELAY_MS))
    } else {
      console.log("Computing and caching critical CSS...")
    }

    try {
      const css = await generatePenthouseCss(outputDir)
      const manualCriticalCss = await fsPromises.readFile(
        path.resolve("quartz/styles/critical.scss"),
        "utf-8",
      )
      cachedCriticalCSS = css + fillScssVariables(manualCriticalCss)
      console.log("Cached critical CSS with manually-provided styles")
      return
    } catch (error) {
      console.error(
        `Error generating critical CSS (attempt ${attempt}/${CRITICAL_CSS_MAX_ATTEMPTS}):`,
        error,
      )
      if (attempt >= CRITICAL_CSS_MAX_ATTEMPTS) {
        throw new Error(
          `Critical CSS generation failed after ${CRITICAL_CSS_MAX_ATTEMPTS} attempts.`,
          { cause: error },
        )
      }
    }
  }
}

/**
 * Orders `<head>` children for fast first paint: metadata, then preloads and
 * preconnects, the blocking theme scripts, favicons, critical CSS, the other
 * links, and everything else. Throws if any element was gained or lost.
 */
export function reorderHead(querier: CheerioAPI): CheerioAPI {
  const head = querier("head")
  const headChildren = head.children()
  const originalChildren = new Set(headChildren)

  // These scripts should load first to avoid FOUC
  const scriptNamesToPutAtTop = ["detect-initial-state", "instant-scroll-restoration"]
  const scriptsToPutAtTop = headChildren.filter(
    (_i: number, el: CheerioElement): boolean =>
      el.type === "script" && scriptNamesToPutAtTop.includes(el.attribs.id),
  )
  const metaAndTitle = headChildren.filter(
    (_i: number, el: CheerioElement): boolean =>
      el.type === "tag" && (el.tagName === "meta" || el.tagName === "title"),
  )
  const criticalCSS = headChildren.filter(
    (_i: number, el: CheerioElement): boolean =>
      el.type === "style" && el.attribs.id === "critical-css",
  )

  // Links cause Firefox FOUC, so we need to move them before scripts
  const allLinks = headChildren.filter(
    (_i: number, el: CheerioElement): boolean => el.type === "tag" && el.tagName === "link",
  )
  // Preloads and preconnects must come before sync scripts so the browser
  // starts downloading CSS/fonts and establishing connections while the
  // parser-blocking scripts execute.
  const isPreloadOrPreconnect = (_i: number, el: CheerioElement): boolean =>
    el.attribs.rel === "preload" || el.attribs.rel === "preconnect"
  const isFavicon = (_i: number, el: CheerioElement): boolean =>
    el.attribs.rel === "icon" || el.attribs.rel === "apple-touch-icon"
  const preloadAndPreconnect = allLinks.filter(isPreloadOrPreconnect)
  const faviconLinks = allLinks.filter(isFavicon)
  const otherLinks = allLinks.filter((i, el) => !isFavicon(i, el) && !isPreloadOrPreconnect(i, el))

  const elementsSoFar = new Set([
    ...scriptsToPutAtTop,
    ...metaAndTitle,
    ...criticalCSS,
    ...allLinks,
  ])
  const otherElements = headChildren.filter(
    (_i: number, el: CheerioElement): boolean => !elementsSoFar.has(el),
  )

  head
    .empty()
    .append(metaAndTitle)
    .append(preloadAndPreconnect)
    .append(scriptsToPutAtTop)
    .append(faviconLinks)
    .append(criticalCSS)
    .append(otherLinks)
    .append(otherElements)

  assertSameChildren(originalChildren, new Set(head.children()))
  return querier
}

/** Throws if reordering gained or lost any `<head>` element. */
function assertSameChildren(
  originalChildren: ReadonlySet<unknown>,
  finalChildren: ReadonlySet<unknown>,
): void {
  if (!finalChildren.isSubsetOf(originalChildren)) {
    throw new Error("New elements were added to the head")
  }

  if (!finalChildren.isSupersetOf(originalChildren)) {
    const lostElements = originalChildren.difference(finalChildren)
    const lostTags: string[] = Array.from(lostElements).map(
      (el): string => (el as CheerioElement).tagName,
    )
    throw new Error(
      `Head reordering changed number of elements: ${originalChildren.size} -> ${finalChildren.size}. Specifically, the elements ${lostTags.join(", ")} were lost.`,
    )
  }
}
