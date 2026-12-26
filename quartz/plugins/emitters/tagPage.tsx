import type { FullPageLayout } from "../../components/types"
import type { QuartzEmitterPlugin } from "../types"

import { defaultListPageLayout, sharedPageComponents } from "../../../config/quartz/quartz.layout"
import { TagContent } from "../../components"
import { uiStrings } from "../../components/constants"
import DepGraph from "../../depgraph"
import { type FilePath, type FullSlug, getAllSegmentPrefixes, joinSegments } from "../../util/path"
import { defaultProcessedContent, type ProcessedContent, type QuartzPluginData } from "../vfile"
import { layoutComponents, writePage } from "./writePage"

const TAG_INDEX = "index"

/** Every tag and tag prefix (`a/b` yields `a` and `a/b`) used by a page. */
function tagsOf(data: QuartzPluginData): string[] {
  return (data.frontmatter?.tags ?? []).flatMap(getAllSegmentPrefixes)
}

/** The placeholder page for a tag that has no user-written `tags/<tag>.md`. */
function defaultTagPage(tag: string): ProcessedContent {
  const title =
    tag === TAG_INDEX
      ? uiStrings.pages.tagContent.tagIndex
      : `${uiStrings.pages.tagContent.tag}: ${tag}`
  return defaultProcessedContent({
    slug: joinSegments("tags", tag) as FullSlug,
    frontmatter: { title, tags: [] },
    description: "",
    text: "",
  })
}

/** Maps each tag to its page: the user-written `tags/<tag>` page if one exists, else a default. */
function tagPages(
  tags: ReadonlySet<string>,
  content: readonly ProcessedContent[],
): Map<string, ProcessedContent> {
  const pages = new Map([...tags].map((tag) => [tag, defaultTagPage(tag)]))
  for (const page of content) {
    const slug = page[1].data.slug ?? ""
    if (!slug.startsWith("tags/")) continue
    const tag = slug.slice("tags/".length)
    if (tags.has(tag)) pages.set(tag, page)
  }
  return pages
}

/** Links each page's source to the tag pages that list it. */
function tagDependencyGraph(
  outputDir: string,
  content: readonly ProcessedContent[],
): DepGraph<FilePath> {
  const graph = new DepGraph<FilePath>()
  for (const [, file] of content) {
    const tags = tagsOf(file.data)
    // Any tagged page appears on the tag index page.
    if (tags.length > 0) tags.push(TAG_INDEX)

    for (const tag of tags) {
      graph.addEdge(
        file.data.filePath || ("" as FilePath),
        joinSegments(outputDir, "tags", `${tag}.html`) as FilePath,
      )
    }
  }
  return graph
}

/** Emits a page for each tag, plus the tag index page. */
export const TagPage: QuartzEmitterPlugin<Partial<FullPageLayout>> = (userOpts) => {
  const layout: FullPageLayout = {
    ...defaultListPageLayout,
    ...sharedPageComponents,
    pageBody: TagContent(),
    ...userOpts,
  }

  return {
    name: "TagPage",
    getQuartzComponents() {
      return layoutComponents(layout)
    },
    getDependencyGraph: (ctx, content) => tagDependencyGraph(ctx.argv.output, content),
    async emit(ctx, content, resources): Promise<FilePath[]> {
      const allFiles = content.map(([, file]) => file.data)
      const tags = new Set([...allFiles.flatMap(tagsOf), TAG_INDEX])

      const fps: FilePath[] = []
      for (const [tag, [tree, file]] of tagPages(tags, content)) {
        const fp = await writePage({
          ctx,
          layout,
          resources,
          slug: joinSegments("tags", tag) as FullSlug,
          tree,
          fileData: file.data,
          allFiles,
        })
        fps.push(fp)
      }
      return fps
    },
  }
}
