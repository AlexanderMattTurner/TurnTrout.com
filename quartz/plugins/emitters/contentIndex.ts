import type { Root } from "hast"

import { toHtml } from "hast-util-to-html"

import { formatTitle } from "../../components/component_utils"
import { uiStrings } from "../../components/constants"
import { getDate } from "../../components/Date"
import DepGraph from "../../depgraph"
import { type GlobalConfiguration } from "../../util/config"
import { type BuildCtx } from "../../util/ctx"
import { escapeHTML } from "../../util/escape"
import {
  type FilePath,
  type FullSlug,
  joinSegments,
  type SimpleSlug,
  simplifySlug,
} from "../../util/path"
import { applyTextTransforms } from "../transformers/formatting_improvement_html"
import { type QuartzEmitterPlugin } from "../types"
import { type ContentDetails, type ProcessedContent } from "../vfile"
import { write } from "./write"

/** Build-time content entry with required date (always set by emit via getDate). */
type BuildContentDetails = ContentDetails & {
  date: Date
  description?: string
}

type BuildContentIndex = Map<FullSlug, BuildContentDetails>

interface ContentIndexOptions {
  enableSiteMap: boolean
  enableRSS: boolean
  rssLimit?: number
  rssFullHtml: boolean
  includeEmptyFiles: boolean
}

const defaultOptions: ContentIndexOptions = {
  enableSiteMap: true,
  enableRSS: true,
  rssLimit: 10,
  rssFullHtml: false,
  includeEmptyFiles: false,
}

/** The sitemap `<url>` entry for one page. */
const createSiteMapURLEntry = (
  base: string,
  slug: SimpleSlug,
  content: BuildContentDetails,
): string => `<url>
    <loc>https://${joinSegments(base, encodeURI(slug))}</loc>
    <lastmod>${content.date.toISOString()}</lastmod>
  </url>`

/** The sitemap XML listing every indexed page. */
function generateSiteMap(cfg: GlobalConfiguration, idx: BuildContentIndex): string {
  const base = cfg.baseUrl ?? ""
  const urls = Array.from(idx)
    .map(([slug, content]) => createSiteMapURLEntry(base, simplifySlug(slug), content))
    .join("")
  return `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls}</urlset>`
}

/** Applies typographic text transforms (smart quotes, etc.), then escapes for XML. */
const escapeDescription = (description: string): string =>
  escapeHTML(applyTextTransforms(description))

/** The RSS `<item>` for one page; the description is its full HTML when `rssFullHtml` is set. */
const createRSSURLEntry = (
  base: string,
  slug: SimpleSlug,
  content: BuildContentDetails,
): string => {
  const url = `https://${joinSegments(base, encodeURI(slug))}`
  return `<item>
    <title>${escapeHTML(content.title)}</title>
    <link>${url}</link>
    <description>${content.richContent ?? escapeDescription(content.description ?? "")}</description>
    <guid isPermaLink="true">${url}</guid>
    <pubDate>${content.date.toUTCString()}</pubDate>
  </item>`
}

/** The RSS feed of the newest `maxItemsInFeed` pages (all pages if unset). */
function generateRSSFeed(
  cfg: GlobalConfiguration,
  idx: BuildContentIndex,
  maxItemsInFeed?: number,
): string {
  const base = cfg.baseUrl ?? ""
  const title = escapeHTML(cfg.pageTitle)
  const { lastFewNotes, recentNotes } = uiStrings.pages.rss
  const feedSummary = maxItemsInFeed ? lastFewNotes(maxItemsInFeed) : recentNotes

  const items = Array.from(idx)
    .sort(([, f1], [, f2]) => f2.date.getTime() - f1.date.getTime())
    .map(([slug, content]) => createRSSURLEntry(base, simplifySlug(slug), content))
    .slice(0, maxItemsInFeed ?? idx.size)
    .join("")

  return `<?xml version="1.0" encoding="UTF-8" ?>
<rss version="2.0">
    <channel>
      <title>${title}</title>
      <link>https://${base}</link>
      <description>${feedSummary} on ${title}</description>
      ${items}
    </channel>
  </rss>`
}

/** True unless the page opts out of indexing or is empty (and empty pages are excluded). */
function isIndexable(file: ProcessedContent[1], opts: ContentIndexOptions): boolean {
  // `avoidIndexing` pages stay out of search, sitemap, and RSS.
  if (file.data.frontmatter?.avoidIndexing) return false
  return opts.includeEmptyFiles || Boolean(file.data.text)
}

/** The index entry for one page. */
function toIndexEntry(
  cfg: GlobalConfiguration,
  tree: ProcessedContent[0],
  file: ProcessedContent[1],
  opts: ContentIndexOptions,
): BuildContentDetails {
  return {
    title: formatTitle(file.data.frontmatter?.title ?? ""),
    links: file.data.links ?? [],
    tags: file.data.frontmatter?.tags ?? [],
    content: (file.data.text as string) ?? "",
    richContent: opts.rssFullHtml
      ? escapeHTML(toHtml(tree as Root, { allowDangerousHtml: true }))
      : undefined,
    date: getDate(cfg, file.data) ?? new Date(),
    description: (file.data.description as string) ?? undefined,
    authors: file.data.frontmatter?.authors ?? [],
  }
}

/** Collects index entries for every indexable page, keyed by slug. */
function buildContentIndex(
  cfg: GlobalConfiguration,
  content: readonly ProcessedContent[],
  opts: ContentIndexOptions,
): BuildContentIndex {
  const index: BuildContentIndex = new Map()
  for (const [tree, file] of content) {
    if (!isIndexable(file, opts)) continue
    index.set(file.data.slug as FullSlug, toIndexEntry(cfg, tree, file, opts))
  }
  return index
}

/** Strips the date and description, which only the sitemap and RSS feed need. */
function toClientIndex(index: BuildContentIndex): Record<string, ContentDetails> {
  return Object.fromEntries(
    Array.from(index, ([slug, entry]): [string, ContentDetails] => {
      const { title, links, tags, content, richContent, authors } = entry
      return [slug, { title, links, tags, content, richContent, authors }]
    }),
  )
}

/** Output paths this emitter writes, relative to the output directory. */
function outputPaths(opts: ContentIndexOptions): string[] {
  const outputs = ["static/contentIndex.json"]
  if (opts.enableSiteMap) outputs.push("sitemap.xml")
  if (opts.enableRSS) outputs.push("rss.xml")
  return outputs
}

/** Makes every output depend on every input file, since each output lists all pages. */
function buildDependencyGraph(
  ctx: BuildCtx,
  content: readonly ProcessedContent[],
  opts: ContentIndexOptions,
): DepGraph<FilePath> {
  const graph = new DepGraph<FilePath>()
  const outputs = outputPaths(opts)
  for (const [, file] of content) {
    for (const output of outputs) {
      graph.addEdge(
        file.data.filePath as FilePath,
        joinSegments(ctx.argv.output, output) as FilePath,
      )
    }
  }
  return graph
}

/** Writes `content` to `<output>/<slug>.xml`. */
const writeXml = (ctx: BuildCtx, slug: string, content: string): Promise<FilePath> =>
  write({ ctx, content, slug: slug as FullSlug, ext: ".xml" })

/**
 * Emits `static/contentIndex.json` (title, links, tags, and text of every page,
 * for search and popovers), plus an optional sitemap and RSS feed.
 */
export const ContentIndex: QuartzEmitterPlugin<Partial<ContentIndexOptions>> = (userOpts) => {
  const opts: ContentIndexOptions = { ...defaultOptions, ...userOpts }
  return {
    name: "ContentIndex",
    getDependencyGraph: (ctx, content) => buildDependencyGraph(ctx, content, opts),
    async emit(ctx, content) {
      const cfg = ctx.cfg.configuration
      const index = buildContentIndex(cfg, content, opts)
      const emitted: FilePath[] = []

      if (opts.enableSiteMap) {
        emitted.push(await writeXml(ctx, "sitemap", generateSiteMap(cfg, index)))
      }
      if (opts.enableRSS) {
        emitted.push(await writeXml(ctx, "rss", generateRSSFeed(cfg, index, opts.rssLimit)))
      }

      emitted.push(
        await write({
          ctx,
          content: JSON.stringify(toClientIndex(index)),
          slug: "static/contentIndex" as FullSlug,
          ext: ".json",
        }),
      )
      return emitted
    },
    getQuartzComponents: () => [],
  }
}
