/**
 * Kerning passes that open the gap between glyphs a font's own kern pairs
 * cannot reach, by wrapping the earlier glyph so CSS can give it a margin.
 */

import type { Element, ElementContent, Parent, Root, Text } from "hast"

import { getTextContent } from "punctilio/rehype"
import { visitParents } from "unist-util-visit-parents"

import {
  HAIR_SPACE,
  LEFT_DOUBLE_QUOTE,
  LEFT_SINGLE_QUOTE,
  NBSP,
  OVERHANG_KERN_CLASSES,
  RIGHT_SINGLE_QUOTE,
} from "../../components/constants"
import { toSkip } from "./formattingSkip"
import {
  type CharSpan,
  hasAncestor,
  hasClass,
  INLINE_PASSTHROUGH_TAGS,
  ITALIC_TAGS,
  wrapCharsInSpan,
} from "./utils"

// Whitespace that flanks a separator slash once slash spacing has run: an
// authored plain space or the NBSP the slash rules glue on.
const SLASH_FLANK_SPACES: ReadonlySet<string> = new Set([" ", NBSP])

/** Offsets of the slashes in `value` flanked on both sides by a plain space or NBSP. */
function spacedSlashOffsets(value: string): number[] {
  const offsets: number[] = []
  for (let i = 0; i < value.length; i++) {
    const isSpacedSlash =
      value[i] === "/" &&
      SLASH_FLANK_SPACES.has(value[i - 1]) &&
      SLASH_FLANK_SPACES.has(value[i + 1])
    if (isSpacedSlash) offsets.push(i)
  }
  return offsets
}

/**
 * Wrap each spaced separator slash in a `<span class="slash-gap-after">` so CSS
 * can widen the gap on its right. The forward lean of "/" crowds the following
 * glyph, so a symmetric space reads as tight after the slash; a right-side
 * margin opens it without inserting a character (find-in-page stays intact).
 *
 * Only a slash flanked by whitespace on both sides within its own text node is
 * a separator — URL and fraction slashes are unspaced and never match. Slashes
 * inside links are skipped so an underline runs past them unbroken.
 */
export function kernSpacedSlashes(tree: Root): void {
  const ops: { parent: Parent; node: Text; offsets: number[] }[] = []
  visitParents(tree, "text", (node: Text, ancestors) => {
    if (!node.value.includes("/")) return
    if (ancestors.some((a) => toSkip(a as Element) || (a as Element).tagName === "a")) return

    const offsets = spacedSlashOffsets(node.value)
    if (offsets.length > 0) {
      ops.push({ parent: ancestors[ancestors.length - 1] as Parent, node, offsets })
    }
  })
  for (const { parent, node, offsets } of ops) {
    wrapCharsInSpan(
      parent,
      node,
      offsets.map((offset) => ({ offset, className: "slash-gap-after" })),
    )
  }
}

const OVERHANG_KERN_CLASS_NAMES: readonly string[] = [...OVERHANG_KERN_CLASSES.values()]

// Marks whose ink starts high and tight against their left edge, so they land
// inside that overhang rather than clearing it and the pair reads as glued
// ("of ’24", "if ‘x"). The font's kern pairs cannot reach across the word
// space separating them.
const CROWDED_AFTER_OVERHANG: ReadonlySet<string> = new Set([
  RIGHT_SINGLE_QUOTE,
  LEFT_SINGLE_QUOTE,
  LEFT_DOUBLE_QUOTE,
  "(",
  "[",
  "{",
])

const OVERHANG_GAP_SPACES: ReadonlySet<string> = new Set([" ", "\t", "\n", NBSP])

/**
 * The first two characters rendered after ``node``, ascending out of inline
 * wrappers so the mark is found across an element boundary ("<em>of</em> ’24")
 * but never across a block boundary.
 */
function followingChars(ancestors: readonly Parent[], node: Text): string {
  let text = ""
  let child: Parent | Text = node
  for (let i = ancestors.length - 1; i >= 0 && text.length < 2; i--) {
    const parent = ancestors[i]
    const index = parent.children.indexOf(child as ElementContent)
    for (let j = index + 1; j < parent.children.length && text.length < 2; j++) {
      const sibling = parent.children[j]
      if (sibling.type === "text") {
        text += sibling.value
      } else if (sibling.type === "element") {
        text += getTextContent(sibling)
      }
    }
    if (parent.type !== "element" || !INLINE_PASSTHROUGH_TAGS.has((parent as Element).tagName)) {
      break
    }
    child = parent
  }
  return text.slice(0, 2)
}

/**
 * Spans for each overhanging glyph in `value` that is followed by a word space
 * and a crowded mark; `following` is the text rendered after the node.
 */
function overhangSpans(value: string, following: string): CharSpan[] {
  const context = value + following
  const spans: CharSpan[] = []
  for (let i = 0; i < value.length; i++) {
    const className = OVERHANG_KERN_CLASSES.get(value[i])
    if (className === undefined) continue
    if (!OVERHANG_GAP_SPACES.has(context[i + 1])) continue
    if (CROWDED_AFTER_OVERHANG.has(context[i + 2])) spans.push({ offset: i, className })
  }
  return spans
}

/**
 * Widen the word space between an overhanging glyph and a crowded mark.
 *
 * The gap is opened with a margin rather than an inserted space character, so
 * the text a reader searches for, selects, or copies is still "of ’24", and it
 * rides the overhanging glyph's trailing edge so a line breaking at that space
 * leaves the mark flush with the line start. Wrapping only the glyph leaves the
 * space itself intact as the line-break opportunity.
 */
export function kernOverhangBeforeMarks(tree: Root): void {
  const ops: { parent: Parent; node: Text; spans: CharSpan[] }[] = []
  visitParents(tree, "text", (node: Text, ancestors) => {
    // A glyph already inside a kern span keeps its lookahead — the mark is
    // still there — so re-running the pass must not nest a second span.
    const skip = (ancestor: Element) =>
      toSkip(ancestor) || OVERHANG_KERN_CLASS_NAMES.some((name) => hasClass(ancestor, name))
    if (ancestors.some((ancestor) => skip(ancestor as Element))) return
    const parent = ancestors[ancestors.length - 1] as Parent
    const spans = overhangSpans(node.value, followingChars(ancestors as readonly Parent[], node))
    if (spans.length > 0) ops.push({ parent, node, spans })
  })
  for (const { parent, node, spans } of ops) {
    wrapCharsInSpan(parent, node, spans)
  }
}

// Upright punctuation with ink near the x-height, which the forward lean of a
// final italic glyph (e.g. "t") crashes into when set solid against it.
const collidingPunctuationRegex = /^[:;]/

/**
 * Prefixes a hair space to the text that directly follows `node` (climbing out
 * of closing inline ancestors) when it opens with colliding punctuation.
 */
function kernAfterItalic(node: Element, ancestors: readonly Parent[]): void {
  let current: ElementContent = node
  for (let depth = ancestors.length - 1; depth >= 0; depth--) {
    const parent = ancestors[depth]
    const index = parent.children.indexOf(current)
    const next = parent.children[index + 1]
    if (next !== undefined) {
      if (next.type === "text" && collidingPunctuationRegex.test(next.value)) {
        next.value = HAIR_SPACE + next.value
      }
      return
    }
    const parentElement = parent as Element
    if (
      parent.type !== "element" ||
      ITALIC_TAGS.has(parentElement.tagName) ||
      !INLINE_PASSTHROUGH_TAGS.has(parentElement.tagName)
    ) {
      return
    }
    current = parentElement
  }
}

/**
 * Insert a hair space between an italic element and a following upright ':'
 * or ';' to open the gap. The space is a text character (not CSS spacing) so
 * an enclosing link's underline runs through it unbroken.
 *
 * The lean carries across closing inline boundaries (`…</em></a>:`), so the
 * search for the following glyph climbs while the italic element closes each
 * phrasing-content ancestor. A closing italic ancestor ends at the same right
 * edge and gets the space on its own visit; the inserted space no longer
 * matches the punctuation regex, so the gap is never doubled.
 */
export function kernItalicBeforePunctuation(tree: Root): void {
  visitParents(tree, "element", (node, ancestors) => {
    if (!ITALIC_TAGS.has(node.tagName) || hasAncestor(node, toSkip, ancestors)) return
    // An empty italic renders no glyph, so there is nothing to kern against.
    if (getTextContent(node).length === 0) return

    kernAfterItalic(node, ancestors)
  })
}
