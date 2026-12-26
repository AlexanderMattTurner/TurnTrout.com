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
