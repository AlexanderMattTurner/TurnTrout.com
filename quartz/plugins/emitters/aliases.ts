import path from "path"

import { locale } from "../../components/constants"
import DepGraph from "../../depgraph"
import { type GlobalConfiguration } from "../../util/config"
import { renderHead } from "../../util/head"
import { type FilePath, type FullSlug, joinSegments, resolveRelative } from "../../util/path"
import { isDraftPath } from "../filters/draft"
import { type QuartzEmitterPlugin } from "../types"
import { type ProcessedContent, type QuartzPluginData } from "../vfile"
import { write } from "./write"

/**
 * Directory that a page's aliases and permalink redirects should be emitted into,
 * relative to the content root.
 *
 * Drafts are previewed in dev from a `drafts/` subdirectory but are served at the
 * site root (where they will live once published), so their aliases must be rooted
 * too—otherwise `/leaving-gdm` 404s while the redirect sits at `/drafts/leaving-gdm`.
 */
function aliasDir(filePath: FilePath | undefined, directory: string): string {
  if (!filePath || isDraftPath(filePath)) return ""
  return path.posix.relative(directory, path.dirname(filePath))
}

/**
 * Redirect slugs for a file: its aliases, plus its original slug when a
 * permalink relocates the canonical page.
 *
 * Trailing-slash slugs normalize to explicit `index` files. Any slug that
 * case-insensitively equals the canonical slug is dropped: it would emit a
 * stub that redirects to itself, fighting the real page for one output path.
 * Exact matches collide on every filesystem (only emitter order decides
 * whether the stub or the page survives); case variants collide once the
 * output lands on a case-insensitive filesystem (macOS/Windows checkouts,
 * CI caches), where the stub can clobber the page and browsers that follow
 * same-URL meta refreshes (WebKit) reload forever.
 */
function redirectSlugs(
  file: {
    data: { filePath?: FilePath; slug?: FullSlug; frontmatter?: { aliases?: readonly string[] } }
  },
  directory: string,
  canonicalSlug: FullSlug,
): FullSlug[] {
  const dir = aliasDir(file.data.filePath, directory)
  const aliases = file.data.frontmatter?.aliases ?? []
  const slugs = aliases.map((alias) => path.posix.join(dir, alias) as FullSlug)
  if (file.data.slug !== undefined && canonicalSlug !== file.data.slug) {
    slugs.push(file.data.slug)
  }

  return slugs
    .map((slug) => (slug.endsWith("/") ? (joinSegments(slug, "index") as FullSlug) : slug))
    .filter((slug) => slug.toLowerCase() !== canonicalSlug.toLowerCase())
}

/** The page's permalink if it has one, else its slug. */
function canonicalSlugOf(file: ProcessedContent[1]): FullSlug {
  const permalink = file.data.frontmatter?.permalink
  return (typeof permalink === "string" ? permalink : (file.data.slug ?? "")) as FullSlug
}

/**
 * A stub page at `slug` that redirects to the canonical page, carrying its
 * metadata (Open Graph, Twitter Cards) for SEO and social sharing.
 */
function redirectHtml(
  cfg: GlobalConfiguration,
  fileData: QuartzPluginData,
  slug: FullSlug,
  canonicalSlug: FullSlug,
): string {
  const headHtml = renderHead({
    cfg,
    fileData,
    slug: canonicalSlug,
    redirect: { slug, to: canonicalSlug },
  })
  return `
            <!DOCTYPE html>
            <html lang="${locale}">
            <head>
              <meta charset="utf-8">

              ${headHtml}

              <meta name="robots" content="noindex">
              <meta http-equiv="refresh" content="0; url=${resolveRelative(slug, canonicalSlug)}">
              <meta name="viewport" content="width=device-width, initial-scale=1">
            </head>
            </html>
            `
}

/**
 * Emits a redirect page for every frontmatter `alias`, and for the original
 * slug of a page with a `permalink`.
 */
export const AliasRedirects: QuartzEmitterPlugin = () => ({
  name: "AliasRedirects",
  getQuartzComponents: () => [],
  getDependencyGraph(ctx, content) {
    const { argv } = ctx
    const graph = new DepGraph<FilePath>()
    for (const [, file] of content) {
      for (const slug of redirectSlugs(file, argv.directory, canonicalSlugOf(file))) {
        graph.addEdge(
          file.data.filePath || ("" as FilePath),
          joinSegments(argv.output, `${slug}.html`) as FilePath,
        )
      }
    }
    return graph
  },
  async emit(ctx, content): Promise<FilePath[]> {
    const { argv } = ctx
    const fps: FilePath[] = []

    for (const [, file] of content) {
      const canonicalSlug = canonicalSlugOf(file)
      const slugs = redirectSlugs(file, argv.directory, canonicalSlug)
      // Emitters that run after this one (e.g. ContentIndex) read
      // file.data.slug directly rather than re-deriving it from frontmatter,
      // so the canonical slug must be committed here for them to index the
      // page at its canonical URL.
      file.data.slug = canonicalSlug

      for (const slug of slugs) {
        const html = redirectHtml(ctx.cfg.configuration, file.data, slug, canonicalSlug)
        fps.push(await write({ ctx, content: html, slug, ext: ".html" }))
      }
    }
    return fps
  },
})
