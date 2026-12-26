/**
 * Obsidian Flavored Markdown transformer for Quartz.
 * Supports wikilinks, admonitions, tags, highlights, embeds, and more.
 */

import type {
  Element,
  ElementContent,
  ElementData,
  Root as HtmlRoot,
  Parent,
  Properties,
} from "hast"
import type { BlockContent, Blockquote, Html, Paragraph, PhrasingContent, Root, Text } from "mdast"
import type { PluggableList } from "unified"

import fs from "fs"
import { toHtml } from "hast-util-to-html"
import { findAndReplace as mdastFindReplace, ReplaceFunction } from "mdast-util-find-and-replace"
import { toHast } from "mdast-util-to-hast"
import path from "path"
import rehypeRaw from "rehype-raw"
import { SKIP, visit } from "unist-util-visit"
import { fileURLToPath } from "url"
import { VFile } from "vfile"

import type { JSResource } from "../../util/resources"
import type { QuartzTransformerPlugin } from "../types"

import { NO_SMALLCAPS_CLASS } from "../../components/constants"
import { escapeHTML } from "../../util/escape"
import { type FilePath, slugifyFilePath, slugTag } from "../../util/path"
import { UNICODE_WORD_CHAR } from "../../util/regex"
import { resetSlugger, slugify as slugAnchor } from "./gfm"
import { transformOutsideCode } from "./markdownSource"

const currentDirPath = path.dirname(fileURLToPath(import.meta.url))

const externalLinkRegex = /^https?:\/\//i

/**
 * Matches Obsidian wikilinks: [[page]], [[page#section]], [[page#]],
 * ![[page#section#]] (lede), [[page|alias]], ![[embed]]
 */
const wikilinkRegex =
  /!?\[\[(?<page>[^[\]|#\\]+)?(?<section>#+[^[\]|#\\]*#?)?(?<alias>\\?\|[^[\]#]+)?\]\]/g

/** Matches Markdown tables with header, separator, and body rows. */
const tableRegex = /^\|[^\n]+\|\n\|(?: ?:?-{3,}:? ?\|)+\n(?:\|[^\n]+\|\n?)+/gm

const tableWikilinkRegex = /!?\[\[[^\]]*\]\]/g

/** Matches highlight syntax (==text==). */
const highlightRegex = /[=]{2}(?<content>[^=]+)[=]{2}/g

/** Matches an Obsidian-style comment (%%comment%%). */
const commentRegex = /%%[\s\S]*?%%/g

const htmlCommentRegex = /<!--[\s\S]*?-->/g

/** Matches an admonition directive: `[!type]`, optionally followed by a fold marker `+` or `-`. */
const admonitionRegex = new RegExp(`^\\[!(?<type>${UNICODE_WORD_CHAR}+)\\](?<collapse>[+-]?)`, "u")

/** Matches tags with Unicode support: #tag, #tag/subtag */
const tagRegex = /(?:^| )#(?<tag>[-_\p{L}\p{Emoji}\p{M}]+(?:\/[-_\p{L}\p{Emoji}\p{M}]+)*)/gu

/** Matches a block reference (^blockid) at the end of a text node. */
const blockReferenceRegex = /\^(?<blockId>[-_\p{L}\d]+)$/gu

const ytLinkRegex = /^.*(?:youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=)(?<videoId>[^#&?]*).*/
const ytPlaylistLinkRegex = /[?&]list=(?<playlistId>[^#?&]*)/

const videoExtensionRegex = /\.(?:mp4|webm|ogg|avi|mov|flv|wmv|mkv|mpg|mpeg|3gp|m4v)$/

/** Parses an image embed's `|WIDTHxHEIGHT` or `|alt text` suffix. */
const wikilinkImageEmbedRegex = /^\|?(?:(?<width>\d+)(?:x(?<height>\d+))?|(?<alt>.+))?$/

const imageExtensions: readonly string[] = [
  ".bmp",
  ".gif",
  ".jpeg",
  ".jpg",
  ".png",
  ".svg",
  ".webp",
]
const videoExtensions: readonly string[] = [".mkv", ".mov", ".mp4", ".ogv", ".webm"]
const audioExtensions: readonly string[] = [".3gp", ".flac", ".m4a", ".mp3", ".ogg", ".wav"]

/** Admonition type aliases, mapped to their canonical type. */
const admonitionMapping = {
  note: "note",
  abstract: "abstract",
  summary: "abstract",
  tldr: "abstract",
  info: "info",
  todo: "todo",
  tip: "tip",
  hint: "tip",
  important: "tip",
  success: "success",
  check: "success",
  done: "success",
  question: "question",
  help: "question",
  faq: "question",
  warning: "warning",
  attention: "warning",
  caution: "warning",
  failure: "failure",
  missing: "failure",
  fail: "failure",
  danger: "danger",
  error: "danger",
  bug: "bug",
  example: "example",
  quote: "quote",
  cite: "quote",
} as const

/**
 * Maps canonical admonition types to the icon filenames their CSS rules
 * load from `/static/icons/<filename>.svg`. Kept in sync with the
 * `--admonition-icon-*` variables in `quartz/styles/admonitions.scss`.
 * `definition` has no dedicated icon and reuses `note`.
 */
const ADMONITION_ICON_FILENAMES: Readonly<Record<string, string>> = {
  note: "note",
  abstract: "abstract",
  info: "info",
  todo: "todo",
  tip: "plus",
  success: "success",
  question: "question",
  warning: "warning",
  failure: "failure",
  danger: "danger",
  bug: "bug",
  example: "example",
  quote: "quote",
  idea: "lightbulb",
  goose: "goose",
  thanks: "heart",
  tag: "tag",
  link: "link",
  math: "math",
  money: "dollar",
  definition: "note",
}

/** Filename of the chevron icon shown on collapsible admonitions. */
const FOLD_ADMONITION_ICON = "fold"

/** Configuration options for the OFM transformer. */
export interface OFMOptions {
  comments: boolean
  highlight: boolean
  wikilinks: boolean
  admonitions: boolean
  parseTags: boolean
  parseArrows: boolean
  parseBlockReferences: boolean
  enableInHtmlEmbed: boolean
  enableYouTubeEmbed: boolean
  enableVideoEmbed: boolean
  enableCheckbox: boolean
}

export const defaultOptions: OFMOptions = {
  comments: true,
  highlight: true,
  wikilinks: true,
  admonitions: true,
  parseTags: true,
  parseArrows: true,
  parseBlockReferences: true,
  enableInHtmlEmbed: false,
  enableYouTubeEmbed: true,
  enableVideoEmbed: true,
  enableCheckbox: false,
}

/** mdast-to-hast rendering hints for an element-shaped node. */
interface CustomElementData extends ElementData {
  hName?: string
  hProperties?: Record<string, unknown>
}

function readInlineScript(filename: string): JSResource {
  const scriptPath = path.join(currentDirPath, "../components/scripts", filename)
  try {
    return {
      script: fs.readFileSync(scriptPath, "utf8"),
      loadTime: "afterDOMReady",
      contentType: "inline",
    }
  } catch (error) {
    // istanbul ignore next -- only fails if build artifacts are missing
    throw new Error(`Failed to read inline script at ${scriptPath}`, { cause: error })
  }
}

/** An element-shaped mdast node that renders as `<tagName class=...>`. */
function hastBox(
  tagName: string,
  className: readonly string[],
  children: ElementContent[],
): Element {
  const data: CustomElementData = {
    hName: tagName,
    hProperties: { className: [...className] },
    position: {},
  }
  return { type: "element", tagName, properties: {}, data, children }
}

const createVideoElement = (url: string): PhrasingContent => ({
  type: "html",
  value: `<span class="video-container" data-src="${escapeHTML(url)}"><video src="${escapeHTML(url)}" controls><track kind="captions" src="data:text/vtt,WEBVTT"></video></span>`,
})

const createAudioElement = (url: string): PhrasingContent => ({
  type: "html",
  value: `<span class="audio-container" data-src="${escapeHTML(url)}"><audio src="${escapeHTML(url)}" controls></audio></span>`,
})

const createPdfEmbed = (url: string): PhrasingContent => ({
  type: "html",
  value: `<iframe src="${escapeHTML(url)}"></iframe>`,
})

/** Creates a transclude element for embedding content from other pages. */
const createTranscludeElement = (
  url: string,
  ref: string,
  displayAlias?: string,
): PhrasingContent => {
  // The lede marker is a transclusion instruction, not part of the anchor, so
  // the fallback link points at the plain section.
  const linkRef = ref === "#" ? ref : ref.replace(/#$/, "")
  const href = externalLinkRegex.test(url) ? `${url}${linkRef}` : `/${url}${linkRef}`
  const linkText = displayAlias ?? `Transclude of ${url}${linkRef}`
  return {
    type: "html",
    data: { hProperties: { transclude: true } },
    value: `<div class="transclude" data-url="${escapeHTML(url)}" data-block="${escapeHTML(ref)}"><a href="${escapeHTML(href)}" class="transclude-inner">${escapeHTML(linkText)}</a></div>`,
  }
}

const createHighlightElement = (content: string): PhrasingContent => ({
  type: "html",
  value: `<span class="text-highlight">${escapeHTML(content)}</span>`,
})

/** Iframe properties for a YouTube embed of `src`. */
const youTubeIframe = (src: string): Properties => ({
  class: "external-embed",
  allow: "fullscreen",
  frameborder: 0,
  width: "600px",
  height: "350px",
  src,
})

/** Returns iframe properties for a YouTube embed, including playlist support when provided. */
export const createYouTubeEmbed = (videoId: string, playlistId?: string): Properties =>
  youTubeIframe(
    playlistId
      ? `https://www.youtube.com/embed/${videoId}?list=${playlistId}`
      : `https://www.youtube.com/embed/${videoId}`,
  )

const createPlaylistEmbed = (playlistId: string): Properties =>
  youTubeIframe(`https://www.youtube.com/embed/videoseries?list=${playlistId}`)

// ---------------------------------------------------------------------------
// Admonitions
// ---------------------------------------------------------------------------

/** Normalizes admonition names to canonical forms. */
function canonicalizeAdmonition(admonitionName: string): keyof typeof admonitionMapping {
  const normalized = admonitionName.toLowerCase() as keyof typeof admonitionMapping
  return admonitionMapping[normalized] ?? normalized
}

/** Parsed metadata from an admonition's `[!type]±` directive. */
interface AdmonitionHeader {
  admonitionDirective: string
  typeString: string
  collapse: boolean
  defaultState: "collapsed" | "expanded"
  admonitionType: string
}

/** Parses the `[!type]±` directive from an admonition's first line. */
function parseAdmonitionHeader(firstLine: string): AdmonitionHeader | null {
  const match = admonitionRegex.exec(firstLine)
  if (!match?.groups) return null

  const collapseChar = match.groups.collapse
  return {
    admonitionDirective: match[0],
    typeString: match.groups.type,
    collapse: collapseChar === "+" || collapseChar === "-",
    defaultState: collapseChar === "-" ? "collapsed" : "expanded",
    admonitionType: canonicalizeAdmonition(match.groups.type),
  }
}

/**
 * Reports the default fold state encoded by an admonition's first line.
 *
 * @param firstLine - The first line of a blockquote (the `>` markers stripped).
 * @returns `"collapsed"` for `[!type]-`, `"expanded"` for `[!type]` or `[!type]+`,
 *   or `null` when the line isn't an admonition directive.
 */
export function admonitionCollapseState(firstLine: string): "collapsed" | "expanded" | null {
  return parseAdmonitionHeader(firstLine)?.defaultState ?? null
}

function admonitionIconFilename(admonitionType: string): string {
  const filename = ADMONITION_ICON_FILENAMES[admonitionType]
  if (filename === undefined) {
    throw new Error(
      `Unknown admonition type "${admonitionType}". Register it in ADMONITION_ICON_FILENAMES (quartz/plugins/transformers/ofm.ts) or alias it via admonitionMapping.`,
    )
  }
  return filename
}

/**
 * Adds the icon filename(s) an admonition needs to
 * `file.data.usedAdmonitionIcons`. Head.tsx reads this to emit prefetch
 * hints only for icons the page actually renders.
 */
function recordAdmonitionIcons(file: VFile, header: AdmonitionHeader): void {
  const icons = new Set<string>((file.data.usedAdmonitionIcons ?? []) as readonly string[])
  icons.add(admonitionIconFilename(header.admonitionType))
  if (header.collapse) {
    icons.add(FOLD_ADMONITION_ICON)
  }
  file.data.usedAdmonitionIcons = [...icons].sort()
}

/** An opening callout paragraph split into its title and its first body block. */
interface AdmonitionParagraphSplit {
  /** The paragraph's opening text node, truncated when the break falls inside it. */
  head: Text
  /** Inline nodes after the head that still belong to the title. */
  titleRest: PhrasingContent[]
  body: PhrasingContent[]
}

/** Splits a text node at its first newline; the parts omit empty strings. */
function splitTextAtNewline(node: Text): { before: Text[]; after: Text[] } | null {
  const newline = node.value.indexOf("\n")
  if (newline === -1) return null
  const before = node.value.slice(0, newline)
  const after = node.value.slice(newline + 1)
  return {
    before: before === "" ? [] : [{ ...node, value: before }],
    after: after === "" ? [] : [{ ...node, value: after }],
  }
}

/**
 * Splits a callout's opening paragraph at its first line break. The title ends
 * there; everything after it is body content the author typed on the next line.
 *
 * The break is a `\n` inside a text node for a soft wrap and a `break` node for
 * a hard one, and it can sit behind any number of inline nodes — a linked title
 * leaves the break in a *later* text node, not the paragraph's first child.
 */
function splitAdmonitionParagraph(
  head: Text,
  rest: readonly PhrasingContent[],
): AdmonitionParagraphSplit {
  const headBreak = head.value.indexOf("\n")
  if (headBreak !== -1) {
    const after = head.value.slice(headBreak + 1)
    return {
      head: { ...head, value: head.value.slice(0, headBreak) },
      titleRest: [],
      body: [...(after !== "" ? [{ ...head, value: after }] : []), ...rest],
    }
  }

  const titleRest: PhrasingContent[] = []
  for (const [index, child] of rest.entries()) {
    if (child.type === "break") {
      return { head, titleRest, body: rest.slice(index + 1) }
    }
    const split = child.type === "text" ? splitTextAtNewline(child) : null
    if (split) {
      titleRest.push(...split.before)
      return { head, titleRest, body: [...split.after, ...rest.slice(index + 1)] }
    }
    titleRest.push(child)
  }

  return { head, titleRest, body: [] }
}

/** Reports whether inline nodes carry anything beyond whitespace. */
function hasVisibleContent(nodes: readonly PhrasingContent[]): boolean {
  return nodes.some((node) => node.type !== "text" || node.value.trim() !== "")
}

/** Builds the title element from an admonition's title nodes. */
function buildAdmonitionTitle(split: AdmonitionParagraphSplit, header: AdmonitionHeader): Element {
  // The directive opens the paragraph's first text node; the rest of that node
  // is the plain-text head of the title.
  const rawTitle = split.head.value.slice(header.admonitionDirective.length)
  const titleContent = rawTitle.trim()
  // Keep the source spacing between the plain-text title and a following inline
  // child (e.g. a link), so "remarks ([video])" keeps its "(" against the link.
  const titleSeparator = /\s$/u.test(rawTitle) ? " " : ""
  const useDefaultTitle = titleContent === "" && split.titleRest.length === 0
  /* istanbul ignore next -- admonition title formatting edge case */
  const titleText = useDefaultTitle
    ? header.typeString.charAt(0).toUpperCase() + header.typeString.slice(1)
    : `${titleContent}${titleSeparator}`

  const inner = hastBox(
    "span",
    ["admonition-title-inner"],
    [
      hastBox("span", ["admonition-icon"], []),
      { type: "text", value: titleText },
      ...(split.titleRest as ElementContent[]),
    ],
  )
  const children = header.collapse ? [inner, hastBox("div", ["fold-admonition-icon"], [])] : [inner]
  // Admonition titles render their acronyms in full caps: the titles are short,
  // often cite a work, and small-caps there reads as a typographic accident.
  return hastBox("div", ["admonition-title", NO_SMALLCAPS_CLASS], children)
}

/**
 * Builds the content node holding the body after an admonition's title: what
 * followed the title line's break, then the blockquote's remaining blocks. The
 * first block held the title and is dropped.
 */
function buildAdmonitionContent(
  node: Blockquote,
  body: readonly PhrasingContent[],
): Element | null {
  const contentChildren = [
    ...(hasVisibleContent(body) ? [{ type: "paragraph" as const, children: [...body] }] : []),
    ...node.children.slice(1),
  ] as ElementContent[]
  if (contentChildren.length === 0) return null
  return hastBox("div", ["admonition-content"], contentChildren)
}

/** Applies admonition classes and data attributes to the blockquote node. */
function setAdmonitionProperties(node: Blockquote, header: AdmonitionHeader): void {
  const classNames = ["admonition", header.admonitionType]
  if (header.collapse) classNames.push("is-collapsible")
  if (header.defaultState === "collapsed") classNames.push("is-collapsed")

  node.data = {
    ...node.data,
    hProperties: {
      ...(node.data?.hProperties ?? {}),
      className: classNames.join(" "),
      "data-admonition": header.admonitionType,
      "data-admonition-fold": header.collapse,
    },
  }
}

/**
 * Converts an Obsidian callout blockquote (`> [!type] Title`) into an
 * admonition: a title node and, when there is body text, a content node.
 * Mutates `node` in place; a blockquote that isn't a callout is left untouched.
 */
function processAdmonitionBlockquote(node: Blockquote, file: VFile): void {
  // A callout always opens with a paragraph whose first child is the plain-text
  // `[!type]` marker. Any other shape is an ordinary blockquote.
  const firstChild = node.children.at(0)
  if (firstChild?.type !== "paragraph" || firstChild.children[0]?.type !== "text") return
  const [head, ...rest] = firstChild.children as [Text, ...PhrasingContent[]]

  const header = parseAdmonitionHeader(head.value)
  if (!header) return

  recordAdmonitionIcons(file, header)

  const split = splitAdmonitionParagraph(head, rest)
  const title = buildAdmonitionTitle(split, header)
  const content = buildAdmonitionContent(node, split.body)
  node.children = (content ? [title, content] : [title]) as unknown as BlockContent[]

  setAdmonitionProperties(node, header)
}

// ---------------------------------------------------------------------------
// Wikilinks, highlights and tags (mdast)
// ---------------------------------------------------------------------------

/** Builds an image node, reading `|WIDTHxHEIGHT` or `|alt` from the alias. */
function createImageEmbed(url: string, alias: string | undefined): PhrasingContent {
  const groups = wikilinkImageEmbedRegex.exec(alias ?? "")?.groups
  const width = groups?.width ?? "auto"
  const height = groups?.height ?? "auto"
  const specifiedDimensions = width !== "auto" || height !== "auto"
  /* istanbul ignore next -- edge case for image alt text handling */
  const alt = specifiedDimensions ? "" : (groups?.alt ?? "")
  return { type: "image", url, data: { hProperties: { width, height, alt } } }
}

/** Converts a wikilink match (whole text, then its three capture groups) to an mdast node. */
export function processWikilink(
  textContent: string,
  filePath?: string,
  blockRef?: string,
  alias?: string,
): PhrasingContent {
  const fp = filePath?.trim() ?? ""
  const ref = blockRef?.trim() ?? ""
  const displayAlias = alias ? alias.slice(1).trim() : undefined

  if (!textContent.startsWith("!")) {
    return {
      type: "link",
      url: `${fp}${ref}`,
      children: [{ type: "text", value: displayAlias ?? fp }],
    }
  }

  const ext = path.extname(fp).toLowerCase()
  const url = slugifyFilePath(fp as FilePath)
  if (imageExtensions.includes(ext)) return createImageEmbed(url, alias)
  if (videoExtensions.includes(ext)) return createVideoElement(url)
  if (audioExtensions.includes(ext)) return createAudioElement(url)
  if (ext === ".pdf") return createPdfEmbed(url)
  return createTranscludeElement(url, ref, displayAlias)
}

/** Creates the replacer that turns `#tag` into a tag link and records it in frontmatter. */
const createTagProcessor =
  (file: VFile): ReplaceFunction =>
  // mdast-util-find-and-replace passes capture groups positionally
  (_value: string, rawTag: string) => {
    if (/^\d+$/.test(rawTag)) return false

    const tag = slugTag(rawTag)
    /* istanbul ignore next -- frontmatter handling is tested elsewhere */
    if (file.data.frontmatter) {
      const noteTags = file.data.frontmatter.tags ?? []
      file.data.frontmatter.tags = [...new Set([...noteTags, tag])]
    }

    return {
      type: "link" as const,
      url: `/tags/${tag}`,
      data: { hProperties: { className: ["tag-link"] } },
      children: [{ type: "text" as const, value: tag }],
    }
  }

const mdastToHtml = (ast: PhrasingContent | Paragraph): string =>
  toHtml(toHast(ast, { allowDangerousHtml: true }), { allowDangerousHtml: true })

/** Applies a find-and-replace function to raw HTML, serializing any mdast it returns. */
function replaceInHtml(value: string, regex: RegExp, replace: ReplaceFunction): string {
  return value.replace(regex, (substring: string, ...args) => {
    const replaceValue = replace(substring, ...args)
    /* istanbul ignore if -- no OFM replacer returns a string */
    if (typeof replaceValue === "string") return replaceValue
    /* istanbul ignore if -- no OFM replacer returns an array */
    if (Array.isArray(replaceValue)) return replaceValue.map(mdastToHtml).join("")
    /* istanbul ignore else -- a declined match, such as a numeric #tag */
    if (typeof replaceValue === "object" && replaceValue !== null) {
      return mdastToHtml(replaceValue)
    } else {
      return substring
    }
  })
}

/** True for the node `createTranscludeElement` emits. */
function isTranscludeNode(node: PhrasingContent): node is Html {
  return node.type === "html" && node.data?.hProperties?.transclude === true
}

/**
 * Replaces each paragraph holding nothing but a transclusion with the
 * transclusion itself. Its `<div>` cannot nest in a `<p>`: HTML parsing closes
 * the paragraph at the `<div>`, stranding an empty `<p></p>` on either side,
 * whose margins then pad the transcluded content.
 */
function unwrapTranscludeParagraphs(tree: Root): void {
  visit(tree, "paragraph", (node: Paragraph, index, parent) => {
    // istanbul ignore next -- a paragraph always has a parent
    if (!parent || index === undefined) return undefined
    const content = node.children.filter(
      (child) => !(child.type === "text" && child.value.trim() === ""),
    )
    const [only] = content
    if (content.length !== 1 || !isTranscludeNode(only)) return undefined
    parent.children.splice(index, 1, only)
    return SKIP
  })
}

/** Applies the enabled wikilink, highlight and tag replacements to the tree. */
function applyRegexReplacements(tree: Root, file: VFile, opts: OFMOptions): void {
  const replacements: [RegExp, ReplaceFunction][] = []
  if (opts.wikilinks) {
    replacements.push([wikilinkRegex, processWikilink])
  }
  if (opts.highlight) {
    replacements.push([
      highlightRegex,
      // mdast-util-find-and-replace passes capture groups positionally
      (_value: string, content: string) => createHighlightElement(content),
    ])
  }
  if (opts.parseTags) {
    replacements.push([tagRegex, createTagProcessor(file)])
  }

  if (opts.enableInHtmlEmbed) {
    visit(tree, "html", (node: Html) => {
      for (const [regex, replace] of replacements) {
        node.value = replaceInHtml(node.value, regex, replace)
      }
    })
  }
  mdastFindReplace(tree, replacements)
  if (opts.wikilinks) unwrapTranscludeParagraphs(tree)
}

/** Converts image nodes with video extensions to video embeds. */
function convertImageToVideoEmbed(tree: Root): void {
  visit(tree, "image", (node, index, parent) => {
    if (!parent || index === undefined || !videoExtensionRegex.test(node.url)) return undefined
    parent.children.splice(index, 1, createVideoElement(node.url) as Html)
    return SKIP
  })
}

/** Creates markdown processing plugins based on configuration. */
export function markdownPlugins(opts: OFMOptions): PluggableList {
  const plugins: PluggableList = [
    () => (tree: Root, file: VFile) => applyRegexReplacements(tree, file, opts),
  ]

  /* istanbul ignore next -- config-dependent branch; video embed is always enabled in production */
  if (opts.enableVideoEmbed) {
    plugins.push(() => convertImageToVideoEmbed)
  }

  if (opts.admonitions) {
    plugins.push(() => (tree: Root, file: VFile) => {
      visit(tree, "blockquote", (node) => processAdmonitionBlockquote(node, file))
    })
  }

  return plugins
}

// ---------------------------------------------------------------------------
// HTML plugins
// ---------------------------------------------------------------------------

/** Moves a trailing `^blockid` onto its `<p>`/`<li>` as `data-block` and records it in file data. */
function parseBlockReferences(tree: HtmlRoot, file: VFile): void {
  /* istanbul ignore next -- blocks are always initialized by preceding pipeline stages */
  if (!file.data.blocks) {
    file.data.blocks = {}
  }

  const blocks = file.data.blocks
  visit(tree, "element", (node) => {
    if (node.tagName !== "p" && node.tagName !== "li") return
    const last = node.children.at(-1)
    if (last?.type !== "text") return

    blockReferenceRegex.lastIndex = 0
    const blockId = blockReferenceRegex.exec(last.value)?.groups?.blockId
    if (blockId === undefined || blocks[blockId]) return

    last.value = last.value.replace(blockReferenceRegex, "")
    node.properties = { ...node.properties, "data-block": blockId }
    blocks[blockId] = node
  })

  file.data.htmlAst = tree
}

/** Converts image elements with YouTube URLs to iframe embeds. */
function convertImagesToYouTubeEmbeds(tree: HtmlRoot): void {
  visit(tree, "element", (node) => {
    const src = node.properties.src
    if (node.tagName !== "img" || typeof src !== "string") return

    const candidateId = ytLinkRegex.exec(src)?.groups?.videoId
    const videoId = candidateId?.length === 11 ? candidateId : null
    const playlistId = ytPlaylistLinkRegex.exec(src)?.groups?.playlistId
    if (videoId) {
      node.tagName = "iframe"
      node.properties = createYouTubeEmbed(videoId, playlistId)
    } else if (playlistId) {
      node.tagName = "iframe"
      node.properties = createPlaylistEmbed(playlistId)
    }
  })
}

function isElementWithTag(node: { type: string }, tagNames: readonly string[]): boolean {
  return node.type === "element" && tagNames.includes((node as Element).tagName)
}

/**
 * Wraps a checkbox and the text after it in a `<label>`. A nested task list,
 * ordered or unordered, stays outside the label so its own labels don't nest
 * inside this one.
 */
function wrapCheckboxInLabel(node: Element, parent: Parent, index: number): void {
  const siblingsAfterCheckbox = parent.children.slice(index + 1)
  const nestedListIndex = siblingsAfterCheckbox.findIndex((sibling) =>
    isElementWithTag(sibling, ["ol", "ul"]),
  )
  const endIndex = nestedListIndex === -1 ? siblingsAfterCheckbox.length : nestedListIndex

  const label: Element = {
    type: "element",
    tagName: "label",
    properties: { htmlFor: node.properties.id },
    children: [node, ...siblingsAfterCheckbox.slice(0, endIndex)] as ElementContent[],
  }
  parent.children.splice(index, endIndex + 1, label)
}

/**
 * Makes task-list checkboxes interactive and accessible. A checkbox followed
 * by content in its `<li>` is wrapped with that content in a `<label>`; a lone
 * checkbox gets an `aria-label` instead.
 */
function processCheckboxElements(tree: HtmlRoot): void {
  const toWrap: { node: Element; index: number; parent: Parent }[] = []
  let checkboxCounter = 0

  visit(tree, "element", (node, index, parent) => {
    const isCheckbox = node.tagName === "input" && node.properties.type === "checkbox"
    if (!isCheckbox || !parent || index === undefined) return undefined
    if (isElementWithTag(parent, ["label"])) return SKIP

    const hasLabelText = isElementWithTag(parent, ["li"]) && index < parent.children.length - 1
    node.properties = {
      type: "checkbox",
      disabled: false,
      checked: Boolean(node.properties.checked ?? false),
      class: "checkbox-toggle",
      id: `checkbox-${checkboxCounter++}`,
      ...(hasLabelText ? {} : { ariaLabel: "checkbox" }),
    }
    if (hasLabelText) toWrap.push({ node, index, parent })
    return undefined
  })

  // Wrap last-first so earlier splices don't shift the recorded indices.
  for (const { node, index, parent } of toWrap.reverse()) {
    wrapCheckboxInLabel(node, parent, index)
  }
}

/** Unwraps video elements that are the only child of a paragraph. */
function unwrapSingleVideoElements(tree: HtmlRoot): void {
  visit(tree, "element", (node, index, parent) => {
    if (!parent || index === undefined || node.tagName !== "p") return
    const [only] = node.children
    if (node.children.length === 1 && isElementWithTag(only, ["video"])) {
      parent.children.splice(index, 1, only)
    }
  })
}

// ---------------------------------------------------------------------------
// Source text transforms
// ---------------------------------------------------------------------------

/** Escapes `#` and `|` in wikilinks inside tables, where `|` would split the cell. */
function escapeTableWikilinks(src: string): string {
  return src.replace(tableRegex, (table: string) =>
    table.replace(tableWikilinkRegex, (wikilink: string) =>
      wikilink.replaceAll("#", "\\#").replaceAll("|", "\\|"),
    ),
  )
}

/** The slugged anchor of a wikilink's `#section` part. */
function wikilinkAnchor(rawHeader: string | undefined, isEmbed: boolean): string {
  if (!rawHeader) return ""
  // A bare "#" marks an intro transclusion (![[page#]]).
  if (rawHeader === "#") return "#"

  const trimmed = rawHeader.trim()
  const anchor = trimmed.replace(/^#+/, "").replace(/#$/, "")
  // A trailing "#" marks a lede transclusion (![[page#section#]]); it only means
  // anything to an embed of a named section, so a plain link or an empty anchor
  // drops it.
  const ledeMarker = anchor && isEmbed && trimmed.endsWith("#") ? "#" : ""
  const blockRef = anchor.startsWith("^") ? "^" : ""
  return `#${blockRef}${slugAnchor(anchor)}${ledeMarker}`
}

/**
 * Rewrites one wikilink before parsing: slugs its anchor, so the anchor survives
 * any syntax (code, LaTeX) in the heading it names, and turns an external target
 * into a plain Markdown link or image.
 */
function rewriteWikilink(
  value: string,
  rawFp: string | undefined,
  rawHeader: string | undefined,
  rawAlias: string | undefined,
): string {
  const embedPrefix = value.startsWith("!") ? "!" : ""
  const displayAlias = rawAlias ?? ""
  // Slugging advances the shared slugger's duplicate counter, so it runs for
  // every wikilink, external ones included.
  const anchor = wikilinkAnchor(rawHeader, embedPrefix !== "")

  if (rawFp && externalLinkRegex.test(rawFp)) {
    // Encode spaces so the markdown link/image destination parses; an unencoded
    // space terminates the destination and the embed renders as literal text.
    // Matches the %20 convention used for external asset URLs elsewhere in the
    // pipeline.
    const encodedFp = rawFp.replace(/ /g, "%20")
    return `${embedPrefix}[${displayAlias.replace(/^\|/, "")}](${encodedFp})`
  }

  /* istanbul ignore next -- wikilink parsing edge cases */
  const fp = rawFp ?? ""
  return `${embedPrefix}[[${fp}${anchor}${displayAlias}]]`
}

/**
 * Strips HTML comments and, when enabled, Obsidian `%%comments%%`. This runs
 * on the source rather than the tree: an HTML comment left in the source opens
 * an HTML block, which ends the surrounding list or footnote and re-parses the
 * rest of it as indented code. Running outside fenced blocks keeps a code
 * sample that documents comment syntax rendering as the author typed it.
 */
function stripComments(src: string, stripObsidianComments: boolean): string {
  return transformOutsideCode(src, (chunk) => {
    const stripped = chunk.replace(htmlCommentRegex, "")
    return stripObsidianComments ? stripped.replace(commentRegex, "") : stripped
  })
}

/** Main Obsidian Flavored Markdown transformer plugin for Quartz. */
export const ObsidianFlavoredMarkdown: QuartzTransformerPlugin<Partial<OFMOptions> | undefined> = (
  userOpts,
) => {
  const opts = { ...defaultOptions, ...userOpts }

  return {
    name: "ObsidianFlavoredMarkdown",
    textTransform(_ctx, src: string | Buffer) {
      /* istanbul ignore next -- Buffer input handling edge case */
      let text = typeof src === "string" ? src : src.toString()

      // Reset slugger per file so IDs are unique per page, not globally
      resetSlugger()

      text = stripComments(text, opts.comments)
      if (opts.wikilinks) {
        text = escapeTableWikilinks(text).replace(wikilinkRegex, rewriteWikilink)
      }
      return text
    },
    // istanbul ignore next -- this is a plugin
    markdownPlugins() {
      return markdownPlugins(opts)
    },
    // istanbul ignore next -- this is a plugin
    htmlPlugins() {
      const plugins: PluggableList = [rehypeRaw]
      if (opts.parseBlockReferences) plugins.push(() => parseBlockReferences)
      if (opts.enableYouTubeEmbed) plugins.push(() => convertImagesToYouTubeEmbeds)
      if (opts.enableCheckbox) plugins.push(() => processCheckboxElements)
      plugins.push(() => unwrapSingleVideoElements)
      return plugins
    },
    externalResources() {
      const js: JSResource[] = []
      if (opts.enableCheckbox) js.push(readInlineScript("checkbox.inline.js"))
      if (opts.admonitions) js.push(readInlineScript("admonition.inline.js"))
      return { js }
    },
  }
}

declare module "vfile" {
  interface DataMap {
    blocks: Record<string, Element>
    htmlAst: HtmlRoot
  }
}
