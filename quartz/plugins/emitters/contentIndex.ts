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

/** Collects index entries for every indexable page, keyed by slug. */
function buildContentIndex(
  cfg: GlobalConfiguration,
  content: readonly ProcessedContent[],
  opts: ContentIndexOptions,
): BuildContentIndex {
  const index: BuildContentIndex = new Map()
  for (const [tree, file] of content) {
    // `avoidIndexing` pages are kept out of search, sitemap, and RSS (they
    // already carry a robots `noindex`). Visual-regression section fixtures
    // use this so they don't pollute search results during test builds.
    if (file.data.frontmatter?.avoidIndexing) continue
    if (!opts.includeEmptyFiles && !file.data.text) continue

    index.set(file.data.slug as FullSlug, {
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
    })
  }
  return index
}

/** Writes `content` to `<output>/<slug>.xml`. */
const writeXml = (ctx: BuildCtx, slug: string, content: string): Promise<FilePath> =>
  write({ ctx, content, slug: slug as FullSlug, ext: ".xml" })

/** The index as JSON for the client, without the dates and descriptions only RSS and the sitemap use. */
function clientIndexJson(index: BuildContentIndex): string {
  const clientIndex = Object.fromEntries(
    Array.from(index, ([slug, entry]): [string, ContentDetails] => {
      const { title, links, tags, content, richContent, authors } = entry
      return [slug, { title, links, tags, content, richContent, authors }]
    }),
  )
  return JSON.stringify(clientIndex)
}

/** A graph in which every output depends on every input file. */
function dependOnAllFiles(
  outputs: readonly FilePath[],
  content: readonly ProcessedContent[],
): DepGraph<FilePath> {
  const graph = new DepGraph<FilePath>()
  for (const [, file] of content) {
    for (const output of outputs) {
      graph.addEdge(file.data.filePath as FilePath, output)
    }
  }
  return graph
}

/**
 * Emits `static/contentIndex.json` (title, links, tags, and text of every page,
 * for search and popovers), plus an optional sitemap and RSS feed.
 */
export const ContentIndex: QuartzEmitterPlugin<Partial<ContentIndexOptions>> = (userOpts) => {
  const opts: ContentIndexOptions = { ...defaultOptions, ...userOpts }
  return {
    name: "ContentIndex",
    getDependencyGraph(ctx, content) {
      const outputs = ["static/contentIndex.json"]
      if (opts.enableSiteMap) outputs.push("sitemap.xml")
      if (opts.enableRSS) outputs.push("rss.xml")

      // Each output lists all pages, so it depends on every input file.
      const outputPaths = outputs.map((output) => joinSegments(ctx.argv.output, output) as FilePath)
      return dependOnAllFiles(outputPaths, content)
    },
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
          content: clientIndexJson(index),
          slug: "static/contentIndex" as FullSlug,
          ext: ".json",
        }),
      )
      return emitted
    },
    getQuartzComponents: () => [],
  }
}
