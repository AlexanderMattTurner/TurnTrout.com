/**
 * Source-level (pre-parse) transforms that cannot run on the mdast because they
 * repair markdown that would parse into the wrong nodes. An HTML comment, for
 * one, opens an HTML block that ends the enclosing list or footnote and
 * re-parses the remainder as indented code.
 *
 * {@link transformOutsideCode} lets the parser decide where a transform may
 * write: it skips the span every `code` node occupies.
 */

import type { Root } from "mdast"

import remarkFrontmatter from "remark-frontmatter"
import remarkGfm from "remark-gfm"
import remarkParse from "remark-parse"
import { unified } from "unified"
import { visit } from "unist-util-visit"

/**
 * Parses markdown for span discovery only; this tree is never emitted.
 *
 * It must carry the same block-level grammar the real pipeline registers, or it
 * reads a different language: without GFM a footnote definition is an ordinary
 * paragraph, so its indented body looks like an indented code block and the
 * transforms are steered away from prose they are supposed to reach.
 */
const sourceParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter, ["yaml", "toml"])

/** Half-open `[start, end)` source offsets of a block the transforms must not touch. */
interface CodeSpan {
  start: number
  end: number
}

/**
 * Source offsets of every code *block* in `src`, in document order.
 *
 * Inline code is deliberately excluded. A `code` node always spans whole lines,
 * so skipping one leaves the surrounding prose line-aligned and the `^`/`$`
 * anchors these transforms rely on keep their meaning; cutting at an
 * `inlineCode` node would split a line into chunks whose edges those anchors
 * read as line boundaries.
 */
function findCodeSpans(src: string): CodeSpan[] {
  const tree = sourceParser.parse(src) as Root
  const spans: CodeSpan[] = []

  visit(tree, "code", (node) => {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    /* istanbul ignore next -- remark-parse records offsets for every node when parsing a string */
    if (start === undefined || end === undefined) return
    spans.push({ start, end })
  })

  // Code blocks never nest and a visit is document-ordered, so the spans come
  // out ascending and disjoint.
  return spans
}

/**
 * Applies `transform` to every run of source outside a code block, leaving
 * fenced and indented code byte-for-byte intact.
 */
export function transformOutsideCode(src: string, transform: (chunk: string) => string): string {
  const out: string[] = []
  let cursor = 0

  for (const span of findCodeSpans(src)) {
    if (span.start > cursor) out.push(transform(src.slice(cursor, span.start)))
    out.push(src.slice(span.start, span.end))
    cursor = span.end
  }
  if (cursor < src.length) out.push(transform(src.slice(cursor)))

  return out.join("")
}
