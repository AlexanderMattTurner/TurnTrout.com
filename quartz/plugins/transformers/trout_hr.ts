import type { Element, ElementContent, Parent, Root } from "hast"

import { visit } from "unist-util-visit"

import type { QuartzTransformerPlugin } from "../types"

import { specialFaviconPaths } from "../../components/constants"

export const troutContainerId = "trout-ornament-container"

import { h } from "hastscript"

export function createOrnamentNode(): Element {
  return h("div", { id: troutContainerId, role: "separator" }, [
    h("span", { class: "no-select", "aria-hidden": "true" }, "☙"),
    h("img", {
      src: specialFaviconPaths.turntrout,
      alt: "",
      class: "no-select",
      loading: "lazy",
      "aria-hidden": "true",
    }),
    h("span", { class: "no-select", "aria-hidden": "true" }, "❧"),
  ])
}

function startsWithAppendix(node: ElementContent | undefined): boolean {
  return node?.type === "text" && node.value.toLowerCase().startsWith("appendix")
}

/** True for an h1/h2 whose text, or whose leading link's text, starts with "Appendix". */
function isAppendixHeading(node: Element): boolean {
  if (node.tagName !== "h1" && node.tagName !== "h2") return false

  const firstChild = node.children[0]
  if (startsWithAppendix(firstChild)) return true
  return (
    firstChild?.type === "element" &&
    firstChild.tagName === "a" &&
    startsWithAppendix(firstChild.children[0])
  )
}

function isFootnotesSection(node: Element): boolean {
  return (
    node.tagName === "section" &&
    node.properties?.["dataFootnotes"] !== undefined &&
    Array.isArray(node.properties?.className) &&
    node.properties.className.includes("footnotes")
  )
}

function isHr(node: Parent["children"][number] | undefined): boolean {
  return node?.type === "element" && node.tagName === "hr"
}

/**
 * Removes an `<hr>` sitting just before `index`, possibly separated from it by
 * a newline text node.
 * @returns The index shifted to account for the removal.
 */
function removePrecedingHr(parent: Parent, index: number): number {
  const previous = parent.children[index - 1]
  if (isHr(previous)) {
    parent.children.splice(index - 1, 1)
    return index - 1
  }

  const isNewline = previous?.type === "text" && previous.value === "\n"
  if (isNewline && isHr(parent.children[index - 2])) {
    parent.children.splice(index - 2, 1)
    return index - 1
  }
  return index
}

/**
 * Inserts an ornament before an "Appendix" heading or before the footnotes
 * section, where the ornament replaces any preceding `<hr>`.
 * @returns True if the ornament was inserted.
 */
export function maybeInsertOrnament(
  node: Element,
  index: number | undefined,
  parent: Parent | undefined,
): boolean {
  if (!parent || index === undefined) return false

  if (isAppendixHeading(node)) {
    parent.children.splice(index, 0, createOrnamentNode())
    return true
  }
  if (isFootnotesSection(node)) {
    parent.children.splice(removePrecedingHr(parent, index), 0, createOrnamentNode())
    return true
  }
  return false
}

/**
 * Inserts the ornament node into the tree.
 * @param {Root} tree - The AST to modify.
 */
export function insertOrnamentNode(tree: Root): void {
  let ornamentInserted = false

  visit(tree, "element", (node: Element, index: number | undefined, parent: Parent | undefined) => {
    if (!ornamentInserted) {
      ornamentInserted = maybeInsertOrnament(node, index, parent)
    }
  })

  if (ornamentInserted) return

  // With no appendix or footnotes, the ornament closes the page, replacing a trailing <hr>.
  if (isHr(tree.children[tree.children.length - 1])) {
    tree.children.pop()
  }
  tree.children.push(createOrnamentNode())
}

type TreeTransformer = (tree: Root) => void
type PluginReturn = {
  name: string
  htmlPlugins: () => TreeTransformer[]
}

/** Quartz transformer that inserts the trout-ornament `<hr>` before Appendix sections. */
export const TroutOrnamentHr: QuartzTransformerPlugin = (): PluginReturn => {
  return {
    name: "TroutOrnamentHr",
    htmlPlugins() {
      return [
        () => {
          return (tree: Root) => {
            insertOrnamentNode(tree)
          }
        },
      ]
    },
  }
}
