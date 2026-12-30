/** Arrow typography: ASCII arrows to glyphs, monospace Unicode arrows, and lowered arrows. */

import type { Element, ElementContent, Parent, Root, RootContent, Text } from "hast"

import { h } from "hastscript"
import { visitParents } from "unist-util-visit-parents"

import {
  KATEX_CLASS,
  LOWERED_ARROW_CLASS,
  MONOSPACE_ARROW_CLASS,
  NBSP,
  RIGHT_ARROW_CLASS,
  SMALL_CAPS_CLASS,
  VERSION_NUM_CLASS,
  WORK_TITLE_CLASS,
} from "../../components/constants"
import { type QuartzTransformerPlugin } from "../types"
import { toSkip } from "./formattingSkip"
import { addClass, hasAncestor, hasClass, INLINE_PASSTHROUGH_TAGS, replaceRegex } from "./utils"

/**
 * The spacing around an arrow match. An arrow binds to its right operand, like a
 * binary operator a line breaks before: a word or space on its left gets a
 * breakable space, one on its right an NBSP.
 */
function arrowSpacing(match: RegExpMatchArray): { before: string; after: string } {
  const fullMatch = match[0] ?? /* istanbul ignore next */ ""
  const matchIndex = match.index ?? /* istanbul ignore next */ 0
  const input = match.input ?? /* istanbul ignore next */ ""
  const beforeChar = matchIndex > 0 ? input.charAt(matchIndex - 1) : ""
  const afterChar = input.charAt(matchIndex + fullMatch.length)

  const needsSpaceBefore = fullMatch.startsWith(" ") || /\w/.test(beforeChar)
  const needsNbspAfter = fullMatch.endsWith(" ") || /\w/.test(afterChar)
  return { before: needsSpaceBefore ? " " : "", after: needsNbspAfter ? NBSP : "" }
}

/** Turns ASCII arrows (`->`, `-->`) into a styled "⭢". */
export function formatArrows(tree: Root): void {
  visitParents(tree, "text", (node, ancestors) => {
    const parent = ancestors[ancestors.length - 1] as Parent
    if (!parent || hasAncestor(parent as Element, toSkip, ancestors)) return

    replaceRegex(
      node,
      parent.children.indexOf(node as ElementContent),
      parent,
      // Optional surrounding spaces are consumed so arrowSpacing can replace them.
      /(?:^|(?<= )|\b) ?-{1,2}> ?(?=[\w ]|$)/g,
      (match) => ({ ...arrowSpacing(match), replacedMatch: "⭢" }),
      () => false,
      `span.${RIGHT_ARROW_CLASS}`,
    )
  })
}

export const arrowsToWrap = ["←", "→", "↑", "↓", "↗", "↘", "↖", "↙"]
const arrowRegex = new RegExp(` ?(?<arrow>[${arrowsToWrap.join("")}]) ?`, "g")

/** Wraps Unicode arrows in a monospace span, outside code, KaTeX, and existing arrow spans. */
export function wrapUnicodeArrowsWithMonospaceStyle(tree: Root): void {
  visitParents(tree, "text", (node, ancestors) => {
    const parent = ancestors[ancestors.length - 1] as Parent
    // istanbul ignore next
    if (!parent) return
    const skip = (element: Element) =>
      toSkip(element) || hasClass(element, KATEX_CLASS) || hasClass(element, MONOSPACE_ARROW_CLASS)
    if (hasAncestor(parent as Element, skip, ancestors)) return

    replaceRegex(
      node as Text,
      parent.children.indexOf(node as ElementContent),
      parent,
      arrowRegex,
      (match) => {
        const arrow = match.groups?.arrow ?? /* istanbul ignore next */ match[0].trim()
        return { ...arrowSpacing(match), replacedMatch: h(`span.${MONOSPACE_ARROW_CLASS}`, arrow) }
      },
    )
  })
}

const arrowClasses: readonly string[] = [RIGHT_ARROW_CLASS, MONOSPACE_ARROW_CLASS]

/** The whitespace-only nodes the arrow passes leave beside an arrow. */
const whitespaceOnlyText = /^\s*$/u
// Leading whitespace is tolerated: the space separating an arrow from its
// operand may open the operand's own text node rather than standing as one.
const leadingDigit = /^\s*\p{Nd}/u

/**
 * Classes whose subtree overrides the body's oldstyle figures with a
 * full-height set: lining figures, or a stacked fraction whose numerator
 * reaches above cap height.
 */
const tallFigureClasses: readonly string[] = [
  WORK_TITLE_CLASS,
  "admonition-title-inner",
  "ordinal-num",
  VERSION_NUM_CLASS,
  "fraction",
]

function rendersTallFigures(node: Element): boolean {
  return tallFigureClasses.some((className) => hasClass(node, className))
}

/** Inline elements an arrow's right operand can begin inside of. */
const inlineDescentTags: ReadonlySet<string> = new Set([...INLINE_PASSTHROUGH_TAGS, "abbr"])

/**
 * The run an arrow is seated against: the one to its right, whichever way the
 * arrow points. A drop is about the height of the glyphs the arrow abuts, so a
 * left-pointing arrow is decided by the same neighbor a right-pointing one is.
 */
interface ArrowOperand {
  /** The first ink-bearing text to the arrow's right. */
  readonly text: Text
  /** The inline elements descended through to reach {@link text}. */
  readonly chain: readonly Element[]
}

/**
 * Finds an arrow's {@link ArrowOperand}, descending into inline wrappers. The
 * operand must share the arrow's inline context: the search neither leaves the
 * arrow's own parent nor crosses a boundary it cannot see through — a block
 * element, a KaTeX span (whose figures are the font's own), or an inline
 * element that holds markup but no text of its own.
 */
function findArrowOperand(
  siblings: readonly RootContent[],
  startIndex: number,
  chain: readonly Element[],
): ArrowOperand | undefined {
  for (let i = startIndex; i < siblings.length; i++) {
    const sibling = siblings[i]
    if (sibling.type === "text") {
      if (whitespaceOnlyText.test(sibling.value)) continue
      return { text: sibling, chain }
    }
    if (sibling.type !== "element" || !inlineDescentTags.has(sibling.tagName)) return undefined
    if (hasClass(sibling, KATEX_CLASS)) return undefined
    if (sibling.children.length > 0) {
      return findArrowOperand(sibling.children, 0, [...chain, sibling])
    }
  }
  return undefined
}

/**
 * Tags each arrow whose right operand is set in small caps or oldstyle figures
 * with {@link LOWERED_ARROW_CLASS}, so it can be dropped to that run's optical
 * center (see the class in SCSS).
 */
export function lowerArrowsBeforeShortRuns(tree: Parent): void {
  visitParents(tree, "element", (node: Element, ancestors: Parent[]) => {
    if (!arrowClasses.some((className) => hasClass(node, className))) return
    // An arrow that is the tree's own root has no siblings to seat against.
    const parent = ancestors[ancestors.length - 1]
    if (!parent) return
    const operand = findArrowOperand(parent.children, parent.children.indexOf(node) + 1, [])
    if (!operand) return

    const operandIsSmallCaps = operand.chain.some(
      (element) => hasClass(element, SMALL_CAPS_CLASS) && !hasClass(element, VERSION_NUM_CLASS),
    )
    const operandHasOldstyleFigures =
      leadingDigit.test(operand.text.value) &&
      !hasAncestor(node, rendersTallFigures, ancestors) &&
      !operand.chain.some(rendersTallFigures)

    if (operandIsSmallCaps || operandHasOldstyleFigures) addClass(node, LOWERED_ARROW_CLASS)
  })
}

/** Quartz plugin running ``lowerArrowsBeforeShortRuns``. */
export const LoweredArrows: QuartzTransformerPlugin = () => {
  return {
    name: "loweredArrows",
    htmlPlugins() {
      return [() => lowerArrowsBeforeShortRuns]
    },
  }
}
