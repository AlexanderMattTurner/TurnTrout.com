import fs from "fs"
import { globby } from "globby"
import { type Element, type Parent, type Root } from "hast"
import { fromHtml } from "hast-util-from-html"
import { toHtml } from "hast-util-to-html"
import { h } from "hastscript"
import { render } from "preact-render-to-string"
import { EXIT, visit } from "unist-util-visit"

import { Backlinks } from "../../components/Backlinks"
import { simpleConstants, specialFaviconPaths } from "../../components/constants"
import { renderPostStatistics } from "../../components/ContentMeta"
import { type QuartzComponentProps } from "../../components/types"
import { createWinstonLogger } from "../../util/log"
import {
  type FilePath,
  type FullSlug,
  joinSegments,
  type SimpleSlug,
  simplifySlug,
} from "../../util/path"
import { getFaviconCounts } from "../transformers/countFavicons"
import {
  createFaviconElement,
  getFaviconUrl,
  ModifyNode,
  shouldIncludeFavicon,
  transformUrl,
} from "../transformers/favicons"
import { createNowrapSpan, hasClass } from "../transformers/utils"
import { type QuartzEmitterPlugin } from "../types"
import { type ProcessedContent } from "../vfile"
import { computeRepoStats, type RepoStats } from "./repoStats"

const {
  minFaviconCount,
  defaultPath,
  maxCardImageSizeKb,
  playwrightConfigs,
  colorDropcapProbability,
} = simpleConstants

const logger = createWinstonLogger("populateContainers")

/**
 * Collects every element in the HAST tree matching a predicate.
 * @param tree - The root HAST node to search
 * @param predicate - Returns true for elements that should be collected
 * @returns Array of matching elements in document order
 */
export const findElements = (tree: Root, predicate: (node: Element) => boolean): Element[] => {
  const found: Element[] = []
  visit(tree, "element", (node) => {
    if (predicate(node)) {
      found.push(node)
    }
  })
  return found
}

/**
 * Finds an element in the HAST tree by its ID attribute.
 * Short-circuits at the first hit — only the first match is ever meaningful
 * since HTML id attributes must be unique per document.
 * @param root - The root HAST node to search
 * @param id - The ID to search for
 * @returns The element with the matching ID, or null if not found
 */
export const findElementById = (root: Root, id: string): Element | null => {
  let match: Element | null = null
  visit(root, "element", (node) => {
    if (node.properties?.id === id) {
      match = node
      return EXIT
    }
    return undefined
  })
  return match
}

/**
 * Finds all elements in the HAST tree by class name.
 * @param root - The root HAST node to search
 * @param className - The class name to search for
 * @returns Array of elements with the matching class name
 */
export const findElementsByClass = (root: Root, className: string): Element[] => {
  return findElements(root, (node) => hasClass(node, className))
}

/**
 * Type for content generators that produce HAST elements to populate containers.
 */
export type ContentGenerator = () => Promise<Element[]> | Element[]

/**
 * Generates content from a constant value (string or number).
 */
export const generateConstantContent =
  (value: string | number): ContentGenerator =>
  (): Element[] => [h("span", String(value))]

/**
 * Adds `.svg` extension to a domain-only count key. Full URLs and `.ico`
 * paths pass through unchanged.
 */
const addSvgExtension = (path: string): string => {
  if (path.startsWith("http") || path.includes(".svg") || path.includes(".ico")) {
    return path
  }
  return `${path}.svg`
}

/** Returns a content generator yielding a no-wrap span containing the given favicon image. */
export const generateSpecialFaviconContent = (
  faviconPath: string,
  altText = "",
): ContentGenerator => {
  return (): Element[] => {
    const faviconElement = createFaviconElement(faviconPath, altText)
    return [createNowrapSpan([{ type: "text", value: "" }, faviconElement])]
  }
}

/**
 * Renders a component to HAST elements, removing `id` from the element that
 * carries it so the copy doesn't duplicate an id the page layout already uses.
 */
function renderWithoutId(vnode: Parameters<typeof render>[0], id: string): Element[] {
  const root = fromHtml(render(vnode), { fragment: true })
  visit(root, "element", (node) => {
    if (node.properties?.id === id) {
      delete node.properties.id
    }
  })
  return root.children.filter((c): c is Element => c.type === "element")
}

/**
 * Generates a metadata admonition ("About this post" box) with dummy data,
 * using the same component that renders real post metadata.
 */
export const generateMetadataAdmonition = (): ContentGenerator => {
  return (): Element[] => {
    const dummyProps = {
      cfg: {},
      fileData: {
        text: "word ".repeat(1600), // ~8 minutes reading time
        relativePath: "welcome-to-the-pond.md",
        frontmatter: {
          date_published: new Date("2024-10-30"),
          date_updated: "2024-11-12",
        },
      },
    } as unknown as QuartzComponentProps

    const jsx = renderPostStatistics(dummyProps)
    // istanbul ignore next
    if (!jsx) return []
    return renderWithoutId(jsx, "post-statistics")
  }
}

/**
 * Renders the design page's live "Links to this page" block with the real
 * Backlinks component, so the design essay demonstrates the feature in place.
 */
export const generateBacklinksDemo = (content: ProcessedContent[]): ContentGenerator => {
  return (): Element[] => {
    const allFiles = content.map((entry) => entry[1].data)
    const designData = allFiles.find(
      (data) => simplifySlug(data.slug as FullSlug) === ("design" as SimpleSlug),
    )
    // istanbul ignore next -- the design page is always present in a full build
    if (!designData) return []

    const props = { fileData: designData, allFiles } as unknown as QuartzComponentProps
    // Backlinks is typed as a QuartzComponent union, which is not directly callable.
    const renderBacklinks = Backlinks as unknown as (
      props: QuartzComponentProps,
    ) => Parameters<typeof render>[0]
    return renderWithoutId(renderBacklinks(props), "backlinks")
  }
}

/**
 * Generates favicon elements based on favicon counts from the build process.
 */
export const generateFaviconContent = (): ContentGenerator => {
  return async (): Promise<Element[]> => {
    const faviconCounts = await getFaviconCounts()
    logger.info(`Got ${faviconCounts.size} favicon counts for table generation`)

    const validFavicons = Array.from(faviconCounts.entries())
      .map(([pathWithoutExt, count]) => {
        const pathWithExt = addSvgExtension(pathWithoutExt)
        const transformedPath = transformUrl(pathWithExt)
        if (transformedPath === defaultPath) return null

        const url = getFaviconUrl(transformedPath)
        // istanbul ignore if
        if (url === defaultPath) return null

        if (!shouldIncludeFavicon(url, pathWithoutExt, faviconCounts)) return null

        return { url, count } as const
      })
      .filter((item): item is { url: string; count: number } => item !== null)
      .sort((a, b) => b.count - a.count)

    logger.info(`After filtering, ${validFavicons.length} valid favicons for table`)

    // Create table
    const tableRows: Element[] = [
      h("tr", [h("th", "Lowercase"), h("th", "Punctuation"), h("th", "Exclamation")]),
    ]

    for (const { url } of validFavicons) {
      const faviconElement = createFaviconElement(url)
      tableRows.push(
        h("tr", [
          h("td", [h("span", ["test", faviconElement])]),
          h("td", [h("span", ["test.", faviconElement])]),
          h("td", [h("span", ["test!", faviconElement])]),
        ]),
      )
    }

    return [h("table", { class: "center-table-headings" }, tableRows)]
  }
}

/**
 * Configuration for populating an element by ID or class with generated content.
 */
export interface ElementPopulatorConfig {
  /** The ID of the element to populate (mutually exclusive with className) */
  id?: string
  /** The class name of elements to populate (mutually exclusive with id) */
  className?: string
  /** The content generator function */
  generator: ContentGenerator
  /**
   * Skip the favicon post-pass for this container. Set when the generated
   * content already reflects final favicon state (e.g. the backlinks demo mirrors
   * the layout's favicon-less block), so links must not sprout extra favicons.
   */
  skipFavicons?: boolean
}

/** The elements a config targets, or `[]` (with a warning) if the page has none. */
function findTargets(root: Root, config: ElementPopulatorConfig, htmlPath: string): Element[] {
  if (config.id && config.className) {
    throw new Error("Config cannot have both id and className")
  }
  if (config.id) {
    const element = findElementById(root, config.id)
    if (!element) logger.warn(`No element with id "${config.id}" found in ${htmlPath}`)
    return element ? [element] : []
  }
  if (config.className) {
    const elements = findElementsByClass(root, config.className)
    if (elements.length === 0) {
      logger.warn(`No elements with class "${config.className}" found in ${htmlPath}`)
    }
    return elements
  }
  throw new Error("Config missing both id and className")
}

/**
 * Fills the elements each config targets in an HTML file with generated
 * content, then adds favicons to links inside them.
 * @returns The file path if the file was modified, else `[]`
 */
export const populateElements = async (
  htmlPath: string,
  configs: ElementPopulatorConfig[],
): Promise<FilePath[]> => {
  const root = fromHtml(fs.readFileSync(htmlPath, "utf-8"))
  let modified = false
  const faviconElements: Element[] = []

  for (const config of configs) {
    const elements = findTargets(root, config, htmlPath)
    if (elements.length === 0) continue

    const content = await config.generator()
    for (const element of elements) {
      element.children = structuredClone(content)
    }
    modified = true
    if (!config.skipFavicons) faviconElements.push(...elements)
  }

  if (!modified) return []

  // The favicon transformer already processed the rest of the page.
  for (const element of faviconElements) {
    await addFaviconsToLinks(element)
  }
  fs.writeFileSync(htmlPath, toHtml(root), "utf-8")
  return [htmlPath as FilePath]
}

/**
 * Adds favicons to links within a subtree using the same logic as the
 * favicon transformer. Populated content is injected after the favicon
 * transformer runs, so links in populated containers need this post-pass.
 */
export async function addFaviconsToLinks(subtree: Element | Root): Promise<void> {
  const faviconCounts = await getFaviconCounts()
  const nodesToProcess: [Element, Parent][] = []

  visit(subtree, "element", (node, _index, parent) => {
    if (node.tagName === "a" && node.properties?.href && parent) {
      nodesToProcess.push([node, parent as Parent])
    }
  })

  await Promise.all(nodesToProcess.map(([node, parent]) => ModifyNode(node, parent, faviconCounts)))
}

type Populator = Pick<ElementPopulatorConfig, "generator" | "skipFavicons">

/** Maps each `populate-*` id or class to the populator that fills it. */
const createPopulatorMap = (
  stats: RepoStats,
  content: ProcessedContent[],
): ReadonlyMap<string, Populator> => {
  const constant = (value: string | number): Populator => ({
    generator: generateConstantContent(value),
  })
  return new Map([
    ["populate-metadata-admonition", { generator: generateMetadataAdmonition() }],
    // The demo mirrors the layout's favicon-less "Links to this page" block.
    ["populate-backlinks-demo", { generator: generateBacklinksDemo(content), skipFavicons: true }],
    ["populate-favicon-container", { generator: generateFaviconContent() }],
    ["populate-favicon-threshold", constant(minFaviconCount)],
    ["populate-max-size-card", constant(maxCardImageSizeKb)],
    ["populate-dropcap-probability", constant(`${Math.round(colorDropcapProbability * 100)}%`)],
    [
      "populate-turntrout-favicon",
      {
        generator: generateSpecialFaviconContent(
          specialFaviconPaths.turntrout,
          "A trout jumping to the left.",
        ),
      },
    ],
    [
      "populate-anchor-favicon",
      {
        generator: generateSpecialFaviconContent(
          specialFaviconPaths.anchor,
          "A counterclockwise arrow.",
        ),
      },
    ],
    ["populate-commit-count", constant(stats.commitCount.toLocaleString())],
    [
      "populate-human-commit-count",
      constant((stats.commitCount - stats.aiCommitCount).toLocaleString()),
    ],
    ["populate-js-test-count", constant(stats.jsTestCount.toLocaleString())],
    ["populate-playwright-test-count", constant(stats.playwrightTestCount.toLocaleString())],
    ["populate-playwright-configs", constant(playwrightConfigs.toLocaleString())],
    [
      "populate-playwright-total-tests",
      constant((stats.playwrightTestCount * playwrightConfigs).toLocaleString()),
    ],
    ["populate-pytest-count", constant(stats.pytestCount.toLocaleString())],
    ["populate-lines-of-code", constant(stats.linesOfCode.toLocaleString())],
  ])
}

/** Collects every `populate-*` id and class in an HTML file. */
const findPopulateTargets = (htmlPath: string): { ids: Set<string>; classes: Set<string> } => {
  const ids = new Set<string>()
  const classes = new Set<string>()
  const root = fromHtml(fs.readFileSync(htmlPath, "utf-8"), { fragment: true })

  visit(root, "element", (node) => {
    const id = node.properties?.id
    if (typeof id === "string" && id.startsWith("populate-")) {
      ids.add(id)
    }

    const classNames = node.properties?.className
    if (!Array.isArray(classNames)) return
    for (const cls of classNames) {
      /* istanbul ignore next -- className array items are always strings in practice */
      if (typeof cls === "string" && cls.startsWith("populate-")) {
        classes.add(cls)
      }
    }
  })

  return { ids, classes }
}

/** Pairs each target with its populator, warning about targets that have none. */
function configsFor(
  targets: readonly ({ id: string } | { className: string })[],
  populators: ReadonlyMap<string, Populator>,
): ElementPopulatorConfig[] {
  const configs: ElementPopulatorConfig[] = []
  for (const target of targets) {
    const isId = "id" in target
    const name = isId ? target.id : target.className
    const populator = populators.get(name)
    if (!populator) {
      logger.warn(`No generator found for populate ${isId ? "ID" : "class"}: ${name}`)
      continue
    }
    configs.push({ ...target, ...populator })
  }
  return configs
}

/** Fills every `populate-*` container in the emitted HTML, after all pages are written. */
export const PopulateContainers: QuartzEmitterPlugin = () => {
  return {
    name: "PopulateContainers",
    // istanbul ignore next
    getQuartzComponents() {
      return []
    },
    async emit(ctx, content) {
      const populators = createPopulatorMap(await computeRepoStats(), content)
      const htmlFiles = await globby("**/*.html", { cwd: ctx.argv.output, absolute: false })
      logger.info(`Scanning ${htmlFiles.length} HTML files for populate-* targets`)

      const modifiedFiles: FilePath[] = []
      for (const htmlFile of htmlFiles) {
        const htmlPath = joinSegments(ctx.argv.output, htmlFile as FilePath)
        const { ids, classes } = findPopulateTargets(htmlPath)
        if (ids.size === 0 && classes.size === 0) continue
        logger.debug(
          `Found ${ids.size} populate IDs and ${classes.size} populate classes in ${htmlFile}`,
        )

        const targets = [
          ...[...ids].map((id) => ({ id })),
          ...[...classes].map((className) => ({ className })),
        ]
        const configs = configsFor(targets, populators)
        if (configs.length > 0) {
          modifiedFiles.push(...(await populateElements(htmlPath, configs)))
        }
      }

      logger.info(`Populated ${modifiedFiles.length} HTML files`)
      return modifiedFiles
    },
  }
}
