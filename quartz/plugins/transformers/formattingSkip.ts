import type { Element } from "hast"

import { hasClass } from "./utils"

/**
 * Tags that should be skipped during text transformation.
 * Content inside these elements won't have formatting improvements applied.
 */
export const SKIP_TAGS = ["code", "script", "style", "pre"] as const

/**
 * Tags that should be skipped during fraction replacement.
 * Includes SKIP_TAGS plus "a" (links) to avoid breaking URLs.
 */
export const FRACTION_SKIP_TAGS = [...SKIP_TAGS, "a"] as const

/**
 * CSS classes that indicate content should skip formatting.
 */
export const SKIP_CLASSES = ["no-formatting", "elvish", "bad-handwriting"] as const

/** True for an element whose text gets no typography transforms: code, skip classes, footnote refs. */
export function toSkip(node: Element): boolean {
  if (node.type !== "element") return false
  return (
    (SKIP_TAGS as readonly string[]).includes(node.tagName) ||
    SKIP_CLASSES.some((cls) => hasClass(node, cls)) ||
    node.properties?.["dataFootnoteRef"] !== undefined
  )
}
