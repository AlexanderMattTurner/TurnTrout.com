import type { Node } from "hast"
import type { Heading, Html, Root } from "mdast"

import { SKIP } from "unist-util-visit"
import { visitParents } from "unist-util-visit-parents"

import type { QuartzTransformerPlugin } from "../types"
import type { TocEntry } from "../vfile"

import { footnoteHeadingId, normalizeNbsp, tocMaxDepth } from "../../components/constants"
import { applyTextTransforms } from "./formatting_improvement_html"
import { resetSlugger, slugify } from "./gfm"
import { EXTERNAL_README_CLASS } from "./populateExternalMarkdown"

export interface Options {
  /** Maximum heading depth to include in TOC (h1-h6) */
  maxDepth: 1 | 2 | 3 | 4 | 5 | 6
  /** Minimum number of entries required to show TOC */
  minEntries: number
  /** Whether to show TOC by default when not specified in frontmatter */
  showByDefault: boolean
  /** Whether TOC should be collapsed by default */
  collapseByDefault: boolean
}

const defaultOptions: Options = {
  // Deepest heading level shown; shared with the built-site checker via
  // config/constants.json so the two can't disagree on the cutoff.
  maxDepth: tocMaxDepth as Options["maxDepth"],
  minEntries: 1,
  showByDefault: true,
  collapseByDefault: false,
}

/** A node's text, keeping math and code in their Markdown delimiters. */
export function customToString(node: Node): string {
  if ((node.type === "inlineMath" || node.type === "math") && "value" in node) {
    return node.type === "inlineMath" ? `$${node.value}$` : `$$${node.value}$$`
  }

  if ((node.type === "code" || node.type === "inlineCode") && "value" in node) {
    return `\`${node.value}\``
  }

  if ("children" in node) {
    return (node.children as Node[]).map(customToString).join("")
  }
  return "value" in node ? String(node.value) : ""
}

/** Removes any HTML tags from a string, returning the text content only. */
export function stripHtmlTagsFromString(html: string): string {
  return html.replace(/<[^>]*>/g, "")
}

/** A heading's display text and the slug of the `id` it renders with. */
export function headingTextAndSlug(heading: Heading): { text: string; slug: string } {
  const text = applyTextTransforms(customToString(heading), { useNbsp: false })
  return { text, slug: slugify(normalizeNbsp(stripHtmlTagsFromString(text))) }
}

/**
 * The `<div>` nesting depth inside an embedded external README after an html
 * node; 0 means outside one. READMEs are inlined as raw HTML, so their headings
 * aren't nested under the wrapper at the mdast stage. Counting divs in document
 * order finds where the wrapper ends, and tolerates divs inside the README itself.
 */
function readmeDepthAfter(htmlValue: string, depth: number): number {
  if (depth === 0) {
    return htmlValue.includes(`class="${EXTERNAL_README_CLASS}"`) ? 1 : 0
  }
  const opens = htmlValue.match(/<div\b/g)?.length ?? 0
  const closes = htmlValue.match(/<\/div>/g)?.length ?? 0
  return depth + opens - closes
}

/**
 * The headings up to `maxDepth` that belong to the page itself, and whether it
 * has footnotes. Blockquotes and embedded READMEs are skipped.
 */
function collectHeadings(
  tree: Root,
  maxDepth: number,
): { headings: TocEntry[]; hasFootnotes: boolean } {
  const headings: TocEntry[] = []
  let hasFootnotes = false
  let readmeDivDepth = 0

  visitParents(tree, (node: Node, ancestors: Node[]) => {
    if (node.type === "html") {
      readmeDivDepth = readmeDepthAfter((node as Html).value ?? "", readmeDivDepth)
      return undefined
    }
    // README headings are namespaced and belong to third parties.
    if (readmeDivDepth > 0) return undefined
    if (
      node.type === "blockquote" ||
      ancestors.some((ancestor) => ancestor.type === "blockquote")
    ) {
      return SKIP
    }

    if (node.type === "footnoteDefinition") hasFootnotes = true
    if (node.type !== "heading" || (node as Heading).depth > maxDepth) return undefined

    const heading = node as Heading
    headings.push({ depth: heading.depth, ...headingTextAndSlug(heading) })
    return undefined
  })
  return { headings, hasFootnotes }
}

/** Collects the page's headings (plus a Footnotes entry) into `file.data.toc`. */
export const TableOfContents: QuartzTransformerPlugin<Partial<Options> | undefined> = (
  userOpts,
) => {
  const opts = { ...defaultOptions, ...userOpts }

  return {
    name: "TableOfContents",
    markdownPlugins() {
      return [
        () => (tree: Root, file) => {
          resetSlugger()
          if (!(file.data.frontmatter?.enableToc ?? opts.showByDefault)) return

          const { headings: toc, hasFootnotes } = collectHeadings(tree, opts.maxDepth)
          const highestDepth = Math.min(opts.maxDepth, ...toc.map((entry) => entry.depth))
          if (hasFootnotes) {
            // Push at `highestDepth` so the `entry.depth - highestDepth` shift
            // below lands Footnotes at 0, the top of the rendered TOC, even when
            // the shallowest body heading is h2+. TableOfContents.buildNestedList
            // silently drops an entry with a negative depth.
            toc.push({ depth: highestDepth, text: "Footnotes", slug: footnoteHeadingId })
          }
          if (toc.length === 0 || toc.length < opts.minEntries) return

          file.data.toc = toc.map((entry) => ({ ...entry, depth: entry.depth - highestDepth }))
          file.data.collapseToc = opts.collapseByDefault
        },
      ]
    },
  }
}

declare module "vfile" {
  interface DataMap {
    toc: readonly TocEntry[]
    collapseToc: boolean
  }
}
