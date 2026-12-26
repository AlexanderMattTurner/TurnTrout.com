import type { Element, ElementContent, Root } from "hast"

import childProcess, { type SpawnSyncReturns } from "child_process"
import crypto from "crypto"
import gitRoot from "find-git-root"
import fs from "fs/promises"
import sizeOf from "image-size"
import path from "path"
import { visit } from "unist-util-visit"
import { fileURLToPath } from "url"
import { VFile } from "vfile"

import type { BuildCtx } from "../../util/ctx"

import { createWinstonLogger } from "../../util/log"
import { isDraftPath } from "../filters/draft"
import { EXTERNAL_README_CLASS } from "./populateExternalMarkdown"

export const logger = createWinstonLogger("assetDimensions")

const __filepath = fileURLToPath(import.meta.url)
const projectRoot = path.dirname(gitRoot(__filepath))
export const paths = {
  _filepath: __filepath,
  projectRoot,
  assetDimensions: path.join(
    projectRoot,
    "quartz",
    "plugins",
    "transformers",
    ".asset_dimensions.json",
  ),
}
export const numRetries = 3

export interface AssetDimensions {
  width: number
  height: number
}

export interface AssetDimensionMap {
  [src: string]: AssetDimensions | undefined
}

/**
 * Resolves a path containing `asset_staging/` (`../asset_staging/x.png`,
 * `/asset_staging/x.png`, …) to its location under website_content, or null
 * when the path has no `asset_staging/` segment.
 */
export function maybeResolveAssetStagingPath(localPath: string): string | null {
  const idx = localPath.indexOf("asset_staging/")
  if (idx === -1) {
    return null
  }
  return path.join(paths.projectRoot, "website_content", localPath.substring(idx))
}

/**
 * Handles asset dimension processing for images and videos, including caching and fetching dimensions
 * from both local and remote sources.
 */
class AssetProcessor {
  private assetDimensionsCache: AssetDimensionMap | null = null
  private needToSaveCache = false

  /** Test-only: clears in-memory cache and the dirty flag. */
  public resetDirectCacheAndDirtyFlag(): void {
    this.assetDimensionsCache = null
    this.needToSaveCache = false
  }

  /** Test-only: directly replaces the in-memory dimension cache. */
  public setDirectCache(cache: AssetDimensionMap | null): void {
    this.assetDimensionsCache = cache
  }

  /** Test-only: directly sets the "cache needs persisting" flag. */
  public setDirectDirtyFlag(isDirty: boolean): void {
    this.needToSaveCache = isDirty
  }

  /** Loads (or returns the cached) on-disk asset dimensions map; missing file yields empty map. */
  public async maybeLoadDimensionCache(): Promise<AssetDimensionMap> {
    if (this.assetDimensionsCache !== null) {
      return this.assetDimensionsCache
    }
    try {
      const data = await fs.readFile(paths.assetDimensions, "utf-8")
      this.assetDimensionsCache = JSON.parse(data) as AssetDimensionMap
    } catch (error) {
      logger.warn(
        `Could not load asset dimension cache from ${paths.assetDimensions}: ${error}. Starting fresh.`,
      )
      this.assetDimensionsCache = {}
    }
    return this.assetDimensionsCache
  }

  /** Writes the dimension cache to disk when it has unsaved entries. */
  public async maybeSaveAssetDimensions(): Promise<void> {
    if (!this.assetDimensionsCache || !this.needToSaveCache) return

    // A unique temp file keeps parallel workers from clobbering each other's writes.
    const tempFilePath = `${paths.assetDimensions}.tmp.${process.pid}.${crypto.randomUUID()}`
    const data = `${JSON.stringify(this.assetDimensionsCache, null, 2)}\n`
    await fs.writeFile(tempFilePath, data, "utf-8")
    try {
      await fs.rename(tempFilePath, paths.assetDimensions)
    } catch (error) {
      // The temp file may already be gone, so its removal may fail.
      await fs.unlink(tempFilePath).catch(() => undefined)
      // ENOENT means another worker's save raced this one, so the cache is on disk.
      // istanbul ignore next -- race condition that's hard to reliably test
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    this.needToSaveCache = false
  }

  /**
   * Uses ffprobe to get dimensions of video or image assets.
   * @param assetSrc - The source path or URL of the asset
   * @returns Asset dimensions
   */
  public static getAssetDimensionsFfprobe(assetSrc: string): AssetDimensions {
    const ffprobe: SpawnSyncReturns<string> = childProcess.spawnSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height",
        "-of",
        "csv=s=x:p=0",
        assetSrc,
      ],
      { encoding: "utf-8" },
    )
    if ((ffprobe.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new Error(
        "ffprobe command not found. Please install ffmpeg to get dimensions for assets.",
      )
    }
    if (ffprobe.error) {
      throw new Error(`Error spawning ffprobe: ${ffprobe.error.message}`)
    }

    const output = ffprobe.stdout.trim()
    const groups = output.match(/^(?<width>\d+)x(?<height>\d+)/)?.groups
    if (!groups) {
      throw new Error(`Could not parse dimensions from ffprobe output: ${output}`)
    }

    const width = parseInt(groups.width, 10)
    const height = parseInt(groups.height, 10)
    logger.debug(`Local video dimensions for ${assetSrc}: ${width}x${height}`)
    return { width, height }
  }

  /**
   * Determine whether a given source string points to a remote (HTTP/S) resource.
   * Any non-HTTP(S) protocol (including "file://" and relative or absolute paths) is considered local.
   */
  public static isRemoteUrl(src: string): boolean {
    try {
      const parsed = new URL(src)
      return parsed.protocol === "http:" || parsed.protocol === "https:"
    } catch {
      // If URL constructor throws, treat as local path
      return false
    }
  }

  /**
   * Maps a local asset src to a filesystem path: a file:// URL to its path, an
   * `asset_staging/` path into website_content, a root-relative path into
   * quartz/, and any other relative path into website_content.
   */
  private static localAssetPath(src: string): string {
    if (src.startsWith("file://")) return fileURLToPath(src)
    const assetStagingPath = maybeResolveAssetStagingPath(src)
    if (assetStagingPath) return assetStagingPath
    if (src.startsWith("/")) return path.join(paths.projectRoot, "quartz", src.substring(1))
    if (path.isAbsolute(src)) return src
    return path.join(paths.projectRoot, "website_content", src)
  }

  /** Resolves a local asset src to a filesystem path, throwing when the file is missing. */
  private static async resolveLocalAssetPath(src: string): Promise<string> {
    const localPath = AssetProcessor.localAssetPath(src)
    await fs.access(localPath)
    return localPath
  }

  private static readonly videoExts: ReadonlySet<string> = new Set([
    ".mp4",
    ".mov",
    ".m4v",
    ".webm",
    ".mpeg",
    ".mpg",
    ".avi",
    ".mkv",
  ])

  /** Reads an image's dimensions from its bytes; `location` ("local"/"remote") labels logs and errors. */
  private static dimensionsFromBuffer(
    buffer: Buffer,
    assetSrc: string,
    location: "local" | "remote",
  ): AssetDimensions {
    const dimensions = sizeOf(buffer)
    if (typeof dimensions?.width !== "number" || typeof dimensions.height !== "number") {
      throw new Error(
        `Unable to determine ${location} asset dimensions for ${assetSrc}. Type: ${dimensions?.type}`,
      )
    }
    const label = location === "local" ? "Local" : "Remote"
    logger.debug(
      `${label} image dimensions for ${assetSrc}: ${dimensions.width}x${dimensions.height}`,
    )
    return { width: dimensions.width, height: dimensions.height }
  }

  /** Dimensions of a local asset: ffprobe for videos, image-size for images and SVGs. */
  private static async getLocalAssetDimensions(assetSrc: string): Promise<AssetDimensions> {
    const localPath = await AssetProcessor.resolveLocalAssetPath(assetSrc)
    if (AssetProcessor.videoExts.has(path.extname(localPath).toLowerCase())) {
      return AssetProcessor.getAssetDimensionsFfprobe(localPath)
    }
    return AssetProcessor.dimensionsFromBuffer(await fs.readFile(localPath), assetSrc, "local")
  }

  /** Dimensions of a remote asset: ffprobe for raster media, else image-size on the fetched bytes. */
  private static async getRemoteAssetDimensions(
    assetSrc: string,
    /* istanbul ignore next */
    retries = 1,
    /* istanbul ignore next */
    delay = 1000,
  ): Promise<AssetDimensions> {
    for (let i = 0; i < retries; i++) {
      try {
        const response = await fetch(assetSrc)
        if (!response.ok) {
          throw new Error(
            `Failed to fetch asset ${assetSrc}: ${response.status} ${response.statusText}`,
          )
        }

        const contentType = response.headers.get("Content-Type")
        const isSvgRemote = contentType === "image/svg+xml" || assetSrc.endsWith(".svg")
        if (
          !isSvgRemote &&
          (contentType?.startsWith("video/") || contentType?.startsWith("image/"))
        ) {
          // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
          void response.body?.cancel()
          return AssetProcessor.getAssetDimensionsFfprobe(assetSrc)
        }

        const buffer = Buffer.from(await response.arrayBuffer())
        return AssetProcessor.dimensionsFromBuffer(buffer, assetSrc, "remote")
      } catch (error) {
        if (i === retries - 1) throw error
        await new Promise((resolve) => setTimeout(resolve, delay * (i + 1)))
      }
    }
    throw new Error(`Failed to fetch ${assetSrc} after ${retries} attempts.`)
  }

  /**
   * Fetches and parses asset dimensions for both local and remote assets.
   * @param assetSrc - The source URL or path of the asset
   * @param retries - Number of retry attempts for remote assets
   * @returns Promise resolving to asset dimensions or null if failed
   */
  public static async fetchAndParseAssetDimensions(
    assetSrc: string,
    retries = numRetries,
  ): Promise<AssetDimensions | null> {
    return AssetProcessor.isRemoteUrl(assetSrc)
      ? await AssetProcessor.getRemoteAssetDimensions(assetSrc, retries)
      : await AssetProcessor.getLocalAssetDimensions(assetSrc)
  }

  /**
   * Returns the src of a video element, else that of its first `<source>` child.
   * In this project, each video element should have two source elements, one for mp4 and one for webm.
   */
  public static getVideoSource(node: Element): string | undefined {
    const directSrc = node.properties?.src as string | undefined
    if (directSrc) return directSrc

    const source = node.children.find(
      (child: ElementContent) => child.type === "element" && child.tagName === "source",
    ) as Element | undefined
    const sourceSrc = source?.properties?.src
    return typeof sourceSrc === "string" && sourceSrc ? sourceSrc : undefined
  }

  public imageTagsToProcess = ["img", "svg"]

  /** Extracts the URL inside `--mask-url: url(...)` from an inline style string, or null. */
  public static extractMaskUrl(style: string | undefined): string | null {
    if (style === undefined) return null
    const match = style.match(/--mask-url:\s*url\((?<url>[^)]+)\)/)
    return match?.groups?.url ?? null
  }

  /** The src an image or favicon `<svg>` takes its dimensions from, if any. */
  private imageSource(node: Element): string | null {
    const src = node.properties?.src
    if (typeof src === "string" && this.imageTagsToProcess.includes(node.tagName)) return src
    if (node.tagName !== "svg") return null
    return AssetProcessor.extractMaskUrl(node.properties?.style as string | undefined)
  }

  /** Collects the images, then the videos, in `tree` that need dimensions, with their srcs. */
  public collectAssetNodes(tree: Root): { node: Element; src: string }[] {
    const images: { node: Element; src: string }[] = []
    const videos: { node: Element; src: string }[] = []
    visit(tree, "element", (node: Element) => {
      const imageSrc = this.imageSource(node)
      if (imageSrc !== null) images.push({ node, src: imageSrc })
      const videoSrc = node.tagName === "video" ? AssetProcessor.getVideoSource(node) : undefined
      if (videoSrc) videos.push({ node, src: videoSrc })
    })
    return [...images, ...videos]
  }

  /**
   * Processes a single asset by fetching its dimensions and applying them to the node.
   * @param assetInfo - Object containing the DOM node and source URL
   * @param currentDimensionsCache - The current dimensions cache
   * @param retries - Number of retry attempts for remote assets
   * @param offline - If true, skip remote fetches and use cached dimensions only
   * @param tolerateRemoteFailure - If true, a failed remote fetch is logged and
   *   skipped instead of aborting the build (used for third-party README assets)
   */
  public async processAsset(
    assetInfo: { node: Element; src: string },
    currentDimensionsCache: AssetDimensionMap,
    retries = numRetries,
    offline = false,
    tolerateRemoteFailure = false,
  ): Promise<void> {
    const { node, src } = assetInfo
    let dims = currentDimensionsCache[src]
    if (!dims) {
      if (offline && AssetProcessor.isRemoteUrl(src)) {
        logger.debug(`Skipping remote asset in offline mode: ${src}`)
        return
      }
      const fetched = await this.fetchDimensions(src, retries, tolerateRemoteFailure)
      if (!fetched) return
      dims = fetched
      currentDimensionsCache[src] = fetched
      this.needToSaveCache = true
    }
    if (dims.width > 0 && dims.height > 0) applyDimensions(node, dims)
  }

  /**
   * Fetches an asset's dimensions, or returns null for a failed remote fetch
   * when `tolerateRemoteFailure` is set.
   */
  private async fetchDimensions(
    src: string,
    retries: number,
    tolerateRemoteFailure: boolean,
  ): Promise<AssetDimensions | null> {
    try {
      return await AssetProcessor.fetchAndParseAssetDimensions(src, retries)
    } catch (error) {
      if (!tolerateRemoteFailure || !AssetProcessor.isRemoteUrl(src)) throw error
      logger.warn(
        `Skipping dimensions for external README asset ${src}: ${(error as Error).message}`,
      )
      return null
    }
  }
}

export const assetProcessor = new AssetProcessor()

export { AssetProcessor }

/** Stamps `width`, `height`, and an `aspect-ratio` style on an image or video. */
function applyDimensions(node: Element, dims: AssetDimensions): void {
  node.properties = node.properties || {}
  node.properties.width = dims.width
  node.properties.height = dims.height
  let styles = `aspect-ratio: ${dims.width} / ${dims.height};`
  // A video reports no usable intrinsic width until its resource loads, so a
  // shrink-to-fit float-right figure sizes to the 300px default object width
  // and then jumps to the real width on load. Expose the known width so CSS
  // can give such figures a definite width up front.
  if (node.tagName === "video") {
    styles += ` --natural-width: ${dims.width}px;`
  }
  prependStyles(node, styles)
}

/** Prepends CSS declarations to an element's inline style. */
export function prependStyles(node: Element, newStyles: string): void {
  node.properties = node.properties || {}
  const existingStyle = (
    typeof node.properties.style === "string" ? node.properties.style : ""
  ).trim()
  node.properties.style = existingStyle ? `${newStyles} ${existingStyle}` : newStyles
}

/**
 * Given the child images of an img-comparison-slider, returns the dimensions
 * of the image with the widest aspect ratio (i.e. shortest rendered height at
 * equal width). Throws if any image lacks valid dimensions.
 */
export function findWidestAspectRatio(images: Element[]): AssetDimensions {
  if (images.length === 0) {
    throw new Error("findWidestAspectRatio requires at least one image")
  }

  let widest: AssetDimensions = { width: 0, height: 0 }
  let widestRatio = -Infinity
  for (const image of images) {
    const imageWidth = Number(image.properties?.width)
    const imageHeight = Number(image.properties?.height)
    if (!(imageWidth > 0) || !(imageHeight > 0)) {
      throw new Error(
        `img-comparison-slider image missing dimensions: src="${image.properties?.src}"`,
      )
    }
    const aspectRatio = imageWidth / imageHeight
    if (aspectRatio > widestRatio) {
      widestRatio = aspectRatio
      widest = { width: imageWidth, height: imageHeight }
    }
  }
  return widest
}

/**
 * After image dimensions are set, constrain each img-comparison-slider's
 * aspect-ratio to the shorter image so both sides render at the same height.
 * The shadow DOM's overflow:hidden clips the taller image at the bottom.
 */
export function constrainSliderHeight(tree: Root): void {
  visit(tree, "element", (node: Element) => {
    if (node.tagName !== "img-comparison-slider") return

    const images = node.children.filter(
      (child): child is Element => child.type === "element" && child.tagName === "img",
    )
    if (images.length < 2) {
      throw new Error("img-comparison-slider must have at least 2 child <img> elements")
    }

    const widest = findWidestAspectRatio(images)

    // overflow:hidden is required on the element itself so that aspect-ratio
    // is authoritative for non-replaced elements: e.g. a slider 800px wide with
    // aspect-ratio 16/9 has a preferred height of 450px, but the shadow DOM's
    // .second div may contain a 2700px-tall image whose content height would
    // stretch the box beyond 450px without overflow:hidden to enforce the cap.
    prependStyles(node, `aspect-ratio: ${widest.width} / ${widest.height}; overflow: hidden;`)
  })
}

/**
 * Collects every element inside a `div.external-readme` wrapper (produced by
 * `wrapExternalReadme`). Assets embedded from a third-party README point at URLs
 * we don't author, so a fetch failure there must leave the asset without
 * dimensions rather than abort the whole site build.
 */
export function collectExternalReadmeNodes(tree: Root): ReadonlySet<Element> {
  const external = new Set<Element>()
  visit(tree, "element", (node: Element) => {
    const classes = node.properties?.className
    if (!(Array.isArray(classes) && classes.includes(EXTERNAL_README_CLASS))) return
    visit(node, "element", (descendant: Element) => {
      external.add(descendant)
    })
  })
  return external
}

/** Stamps dimensions on every image and video in `tree`, then sizes comparison sliders. */
async function addDimensionsToTree(tree: Root, file: VFile, offline: boolean): Promise<void> {
  // Drafts are stripped by RemoveDrafts before emission, so don't fail
  // the build over a draft that references an asset not yet on disk.
  if (isDraftPath(file.data.filePath ?? file.path ?? "")) return

  const dimensionsCache = await assetProcessor.maybeLoadDimensionCache()
  const externalReadmeNodes = collectExternalReadmeNodes(tree)
  for (const assetInfo of assetProcessor.collectAssetNodes(tree)) {
    await assetProcessor.processAsset(
      assetInfo,
      dimensionsCache,
      numRetries,
      offline,
      externalReadmeNodes.has(assetInfo.node),
    )
  }
  await assetProcessor.maybeSaveAssetDimensions()
  constrainSliderHeight(tree)
}

/**
 * Creates a Quartz plugin that adds width, height, and aspect-ratio CSS to image and video elements.
 * In offline mode, uses cached dimensions only and skips remote asset fetches.
 */
export const addAssetDimensionsFromSrc = () => {
  return {
    name: "AddAssetDimensionsFromSrc",
    htmlPlugins(ctx: BuildCtx) {
      /* istanbul ignore next -- defensive default for offline flag */
      const offline = ctx.argv.offline ?? false
      return [() => (tree: Root, file: VFile) => addDimensionsToTree(tree, file, offline)]
    },
  }
}
