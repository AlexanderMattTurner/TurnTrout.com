import { type ProseView, withProseView } from "punctilio"

import { NBSP } from "../../components/constants"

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
 * True when visible content precedes the slash, looking past one plain space
 * (`spaceBefore`) to the character before it.
 */
function hasSlashLeftContext(
  view: ProseView,
  slashIdx: number,
  leftBoundary: boolean,
  spaceBefore: boolean,
): boolean {
  if (leftBoundary) return true
  return passesLeftSlashGuard(view, spaceBefore ? slashIdx - 1 : slashIdx)
}

/**
 * True when content follows the slash, at most one plain space away, and does
 * not start a "//" run unless a boundary separates the two slashes.
 */
function hasSlashRightContent(view: ProseView, lookIdx: number): boolean {
  const lookChar = view.text[lookIdx]
  if (lookChar === undefined || SLASH_PLAIN_SPACES.has(lookChar)) return false
  return lookChar !== "/" || view.hasBoundary(lookIdx)
}

/**
 * Pad one slash so it gets breathing room. The slash binds to the preceding
 * word (NBSP on its left, matching the site's dash policy) while the right
 * side stays a plain space, so a line may break after the slash but never
 * start with one.
 *
 * A plain space on the left becomes an NBSP; one on the right is kept. At an
 * element boundary the neighboring node's text is left untouched and the
 * padding is glued onto the slash's side, so empty inline elements never
 * swallow the slash or its padding.
 *
 * Returns true when the slash matched, so the digit-slash rule doesn't
 * double-process it.
 */
function applyMainSlashRule(view: ProseView, slashIdx: number): boolean {
  const leftBoundary = view.hasBoundary(slashIdx)
  const spaceBefore = !leftBoundary && view.text[slashIdx - 1] === " "
  if (!hasSlashLeftContext(view, slashIdx, leftBoundary, spaceBefore)) return false

  const afterIdx = slashIdx + 1
  const spaceAfter = view.text[afterIdx] === " "
  if (!hasSlashRightContent(view, afterIdx + (spaceAfter ? 1 : 0))) return false

  if (leftBoundary) {
    view.replace(slashIdx, slashIdx, NBSP, { bind: "right" })
  } else if (spaceBefore) {
    view.replace(slashIdx - 1, slashIdx, NBSP)
  } else {
    view.replace(slashIdx, slashIdx, NBSP)
  }
  if (view.hasBoundary(afterIdx)) {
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
