import { sharedPageComponents } from "../../../config/quartz/quartz.layout"
import { ContentMeta, NotFound } from "../../components"
import PageShellConstructor from "../../components/PageShell"
import { type FullPageLayout } from "../../components/types"
import DepGraph from "../../depgraph"
import { type FilePath, type FullSlug } from "../../util/path"
import { type QuartzEmitterPlugin } from "../types"
import { defaultProcessedContent } from "../vfile"
import { writePage } from "./writePage"

const PageShell = PageShellConstructor()

const NOT_FOUND_TEXT = "That page doesn't exist. But don't leave! There are other fish in the pond."

/** Emits `404.html`, whose resource paths are absolute so it works at any URL. */
export const NotFoundPage: QuartzEmitterPlugin = () => {
  const layout: FullPageLayout = {
    ...sharedPageComponents,
    pageBody: NotFound(),
    beforeBody: [],
    right: [ContentMeta()],
  }

  return {
    name: "404Page",
    getQuartzComponents() {
      return [layout.head, PageShell, layout.pageBody]
    },
    getDependencyGraph() {
      return new DepGraph<FilePath>()
    },
    async emit(ctx, _content, resources): Promise<FilePath[]> {
      const slug = "404" as FullSlug
      const [tree, vfile] = defaultProcessedContent({
        slug,
        text: NOT_FOUND_TEXT,
        description: NOT_FOUND_TEXT,
        frontmatter: { title: "Page not found", tags: [], hide_metadata: true },
      })
      const baseUrl = new URL(`https://${ctx.cfg.configuration.baseUrl ?? ""}`)

      const fp = await writePage({
        ctx,
        layout,
        resources,
        slug,
        tree,
        fileData: vfile.data,
        allFiles: [],
        resourceBase: baseUrl.pathname as FullSlug,
      })
      return [fp]
    },
  }
}
