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

/**
 * Configuration options for the Table of Contents transformer
 * @interface Options
 */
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

  if (["code", "inlineCode"].includes(node.type) && "value" in node) {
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
 * Tracks whether the walk is inside an embedded external README. READMEs are
 * inlined as raw HTML, so their headings are not nested under the wrapper at the
 * mdast stage; counting the wrapper's `<div>` nesting in document order finds
 * them. Their headings are namespaced and belong to third parties.
 */
function readmeDepthAfter(htmlValue: string, depth: number): number {
  if (depth === 0) {
    return htmlValue.includes(`class="${EXTERNAL_README_CLASS}"`) ? 1 : 0
  }
  const opens = htmlValue.match(/<div\b/g)?.length ?? 0
  const closes = htmlValue.match(/<\/div>/g)?.length ?? 0
  return depth + opens - closes
}

interface CollectedHeadings {
  toc: TocEntry[]
  highestDepth: number
  hasFootnotes: boolean
}

/** Collects the TOC entries of headings outside blockquotes and external READMEs. */
function collectTocEntries(tree: Root, maxDepth: number): CollectedHeadings {
  const toc: TocEntry[] = []
  let highestDepth = maxDepth
  let hasFootnotes = false
  let readmeDivDepth = 0

  visitParents(tree, (node: Node, ancestors: Node[]) => {
    if (node.type === "html") {
      readmeDivDepth = readmeDepthAfter((node as Html).value ?? "", readmeDivDepth)
      return undefined
    }
    if (readmeDivDepth > 0) return undefined
    if (node.type === "blockquote" || ancestors.some((a) => a.type === "blockquote")) return SKIP

    if (node.type === "footnoteDefinition") hasFootnotes = true
    if (node.type !== "heading" || (node as Heading).depth > maxDepth) return undefined

    const heading = node as Heading
    highestDepth = Math.min(highestDepth, heading.depth)
    toc.push({ depth: heading.depth, ...headingTextAndSlug(heading) })
    return undefined
  })
  return { toc, highestDepth, hasFootnotes }
}

/**
 * Quartz transformer plugin that generates a table of contents from document headings
 * @param userOpts - Optional configuration options
 * @returns Plugin configuration object
 */
export const TableOfContents: QuartzTransformerPlugin<Partial<Options> | undefined> = (
  userOpts,
) => {
  const opts = { ...defaultOptions, ...userOpts }

  return {
    name: "TableOfContents",
    markdownPlugins() {
      return [
        () => {
          return (tree: Root, file) => {
            resetSlugger()
            if (!(file.data.frontmatter?.enableToc ?? opts.showByDefault)) return

            const { toc, highestDepth, hasFootnotes } = collectTocEntries(tree, opts.maxDepth)
            if (hasFootnotes) {
              // At `highestDepth`, Footnotes normalizes to depth 0, the top of the TOC.
              toc.push({ depth: highestDepth, text: "Footnotes", slug: footnoteHeadingId })
            }
            if (toc.length === 0 || toc.length < opts.minEntries) return

            file.data.toc = toc.map((entry) => ({ ...entry, depth: entry.depth - highestDepth }))
            file.data.collapseToc = opts.collapseByDefault
          }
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
