import type { Element, Root, RootContent } from "hast"

import { h } from "hastscript"
import { visit } from "unist-util-visit"

import type { QuartzPluginData } from "../vfile"

import { formatTitle, renderInlineFormatting } from "../../components/component_utils"
import { troutContainerId } from "./trout_hr"

/**
 * Renders the sequence title element if sequence information is available.
 */
export const renderSequenceTitle = (fileData: QuartzPluginData) => {
  const sequence = fileData.frontmatter?.["lw-sequence-title"]
  if (!sequence) return null
  const sequenceLink: string = fileData.frontmatter?.["sequence-link"] as string

  return h("div.admonition-title-inner", [
    h("b", "Sequence:"),
    " ",
    h(
      "a",
      { href: sequenceLink, className: "internal can-trigger-popover", style: "cursor: pointer;" },
      renderInlineFormatting(sequence, true),
    ),
  ])
}

/** A "Previous"/"Next" paragraph linking to the adjacent post, or null when there is none. */
function renderAdjacentPost(
  fileData: QuartzPluginData,
  direction: "prev" | "next",
  label: string,
): Element | null {
  const slug = (fileData.frontmatter?.[`${direction}-post-slug`] as string) || ""
  if (!slug) return null
  const title = (fileData.frontmatter?.[`${direction}-post-title`] as string) || ""

  const linkElement = h(
    "a",
    { href: `./${slug}`, className: "internal can-trigger-popover" },
    renderInlineFormatting(formatTitle(title), true),
  )
  return h("p", [h("em", label), h("br"), linkElement])
}

/** Creates the previous post link element if a previous post exists. */
export const renderPreviousPost = (fileData: QuartzPluginData) =>
  renderAdjacentPost(fileData, "prev", "Previous")

/** Creates the next post link element if a next post exists. */
export const renderNextPost = (fileData: QuartzPluginData) =>
  renderAdjacentPost(fileData, "next", "Next")

/**
 * Assembles the sequence links div containing title, previous, and next post links.
 */
export function createSequenceLinksDiv(
  sequenceTitle: Element | null,
  prevPost: Element | null,
  nextPost: Element | null,
): Element {
  const children = [
    prevPost &&
      h(
        "div",
        { className: "prev-post sequence-links-post-navigation", style: "text-align: right;" },
        prevPost,
      ),
    prevPost && nextPost && h("div", { className: "sequence-links-divider" }),
    nextPost &&
      h(
        "div",
        { className: "next-post sequence-links-post-navigation", style: "text-align: left;" },
        nextPost,
      ),
  ].filter(Boolean) as Element[]

  return h("div", { className: "sequence-links" }, [
    h(
      "div",
      { className: "sequence-title", style: "text-align: center;" },
      sequenceTitle ? [sequenceTitle as RootContent] : [],
    ),
    h(
      "div",
      { className: "sequence-nav", style: "display: flex; justify-content: center;" },
      children,
    ),
  ])
}

/**
 * Inserts the sequence links div after the trout ornament element in the document tree.
 */
export function insertAfterTroutOrnament(tree: Root, sequenceLinksDiv: Element): void {
  visit(tree, "element", (node: Element, index, parent: Element | null) => {
    const isOrnament = node.tagName === "div" && node.properties?.id === troutContainerId
    if (isOrnament && index !== undefined && parent) {
      parent.children.splice(index + 1, 0, sequenceLinksDiv)
      return false // Stop traversing
    }
    return undefined
  })
}

/** The sequence navigation block for a post, or null when it belongs to no sequence. */
export function createSequenceLinksComponent(fileData: QuartzPluginData): Element | null {
  const sequenceTitle = renderSequenceTitle(fileData)
  const prevPost = renderPreviousPost(fileData)
  const nextPost = renderNextPost(fileData)

  if (!sequenceTitle && !prevPost && !nextPost) {
    return null
  }

  return createSequenceLinksDiv(sequenceTitle, prevPost, nextPost)
}
