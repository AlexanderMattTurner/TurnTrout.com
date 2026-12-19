import type { Element, ElementContent, Parent, Root, Text } from "hast"

import { h } from "hastscript"
import {
  definePass,
  type ProsePass,
  type ProseView,
  transform,
  type TransformOptions,
  transformView,
  withProseView,
} from "punctilio"
import {
  applyPasses,
  collectProseUnits,
  getTextContent,
  type PassEntry,
  type TextNodeSkipPredicate,
} from "punctilio/rehype"
import { type Transformer } from "unified"
// skipcq: JS-0257
import { visitParents } from "unist-util-visit-parents"

import {
  charsToMoveIntoLinkFromRight,
  LEFT_SINGLE_QUOTE,
  NBSP,
  NOWRAP_SPAN_CLASS,
  RIGHT_SINGLE_QUOTE,
  STRIP_BOUNDARY_TAGS,
  WORD_JOINER,
} from "../../components/constants"
import { type QuartzTransformerPlugin } from "../types"
import { formatArrows, wrapUnicodeArrowsWithMonospaceStyle } from "./arrows"
import { FRACTION_SKIP_TAGS, toSkip } from "./formattingSkip"
import { isGlyphAtom } from "./inlineAtomGlue"
import { kernItalicBeforePunctuation, kernOverhangBeforeMarks, kernSpacedSlashes } from "./kerning"
import {
  fractionRegex,
  hasAncestor,
  hasClass,
  isCode,
  isHeading,
  replaceRegex,
  urlRegexNonGlobal,
} from "./utils"

/**
 * Elements whose text is a literal value rather than prose (form-control
 * labels, document metadata). Their text gets no typography transforms.
 */
export const NON_PROSE_TAGS: ReadonlySet<string> = new Set(["title", "button", "option", "output"])

/**
 * Skip typography transforms on anchor text that equals its href, so URL-like
 * link text (e.g. `<a href="https://x/y">https://x/y</a>`) is not mangled by
 * slash spacing, hyphen rewrites, etc.
 */
export const shouldSkipLinkUrlText: TextNodeSkipPredicate = (textNode, ancestors) => {
  const parent = ancestors[ancestors.length - 1]
  if (parent?.tagName !== "a") return false
  const href = parent.properties?.href
  return typeof href === "string" && href === textNode.value
}

// Spacing characters around a slash that the slash rules may absorb or pad.
// NBSP is deliberately absent: an NBSP next to a slash is real content, so it
// anchors the lookahead (and blocks re-padding an already-padded slash).
const SLASH_PLAIN_SPACES = new Set([" ", "\t", "\n", "\r", "\f", "\v"])

function isPlainDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9"
}

/**
 * The slash must be preceded by visible content: a non-space character that
 * is not a digit (leave fractions alone), "/", or "<". An element boundary
 * immediately before `start` counts as content, whatever sits on its far side.
 */
function passesLeftSlashGuard(view: ProseView, start: number): boolean {
  if (view.hasBoundary(start)) {
    return true
  }
  if (start === 0) {
    return false
  }
  const prev = view.text[start - 1]
  return /\S/.test(prev) && !/[\d/<]/.test(prev)
}

/**
 * "h/t" is kept verbatim. The h and t must sit in the same text node as the
 * slash; a boundary on either flank of "h/t" acts as a word boundary.
 */
function isHatTipSlash(view: ProseView, slashIdx: number): boolean {
  const text = view.text
  if (text[slashIdx - 1] !== "h" || text[slashIdx + 1] !== "t") {
    return false
  }
  if (view.hasBoundary(slashIdx) || view.hasBoundary(slashIdx + 1)) {
    return false
  }
  const hIdx = slashIdx - 1
  const afterTIdx = slashIdx + 2
  const wordBeforeH = hIdx > 0 && !view.hasBoundary(hIdx) && /\w/.test(text[hIdx - 1])
  const wordAfterT =
    afterTIdx < text.length && !view.hasBoundary(afterTIdx) && /\w/.test(text[afterTIdx])
  return !wordBeforeH && !wordAfterT
}

/**
 * Pad one slash so it gets breathing room. The slash binds to the preceding
 * word (NBSP on its left, matching the site's dash policy) while the right
 * side stays a plain space, so a line may break after the slash but never
 * start with one. Each side is decided independently:
 *
 * - on the left, a plain space is converted to NBSP; on the right, a plain
 *   space is kept as-is;
 * - at an element boundary, the neighboring node's text (including any space
 *   it carries) is left untouched and the padding character is glued onto the
 *   slash's side of the boundary instead — empty inline elements must never
 *   swallow the slash or its padding;
 * - otherwise the padding character is inserted directly against the slash.
 *
 * Returns true when the slash matched, so the digit-slash rule doesn't
 * double-process it.
 */
function applyMainSlashRule(view: ProseView, slashIdx: number): boolean {
  const text = view.text
  const leftBoundary = view.hasBoundary(slashIdx)
  const spaceBefore = !leftBoundary && text[slashIdx - 1] === " "
  const guardOk =
    leftBoundary ||
    (spaceBefore ? passesLeftSlashGuard(view, slashIdx - 1) : passesLeftSlashGuard(view, slashIdx))
  if (!guardOk) {
    return false
  }

  const afterIdx = slashIdx + 1
  const rightBoundary = view.hasBoundary(afterIdx)
  const spaceAfter = text[afterIdx] === " "
  const lookIdx = afterIdx + (spaceAfter ? 1 : 0)
  const lookChar = text[lookIdx]
  // The slash needs following content (at most one plain space away), and
  // must not start a "//" run unless a boundary separates the two slashes.
  if (lookChar === undefined || SLASH_PLAIN_SPACES.has(lookChar)) {
    return false
  }
  if (lookChar === "/" && !view.hasBoundary(lookIdx)) {
    return false
  }

  if (leftBoundary) {
    view.replace(slashIdx, slashIdx, NBSP, { bind: "right" })
  } else if (spaceBefore) {
    view.replace(slashIdx - 1, slashIdx, NBSP)
  } else {
    view.replace(slashIdx, slashIdx, NBSP)
  }
  if (rightBoundary) {
    view.replace(afterIdx, afterIdx, " ", { bind: "left" })
  } else if (!spaceAfter) {
    view.replace(afterIdx, afterIdx, " ")
  }
  return true
}

/**
 * A digit directly before a slash (same text node) followed by a non-digit
 * gets NBSP padding: "3/month" → "3 / month". End-of-prose and an element
 * boundary after the slash both count as non-digit context.
 */
function applyNumberSlashRule(view: ProseView, slashIdx: number): void {
  if (view.hasBoundary(slashIdx) || !isPlainDigit(view.text[slashIdx - 1])) {
    return
  }
  const afterIdx = slashIdx + 1
  const nonNumberAfter =
    afterIdx === view.text.length ||
    view.hasBoundary(afterIdx) ||
    !isPlainDigit(view.text[afterIdx])
  if (!nonNumberAfter) {
    return
  }
  view.replace(slashIdx, afterIdx, `${NBSP}/ `)
}

function applySlashSpacing(view: ProseView): void {
  const text = view.text
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "/" || isHatTipSlash(view, i)) {
      continue
    }
    if (!applyMainSlashRule(view, i)) {
      applyNumberSlashRule(view, i)
    }
  }
}

/**
 * Space out slashes so "dog/cat" reads "dog / cat", with an NBSP binding the
 * slash to the preceding word and a breakable space after it. Dual-input
 * pass: string in → string out; ProseView in → edits committed in place.
 */
export function spacesAroundSlashes(input: string): string
export function spacesAroundSlashes(input: ProseView): void
export function spacesAroundSlashes(input: string | ProseView): string | void {
  if (typeof input === "string") {
    return withProseView(input, applySlashSpacing)
  }
  applySlashSpacing(input)
  input.commit()
  return undefined
}

/**
 * Strip whitespace adjacent to the inside boundary of an inline element.
 *
 * Covers two visual categories — text styling (`<em>`, `<strong>`, `<i>`,
 * `<b>`) and visually-bound rendering where an underline / strikethrough /
 * background extends across the whole element (`<a>`, `<u>`, `<ins>`,
 * `<mark>`, `<del>`, `<s>`). Both get both sides stripped: markdown won't
 * normally produce trailing whitespace inside emphasis (the closing delimiter
 * rejects it), so any trailing whitespace we see is either raw HTML or a
 * transformer accident and is safe to clean.
 *
 * The tag list is shared with the built-site check via
 * `config/constants.json:stripBoundaryWhitespaceTags`.
 */
export function stripInlineBoundaryWhitespace(tree: Root): void {
  visitParents(tree, "element", (node) => {
    if (!STRIP_BOUNDARY_TAGS.has(node.tagName)) return
    trimTextChild(node, "leading")
    trimTextChild(node, "trailing")
  })
}

function trimTextChild(node: Element, side: "leading" | "trailing"): void {
  const idx = side === "leading" ? 0 : node.children.length - 1
  const child = node.children[idx]
  if (child?.type !== "text") return
  const trimmed =
    side === "leading" ? child.value.replace(/^\s+/, "") : child.value.replace(/\s+$/, "")
  if (trimmed === child.value) return
  if (trimmed === "") {
    node.children.splice(idx, 1)
    return
  }
  child.value = trimmed
}

export function removeSpaceBeforeFootnotes(tree: Root): void {
  visitParents(tree, "element", (node, ancestors) => {
    const parent = ancestors[ancestors.length - 1] as Parent
    // istanbul ignore next
    if (!parent) return

    const index = parent.children.indexOf(node as ElementContent)
    if (node.tagName === "sup" && index > 0 && parent.children[index - 1]?.type === "text") {
      const prevNode = parent.children[index - 1] as Text
      prevNode.value = prevNode.value.replace(/\s+$/, "")
    }
  })
}

// punctilio's full pipeline as a single boundary-aware ProsePass: string in →
// string out, ProseView in → edits committed in place (e.g., niceQuotes won't
// pair quotes across element boundaries). Pass ordering is punctilio's to own —
// it is load-bearing, and each rule is written assuming the state the earlier
// ones leave behind.
function punctilioPass(options: TransformOptions): ProsePass {
  function pass(input: string): string
  function pass(input: ProseView): void
  function pass(input: string | ProseView): string | void {
    if (typeof input === "string") {
      return transform(input, options)
    }
    transformView(input, options)
    return undefined
  }
  return pass
}

// Arrows are disabled: the site uses its own formatArrows. The widow and
// short-word glue is off: `text-wrap: pretty` handles widows, and a glued run
// wider than a narrow box forces a mid-word break.
const punctilioOptions: TransformOptions = {
  includeArrows: false,
  nbsp: { lastWord: false, shortWords: false },
}
const punctilioTransform = punctilioPass(punctilioOptions)
// Non-breaking spaces prevent natural line-breaking, which looks bad in
// display headings.
const punctilioTransformNoNbsp = punctilioPass({ ...punctilioOptions, nbsp: false })

// Glue a word joiner before em/en dashes so they can never be the first glyph
// on a wrapped line. Boundary decision: an element boundary immediately
// before the dash counts as preceding content, so a dash that opens a text
// node (after e.g. a skipped <code>) is still glued — punctilio's
// dashWordJoiner only inspects the neighboring character, which may sit in a
// sibling node across the boundary.
const dashWordJoinerPass = definePass(/[–—]/gu, (match, view) => {
  if (!view.hasBoundary(match.index)) {
    const prev = match.index > 0 ? view.text[match.index - 1] : undefined
    if (prev === undefined || /\s/u.test(prev) || prev === WORD_JOINER) {
      return null
    }
  }
  return `${WORD_JOINER}${match[0]}`
})

const isAlnum = (char: string | undefined): boolean =>
  char !== undefined && /[\p{L}\p{N}]/u.test(char)

// A hyphen (U+002D) is a break-after opportunity, so a hyphenated token can
// wrap right after any of its hyphens ("1-on-1" splitting to "1-" / "on-1").
// For short, identifier-like compounds this reads badly. Glue a word joiner
// after such a hyphen so the unit stays whole, while long descriptive
// compounds ("state-of-the-art") keep their break opportunities.
//
// The join fires when the hyphen sits between two alphanumerics and either a
// digit flanks it (numeric compounds and identifiers: "GPT-4", "COVID-19",
// "3-D", "9-to-5", "1-2-3", "Qwen1.5-1.8") or one of the two joined segments is
// a single character (single-letter affixes: "T-shirt", "X-ray", "e-mail").
// Two-segment numeric ranges have already become en dashes upstream; a hyphen
// that survives to here belongs to a compound worth keeping whole. Idempotent:
// after a pass the character following the hyphen is the word joiner, which
// fails the alphanumeric test.
//
// Applied by NonBreakingHyphens, a late plugin (see below): running after
// TagSmallcaps means acronyms are already wrapped in <abbr>, so gluing "gpt-4"
// inside the finished element keeps it both small-capped and unbreakable
// instead of splitting the acronym match.
const hyphenWordJoinerPass = definePass(/-/g, (match, view) => {
  const idx = match.index
  const { text } = view
  const left = text[idx - 1]
  const right = text[idx + 1]

  // Only an intra-word hyphen qualifies. `glueHyphens` feeds one text node at a
  // time, so a hyphen at a node edge has an undefined neighbor and is skipped.
  if (!isAlnum(left) || !isAlnum(right)) return null

  const leftSegmentIsSingle = idx - 1 === 0 || !isAlnum(text[idx - 2])
  const rightSegmentIsSingle = idx + 2 === text.length || !isAlnum(text[idx + 2])

  const shouldGlue =
    /\d/.test(left) || /\d/.test(right) || leftSegmentIsSingle || rightSegmentIsSingle
  if (!shouldGlue) return null

  return `-${WORD_JOINER}`
})

/**
 * Applies multiple text transformations
 *
 * @param text - The text to transform
 * @param options - Configuration options
 * @param options.useNbsp - Whether to apply nbsp transformations (default: true)
 * @returns The transformed text
 */
export function applyTextTransforms(text: string, options: { useNbsp?: boolean } = {}): string {
  const { useNbsp = true } = options

  for (const transformer of [
    ...checkedTextPasses,
    useNbsp ? punctilioTransform : punctilioTransformNoNbsp,
    // ToC entries, excerpts, and titles render in the same face as body prose.
    spacesAroundSlashes,
  ]) {
    text = transformer(text)
  }

  return text
}

export const lPRegex = /(?<prefix>\s|^)L(?<number>\d+)\b(?!\.)/g
/** Sets the number of an L-norm ("L1", "L42") as a lining-figure subscript. */
export function formatLNumbers(tree: Root): void {
  visitParents(tree, "text", (node, ancestors) => {
    const parent = ancestors[ancestors.length - 1] as Parent
    if (!parent || hasAncestor(parent as Element, isCode, ancestors)) {
      return
    }

    const index = parent.children.indexOf(node as ElementContent)
    let match
    let lastIndex = 0
    const newNodes: (Text | Element)[] = []

    while ((match = lPRegex.exec(node.value)) !== null) {
      if (match.index > lastIndex) {
        newNodes.push({
          type: "text",
          value: node.value.slice(lastIndex, match.index),
        })
      }

      const { prefix, number } = match.groups as { prefix: string; number: string }
      newNodes.push({ type: "text", value: prefix }, { type: "text", value: "L" })
      newNodes.push({
        type: "element",
        tagName: "sub",
        properties: { style: "font-variant-numeric: lining-nums;" },
        children: [{ type: "text", value: number }],
      })

      lastIndex = lPRegex.lastIndex
    }

    if (lastIndex < node.value.length) {
      newNodes.push({ type: "text", value: node.value.slice(lastIndex) })
    }

    if (newNodes.length > 0) {
      parent.children.splice(index, 1, ...newNodes)
    }
  })
}

// Display-heading elements: text that's styled like a heading and wraps
// in a tight, balanced way. NBSP widow-prevention here creates brittle
// titles (especially paper titles in subtitles, which often contain
// short conjunctions like "by"/"an"/"of").
function isDisplayHeading(node: Element): boolean {
  return (
    isHeading(node) ||
    (node.tagName === "p" && hasClass(node, "subtitle")) ||
    hasClass(node, "admonition-title")
  )
}

const ordinalSuffixRegex = /(?<![-−])(?<number>[\d,]+)(?<suffix>st|nd|rd|th)/gu

// A day adjacent to a year (e.g. "26th, 2026") is a calendar date: tag its
// number .date-ordinal-num so it renders in oldstyle figures matching the year.
// Every other ordinal keeps lining figures so it stays full cap height.
const trailingYearRegex = /^,?\s+\d{4}\b/

export function formatOrdinalSuffixes(tree: Root): void {
  visitParents(tree, "text", (node, ancestors) => {
    const parent = ancestors[ancestors.length - 1] as Parent
    if (!parent || hasAncestor(parent as Element, toSkip, ancestors)) return

    const index = parent.children.indexOf(node as ElementContent)
    replaceRegex(node, index, parent, ordinalSuffixRegex, (match: RegExpMatchArray) => {
      const matchEnd = (match.index ?? /* istanbul ignore next */ 0) + match[0].length
      const followedByYear = trailingYearRegex.test(
        match.input?.slice(matchEnd) ?? /* istanbul ignore next */ "",
      )
      const numSelector = followedByYear ? "span.date-ordinal-num" : "span.ordinal-num"
      const numSpan = h(numSelector, match.groups?.number ?? /* istanbul ignore next */ "")
      const suffixSpan = h(
        "sup.ordinal-suffix",
        match.groups?.suffix ?? /* istanbul ignore next */ "",
      )

      return {
        before: "",
        replacedMatch: [numSpan, suffixSpan],
        after: "",
      }
    })
  })
}

const TEXT_LIKE_TAGS = ["p", "em", "strong", "b"]
const LEFT_QUOTES = ['"', "“", "'", "‘"]

/**
 * Recursively searches for and identifies the last anchor ('a') element in a node tree.
 *
 * @param node - The element node to search within
 * @returns The last found anchor element, or null if no anchor element is found
 *
 * @example
 * // Returns the <a> element
 * identifyLinkNode(<div><em><a href="#">Link</a></em></div>)
 *
 * // Returns null
 * identifyLinkNode(<div><span>Text</span></div>)
 *
 * // Returns the second <a> element
 * identifyLinkNode(<div><a>First</a><a>Second</a></div>)
 */
export function identifyLinkNode(node: Element): Element | null {
  if (node.tagName === "a") {
    return node
  } else if (node.children && node.children.length > 0) {
    const lastChild = node.children[node.children.length - 1]
    if (lastChild.type === "element") {
      return identifyLinkNode(lastChild)
    }
  }
  return null
}

/**
 * Handles quotation marks that appear before a link by moving them inside the link.
 *
 * @param prevNode - The node before the link
 * @param linkNode - The link node to potentially move quotes into
 * @returns boolean - Whether any quotes were moved
 *
 * @example
 * // Before: '"<a href="#">Link</a>'
 * // After:  '<a href="#">"Link</a>'
 * moveQuotesBeforeLink(prevTextNode, linkNode)
 */
export function moveQuotesBeforeLink(
  prevNode: ElementContent | undefined,
  linkNode: Element,
): boolean {
  // Only process text nodes
  if (!prevNode || prevNode.type !== "text") {
    return false
  }

  const lastChar = prevNode.value.slice(-1)

  // Ensure that last character is a left quote
  if (!LEFT_QUOTES.includes(lastChar)) {
    return false
  }

  // Remove quote from previous node
  prevNode.value = prevNode.value.slice(0, -1)

  // Find or create first text node in link
  const firstChild = linkNode.children[0]
  if (firstChild && firstChild.type === "text") {
    firstChild.value = lastChar + firstChild.value
  } else {
    const newTextNode = { type: "text", value: lastChar }
    linkNode.children.unshift(newTextNode as ElementContent)
  }

  return true
}

type LiteralContent = Extract<ElementContent, { value: string }>

/**
 * The text a link's trailing punctuation is taken from: a bare text sibling, or
 * the first child of a text-like element after the link.
 */
function textAfterLink(sibling: ElementContent | undefined): LiteralContent | undefined {
  if (sibling?.type === "text") return sibling
  if (sibling?.type !== "element") return undefined
  // A nowrap span around a footnote back-arrow leads with trailing link text,
  // whose punctuation belongs in the link just like a bare text sibling's.
  // One around a glyph atom is the opposite: its leading character is the
  // glyph's glue partner, and moving it away strands the atom.
  const isBackArrowSpan =
    hasClass(sibling, NOWRAP_SPAN_CLASS) &&
    !sibling.children.some((child) => isGlyphAtom(child as Element))
  if (!TEXT_LIKE_TAGS.includes(sibling.tagName) && !isBackArrowSpan) return undefined
  const first = sibling.children[0]
  return first !== undefined && "value" in first ? first : undefined
}

/** Moves the punctuation that opens `textNode` onto the end of the link's text. */
function movePunctuationIntoLink(linkNode: Element, textNode: LiteralContent): void {
  if (linkNode.children.at(-1)?.type !== "text") {
    linkNode.children.push({ type: "text", value: "" })
  }
  const lastChild = linkNode.children[linkNode.children.length - 1] as Text
  while (
    textNode.value.length > 0 &&
    charsToMoveIntoLinkFromRight.includes(textNode.value.charAt(0))
  ) {
    lastChild.value += textNode.value.charAt(0)
    textNode.value = textNode.value.slice(1)
  }
}

/**
 * Pulls a quote opening before a link, and punctuation following it, inside the
 * link, so the link's underline and favicon sit outside the punctuation.
 */
export const rearrangeLinkPunctuation = (
  node: Element,
  index: number | undefined,
  parent: Element,
) => {
  if (index === undefined || !parent) return

  const linkNode = identifyLinkNode(node)
  if (!linkNode) return
  const href = linkNode.properties?.href
  if (typeof href === "string" && href.startsWith("#user-content-fn-")) return

  moveQuotesBeforeLink(parent.children[index - 1], linkNode)
  const textNode = textAfterLink(parent.children[index + 1])
  if (textNode?.value) movePunctuationIntoLink(linkNode, textNode)
}

// The optional comma after the abbreviation is consumed and normalized away.
// (?!\.) keeps the rewrite idempotent: without it "i.e.." lets \.? backtrack
// to ε, the lookahead fires at the first ".", and every pass appends a period.
// The lookahead requires a word-end boundary, whitespace, or end of prose.
const afterAbbrevPattern = "\\.?(?!\\.),?(?=(?<=\\w)(?!\\w)|\\s|$)"

// Boundary decision: the comma being normalized away may live in a sibling
// text node (e.g. "<em>e.g.</em>, test"), so a boundary directly before that
// trailing comma is allowed; a boundary anywhere else in the match (inside
// the abbreviation itself) rejects it.
function allowBoundaryBeforeTrailingComma(match: RegExpExecArray, view: ProseView): boolean {
  if (!match[0].endsWith(",")) {
    return false
  }
  const commaIdx = match.index + match[0].length - 1
  return view.boundaries.every(
    (boundary) =>
      boundary <= match.index || boundary >= match.index + match[0].length || boundary === commaIdx,
  )
}

// The word-end assertion `(?<=\w)(?!\w)` is not interchangeable with `\b`
// here: after an optional "." or "," the position sits between non-word
// characters, where `\b` would accept but a word-end must reject.
// eslint-disable-next-line regexp/prefer-predefined-assertion
const egPass = definePass(new RegExp(`\\be\\.?g${afterAbbrevPattern}`, "gi"), "e.g.", {
  boundaries: allowBoundaryBeforeTrailingComma,
})
// eslint-disable-next-line regexp/prefer-predefined-assertion
const iePass = definePass(new RegExp(`\\bi\\.?e${afterAbbrevPattern}`, "gi"), "i.e.", {
  boundaries: allowBoundaryBeforeTrailingComma,
})

/** Runs `passes` in order as one pass, on a string or a ProseView. */
function sequencePasses(passes: readonly ProsePass[]): ProsePass {
  function pass(input: string): string
  function pass(input: ProseView): void
  function pass(input: string | ProseView): string | void {
    if (typeof input === "string") {
      return passes.reduce((text, next) => next(text), input)
    }
    for (const next of passes) next(input)
    return undefined
  }
  return pass
}

/** Normalizes "e.g." and "i.e." abbreviations to standard format. */
export const normalizeAbbreviations = sequencePasses([egPass, iePass])

const plusToAmpersandRegex = /(?<!\b(?:ctrl|alt|option|cmd|command|fn))(?<=\p{L})\+(?=[A-Z])/giu
// The ampersand binds only to its right operand (break before a binary
// operator): breakable space on the left, NBSP on the right.
/** Turns "A+B" into "A & B". */
export const plusToAmpersand = definePass(plusToAmpersandRegex, ` &${NBSP}`)

// 12:30 PM → 12:30 p.m., without doubling a following period.
const amPmRegex = /(?<=\d ?)(?<time>[AP])(?:\.M\.|M)\.?(?!\p{L})/giu
/** Rewrites AM/PM as a.m./p.m. */
export const timeTransform = definePass(amPmRegex, (match) => {
  const groups = match.groups as { time: string }
  return `${groups.time.toLowerCase()}.m.`
})

// Site-specific transforms (punctilio handles: !=, multiplication, ellipsis, math symbols, etc.)
const massTransforms: [RegExp, string][] = [
  [/\b(?:i\.i\.d\.|iid)/gi, "IID"],
  [/\b(?<letter>[Ff])rappe\b/g, "$<letter>rappé"],
  [/\b(?<letter>[Ll])atte\b/g, "$<letter>atté"],
  [/\b(?<letter>[Cc])liche\b/g, "$<letter>liché"],
  [/(?<=[Aa]n |[Tt]he )(?<letter>[Ee])xpose\b/g, "$<letter>xposé"],
  [/wi-?fi/gi, "Wi-Fi"],
  [/\b(?<letter>[Dd])eja vu\b/g, "$<letter>éjà vu"],
  [/\bgithub\b/gi, "GitHub"],
  [/(?<=\b| )(?<letter>[Vv])oila(?=\b|$)/g, "$<letter>oilà"],
  [/\b(?<letter>[Nn])aive/g, "$<letter>aïve"],
  [/\b(?<letter>[Cc])hateau\b/g, "$<letter>hâteau"],
  [/\b(?<letter>[Dd])ojo/g, "$<letter>ōjō"],
  [/\bregex(?<plural>e?s)?\b/gi, "RegEx$<plural>"],
  [/\brelu\b/gi, "RELU"],
  [/\b(?<letter>[Oo])pen-source\b/g, "$<letter>pen source"],
  [/\bmarkdown\b/g, "Markdown"],
  [/macos/gi, "macOS"],
  [/team shard/gi, "Team Shard"],
  [/Gemini (?<model>\w+) (?<version>\d(?:\.\d)?)(?!-)/g, "Gemini $<version> $<model>"],
  // Model naming standardization
  [/\bLLAMA(?=-\d)/g, "Llama"], // LLAMA-2 → Llama-2
  [/\bGPT-4-o\b/gi, "GPT-4o"], // GPT-4-o → GPT-4o
  [/\bbibtex\b/gi, "BibTeX"], // Normalize BibTeX capitalization
]

// Boundary decision: all site regexes keep definePass's default
// `boundaries: "skip"` — a candidate split across an element boundary (e.g. a
// word broken by <em>) is left untouched rather than rewritten across nodes.
const massTransformPasses: readonly ProsePass[] = massTransforms.map(([regex, replacement]) =>
  definePass(regex, replacement),
)

/** Applies the site's word and spelling standardizations, then abbreviation normalization. */
export const massTransformText = sequencePasses([...massTransformPasses, egPass, iePass])

// Simple find-and-replace transforms local to this site (punctilio handles the rest).
const checkedTextPasses: readonly ProsePass[] = [
  ...massTransformPasses,
  egPass,
  iePass,
  plusToAmpersand,
  timeTransform,
]

/**
 * Sets a data-first-letter attribute on the first non-empty paragraph element in the tree.
 *
 * The function:
 * 1. Finds the first non-empty <p> element that is a direct child of the root
 * 2. Sets the data-first-letter attribute to the first character of the paragraph's text content
 * 3. If the second character is an apostrophe, adds a space before it in the text node
 *
 * @param tree - The HAST root node to process
 *
 * @example
 * Input:  <p>First paragraph</p>
 * Output: <p data-first-letter="F">First paragraph</p>
 *
 * @example
 * Input:  <p></p><p>'Twas the night</p>
 * Output: <p></p><p data-first-letter="'">' Twas the night</p>
 *
 * Note: Only processes non-empty paragraphs that are direct children of the root.
 * Empty paragraphs or nested paragraphs are ignored.
 */
export function setFirstLetterAttribute(tree: Root): void {
  // Find the first non-empty paragraph which is a direct child of the tree
  const firstParagraph = tree.children.find(
    (child): child is Element =>
      child.type === "element" && child.tagName === "p" && getTextContent(child).trim().length > 0,
  )

  if (!firstParagraph) {
    return
  }

  const paragraphText = getTextContent(firstParagraph)
  const firstLetter = paragraphText.charAt(0)

  firstParagraph.properties = firstParagraph.properties || /* istanbul ignore next */ {}
  firstParagraph.properties["data-first-letter"] = firstLetter

  const firstTextNode = firstParagraph.children.find(
    (child): child is Text => child.type === "text",
  )
  if (!firstTextNode) return

  // The in-place rewrites below assume the first text node holds the first
  // letter. When the paragraph opens with an inline element carrying text
  // (e.g. <em>First</em>), the first text node is later prose, so rewriting it
  // would corrupt visible text. Only rewrite when this node starts the letter.
  if (firstTextNode.value.charAt(0) !== firstLetter) return

  // A no-break space after a single-letter first word ("I") renders as a
  // visible extra gap beside the floated dropcap.
  if (firstTextNode.value.charAt(1) === NBSP) {
    firstTextNode.value = `${firstTextNode.value.charAt(0)} ${firstTextNode.value.slice(2)}`
  }

  // If the second letter is an apostrophe, add a space before it
  const secondLetter = paragraphText.charAt(1)
  if ([LEFT_SINGLE_QUOTE, RIGHT_SINGLE_QUOTE].includes(secondLetter)) {
    firstTextNode.value = `${firstLetter} ${firstTextNode.value.slice(1)}`
  }
}

function fractionToSkip(node: Text, _idx: number, parent: Parent, ancestors: Parent[]): boolean {
  return (
    hasAncestor(
      parent as Element,
      (ancestor) =>
        (FRACTION_SKIP_TAGS as readonly string[]).includes(ancestor.tagName) ||
        hasClass(ancestor, "fraction"),
      ancestors,
    ) ||
    (node.value?.includes("/") && urlRegexNonGlobal.test(node.value))
  )
}

export function replaceFractions(
  node: Text,
  index: number | undefined,
  parent: Parent,
  ancestors: Parent[],
): void {
  replaceRegex(
    node,
    index ?? /* istanbul ignore next */ 0,
    parent,
    fractionRegex,
    (match: RegExpMatchArray) => {
      const groups = match.groups as {
        numerator: string
        denominator: string
        ordinal?: string
      }

      const fractionEl = h("span.fraction", `${groups.numerator}/${groups.denominator}`)
      return {
        before: "",
        replacedMatch: groups.ordinal
          ? [fractionEl, h("sup.ordinal-suffix", groups.ordinal)]
          : fractionEl,
        after: "",
      }
    },
    (node, idx, parent) => fractionToSkip(node, idx, parent, ancestors),
  )
}
/**
 * Runs the prose passes over each prose unit under `node`. NBSP glue is skipped
 * in display headings, where it blocks natural line breaking; the check runs
 * per unit because a display heading below the visited node (an
 * `.admonition-title` inside a visited `.admonition`) is a unit of its own.
 */
function transformProseUnits(node: Element, ancestors: Parent[]): void {
  const nodeInDisplayHeading =
    isDisplayHeading(node) || hasAncestor(node, isDisplayHeading, ancestors)

  // `skipTags` is empty because toSkip covers the site's skip list; punctilio's
  // defaults (kbd, var, samp, ...) must not apply. Units include loose inline
  // runs beside block children, so a container's loose text is formatted too.
  const units = collectProseUnits(node, { skipTags: [], shouldSkip: toSkip }).filter(
    (unit) => unit.kind === "run" || !NON_PROSE_TAGS.has(unit.element.tagName),
  )
  for (const unit of units) {
    const unitElement = unit.kind === "run" ? unit.container : unit.element
    const inDisplayHeading = nodeInDisplayHeading || isDisplayHeading(unitElement)
    const passes: PassEntry[] = [
      ...checkedTextPasses,
      inDisplayHeading ? punctilioTransformNoNbsp : punctilioTransform,
      // Runs after dash conversion so freshly created dashes get glued.
      dashWordJoinerPass,
    ]

    // Slashes in fractions and link text keep their spacing; loose runs are neither.
    const isNotFractionOrLink =
      unit.kind === "run" || (!hasClass(unit.element, "fraction") && unit.element?.tagName !== "a")
    if (isNotFractionOrLink) {
      passes.push({ pass: spacesAroundSlashes, shouldSkipText: shouldSkipLinkUrlText })
    }
    applyPasses(unit, passes, { shouldSkip: toSkip })
  }
}

/** Main transformer plugin for HTML formatting improvements. */
export const improveFormatting = (): Transformer<Root, Root> => {
  return (tree: Root) => {
    visitParents(tree, (node, ancestors: Parent[]) => {
      const parent = ancestors[ancestors.length - 1]
      if (!parent) return

      if ([node, ...ancestors].some((ancestor) => toSkip(ancestor as Element))) return

      const nodeIndexAmongChildren = parent.children.indexOf(node as ElementContent)
      if (node.type === "text" && "value" in node) {
        replaceFractions(node, nodeIndexAmongChildren as number, parent as Parent, ancestors)
      }

      rearrangeLinkPunctuation(node as Element, nodeIndexAmongChildren, parent as Element)

      // Nested prose units are reached once per enclosing element (e.g. a <p> in a <blockquote>).
      if (node.type !== "element") return

      transformProseUnits(node as Element, ancestors)
    })

    formatLNumbers(tree)
    formatArrows(tree)
    wrapUnicodeArrowsWithMonospaceStyle(tree)
    formatOrdinalSuffixes(tree)
    // After rearrangeLinkPunctuation, so a colon pulled into a link is seen.
    kernItalicBeforePunctuation(tree)
    // After slash spacing, so every separator slash is flanked and wrappable.
    kernSpacedSlashes(tree)
    // After the quote and NBSP passes, so marks are curled and spaces final.
    kernOverhangBeforeMarks(tree)
    removeSpaceBeforeFootnotes(tree)
  }
}

/**
 * Quartz plugin for HTML formatting improvements
 * Applies typographic enhancements to HTML content
 */
export const HTMLFormattingImprovement: QuartzTransformerPlugin = () => {
  return {
    name: "htmlFormattingImprovement",
    htmlPlugins() {
      return [improveFormatting]
    },
  }
}

/**
 * Quartz plugin running ``setFirstLetterAttribute`` as a late pass.
 *
 * The dropcap renders the first character of the first paragraph's *rendered*
 * text, so this must run after ``BindLinkTitles``: a paragraph opening with a
 * title-bound link starts with the resolved title, not the sentinel.
 */
export const SetDropcapLetter: QuartzTransformerPlugin = () => {
  return {
    name: "setDropcapLetter",
    htmlPlugins() {
      return [() => setFirstLetterAttribute]
    },
  }
}

/**
 * Quartz plugin running ``stripInlineBoundaryWhitespace`` as a late pass.
 *
 * Separated from ``HTMLFormattingImprovement`` so it can run *after*
 * downstream plugins (``AddFavicons`` in particular) that rewrite link
 * content and can reintroduce leading whitespace inside an ``<a>``.
 */
export const StripInlineBoundaryWhitespace: QuartzTransformerPlugin = () => {
  return {
    name: "stripInlineBoundaryWhitespace",
    htmlPlugins() {
      return [() => stripInlineBoundaryWhitespace]
    },
  }
}

/**
 * Applies {@link hyphenWordJoinerPass} to prose text nodes, gluing short
 * hyphenated compounds so they don't wrap at their hyphens. Skips code and
 * display headings (which wrap naturally, like nbspTransform is skipped there).
 *
 * Each text node is processed on its own; a hyphen at a node edge has no
 * in-node neighbor and is left alone, matching the boundary-skip the pass
 * applies within a multi-node run.
 */
export function glueHyphens(tree: Root): void {
  visitParents(tree, "text", (node: Text, ancestors: Parent[]) => {
    const parent = ancestors[ancestors.length - 1] as Element
    // istanbul ignore next
    if (!parent) return
    if (hasAncestor(parent, toSkip, ancestors)) return
    if (isDisplayHeading(parent) || hasAncestor(parent, isDisplayHeading, ancestors)) return
    node.value = hyphenWordJoinerPass(node.value)
  })
}

/**
 * Quartz plugin gluing short hyphenated compounds ("1-on-1", "GPT-4") so they
 * never wrap at a hyphen.
 *
 * Runs *after* ``TagSmallcaps``: acronyms are already wrapped in
 * ``<abbr class="small-caps">`` by then, so the word joiner lands inside the
 * finished element and keeps the acronym both small-capped and unbreakable. A
 * joiner injected earlier would split the acronym match and drop trailing
 * segments (e.g. the "XL" of "GPT-2-XL") out of the small-caps run.
 */
export const NonBreakingHyphens: QuartzTransformerPlugin = () => {
  return {
    name: "nonBreakingHyphens",
    htmlPlugins() {
      return [() => glueHyphens]
    },
  }
}
