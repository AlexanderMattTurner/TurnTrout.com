import type { Element, Parent, Root } from "hast"

import gitRoot from "find-git-root"
import { h } from "hastscript"
import path from "path"
import { visit } from "unist-util-visit"
import { fileURLToPath } from "url"

import { cdnBaseUrl, forceHslInvertClass, invertInDarkModeClass } from "../../components/constants"
import { invertedUrl, isInvertibleImage } from "../../components/scripts/invertedAssets"
import { parseJsonObject, readFileIfExists } from "./jsonFiles"

const projectRoot = path.dirname(gitRoot(fileURLToPath(import.meta.url)))

export const labelsPath = path.join(
  projectRoot,
  "quartz",
  "plugins",
  "transformers",
  ".invert_labels.json",
)

export type InvertLabelMap = ReadonlyMap<string, boolean>

function parseLabels(raw: string, source: string): InvertLabelMap {
  const labels = new Map<string, boolean>()
  for (const [key, value] of Object.entries(parseJsonObject(raw, source))) {
    if (value === null || typeof value !== "object" || !("invert" in value)) {
      throw new Error(`${source} entry for ${key} must be {invert, reviewed}`)
    }
    labels.set(key, Boolean((value as { invert: unknown }).invert))
  }
  return labels
}

/** Missing file → empty map; other I/O errors propagate. */
export async function loadInvertLabels(filePath: string = labelsPath): Promise<InvertLabelMap> {
  const raw = await readFileIfExists(filePath)
  return raw === null ? new Map() : parseLabels(raw, filePath)
}

function classTokens(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String)
  if (typeof value === "string") return value.split(/\s+/).filter(Boolean)
  return []
}

export function addInvertClass(node: Element): void {
  const props = (node.properties ??= {})
  const tokens = classTokens(props.className)
  if (!tokens.includes(invertInDarkModeClass)) tokens.push(invertInDarkModeClass)
  props.className = tokens
}

/**
 * True iff this is an inline GIF-replacement video — autoplay+loop+muted —
 * but not the persistent `#pond-video` background. (Hast normalizes the
 * `autoplay` HTML attr to the camelCased property `autoPlay`.)
 */
export function isInlineLoopingVideo(node: Element): boolean {
  if (node.tagName !== "video") return false
  const props = node.properties ?? {}
  if (props.id === "pond-video") return false
  return Boolean(props.autoPlay) && Boolean(props.loop) && Boolean(props.muted)
}

/** Direct `src` plus every `<source src>` child of a video element. */
export function collectVideoSources(node: Element): string[] {
  const sources: string[] = []
  const direct = node.properties?.src
  if (typeof direct === "string") sources.push(direct)
  for (const child of node.children) {
    if (child.type !== "element" || child.tagName !== "source") continue
    const childSrc = child.properties?.src
    if (typeof childSrc === "string") sources.push(childSrc)
  }
  return sources
}

/** URLs whose label decides whether to tag this element. */
function eligibleSources(node: Element): readonly string[] {
  if (node.tagName === "img") {
    const src = node.properties?.src
    return typeof src === "string" ? [src] : []
  }
  return isInlineLoopingVideo(node) ? collectVideoSources(node) : []
}

/**
 * Wrap a raster `<img>` in a `<picture>` whose `<source media="prefers-color-scheme:
 * dark" srcset="<inverted>">` lets the browser pick the precomputed inverted
 * variant in dark mode without ever fetching the light version. Cheaper than
 * canvas inversion and sidesteps Firefox's anti-fingerprinting prompt on
 * `canvas.getImageData`. SVGs and videos are not wrapped — they keep the
 * existing fetch-and-rewrite (SVG) / SVG-filter (video) paths.
 */
export function wrapInDarkModePicture(node: Element, parent: Parent, index: number): void {
  if (parent.type === "element" && (parent as Element).tagName === "picture") return
  const src = node.properties?.src
  if (typeof src !== "string" || !isInvertibleImage(src)) return
  const picture = h("picture", [
    h("source", {
      srcSet: invertedUrl(src),
      media: "(prefers-color-scheme: dark)",
    }),
    node,
  ])
  parent.children[index] = picture
}

/**
 * Adds `crossorigin="anonymous"` to every CDN-hosted `<img>`. `renderPage.tsx`
 * preloads the LCP image with `crossorigin="anonymous"`, and a preload and its
 * img must share a CORS mode or the browser re-fetches. The CDN sends
 * `Access-Control-Allow-Origin: *`; a non-CDN absolute src throws, since it may
 * lack CORS and `crossorigin` would then block the load.
 */
export function addCrossOriginToImages(tree: Root): void {
  visit(tree, "element", (node: Element) => {
    if (node.tagName !== "img") return
    const src = node.properties?.src
    if (typeof src !== "string" || !/^https?:\/\//.test(src)) return
    if (!src.startsWith(cdnBaseUrl)) {
      throw new Error(`addCrossOriginToImages: expected <img src> on ${cdnBaseUrl}, got ${src}`)
    }
    const props = (node.properties ??= {})
    props.crossOrigin ??= "anonymous"
  })
}

/**
 * Adds `crossorigin="anonymous"` to every `<video>` with a captions `<track>`
 * that has a `src`. A text track is fetched in the media element's CORS mode;
 * without `crossorigin` the browser gets an opaque response and drops the
 * track. Tracks with no `src` (the `label="No audio"` markers) are left alone.
 * A non-CDN absolute track src throws, as for images.
 */
export function addCrossOriginToCaptionedVideos(tree: Root): void {
  visit(tree, "element", (node: Element) => {
    if (node.tagName !== "video") return
    const trackSrcs = (node.children as Element[])
      .filter((child) => child.type === "element" && child.tagName === "track")
      .map((track) => track.properties?.src)
      .filter((src): src is string => typeof src === "string")
    if (trackSrcs.length === 0) return
    for (const src of trackSrcs) {
      if (/^https?:\/\//.test(src) && !src.startsWith(cdnBaseUrl)) {
        throw new Error(
          `addCrossOriginToCaptionedVideos: expected <track src> on ${cdnBaseUrl}, got ${src}`,
        )
      }
    }
    const props = (node.properties ??= {})
    props.crossOrigin ??= "anonymous"
  })
}

function stripCacheVersion(url: string): string {
  return url.replace(/[?&]v=\d+$/, "")
}

export function applyLabelsToTree(tree: Root, labels: InvertLabelMap): void {
  visit(tree, "element", (node: Element, index, parent) => {
    const hasLabel = eligibleSources(node).some(
      (src) => labels.get(stripCacheVersion(src)) === true,
    )
    const hasForceClass = classTokens(node.properties?.className).includes(forceHslInvertClass)
    if (!hasLabel && !hasForceClass) return
    if (hasLabel) addInvertClass(node)
    if (node.tagName === "img" && parent && typeof index === "number") {
      wrapInDarkModePicture(node, parent, index)
    }
  })
}

/**
 * Tags `<img>` and inline looping muted `<video>` elements labeled `true` in
 * `.invert_labels.json` with `invert-in-dark-mode`, and wraps labeled rasters in
 * `<picture>` so dark mode fetches the precomputed inverted variant. Labels are
 * read once per plugin instance and shared across every page in the build.
 */
export const InvertInDarkMode = () => {
  let labelsPromise: Promise<InvertLabelMap> | null = null
  const labels = () => (labelsPromise ??= loadInvertLabels())
  return {
    name: "InvertInDarkMode" as const,
    htmlPlugins: () => [
      () => async (tree: Root) => {
        applyLabelsToTree(tree, await labels())
        addCrossOriginToImages(tree)
        addCrossOriginToCaptionedVideos(tree)
      },
    ],
  }
}
