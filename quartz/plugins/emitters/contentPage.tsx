import chalk from "chalk"
import { type Element, type Root } from "hast"
import path from "path"
import { visit } from "unist-util-visit"
import { VFile } from "vfile"

import {
  defaultContentPageLayout,
  sharedPageComponents,
} from "../../../config/quartz/quartz.layout"
import { Content } from "../../components"
import { type FullPageLayout } from "../../components/types"
import DepGraph from "../../depgraph"
import { type Argv } from "../../util/ctx"
import { type FilePath, type FullSlug, isRelativeURL, joinSegments } from "../../util/path"
import { type QuartzEmitterPlugin } from "../types"
import { layoutComponents, writePage } from "./writePage"

const SRC_TAGS: ReadonlySet<string> = new Set([
  "audio",
  "iframe",
  "img",
  "script",
  "source",
  "video",
])
// Transclusions render as `<a>` tags with relative hrefs.
const HREF_TAGS: ReadonlySet<string> = new Set(["a", "link"])

/** The `src` or `href` an element references, or null if it references nothing. */
function referencedUrl(elem: Element): string | null {
  const { src, href } = elem.properties
  if (SRC_TAGS.has(elem.tagName) && src) return src.toString()
  if (HREF_TAGS.has(elem.tagName) && href) return href.toString()
  return null
}

/**
 * Collects the local files (images, scripts, stylesheets, transclusions) a
 * rendered page references, so the dependency graph can re-emit it when they change.
 */
const parseDependencies = (argv: Argv, hast: Root, file: VFile): string[] => {
  const dependencies: FilePath[] = []

  visit(hast, "element", (elem): void => {
    // Only relative URLs point at local files.
    const ref = referencedUrl(elem)
    if (ref === null || !isRelativeURL(ref)) return

    // istanbul ignore next
    let fp = path
      .join(file.data.filePath ?? "", path.relative(argv.directory, ref))
      .replace(/\\/g, "/")
    // Hrefs drop the .md extension of Markdown files; add it back
    if (!fp.split("/").pop()?.includes(".")) {
      fp += ".md"
    }
    dependencies.push(fp as FilePath)
  })

  return dependencies
}

/** The page's permalink if it has a nonempty one, else its slug. */
function getSlug(file: VFile): FullSlug {
  const permalink = file.data.frontmatter?.permalink
  return (
    typeof permalink === "string" && permalink !== "" ? permalink : file.data.slug
  ) as FullSlug
}

/** True if the page is served at the site root, by slug or by alias. */
function isHomePage(file: VFile): boolean {
  const aliases = (file.data.frontmatter?.aliases as FullSlug[]) ?? []
  return [getSlug(file), ...aliases].includes("index" as FullSlug)
}

/** Emits one HTML page per Markdown file, at its permalink if it has one. */
export const ContentPage: QuartzEmitterPlugin<Partial<FullPageLayout>> = (userOpts) => {
  const layout: FullPageLayout = {
    ...sharedPageComponents,
    ...defaultContentPageLayout,
    pageBody: Content(),
    ...userOpts,
  }

  return {
    name: "ContentPage",

    // istanbul ignore next
    getQuartzComponents() {
      return layoutComponents(layout)
    },

    getDependencyGraph(ctx, content) {
      const graph = new DepGraph<FilePath>()

      for (const [tree, file] of content) {
        // istanbul ignore next
        if (!file.data.filePath) continue
        const sourcePath = file.data.filePath
        const slug = getSlug(file)
        graph.addEdge(sourcePath, joinSegments(ctx.argv.output, `${slug}.html`) as FilePath)

        parseDependencies(ctx.argv, tree as Root, file).forEach((dep) => {
          graph.addEdge(dep as FilePath, sourcePath)
        })
      }

      return graph
    },

    async emit(ctx, content, resources): Promise<FilePath[]> {
      const fps: FilePath[] = []
      const allFiles = content.map(([, file]) => file.data)

      for (const [tree, file] of content) {
        const fp = await writePage({
          ctx,
          layout,
          resources,
          slug: getSlug(file),
          tree,
          fileData: file.data,
          allFiles,
        })
        fps.push(fp)
      }

      // istanbul ignore next
      if (!ctx.argv.fastRebuild && !content.some(([, file]) => isHomePage(file))) {
        console.log(
          chalk.yellow(
            `\nWarning: you seem to be missing an \`index.md\` home page file at the root of your \`${ctx.argv.directory}\` folder. This may cause errors when deploying.`,
          ),
        )
      }

      return fps
    },
  }
}
