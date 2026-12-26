import chalk from "chalk"
import { type Root } from "hast"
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
import { type ProcessedContent } from "../vfile"
import { layoutComponents, writePage } from "./writePage"

/**
 * Collects the local files (images, scripts, stylesheets, transclusions) a
 * rendered page references, so the dependency graph can re-emit it when they change.
 */
const parseDependencies = (argv: Argv, hast: Root, file: VFile): string[] => {
  const dependencies: FilePath[] = []

  visit(hast, "element", (elem): void => {
    let ref: string | null = null
    if (
      ["audio", "iframe", "img", "script", "source", "video"].includes(elem.tagName) &&
      elem?.properties?.src
    ) {
      ref = elem.properties.src.toString()
    } else if (["a", "link"].includes(elem.tagName) && elem?.properties?.href) {
      // Transclusions create `<a>` tags with relative hrefs
      ref = elem.properties.href.toString()
    }

    // Only relative URLs point at local files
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

/** Links each page's source to its output, and the local files it references to its source. */
function pageDependencyGraph(argv: Argv, content: readonly ProcessedContent[]): DepGraph<FilePath> {
  const graph = new DepGraph<FilePath>()

  for (const [tree, file] of content) {
    // istanbul ignore next
    if (!file.data.filePath) continue
    const sourcePath = file.data.filePath
    const slug = getSlug(file)
    graph.addEdge(sourcePath, joinSegments(argv.output, `${slug}.html`) as FilePath)

    parseDependencies(argv, tree as Root, file).forEach((dep) => {
      graph.addEdge(dep as FilePath, sourcePath)
    })
  }

  return graph
}

// istanbul ignore next
/** Warns when no page is served at the site root; skipped during fast rebuilds. */
function warnIfNoHomePage(argv: Argv, content: readonly ProcessedContent[]): void {
  if (argv.fastRebuild) return
  const hasHomePage = content.some(([, file]) => {
    const aliases = (file.data.frontmatter?.aliases as FullSlug[]) ?? []
    return [getSlug(file), ...aliases].includes("index" as FullSlug)
  })
  if (hasHomePage) return

  console.log(
    chalk.yellow(
      `\nWarning: you seem to be missing an \`index.md\` home page file at the root of your \`${argv.directory}\` folder. This may cause errors when deploying.`,
    ),
  )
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

    getDependencyGraph: (ctx, content) => pageDependencyGraph(ctx.argv, content),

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

      warnIfNoHomePage(ctx.argv, content)
      return fps
    },
  }
}
