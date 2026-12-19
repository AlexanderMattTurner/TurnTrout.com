import { defaultListPageLayout, sharedPageComponents } from "../../../config/quartz/quartz.layout"
import { type FullPageLayout, type QuartzComponent } from "../../components/types"
import DepGraph from "../../depgraph"
import { type FilePath, type FullSlug } from "../../util/path"
import { type QuartzEmitterPlugin } from "../types"
import { defaultProcessedContent } from "../vfile"
import { layoutComponents, writePage } from "./writePage"

interface ListPageEmitterConfig {
  /** Name of the plugin (e.g., "AllPostsPage") */
  name: string
  /** The page body component to render */
  pageBody: QuartzComponent
  /** The slug for the page (e.g., "all-posts") */
  slug: FullSlug
  /** The page title */
  title: string
  /** The page description */
  description: string
  /** Additional frontmatter fields */
  frontmatter?: Record<string, unknown>
  /** Text content for the page (defaults to description) */
  text?: string
}

/**
 * Creates an emitter for a single page that lists site content, such as
 * AllPostsPage or AllTagsPage.
 */
export function createListPageEmitter(config: ListPageEmitterConfig): QuartzEmitterPlugin {
  return () => {
    const layout: FullPageLayout = {
      ...defaultListPageLayout,
      ...sharedPageComponents,
      pageBody: config.pageBody,
    }

    return {
      name: config.name,
      getQuartzComponents() {
        return layoutComponents(layout)
      },
      getDependencyGraph() {
        return new DepGraph<FilePath>()
      },
      async emit(ctx, content, resources): Promise<FilePath[]> {
        const [tree, file] = defaultProcessedContent({
          slug: config.slug,
          frontmatter: { title: config.title, ...config.frontmatter },
          description: config.description,
          text: config.text ?? config.description,
        })

        const fp = await writePage({
          ctx,
          layout,
          resources,
          slug: config.slug,
          tree,
          fileData: file.data,
          allFiles: content.map(([, file]) => file.data),
        })
        return [fp]
      },
    }
  }
}
