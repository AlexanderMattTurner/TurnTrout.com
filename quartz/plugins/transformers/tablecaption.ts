import type { Element, ElementContent, Text } from "hast"
import type { Parent } from "unist"

import { h } from "hastscript"

import { createElementVisitorPlugin, isElementNode, isTextNode } from "./utils"

const CAPTION_PREFIX = "^Table: "

/** True for a text node that starts with the table caption prefix. */
export function isTableCaptionText(node: ElementContent): node is Text {
  return isTextNode(node) && node.value.startsWith(CAPTION_PREFIX)
}

/** The caption text after the table caption prefix. */
export function extractCaptionText(value: string): string {
  return value.slice(CAPTION_PREFIX.length)
}

/**
 * Creates a figcaption element from the caption text.
 *
 * The caption arrives as already-decoded text, so it becomes a text node
 * verbatim: angle brackets and ampersands stay literal characters.
 */
export function createFigcaption(captionText: string): Element[] {
  const children: ElementContent[] = captionText ? [{ type: "text", value: captionText }] : []
  return [h("figcaption", children)]
}

/** True if `element` is a `<table>` element. */
export function isTableElement(element: ElementContent): element is Element {
  return isElementNode(element) && element.tagName === "table"
}

/** Wraps a `<table>` and its caption nodes in a single `<figure>`. */
export function createTableFigure(tableElement: Element, captionElements: Element[]): Element {
  return h("figure", [tableElement, ...captionElements])
}

/**
 * Turns a `^Table: ` paragraph into a `<figcaption>` and wraps it with the
 * preceding table in a `<figure>`.
 */
function processNode(node: Element, index: number | undefined, parent: Parent | undefined): void {
  // istanbul ignore if
  if (!parent || !("children" in parent) || index === undefined) return
  if (node.tagName !== "p") return

  const firstChild = node.children[0]
  if (firstChild === undefined || !isTableCaptionText(firstChild)) return

  const [figcaption] = createFigcaption(extractCaptionText(firstChild.value))
  // Inline markup in the caption is already parsed into sibling nodes, which
  // createFigcaption does not see, so carry them into the figcaption.
  figcaption.children.push(...node.children.slice(1))

  const siblings = (parent as Element).children
  siblings.splice(index, 1, figcaption)

  const prevElement = siblings[index - 1]
  if (index > 0 && isTableElement(prevElement)) {
    siblings.splice(index - 1, 2, createTableFigure(prevElement, [figcaption]))
  }
}

/**
 * TableCaption transformer plugin for Quartz.
 *
 * This plugin converts special paragraph markers into proper HTML table captions.
 * It looks for paragraphs that start with "^Table: " and converts them into
 * figcaption elements, wrapping the preceding table in a figure element.
 *
 * Example transformation:
 * ```html
 * <table>...</table>
 * <p>^Table: My table caption</p>
 * ```
 * becomes:
 * ```html
 * <figure>
 *   <table>...</table>
 *   <figcaption>My table caption</figcaption>
 * </figure>
 * ```
 */
export const TableCaption = createElementVisitorPlugin("TableCaption", processNode)
