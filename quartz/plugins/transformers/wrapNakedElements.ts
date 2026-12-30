import type { Element, Parent, Properties, Root, RootContent } from "hast"
import type { Plugin } from "unified"

import { h } from "hastscript"
import { visitParents } from "unist-util-visit-parents"

import type { QuartzTransformerPlugin } from "../types"

import { addClass, hasClass, removeClass } from "./utils"

function isElement(node: Parent | undefined): node is Element {
  return node?.type === "element"
}

function isWhitespaceText(node: RootContent): boolean {
  return node.type === "text" && (!node.value || node.value.trim() === "")
}

/** Replaces `node` in `parent` with a `tagName` element wrapping it. */
function wrapElement(
  node: Element,
  parent: Parent,
  tagName: string,
  properties: Properties = {},
): void {
  const index = parent.children.indexOf(node)
  /* istanbul ignore if */
  if (index === -1) {
    throw new Error("Element is not actually a child of its claimed parent.")
  }
  parent.children.splice(index, 1, h(tagName, properties, [node]))
}

/** The `src` of a media element, else that of its first `<source>` child, else "". */
function getMediaSrc(node: Element): string {
  const src = node.properties?.src
  if (typeof src === "string") return src

  const sourceChild = node.children.find(
    (child): child is Element => child.type === "element" && child.tagName === "source",
  )
  const childSrc = sourceChild?.properties?.src
  return typeof childSrc === "string" ? childSrc : ""
}

const MEDIA_CONTAINER_CLASSES: ReadonlyMap<string, string> = new Map([
  ["video", "video-container"],
  ["audio", "audio-container"],
])

/**
 * Wraps a `<video>` or `<audio>` not already in its container span in one, with
 * `data-src` for the print stylesheet. The video speed controller inserts itself
 * as the first child of a video's parent, so the container keeps it off
 * `<article>`.
 */
function wrapMedia(node: Element, ancestors: Parent[]): void {
  const containerClass = MEDIA_CONTAINER_CLASSES.get(node.tagName)
  if (containerClass === undefined) return
  const parent = ancestors[ancestors.length - 1]
  if (isElement(parent) && hasClass(parent, containerClass)) return

  const src = getMediaSrc(node)
  const properties: Properties = src ? { "data-src": src } : {}
  properties.className = [containerClass]
  wrapElement(node, parent, "span", properties)
}

/** True for semantic containers that are never wrapped in a figure. */
function shouldNotWrapInFigure(element: Element, ancestors: Parent[]): boolean {
  if (
    element.tagName === "figure" ||
    ancestors.some((ancestor) => isElement(ancestor) && ancestor.tagName === "figure")
  ) {
    return true
  }
  return hasClass(element, "admonition-content") || hasClass(element, "admonition")
}

/**
 * Returns the direct child carrying the `float-right` class, looking through a
 * `<picture>` wrapper to its inner element (e.g. a dark-mode-inverted `<img>`).
 */
function findFloatRightChild(figure: Element): Element | undefined {
  for (const child of figure.children) {
    if (child.type !== "element") continue
    if (hasClass(child, "float-right")) return child
    if (child.tagName === "picture") {
      const inner = child.children.find(
        (c): c is Element => c.type === "element" && hasClass(c, "float-right"),
      )
      if (inner) return inner
    }
  }
  return undefined
}

/**
 * When a `<figure>` directly wraps a `float-right` element — as remark-captions
 * does for a captioned float-right image — only the inner element floats while
 * the figure (and its `<figcaption>`) stays in normal flow, stranding the
 * caption. Move the class up to the figure so the whole figure floats together,
 * matching the authored `<figure class="float-right">` pattern.
 */
function promoteFloatRightToFigure(element: Element): void {
  if (element.tagName !== "figure" || hasClass(element, "float-right")) return

  const floatChild = findFloatRightChild(element)
  if (!floatChild) return

  addClass(element, "float-right")
  removeClass(floatChild, "float-right")
}

/**
 * Gives every float-right element a `<figure>`. A paragraph holding only a
 * float-right element becomes the figure; any other non-paragraph parent of a
 * float-right child is wrapped whole; a float-right element directly under the
 * root or a paragraph is wrapped itself.
 */
function wrapFloatRight(element: Element, ancestors: Parent[]): void {
  if (shouldNotWrapInFigure(element, ancestors)) return

  const parent = ancestors[ancestors.length - 1]
  const isParagraph = element.tagName === "p"
  const hasFloatRightChild = element.children.some(
    (child) => child.type === "element" && hasClass(child, "float-right"),
  )
  if (hasFloatRightChild) {
    if (!isParagraph) {
      wrapElement(element, parent, "figure")
      return
    }
    const content = element.children.filter((child) => !isWhitespaceText(child))
    if (content.length === 1) {
      element.tagName = "figure"
      return
    }
    // A paragraph with other content stays; the float-right child is wrapped
    // directly when the walk reaches it.
  }

  const parentIsRootOrParagraph =
    parent.type === "root" || (isElement(parent) && parent.tagName === "p")
  if (hasClass(element, "float-right") && parentIsRootOrParagraph) {
    wrapElement(element, parent, "figure")
  }
}

/**
 * A `.subfigure` holds an image plus its own `<figcaption>`, so it is itself a
 * figure. Authored as a `<div>`/`<span>`, that nests `<figcaption>` outside any
 * `<figure>`, which is invalid; retag it to `<figure>` (nested figures are
 * valid HTML5) so the caption sits in a legal parent.
 */
function normalizeSubfigure(element: Element): void {
  if (element.tagName !== "div" && element.tagName !== "span") return
  if (!hasClass(element, "subfigure")) return
  element.tagName = "figure"
}

const MEDIA_TAG_NAMES: ReadonlySet<string> = new Set([
  "img",
  "picture",
  "video",
  "audio",
  "svg",
  "iframe",
])

/** True for media elements — and the container spans naked media gets wrapped in
 * — that a stranded `<figcaption>` can legitimately caption. */
function isMediaElement(node: Element): boolean {
  if (MEDIA_TAG_NAMES.has(node.tagName)) return true
  return (
    node.tagName === "span" &&
    (hasClass(node, "video-container") || hasClass(node, "audio-container"))
  )
}

/** Returns the media element a sibling carries — the node itself if it is media,
 * or the lone media child of a media-only `<p>` (the form an image takes once
 * rehype wraps it in a paragraph) — else undefined. The media is returned bare
 * so it can be hoisted directly into the `<figure>`, keeping `figure > img`
 * CSS selectors matching. */
function mediaWithin(node: RootContent): Element | undefined {
  if (node.type !== "element") return undefined
  if (isMediaElement(node)) return node
  if (node.tagName !== "p") return undefined
  const meaningful = node.children.filter((child) => !isWhitespaceText(child))
  const only = meaningful.length === 1 ? meaningful[0] : undefined
  return only && only.type === "element" && isMediaElement(only) ? only : undefined
}

/** Finds the nearest non-whitespace sibling in `direction` from `index`. */
function adjacentSibling(children: RootContent[], index: number, direction: 1 | -1): number {
  let cursor = index + direction
  while (cursor >= 0 && cursor < children.length && isWhitespaceText(children[cursor])) {
    cursor += direction
  }
  return cursor >= 0 && cursor < children.length ? cursor : -1
}

/**
 * `remark-captions` turns a `Figure:` paragraph into a `<figcaption>` but cannot
 * wrap raw-HTML media (e.g. an authored `<video>`) into a `<figure>`; authors
 * also hand-write `<figcaption>` above a `<video>`. Either way the caption is
 * stranded as a sibling of `<article>`/`<li>`/`<dd>` — invalid, since
 * `<figcaption>` must be a child of `<figure>`. Wrap the caption together with
 * its adjacent media sibling (preceding if present, else following, so a
 * caption-above-media layout is preserved) into a `<figure>`.
 */
function adoptOrphanedFigcaption(node: Element, ancestors: Parent[]): void {
  if (node.tagName !== "figcaption") return
  // Content is transformed at the document root — the wrapping <article> is
  // added later — so a root parent is the common case, not just element parents.
  const parent = ancestors[ancestors.length - 1]
  if (isElement(parent) && parent.tagName === "figure") return

  const index = parent.children.indexOf(node)
  const prevIndex = adjacentSibling(parent.children, index, -1)
  const prevMedia = prevIndex >= 0 ? mediaWithin(parent.children[prevIndex]) : undefined
  if (prevMedia) {
    const figure = h("figure", [prevMedia, node])
    parent.children.splice(prevIndex, index - prevIndex + 1, figure)
    return
  }

  const nextIndex = adjacentSibling(parent.children, index, 1)
  const nextMedia = nextIndex >= 0 ? mediaWithin(parent.children[nextIndex]) : undefined
  if (nextMedia) {
    const figure = h("figure", [node, nextMedia])
    parent.children.splice(index, nextIndex - index + 1, figure)
  }
}

/**
 * Rehype plugin that visits elements and wraps them appropriately.
 */
const rehypeWrapNakedElements: Plugin<[], Root> = () => {
  return (tree: Root) => {
    // Retag `.subfigure` containers to <figure> before figure-wrapping runs.
    visitParents(tree, "element", normalizeSubfigure)
    visitParents(tree, "element", wrapMedia)
    // Promote float-right from a captioned figure's child up to the figure, so
    // the caption floats with the image rather than stranding in normal flow.
    visitParents(tree, "element", promoteFloatRightToFigure)
    // Then wrap .float-right elements (or their parents) in figure
    visitParents(tree, "element", wrapFloatRight)
    // Finally, give any caption stranded by raw-HTML media a <figure> parent.
    visitParents(tree, "element", adoptOrphanedFigcaption)
  }
}

/** Quartz transformer wrapping bare media in container spans and float-right elements in `<figure>`s. */
export const WrapNakedElements: QuartzTransformerPlugin = () => {
  return {
    name: "WrapNakedElements",
    htmlPlugins() {
      return [rehypeWrapNakedElements]
    },
  }
}
