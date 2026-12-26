import type { Element, Parent, Root, RootContent, Text } from "hast"
import type { JSX } from "preact"

import { fromHtml } from "hast-util-from-html"
import { renderToString } from "katex"
// skipcq: JS-W1028
import React from "react"

import { arrowsToWrap, lowerArrowsBeforeShortRuns } from "../plugins/transformers/arrows"
import { replaceSCInNode } from "../plugins/transformers/tagSmallcaps"
import { type TocEntry } from "../plugins/vfile"
import { createWinstonLogger, getLogLevel } from "../util/log"
import { abbrToJsx, formatTitle } from "./component_utils"
import { CAN_TRIGGER_POPOVER_CLASS, MONOSPACE_ARROW_CLASS } from "./constants"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import tocScript from "./scripts/toc.inline"
import modernStyle from "./styles/toc.scss"
import {
  type QuartzComponent,
  type QuartzComponentConstructor,
  type QuartzComponentProps,
} from "./types"

const logger = createWinstonLogger("TableOfContents", getLogLevel())

/**
 * The desktop sidebar table of contents, or null when the page has no headings
 * or sets `toc: false`.
 */
export const CreateTableOfContents: QuartzComponent = ({
  fileData,
}: QuartzComponentProps): JSX.Element | null => {
  logger.debug(`Rendering TableOfContents for file: ${fileData.filePath}`)

  const frontmatterToc = fileData.frontmatter?.toc
  const tocData = fileData.toc

  if (!tocData || frontmatterToc === false || frontmatterToc === "false") {
    logger.debug(
      `TableOfContents skipped for ${fileData.filePath}: no TOC data or disabled in frontmatter`,
    )
    return null
  }

  const toc = buildNestedList(tocData, 0, 0)[0]

  if (!toc || toc.length === 0) {
    logger.debug(`TableOfContents skipped for ${fileData.filePath}: nested list is empty`)
    return null
  }

  return (
    <nav id="table-of-contents" className="desktop-only" aria-label="Table of contents">
      <h1 id="toc-title" className="h6">
        <button className="internal same-page-link">
          {formatTitle(fileData.frontmatter?.title || "Table of Contents")}
        </button>
      </h1>
      <div id="toc-content">
        <ol>{toc}</ol>
      </div>
    </nav>
  )
}

/**
 * Builds the `<li>` items for the entries from `currentIndex` that sit at
 * `currentDepth`, nesting deeper entries under the item before them. Returns the
 * items and the index of the first entry it did not consume.
 *
 * The mobile ToC passes `canTriggerPopover: false`: its links stay clickable but
 * never trigger a hover popover, since popovers are desktop-only.
 */
export function buildNestedList(
  entries: readonly TocEntry[],
  currentIndex = 0,
  currentDepth = entries[0]?.depth || 0,
  canTriggerPopover = true,
): [JSX.Element[], number] {
  const listItems: JSX.Element[] = []
  const totalEntries = entries.length
  let index = currentIndex

  while (index < totalEntries) {
    const entry = entries[index]

    if (entry.depth < currentDepth) {
      break
    } else if (entry.depth > currentDepth) {
      const [nestedListItems, nextIndex] = buildNestedList(
        entries,
        index,
        entry.depth,
        canTriggerPopover,
      )
      // The nested list joins the previous item, or opens a bare item if there is none.
      const parentItem = listItems.pop()
      listItems.push(
        <li key={`li-${index}`}>
          {parentItem?.props.children}
          <ol key={`ol-${index}`}>{nestedListItems}</ol>
        </li>,
      )
      index = nextIndex
    } else {
      listItems.push(<li key={`li-${index}`}>{toJSXListItem(entry, canTriggerPopover)}</li>)
      index++
    }
  }

  return [listItems, index]
}

/** The same-page link for one TOC entry. */
export function toJSXListItem(entry: TocEntry, canTriggerPopover = true): JSX.Element {
  const entryParent: Parent = processTocEntry(entry)
  const className = canTriggerPopover
    ? `internal same-page-link ${CAN_TRIGGER_POPOVER_CLASS}`
    : "internal same-page-link"
  return (
    <a href={`#${entry.slug}`} className={className} data-for={entry.slug}>
      {entryParent.children.map(elementToJsx)}
    </a>
  )
}

const arrowRegex = new RegExp(`(?<arrow>${arrowsToWrap.join("|")})`)
const latexRegex = /(?<latex>\$[^$]+\$)/u
const inlineCodeRegex = /(?<code>`[^`]+`)/u
const regexSource = [arrowRegex, latexRegex, inlineCodeRegex].map((r) => r.source).join("|")

/** Appends `text` to `parent`, tagging its acronyms as small caps. */
export function processSmallCaps(text: string, parent: Parent): void {
  const textNode = { type: "text", value: text } as Text
  parent.children.push(textNode)
  replaceSCInNode(textNode, [parent])
}

/** Appends `text` to `parent` as inline code. */
export function processInlineCode(text: string, parent: Parent): void {
  const codeBlock = {
    type: "element",
    tagName: "code",
    properties: { className: ["inline-code"] },
    children: [{ type: "text", value: text }],
  } as Element
  parent.children.push(codeBlock)
}

/** Appends LaTeX to `parent` as a KaTeX-rendered span. */
export function processKatex(latex: string, parent: Parent): void {
  const html = renderToString(latex, { throwOnError: false })
  const katexNode: Element = {
    type: "element",
    tagName: "span",
    properties: { className: ["katex-toc"] },
    children: [{ type: "raw", value: html }],
  } as Element
  parent.children.push(katexNode)
}

/** Appends an arrow to `parent`, wrapped in a monospace span. */
export function processTextWithArrows(text: string, parent: Parent): void {
  const arrowSpan: Element = {
    type: "element",
    tagName: "span",
    properties: { className: [MONOSPACE_ARROW_CLASS] },
    children: [{ type: "text", value: text }],
  }
  parent.children.push(arrowSpan)
}

/** Converts a TOC entry's text to HAST, rendering LaTeX, inline code, arrows, and small caps. */
export function processTocEntry(entry: TocEntry): Parent {
  logger.debug(`Processing TOC entry: ${entry.text}`)
  const parent = { type: "element", tagName: "span", properties: {}, children: [] } as Parent

  for (const part of entry.text.split(new RegExp(regexSource))) {
    if (!part) continue

    if (part.startsWith("$") && part.endsWith("$")) {
      processKatex(part.slice(1, -1), parent)
    } else if (part.startsWith("`") && part.endsWith("`")) {
      processInlineCode(part.slice(1, -1), parent)
    } else if (arrowsToWrap.includes(part)) {
      processTextWithArrows(part, parent)
    } else {
      // Parse as HTML and process for things like leading numbers and smallcaps
      processHtmlAst(fromHtml(part, { fragment: true }), parent)
    }
  }

  // A ToC entry mirrors its heading, so its arrows take the same drop the
  // article's do.
  lowerArrowsBeforeShortRuns(parent)
  return parent
}

// eslint-disable-next-line regexp/no-super-linear-backtracking -- anchored ^...$; \d+ only backtracks once before \S succeeds
const leadingNumberRegex = /^(?<numberPart>\d+:? *)(?<restText>\S.*)$/

/** Appends `text` to `parent`, splitting a leading section number (e.g. "2: ") into its own span. */
function processText(text: string, parent: Parent): void {
  const groups = text.match(leadingNumberRegex)?.groups
  if (!groups) {
    processSmallCaps(text, parent)
    return
  }

  const numberSpan = {
    type: "element",
    tagName: "span",
    properties: { className: ["number-prefix"] },
    children: [{ type: "text", value: groups.numberPart }],
  } as Element
  parent.children.push(numberSpan)
  processSmallCaps(groups.restText, parent)
}

/** Copies an HTML AST into `parent`, processing its text nodes. */
export function processHtmlAst(htmlAst: Root | Element, parent: Parent): void {
  htmlAst.children.forEach((node: RootContent) => {
    /* istanbul ignore else -- fromHtml only produces text/element nodes */
    if (node.type === "text") {
      processText(node.value, parent)
    } else if (node.type === "element") {
      const newElement = {
        type: "element",
        tagName: node.tagName,
        properties: { ...node.properties },
        children: [],
      } as Element
      parent.children.push(newElement)
      processHtmlAst(node as Element, newElement)
    }
  })
}

/** Renders a KaTeX, number-prefix, arrow, or inline-code element; anything else becomes a plain span. */
const handleElement = (elt: Element): JSX.Element => {
  const classNames = (elt.properties?.className as string[]) || []

  if (classNames.includes("katex-toc")) {
    const katexChild = elt.children[0]
    const katexHtml = katexChild && "value" in katexChild ? katexChild.value : ""
    // skipcq: JS-0440 (katexHtml comes from our own build process)
    return <span className="katex-toc" dangerouslySetInnerHTML={{ __html: katexHtml }} />
  }

  if (classNames.includes("number-prefix")) {
    return <span className="number-prefix">{elt.children.map(elementToJsx)}</span>
  }

  // Keep every class: an arrow may also be tagged `.lowered-arrow`, and the TOC
  // entry must sit like the heading it mirrors.
  if (classNames.includes(MONOSPACE_ARROW_CLASS)) {
    return <span className={classNames.join(" ")}>{elt.children.map(elementToJsx)}</span>
  }

  if (classNames.includes("inline-code")) {
    return <code className="inline-code">{elt.children.map(elementToJsx)}</code>
  }

  return <span>{elt.children.map(elementToJsx)}</span>
}

/** Renders a processed TOC node as JSX; text stays a string. */
export function elementToJsx(elt: RootContent): string | JSX.Element | null {
  switch (elt.type) {
    case "text":
      return elt.value
    case "element":
      return elt.tagName === "abbr" ? abbrToJsx(elt) : handleElement(elt)
    default:
      return null
  }
}

CreateTableOfContents.css = modernStyle

CreateTableOfContents.afterDOMLoaded = tocScript

export default ((): QuartzComponent => {
  logger.info("TableOfContents component initialized")
  return CreateTableOfContents
}) satisfies QuartzComponentConstructor
