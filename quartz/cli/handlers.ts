import type { CheerioAPI } from "cheerio"
import type { Element as CheerioElement } from "domhandler"

import { Mutex } from "async-mutex"
import chalk from "chalk"
import { load as cheerioLoad } from "cheerio"
import { watch } from "chokidar"
// @ts-expect-error no critical types
import { generate } from "critical"
import { createHash, randomUUID } from "crypto"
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

import { blockingScripts } from "../components/constants"
import { generateCritical } from "../styles/generate-critical"
import { generatePalette, generateScss, generateScssRecord } from "../styles/generate-variables"
import { type FilePath, slugifyFilePath } from "../util/path"
import { launchCriticalCssBrowser } from "./browser"
// @ts-expect-error Importing from a JS file, no types
import { cacheFile, fp } from "./constants.js"
import { type BuildCleanup, createSourceRebuilder } from "./sourceRebuilder"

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
    const match = fs
      .readdirSync(stagingDir)
      .find((file) => slugifyFilePath(file as FilePath) === wanted)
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

/**
 * Builds the site, after stopping the last build. Bundles under `buildMutex`,
 * then releases it, because the site build takes it again itself.
 */
async function buildSite(
  argv: BuildArguments,
  ctx: BuildContext,
  buildMutex: Mutex,
  clientRefresh: () => void,
  stopLastBuild: BuildCleanup | null,
): Promise<BuildCleanup> {
  const result = await buildMutex.runExclusive(async () => {
    if (stopLastBuild) {
      await stopLastBuild()
      console.log(chalk.yellow("Detected a source code change, doing a hard rebuild..."))
    }

    return ctx.rebuild().catch((err: Error) => {
      throw new Error(`Couldn't parse turntrout.com configuration: ${fp}\nReason: ${err}`)
    })
  })

  if (argv.bundleInfo) {
    await logBundleInfo(result.metafile)
  }

  // The query string busts Node's module cache so each build loads the fresh bundle
  const modulePath = `../../${cacheFile}?update=${randomUUID()}`
  const { default: buildQuartz } = await import(modulePath)
  const stopBuild: BuildCleanup = await buildQuartz(argv, buildMutex, clientRefresh)
  clientRefresh()
  return stopBuild
}

/** Answers a request with a file from `publicDir`, logging the status. */
async function serveFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  publicDir: string,
  baseDir: string,
): Promise<void> {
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
  const status = res.statusCode
  const color = status >= 200 && status < 300 ? chalk.green : chalk.red
  console.log(color(`[${status}]`) + chalk.grey(` ${baseDir}${req.url}`))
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

  let publicDir = argv.output
  if (req.url?.startsWith("/asset_staging/")) {
    // Staged assets live under <contentDir>/asset_staging/ until the pre-push
    // pipeline uploads them to R2 and rewrites refs to /static/images/posts/.
    // Serve them directly from the content tree so drafts preview in dev.
    req.url = resolveStagedAssetUrl(req.url, argv.directory)
    publicDir = argv.directory
  } else {
    const route = routeCleanUrl(req.url?.split("?")[0] ?? "/", argv.output)
    if (route && "redirect" in route) {
      const location = argv.baseDir + route.redirect
      res.writeHead(302, { Location: location })
      console.log(chalk.yellow("[302]") + chalk.grey(` ${argv.baseDir}${req.url} -> ${location}`))
      res.end()
      return
    }
    if (route) req.url = route.serve
  }

  // Requests wait for a running build, so they never see a half-written site.
  // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
  void buildMutex.runExclusive(() => serveFile(req, res, publicDir, argv.baseDir))
}

/** Serves the built site, and tracks live-reload clients in `connections`. */
function startDevServer(
  argv: BuildArguments,
  buildMutex: Mutex,
  connections: Set<WebSocket>,
): void {
  // skipcq: JS-0255
  const server = http.createServer((req, res) => handleDevRequest(req, res, argv, buildMutex))
  server.listen(argv.port)
  const wss = new WebSocketServer({ port: argv.wsPort })
  wss.on("connection", (ws: WebSocket) => {
    connections.add(ws)
    ws.on("close", () => connections.delete(ws))
    ws.on("error", () => connections.delete(ws))
  })
  console.log(
    chalk.cyan(
      `Started a turntrout.com server listening at http://localhost:${argv.port}${argv.baseDir}`,
    ),
  )
  console.log("Hint: exit with Ctrl+C")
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

  // Generate SCSS files before building
  await generateScss()
  await generatePalette()
  await generateCritical()
  console.log("SCSS files generated successfully!")

  const ctx = await createBundleContext(argv.bundleInfo)
  const buildMutex = new Mutex()

  if (!argv.serve) {
    // skipcq: JS-0321 — no clients to refresh in a one-off build
    await buildSite(argv, ctx, buildMutex, () => {}, null)
    await ctx.dispose()
    return
  }

  const connections = new Set<WebSocket>()
  // Tells every connected client to reload. One bad socket must not prevent the
  // broadcast from reaching the others.
  const clientRefresh = (): void => {
    for (const conn of connections) {
      try {
        conn.send("rebuild")
      } catch (err) {
        console.warn(chalk.yellow(`Failed to notify a WebSocket client of rebuild: ${err}`))
        connections.delete(conn)
      }
    }
  }
  const rebuild = createSourceRebuilder((stopLastBuild) =>
    buildSite(argv, ctx, buildMutex, clientRefresh, stopLastBuild),
  )

  if (argv.baseDir !== "" && !argv.baseDir.startsWith("/")) {
    argv.baseDir = `/${argv.baseDir}`
  }

  await rebuild()
  startDevServer(argv, buildMutex, connections)
  watchSourceChanges(rebuild)
}

/** Cheerio load settings for parsing HTML. */
export const loadSettings = {
  xml: false,
  decodeEntities: false,
  _useHtmlParser2: true,
}

/**
 * Versions a page's links to the site's stylesheet and scripts by the contents of each file.
 * Browsers and Cloudflare may reuse these files for hours without checking for newer ones, so a
 * page must name the ones it needs. `scripts/subfont.sh` changes the stylesheet in production, and
 * updates its version in the pages.
 */
async function versionAssets(querier: CheerioAPI, outputDir: string): Promise<void> {
  const assets = querier('head link[href^="/index.css"], script[src]:not([src^="http"])')
  for (const asset of assets.toArray()) {
    const attribute = asset.name === "link" ? "href" : "src"
    const [url] = asset.attribs[attribute].split("?")
    // Relative URLs also lead to the site's root
    const contents = await fsPromises.readFile(path.join(outputDir, url.replace(/^[./]+/, "")))
    const version = createHash("sha256").update(contents).digest("hex").slice(0, 10)
    querier(asset).attr(attribute, `${url}?v=${version}`)
  }
}

/**
 * Inlines the critical CSS into each HTML file's `<head>`, generating it first if
 * needed, and versions the file's links to the site's stylesheet and scripts.
 * No file is written until the critical CSS is successfully generated.
 */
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
      await versionAssets(querier, outputDir)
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

/**
 * Replaces SCSS variables, written as `#{$var}` or bare `$var`, with their values,
 * since `critical.scss` is inlined without going through the Sass compiler.
 */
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
 * Groups of `<head>` elements, in the order they are written back. Preloads and
 * preconnects precede the parser-blocking scripts so CSS, font, and connection
 * work starts while those scripts run. Links precede the remaining scripts,
 * since links placed after them cause a flash of unstyled content in Firefox.
 */
const HEAD_ORDER = [
  "metadata",
  "preload",
  "blocking-script",
  "favicon",
  "critical-css",
  "other-link",
  "other",
] as const

/** The one group in `HEAD_ORDER` that a `<head>` element belongs to. */
function classifyHeadElement({
  tagName,
  attribs: { id, rel },
}: CheerioElement): (typeof HEAD_ORDER)[number] {
  switch (tagName) {
    case "meta":
    case "title":
      return "metadata"
    case "link":
      if (rel === "preload" || rel === "preconnect") return "preload"
      if (rel === "icon" || rel === "apple-touch-icon") return "favicon"
      return "other-link"
    case "script":
      return blockingScripts.some((script) => script.id === id) ? "blocking-script" : "other"
    case "style":
      return id === "critical-css" ? "critical-css" : "other"
    default:
      return "other"
  }
}

/**
 * Orders `<head>` children for fast first paint, keeping the order within each
 * group. Throws if any element was gained or lost.
 */
export function reorderHead(querier: CheerioAPI): void {
  const head = querier("head")
  const headChildren = head.children()
  const originalChildren = new Set(headChildren)

  const position = (el: CheerioElement) => HEAD_ORDER.indexOf(classifyHeadElement(el))
  const ordered = headChildren.toArray().sort((left, right) => position(left) - position(right))
  head.empty().append(ordered)

  const finalChildren = new Set(head.children())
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
