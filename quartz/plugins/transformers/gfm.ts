import type { Element, ElementContent, Root, Text } from "hast"
import type { PluggableList, Plugin as UnifiedPlugin } from "unified"

import GithubSlugger from "github-slugger"
import { headingRank } from "hast-util-heading-rank"
import { toString } from "hast-util-to-string"
import rehypeAutolinkHeadings from "rehype-autolink-headings"
import rehypeSlug from "rehype-slug"
import remarkGfm from "remark-gfm"
import smartypants from "remark-smartypants"
import { visit } from "unist-util-visit"

import { QuartzTransformerPlugin } from "../types"
import { isFootnoteListItem } from "./fixFootnotes"
import { htmlAccessibilityPlugin } from "./htmlAccessibility"
import { spliceAndWrapLastChars } from "./utils"

export interface Options {
  enableSmartyPants: boolean
  linkHeadings: boolean
}

const defaultOptions: Options = {
  enableSmartyPants: true,
  linkHeadings: true,
}

/** True for GFM's footnote back-arrow link (`data-footnote-backref`). */
function isBackArrowLink(node: ElementContent | undefined): node is Element {
  return (
    node?.type === "element" &&
    node.tagName === "a" &&
    Boolean(node.properties?.className?.toString().includes("data-footnote-backref"))
  )
}

/** The last `<p>` child of `node`. */
function lastParagraphOf(node: Element): Element | undefined {
  return node.children?.findLast(
    (child): child is Element => child.type === "element" && child.tagName === "p",
  )
}

/** The back-arrow link ending a footnote's last paragraph, or null. */
export function findFootnoteBackArrow(footnoteNode: Element): Element | null {
  const lastChild = lastParagraphOf(footnoteNode)?.children?.at(-1)
  return isBackArrowLink(lastChild) ? lastChild : null
}

/** Glues a footnote list item's back arrow to the end of its text. */
export function appendArrowToFootnoteListItemVisitor(node: Element) {
  if (isFootnoteListItem(node)) {
    const backArrow = findFootnoteBackArrow(node)
    if (backArrow) {
      maybeSpliceAndAppendBackArrow(node, backArrow)
    }
  }
}

/**
 * Wraps each footnote's back arrow (↩) with the last few characters before it,
 * so the arrow never wraps onto a line of its own.
 */
// istanbul ignore next -- this is a plugin
function footnoteBacklinkPlugin() {
  return (tree: Root) => {
    visit(tree, "element", appendArrowToFootnoteListItemVisitor)
  }
}

/** Adds `aria-label` to heading links that have no direct text content (e.g. KaTeX-only headings). */
export function ensureHeadingLinksHaveAccessibleNames() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if (!headingRank(node)) return

      const link = node.children.find(
        (child) => child.type === "element" && child.tagName === "a",
      ) as Element | undefined
      if (!link) return

      const hasDirectText = link.children.some(
        (child) => child.type === "text" && child.value.trim().length > 0,
      )
      if (hasDirectText) return

      // Extract label from KaTeX <annotation> elements (original LaTeX source)
      const annotations: string[] = []
      visit(link, "element", (child: Element) => {
        if (child.tagName === "annotation") {
          const text = toString(child).trim()
          if (text) annotations.push(text)
        }
      })

      const label =
        annotations.join(" ") ||
        String(node.properties?.id || "heading")
          .replaceAll(/-+/g, " ")
          .trim()

      link.properties = link.properties || {}
      link.properties.ariaLabel = label
    })
  }
}

/**
 * A plugin that transforms GitHub-flavored Markdown into HTML.
 *
 * @param userOpts - The user options for the plugin.
 */
export const GitHubFlavoredMarkdown: QuartzTransformerPlugin<Partial<Options> | undefined> = (
  userOpts,
) => {
  const opts = { ...defaultOptions, ...userOpts }
  return {
    name: "GitHubFlavoredMarkdown",
    markdownPlugins() {
      return opts.enableSmartyPants ? [remarkGfm, smartypants] : [remarkGfm]
    },
    htmlPlugins() {
      // Pass as attacher references (not called) so unified calls them correctly
      const plugins: PluggableList = [footnoteBacklinkPlugin, htmlAccessibilityPlugin]

      if (opts.linkHeadings) {
        plugins.push(
          returnAddIdsToHeadingsFn,
          [
            rehypeAutolinkHeadings as unknown as UnifiedPlugin,
            {
              behavior: "wrap",
              properties: {
                "data-no-popover": "true",
                tabIndex: -1,
              },
            },
          ],
          ensureHeadingLinksHaveAccessibleNames,
        )
      }

      return plugins
    },
  }
}

const slugger = new GithubSlugger()

/** Normalizes heading text before slugging: converts apostrophes, slashes, dashes, and `&` to `-`. */
const slugCharsToConvertRegex = /['‘’/&—]/gu

export function preprocessSlug(headerText: string): string {
  let protoSlug = headerText.replaceAll(slugCharsToConvertRegex, "-")

  // Remove consecutive hyphens
  protoSlug = protoSlug.replaceAll(/-+/g, "-")

  return protoSlug
}

/**
 * Converts header text into a URL-friendly slug.
 */
export function slugify(headerText: string): string {
  const protoSlug = preprocessSlug(headerText)
  const slug = slugger.slug(protoSlug)
  return slug.replaceAll(/-+/g, "-")
}

/** Resets the module-scoped slugger; tests call this between runs to avoid uniqueness-counter leakage. */
export function resetSlugger() {
  slugger.reset()
}

/** Returns a rehype plugin that assigns slugified `id`s to every heading lacking one. */
export function returnAddIdsToHeadingsFn() {
  return (tree: Root) => {
    slugger.reset()

    visit(tree, "element", (node: Element) => {
      if (headingRank(node) && !node.properties.id) {
        node.properties.id = slugify(toString(node))
      }
    })

    rehypeSlug()(tree)
  }
}

/** Removes the GFM-generated back-arrow anchor (`data-footnote-backref`) from a footnote item. */
export function removeBackArrowFromChildren(footnoteParent: Element): void {
  footnoteParent.children = footnoteParent.children.filter((child) => !isBackArrowLink(child))
}

/**
 * Add a back arrow to the footnote. Modifies the footnote node in place.
 *
 * Splices the last few characters from the final text node and wraps them
 * with the back arrow in a nowrap span (`white-space: nowrap`), using the
 * same approach as favicon link icons.
 */
export function maybeSpliceAndAppendBackArrow(node: Element, backArrow: Element): void {
  const lastParagraph = lastParagraphOf(node)
  if (!lastParagraph) return

  removeBackArrowFromChildren(lastParagraph)
  const lastTextNode = lastParagraph.children.findLast(
    (child): child is Text => child.type === "text",
  )
  if (!lastTextNode || lastTextNode.value.trim() === "") {
    lastParagraph.children.push(backArrow)
    return
  }

  lastParagraph.children.push(spliceAndWrapLastChars(lastTextNode, lastParagraph, backArrow))
}
