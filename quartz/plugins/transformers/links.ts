import type { Element, Root } from "hast"
import type { VFile } from "vfile"

import isAbsoluteUrl from "is-absolute-url"
import path from "path"
import { visit } from "unist-util-visit"

import type { QuartzTransformerPlugin } from "../types"

import {
  CAN_TRIGGER_POPOVER_CLASS,
  cdnBaseUrl,
  EXTERNAL_LINK_REL,
  HEADING_TAGS,
  imageCacheVersion,
  MEDIA_TAGS,
} from "../../components/constants"
import {
  type FullSlug,
  type RelativeURL,
  type SimpleSlug,
  simplifySlug,
  splitAnchor,
  stripSlashes,
  transformLink,
  type TransformOptions,
} from "../../util/path"

interface CrawlLinksOptions {
  /** How to resolve Markdown paths */
  markdownLinkResolution: TransformOptions["strategy"]
  /** Strips folders from a link so that it looks nice */
  prettyLinks: boolean
  openLinksInNewTab: boolean
  lazyLoad: boolean
}

const defaultOptions: CrawlLinksOptions = {
  markdownLinkResolution: "absolute",
  prettyLinks: true,
  openLinksInNewTab: true,
  lazyLoad: true,
}

const NON_HIERARCHICAL_SCHEMES = /^(?:data|mailto|tel|javascript|blob):/i

/**
 * Whether a URL should be left as-is (not rewritten by `transformLink`).
 * True for absolute URLs (`https:`), scheme links (`data:`, `mailto:`) and anchors (`#`).
 */
export function isNonRewritableUrl(url: string): boolean {
  return isAbsoluteUrl(url) || url.startsWith("#") || NON_HIERARCHICAL_SCHEMES.test(url)
}

/** A link is external if it doesn't start with #, ., or / */
export function isExternalLink(href: string): boolean {
  return !/^[#./]/.test(href)
}

/** Per-file state shared by the link and media rewriters. */
interface CrawlContext {
  readonly opts: CrawlLinksOptions
  readonly file: VFile
  readonly curSlug: SimpleSlug
  readonly transformOptions: TransformOptions
  /** Collects the slugs of the pages this file links to. */
  readonly outgoing: Set<SimpleSlug>
}

/** The page slug an internal href resolves to, relative to the current page. */
function canonicalSlug(href: string, curSlug: SimpleSlug): FullSlug {
  // Dummy hostname required by WHATWG URL constructor; only the pathname is used
  const url = new URL(href, `https://base.com/${stripSlashes(curSlug, true)}`)
  let canonicalPath = splitAnchor(url.pathname)[0]
  if (canonicalPath.endsWith("/")) {
    canonicalPath += "index"
  }
  // decodeURIComponent needed because WHATWG URL percent-encodes everything
  return decodeURIComponent(stripSlashes(canonicalPath, true)) as FullSlug
}

/** Resolve an internal link's destination and track it as an outgoing link. */
function resolveInternalLink(dest: RelativeURL, node: Element, ctx: CrawlContext): void {
  let full: FullSlug
  try {
    const resolved = transformLink(ctx.file.data.slug as FullSlug, dest, ctx.transformOptions)
    node.properties.href = resolved
    full = canonicalSlug(resolved, ctx.curSlug)
  } catch (err) {
    // A malformed percent-escape (a stray "%" in an authored link) makes
    // decodeURI/decodeURIComponent throw a bare "URI malformed", which would
    // abort the whole build with no indication of the culprit. Rethrow naming the
    // page + link so the author can find and fix it.
    throw new Error(
      `Malformed internal link ${JSON.stringify(dest)} in ${ctx.curSlug}: ` +
        `${(err as Error).message}. Check the percent-encoding (a stray "%" or an ` +
        'incomplete escape like "%zz" must be written as "%25").',
    )
  }
  ctx.outgoing.add(simplifySlug(full))
  node.properties["data-slug"] = full
}

/** Marks an external link, giving bare domains like "example.com" an https:// protocol. */
function processExternalLink(
  node: Element,
  dest: RelativeURL,
  classes: string[],
  ctx: CrawlContext,
): void {
  classes.push("external")
  // Absolute URLs and scheme links (mailto:, tel:, data:, …) already have one.
  if (!isNonRewritableUrl(dest)) {
    node.properties.href = `https://${dest}`
  }
  if (ctx.opts.openLinksInNewTab) {
    node.properties.target = "_blank"
  }
  node.properties.rel = EXTERNAL_LINK_REL
  node.properties.className = classes
}

/**
 * Marks an internal link. Unless it is an anchor or absolute URL, resolves it via
 * `transformLink`, records it as outgoing, and applies prettyLinks.
 */
function processInternalLink(
  node: Element,
  dest: RelativeURL,
  classes: string[],
  parent: Element | null,
  ctx: CrawlContext,
): void {
  classes.push("internal")
  // Header links (e.g. clickable section titles) shouldn't trigger popovers
  const isLinkInsideHeader = parent?.type === "element" && HEADING_TAGS.has(parent.tagName)
  if (!isLinkInsideHeader) {
    classes.push(CAN_TRIGGER_POPOVER_CLASS)
  }
  node.properties.className = classes

  if (isNonRewritableUrl(dest)) return
  resolveInternalLink(dest, node, ctx)

  // prettyLinks: a link whose sole child is non-anchor text shows only its last path segment.
  const [onlyChild] = node.children
  if (
    ctx.opts.prettyLinks &&
    node.children.length === 1 &&
    onlyChild.type === "text" &&
    !onlyChild.value.startsWith("#")
  ) {
    onlyChild.value = path.basename(onlyChild.value)
  }
}

/** Classifies and rewrites an `<a>` element as a same-page, external, or internal link. */
function processAnchor(node: Element, parent: Element | null, ctx: CrawlContext): void {
  if (typeof node.properties.href !== "string") return

  const dest = node.properties.href as RelativeURL
  const classes = (node.properties.className ?? []) as string[]
  if (dest.startsWith("#")) {
    classes.push("same-page-link")
  }

  if (isExternalLink(dest)) {
    processExternalLink(node, dest, classes, ctx)
  } else {
    processInternalLink(node, dest, classes, parent, ctx)
  }
}

export function appendCacheVersion(url: string, version: number = imageCacheVersion): string {
  if (!version) return url
  const separator = url.includes("?") ? "&" : "?"
  return `${url}${separator}v=${version}`
}

/**
 * Set loading strategy and resolve src for media elements (img, video, audio, iframe).
 *
 * All media get `loading="lazy"`. The first content image is promoted to
 * `loading="eager"` with `fetchpriority="high"` by {@link optimizeLcpImage}
 * in the render pipeline, which also adds the `<link rel="preload">`.
 */
function processMedia(node: Element, ctx: CrawlContext): void {
  const originalSrc = node.properties.src
  if (typeof originalSrc !== "string") return

  if (ctx.opts.lazyLoad) {
    node.properties.loading = "lazy"
  }

  const src =
    isNonRewritableUrl(originalSrc) || originalSrc.startsWith("/")
      ? originalSrc
      : transformLink(
          ctx.file.data.slug as FullSlug,
          originalSrc as RelativeURL,
          ctx.transformOptions,
        )
  const isCacheable = src.startsWith("/") || src.startsWith(cdnBaseUrl)
  node.properties.src = isCacheable ? appendCacheVersion(src) : src
}

export const CrawlLinks: QuartzTransformerPlugin<Partial<CrawlLinksOptions> | undefined> = (
  userOpts,
) => {
  const opts = { ...defaultOptions, ...userOpts }
  return {
    name: "LinkProcessing",
    htmlPlugins(buildCtx) {
      return [
        () => (tree: Root, file: VFile) => {
          const ctx: CrawlContext = {
            opts,
            file,
            curSlug: simplifySlug(file.data.slug as FullSlug),
            transformOptions: {
              strategy: opts.markdownLinkResolution,
              allSlugs: buildCtx.allSlugs,
            },
            outgoing: new Set(),
          }

          visit(tree, "element", (node, _index, parent) => {
            if (node.tagName === "a") {
              processAnchor(node, parent?.type === "element" ? parent : null, ctx)
            } else if (MEDIA_TAGS.has(node.tagName)) {
              processMedia(node, ctx)
            }
          })

          file.data.links = [...ctx.outgoing]
        },
      ]
    },
  }
}

declare module "vfile" {
  interface DataMap {
    links: readonly SimpleSlug[]
  }
}
