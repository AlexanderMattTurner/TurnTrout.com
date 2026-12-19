import { type Element, type ElementContent, type Root, type RootContent } from "hast"
import { render } from "preact-render-to-string"
// skipcq: JS-W1028
import React from "react"
import { visit } from "unist-util-visit"

import { type QuartzPluginData } from "../plugins/vfile"
import { type GlobalConfiguration } from "../util/config"
import {
  clone,
  type FullSlug,
  joinSegments,
  normalizeHastElement,
  type RelativeURL,
  simplifySlug,
} from "../util/path"
import { JSResourceToScriptElement, type StaticResources } from "../util/resources"
import { locale, PREVIEWABLE_CLASS } from "./constants"
import { optimizeLcpImage } from "./lcpImage"
import { createPageListHast } from "./PageList"
import { allDescription, allPostsListing, allSlug, allTitle } from "./pages/AllPosts"
import {
  allTagsDescription,
  allTagsListing,
  allTagsSlug,
  allTagsTitle,
  generateAllTagsHast,
} from "./pages/AllTagsContent"
import PageShellConstructor from "./PageShell"
// @ts-expect-error Not a module but a bundled inline script string
// skipcq: JS-W1028 -- inline script has no named exports to import instead
import contentIndexLoaderScript from "./scripts/contentIndex.inline"
import { type QuartzComponent, type QuartzComponentProps } from "./types"

interface RenderComponents {
  head: QuartzComponent
  beforeBody: QuartzComponent[]
  pageBody: QuartzComponent
  left: QuartzComponent[]
  right: QuartzComponent[]
}

const isHeading = (node: RootContent): node is Element =>
  node.type === "element" && /^h[1-6]$/.test(node.tagName)

/** Finds a file by slug, falling back to a file that lists the slug as an alias. */
function findFileBySlugOrAlias(
  files: QuartzPluginData[],
  target: FullSlug,
): QuartzPluginData | undefined {
  return (
    files.find((f) => f.slug === target) ||
    files.find((f) => (f.frontmatter?.aliases as FullSlug[])?.includes(target))
  )
}

/** The hidden link that follows transcluded content, pointing back to its source page. */
export function createTranscludeSourceAnchor(href: string): Element {
  return {
    type: "element" as const,
    tagName: "a" as const,
    properties: {
      href,
      class: ["internal", "transclude-src"],
      ariaHidden: "true",
      tabIndex: -1,
    },
    children: [] as ElementContent[],
  }
}

/** Copies nodes from the page at `source` with their links rebased to work on `slug`. */
function rebaseNodes(nodes: RootContent[], slug: FullSlug, source: FullSlug): Element[] {
  return nodes.map((node) => normalizeHastElement(node as Element, slug, source))
}

/**
 * Transcludes the target page's top-level nodes before the first node matching
 * `isEnd` (or all of them), followed by a link back to the target page.
 */
function transcludeUntil(
  node: Element,
  page: QuartzPluginData,
  slug: FullSlug,
  transcludeTarget: FullSlug,
  isEnd: (child: RootContent) => boolean,
): void {
  const htmlAst = page.htmlAst
  if (!htmlAst) return

  const endIdx = htmlAst.children.findIndex(isEnd)
  const nodes = htmlAst.children.slice(0, endIdx === -1 ? undefined : endIdx)
  node.children = [
    ...rebaseNodes(nodes, slug, transcludeTarget),
    createTranscludeSourceAnchor(simplifySlug(transcludeTarget)),
  ]
}

/** Transcludes the block with id `blockRef` from the target page (`![[page#^block]]`). */
export function setBlockTransclusion(
  node: Element,
  page: QuartzPluginData,
  slug: FullSlug,
  transcludeTarget: FullSlug,
  blockRef: string,
): void {
  const blockNode = page.blocks?.[blockRef]
  if (blockNode) {
    node.children = [normalizeHastElement(blockNode, slug, transcludeTarget)]
  }
}

/**
 * Transcludes the section under the header `headerId` (`![[page#section]]`): up
 * to the next header of the same or higher level, or with `ledeOnly`
 * (`![[page#section#]]`) up to the next header of any level.
 */
export function setHeaderTransclusion(
  node: Element,
  page: QuartzPluginData,
  slug: FullSlug,
  transcludeTarget: FullSlug,
  headerId: string,
  ledeOnly = false,
): void {
  const children = page.htmlAst?.children ?? []
  const startIdx = children.findIndex((el) => isHeading(el) && el.properties?.id === headerId)
  if (startIdx === -1) return

  const depthOf = (el: Element) => Number(el.tagName.substring(1))
  const startDepth = depthOf(children[startIdx] as Element)
  const endIdx = children.findIndex(
    (el, i) => i > startIdx && isHeading(el) && (ledeOnly || depthOf(el) <= startDepth),
  )
  const section = children.slice(startIdx + 1, endIdx === -1 ? undefined : endIdx)
  node.children = rebaseNodes(section, slug, transcludeTarget)
}

/** Transcludes the target page's intro, up to its first heading (`![[page#]]`). */
export function setIntroTransclusion(
  node: Element,
  page: QuartzPluginData,
  slug: FullSlug,
  transcludeTarget: FullSlug,
): void {
  transcludeUntil(node, page, slug, transcludeTarget, isHeading)
}

/** Transcludes the whole target page except its trailing trout decoration (`![[page]]`). */
export function setPageTransclusion(
  node: Element,
  page: QuartzPluginData,
  slug: FullSlug,
  transcludeTarget: FullSlug,
): void {
  transcludeUntil(
    node,
    page,
    slug,
    transcludeTarget,
    (el) =>
      el.type === "element" && el.tagName === "div" && el.properties?.id === "trout-container",
  )
}

/** Fills a `.transclude` div with content from the page its `data-url` names. */
function applyTransclusion(
  node: Element,
  slug: FullSlug,
  componentData: QuartzComponentProps,
): void {
  const transcludeTarget = node.properties["dataUrl"] as FullSlug
  addVirtualFileForSpecialTransclude(transcludeTarget, componentData)

  const page = findFileBySlugOrAlias(componentData.allFiles, transcludeTarget)
  if (!page) return

  const blockRef = node.properties.dataBlock as string | undefined
  if (blockRef?.startsWith("#^")) {
    setBlockTransclusion(node, page, slug, transcludeTarget, blockRef.slice("#^".length))
  } else if (blockRef === "#") {
    setIntroTransclusion(node, page, slug, transcludeTarget)
  } else if (blockRef?.startsWith("#")) {
    const ledeOnly = blockRef.endsWith("#")
    const headerId = ledeOnly ? blockRef.slice(1, -1) : blockRef.slice(1)
    setHeaderTransclusion(node, page, slug, transcludeTarget, headerId, ledeOnly)
  } else {
    setPageTransclusion(node, page, slug, transcludeTarget)
  }
}

/**
 * Generates static resources (CSS/JS) paths for a given page
 * @param baseDir - Base directory slug or relative URL
 * @param staticResources - Existing static resources configuration
 * @returns StaticResources object with CSS and JS paths
 */
export function pageResources(
  baseDir: FullSlug | RelativeURL,
  staticResources: StaticResources,
): StaticResources {
  const contentIndexPath = joinSegments(baseDir, "static/contentIndex.json")
  // Expose the page-relative index path as data, then run the bundled, unit-tested
  // loader (quartz/components/scripts/contentIndexLoader.ts). The loader lazy-fetches
  // contentIndex.json on demand and self-heals a fetch left hung by a frozen tab.
  const contentIndexScript = `window.__contentIndexPath = ${JSON.stringify(contentIndexPath)};\n${contentIndexLoaderScript}`

  return {
    css: [joinSegments("/", "index.css"), ...staticResources.css],
    js: [
      {
        src: joinSegments(baseDir, "prescript.js"),
        loadTime: "beforeDOMReady",
        contentType: "external",
      },
      {
        loadTime: "beforeDOMReady",
        contentType: "inline",
        spaPreserve: true,
        script: contentIndexScript,
      },
      ...staticResources.js,
      {
        src: joinSegments(baseDir, "postscript.js"),
        loadTime: "afterDOMReady",
        moduleType: "module",
        contentType: "external",
      },
    ],
  }
}

/** A virtual page whose `allPostsListing` block lists the 10 most recent posts. */
const generateRecentPostsFile = (componentData: QuartzComponentProps): QuartzPluginData => {
  const hast = createPageListHast(
    componentData.cfg,
    componentData.fileData,
    componentData.allFiles,
    10,
  )

  return {
    slug: allSlug,
    title: allTitle,
    description: allDescription,
    blocks: { [allPostsListing]: hast },
  } as QuartzPluginData
}

/** A virtual page whose `allTagsListing` block lists every tag. */
const generateAllTagsFile = (componentData: QuartzComponentProps): QuartzPluginData => {
  const hast = generateAllTagsHast(componentData)

  return {
    slug: allTagsSlug,
    title: allTagsTitle,
    description: allTagsDescription,
    blocks: { [allTagsListing]: hast },
  } as QuartzPluginData
}

/**
 * Adds a virtual file to `componentData.allFiles` for special transclusion targets.
 * Currently supports recent posts (`allSlug`) and all tags (`allTagsSlug`).
 *
 * @param transcludeTarget - The target slug referenced by the transclude element.
 * @param componentData - The current component props, mutated to include virtual files when needed.
 */
export function addVirtualFileForSpecialTransclude(
  transcludeTarget: FullSlug,
  componentData: QuartzComponentProps,
): void {
  if (transcludeTarget === allSlug) {
    componentData.allFiles.push(generateRecentPostsFile(componentData))
  } else if (transcludeTarget === allTagsSlug) {
    componentData.allFiles.push(generateAllTagsFile(componentData))
  }
}

/** Renders a complete HTML page: resolves transclusions, then lays out every component. */
export function renderPage(
  cfg: GlobalConfiguration,
  slug: FullSlug,
  componentData: QuartzComponentProps,
  components: RenderComponents,
  pageResources: StaticResources,
): string {
  // Transclude into a copy: build.ts caches the original tree with its transclusion references.
  const root = clone(componentData.tree) as Root
  visit(root, "element", (node) => {
    const classNames = (node.properties?.className ?? []) as string[]
    if (node.tagName === "div" && classNames.includes("transclude")) {
      applyTransclusion(node, slug, componentData)
    }
  })
  componentData.tree = root

  const { head: Head, beforeBody, pageBody: Content, left, right } = components
  const PageShell = PageShellConstructor()

  const renderAll = (list: QuartzComponent[]) =>
    list.map((LayoutComponent) => <LayoutComponent {...componentData} key={LayoutComponent.name} />)

  const LeftComponent = (
    <aside id="left-sidebar" className="sidebar" aria-label="Site navigation">
      {renderAll(left)}
    </aside>
  )

  const RightComponent = (
    <aside id="right-sidebar" className="sidebar" aria-label="Supplementary content">
      {renderAll(right)}
    </aside>
  )

  const pageHeader = (
    <div className="page-header">
      <div className={PREVIEWABLE_CLASS}>{renderAll(beforeBody)}</div>
    </div>
  )

  // Scripts must live inside <body> (or <head>); content between </body> and
  // </html> is not conforming, so the afterDOMReady scripts render as the
  // final children of the body element.
  const afterDOMReadyScripts = pageResources.js
    .filter((resource) => resource.loadTime === "afterDOMReady")
    .map((res) => JSResourceToScriptElement(res))

  const body = (
    <body data-slug={slug}>
      <a
        href="#center-content"
        className="skip-to-content internal same-page-link"
        aria-label="Skip to main content"
      />
      <div id="site-root" className="page">
        <PageShell {...componentData}>
          {LeftComponent}
          {RightComponent}
          <main id="center-content">
            {pageHeader}
            <Content {...componentData} />
          </main>
        </PageShell>
      </div>
      {afterDOMReadyScripts}
    </body>
  )

  const doc = (
    <html lang={locale}>
      <Head {...componentData} />
      {body}
    </html>
  )

  return optimizeLcpImage(`<!DOCTYPE html>\n${render(doc)}`)
}
