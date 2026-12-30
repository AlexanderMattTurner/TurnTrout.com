import fs from "fs"
import { globby } from "globby"
import { type Element, type Parent, type Root } from "hast"
import { fromHtml } from "hast-util-from-html"
import { toHtml } from "hast-util-to-html"
import { h } from "hastscript"
import { render } from "preact-render-to-string"
import { EXIT, visit } from "unist-util-visit"

import { Backlinks } from "../../components/Backlinks"
import { applyInlineFormattingTransforms } from "../../components/component_utils"
import { simpleConstants, specialFaviconPaths } from "../../components/constants"
import { renderPostStatistics } from "../../components/ContentMeta"
import { formatMonthDay } from "../../components/Date"
import { PondLink } from "../../components/PondLink"
import { seasonalThemes } from "../../components/seasonalThemes"
import { defaultCard, seasonalCards } from "../../components/siteCard"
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
  cardImageHeight,
  cardImageWidth,
  pondFrameSize,
} = simpleConstants

const logger = createWinstonLogger("populateContainers")

/**
 * The first element with the given `id`, or null. HTML ids are unique, so the
 * search stops at the first hit.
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

/** Every element carrying `className`, in document order. */
export const findElementsByClass = (root: Root, className: string): Element[] => {
  const found: Element[] = []
  visit(root, "element", (node) => {
    if (hasClass(node, className)) found.push(node)
  })
  return found
}

/** Produces the HAST elements that fill a container. */
export type ContentGenerator = () => Promise<Element[]> | Element[]

/** A generator yielding `value` in a span. */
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
  return root.children.filter((child): child is Element => child.type === "element")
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

    return renderWithoutId(renderPostStatistics(dummyProps), "post-statistics")
  }
}

/**
 * Renders the live "Links to this page" block for the design page, injected into
 * the design essay so the backlinks feature is demonstrated in place. Uses the
 * real Backlinks component over the site's actual link graph, so it stays in
 * sync with whatever currently cites `/design`.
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
    // Backlinks is typed as a QuartzComponent union (not directly callable); render
    // it like renderPostStatistics by invoking it for a VNode `render` accepts.
    const renderBacklinks = Backlinks as unknown as (
      props: QuartzComponentProps,
    ) => Parameters<typeof render>[0]
    return renderWithoutId(renderBacklinks(props), "backlinks")
  }
}

const pondAttributes = {
  autoplay: true,
  loop: true,
  muted: true,
  playsInline: true,
  ariaHidden: "true",
  width: pondFrameSize,
  height: pondFrameSize,
} as const

/** Neither it nor the next year is a leap year, so that captions always give February 28 days. */
const captionYear = 2026

/**
 * Stand-ins for the full list of themes on the test page: a season and a special day. Their
 * titles and dates are fixed here, so that the page's screenshots don't depend on the real ones.
 */
export const sampleThemes: typeof seasonalThemes = new Map([
  [
    "spring",
    {
      title: "Spring",
      pond: "/static/themes/spring",
      season: (year: number) => [new Date(year, 2, 1), new Date(year, 4, 31)] as const,
    },
  ],
  [
    "birthday",
    {
      title: "My birthday",
      pond: "/static/themes/birthday",
      season: (year: number) => [new Date(year, 7, 6), new Date(year, 7, 6)] as const,
    },
  ],
])

/** Shows each theme's pond in simulated light and dark mode, its site card, and its dates. */
export const themePreviews = (themes: typeof seasonalThemes): ReadonlyMap<string, Element> =>
  new Map(
    [...themes].map(([id, { pond, season }]) => {
      const pondLink = render(PondLink({ id }))
      const panes = ["Light", "Dark"].map((mode) =>
        h(`div.theme-preview.${mode.toLowerCase()}-mode`, { dataSeasonalTheme: id }, [
          `${mode} mode`,
          h("div.pond-frame", [
            h(
              "video.pond-preview.no-vsc",
              { ...pondAttributes, poster: `${pond}/pond_frame.avif` },
              [
                h("source", { src: `${pond}/pond.mov`, type: "video/mp4; codecs=hvc1" }),
                h("source", { src: `${pond}/pond.webm`, type: "video/webm" }),
              ],
            ),
            ...fromHtml(pondLink, { fragment: true }).children,
          ]),
        ]),
      )
      const [first, last] = season(captionYear).map((day) => formatMonthDay(day, "long"))
      const dates = first === last ? `on ${first}` : `from ${first} to ${last}`
      const note =
        id === "christmas"
          ? " On wide screens, snow falls down the sides of every page, which is quite cozy in dark mode. It’s one tiny SVG of 12 flakes, repeated in two layers. The larger flakes fall faster, so they look closer. Append <code>?snowfall=none</code> to any URL to stop the snow."
          : ""
      const caption = h(
        "figcaption",
        fromHtml(`This theme runs ${dates}.${note}`, { fragment: true }).children,
      )
      applyInlineFormattingTransforms(caption)
      const card = id === "summer" ? defaultCard : seasonalCards.get(id)
      const preview = h("figure", [
        h("div.theme-panes", panes),
        card &&
          h("img.theme-card", {
            src: card.url,
            alt: card.alt,
            width: cardImageWidth,
            height: cardImageHeight,
          }),
        caption,
      ])
      return [id, preview] as const
    }),
  )

type ThemeContainerPrefix = "populate-theme" | "populate-sample-theme"

/** Markdown with a subsection for each theme, holding the container its preview fills. */
export const themeSubsections = (
  themes: typeof seasonalThemes,
  prefix: ThemeContainerPrefix = "populate-theme",
): string =>
  [...themes]
    .map(([id, { title }]) => `### ${title}\n\n<div class="${prefix}-${id}"></div>`)
    .join("\n\n")

/** Populators that fill the containers of `themeSubsections`. */
const themeGenerators = (
  themes: typeof seasonalThemes,
  prefix: ThemeContainerPrefix = "populate-theme",
): [string, Populator][] =>
  [...themePreviews(themes)].map(([id, preview]) => [
    `${prefix}-${id}`,
    { generator: () => [preview] },
  ])

/**
 * The URL of the favicon a counted path displays, or null when the path
 * resolves to the default favicon or is too rare to show.
 */
function displayedFaviconUrl(
  pathWithoutExt: string,
  faviconCounts: ReadonlyMap<string, number>,
): string | null {
  const transformedPath = transformUrl(addSvgExtension(pathWithoutExt))
  if (transformedPath === defaultPath) return null

  const url = getFaviconUrl(transformedPath)
  // istanbul ignore if
  if (url === defaultPath) return null

  return shouldIncludeFavicon(url, pathWithoutExt, faviconCounts) ? url : null
}

/** Generates a table of every displayed favicon, built from the link counts. */
export const generateFaviconContent = (): ContentGenerator => {
  return async (): Promise<Element[]> => {
    const faviconCounts = await getFaviconCounts()
    logger.info(`Got ${faviconCounts.size} favicon counts for table generation`)

    // Most-linked first
    const urls = [...faviconCounts.entries()]
      .sort(([, a], [, b]) => b - a)
      .map(([pathWithoutExt]) => displayedFaviconUrl(pathWithoutExt, faviconCounts))
      .filter((url): url is string => url !== null)
    logger.info(`After filtering, ${urls.length} valid favicons for table`)

    const header = h("tr", [h("th", "Lowercase"), h("th", "Punctuation"), h("th", "Exclamation")])
    const rows = urls.map((url) => {
      const faviconElement = createFaviconElement(url)
      return h("tr", [
        h("td", [h("span", ["test", faviconElement])]),
        h("td", [h("span", ["test.", faviconElement])]),
        h("td", [h("span", ["test!", faviconElement])]),
      ])
    })
    return [h("table", { class: "center-table-headings" }, [header, ...rows])]
  }
}

/** Which element(s) to fill, by id or by class, and the content to fill them with. */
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

  // Add favicons only to links within populated containers, not the entire page.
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

/** A populator that fills its containers with a fixed value. */
const constant = (value: string | number): Populator => ({
  generator: generateConstantContent(value),
})

/** Populators for the repository's commit, test, and line counts, with digit grouping. */
const repoStatPopulators = (stats: RepoStats): [string, Populator][] => {
  const counts = {
    "populate-commit-count": stats.commitCount,
    "populate-human-commit-count": stats.commitCount - stats.aiCommitCount,
    "populate-js-test-count": stats.jsTestCount,
    "populate-playwright-test-count": stats.playwrightTestCount,
    "populate-playwright-configs": playwrightConfigs,
    "populate-playwright-total-tests": stats.playwrightTestCount * playwrightConfigs,
    "populate-pytest-count": stats.pytestCount,
    "populate-lines-of-code": stats.linesOfCode,
  }
  return Object.entries(counts).map(([name, count]) => [name, constant(count.toLocaleString())])
}

/** Maps each `populate-*` id or class to the populator that fills it. */
const createPopulatorMap = (
  stats: RepoStats,
  content: ProcessedContent[],
): ReadonlyMap<string, Populator> => {
  return new Map([
    ["populate-metadata-admonition", { generator: generateMetadataAdmonition() }],
    // The demo mirrors the layout's favicon-less "Links to this page" block, so its
    // excerpts must not sprout trailing favicons.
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
    ...themeGenerators(seasonalThemes),
    ...themeGenerators(sampleThemes, "populate-sample-theme"),
    ...repoStatPopulators(stats),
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

/** Pairs each id or class name with its populator, warning about names that have none. */
function configsFor(
  attribute: "id" | "className",
  names: ReadonlySet<string>,
  populators: ReadonlyMap<string, Populator>,
): ElementPopulatorConfig[] {
  const configs: ElementPopulatorConfig[] = []
  for (const name of names) {
    const populator = populators.get(name)
    if (!populator) {
      const kind = attribute === "id" ? "ID" : "class"
      logger.warn(`No generator found for populate ${kind}: ${name}`)
      continue
    }
    configs.push({ [attribute]: name, ...populator })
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
      const populators = createPopulatorMap(computeRepoStats(), content)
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

        const configs = [
          ...configsFor("id", ids, populators),
          ...configsFor("className", classes, populators),
        ]
        if (configs.length > 0) {
          modifiedFiles.push(...(await populateElements(htmlPath, configs)))
        }
      }

      logger.info(`Populated ${modifiedFiles.length} HTML files`)
      return modifiedFiles
    },
  }
}
