import type { Node } from "hast"

import PageShellConstructor from "../../components/PageShell"
import { pageResources, renderPage } from "../../components/renderPage"
import {
  type FullPageLayout,
  type QuartzComponent,
  type QuartzComponentProps,
} from "../../components/types"
import { type BuildCtx } from "../../util/ctx"
import { type FilePath, type FullSlug, pathToRoot, type RelativeURL } from "../../util/path"
import { type StaticResources } from "../../util/resources"
import { type QuartzPluginData } from "../vfile"
import { write } from "./write"

const PageShell = PageShellConstructor()

/** Every component a full-page layout renders, so their CSS and scripts get bundled. */
export function layoutComponents(layout: FullPageLayout): QuartzComponent[] {
  const { head, beforeBody, pageBody, left, right } = layout
  return [head, PageShell, ...beforeBody, pageBody, ...left, ...right]
}

type PageToWrite = {
  ctx: BuildCtx
  layout: FullPageLayout
  resources: StaticResources
  slug: FullSlug
  tree: Node
  fileData: QuartzPluginData
  allFiles: QuartzPluginData[]
  /** Directory that the page's CSS and JS paths are relative to. */
  resourceBase?: FullSlug | RelativeURL
}

/** Renders one page with the given layout and writes it to `<slug>.html`. */
export function writePage({
  ctx,
  layout,
  resources,
  slug,
  tree,
  fileData,
  allFiles,
  resourceBase = pathToRoot(slug),
}: PageToWrite): Promise<FilePath> {
  const cfg = ctx.cfg.configuration
  const externalResources = pageResources(resourceBase, resources)
  const componentData: QuartzComponentProps = {
    ctx,
    fileData,
    externalResources,
    cfg,
    children: [],
    tree,
    allFiles,
  }
  const content = renderPage(cfg, slug, componentData, layout, externalResources)
  return write({ ctx, content, slug, ext: ".html" })
}
