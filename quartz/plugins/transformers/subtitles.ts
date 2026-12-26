import type { Element, Parent } from "hast"

import { createElementVisitorPlugin } from "./utils"

export const SUBTITLE_REGEX = /^Subtitle:\s*(?<subtitleText>.*)/

/** A `<p class="subtitle">` holding `children`. */
export function createSubtitleWithChildren(children: Element["children"]): Element {
  return {
    type: "element",
    tagName: "p",
    properties: { className: ["subtitle"] },
    children,
  }
}

/** If the paragraph starts with "Subtitle:", strips that prefix in place and returns true. */
export function processParagraph(paragraph: Element): boolean {
  const firstChild = paragraph.children[0]
  if (firstChild?.type !== "text") return false
  const match = SUBTITLE_REGEX.exec(firstChild.value)
  if (!match?.groups) return false
  firstChild.value = match.groups.subtitleText.trimStart()
  return true
}

/** Replaces a "Subtitle: ..." paragraph with a subtitle paragraph. */
export function modifyNode(
  node: Element,
  index: number | undefined,
  parent: Parent | null | undefined,
): void {
  if (index && parent?.children[index] !== node) {
    throw new Error("Index does not match node")
  }
  if (node.tagName !== "p" || !processParagraph(node)) return
  if (parent && index !== undefined) {
    parent.children[index] = createSubtitleWithChildren(node.children)
  }
}

/* istanbul ignore next -- Quartz calls this plugin via integration (not unit tests) */
export const rehypeCustomSubtitle = createElementVisitorPlugin("customSubtitle", modifyNode)
