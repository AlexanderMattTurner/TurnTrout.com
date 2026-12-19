import { type Element } from "hast"
import { type Options, toJsxRuntime } from "hast-util-to-jsx-runtime"
import { h } from "hastscript"
import { Fragment, jsx, jsxs } from "preact/jsx-runtime"

import { type QuartzPluginData } from "../plugins/vfile"
import { type GlobalConfiguration } from "../util/config"
import { type FullSlug, resolveRelative } from "../util/path"
import { formatTitle, renderTitleNodes } from "./component_utils"
import { locale } from "./constants"
import { getDate, toISODate } from "./Date"
import { formatTag } from "./TagList"
import { type QuartzComponent, type QuartzComponentProps } from "./types"

/** Sorts dated pages first, newest first; undated pages follow, alphabetically by title. */
export function byDateAndAlphabetical(
  cfg: GlobalConfiguration,
): (f1: QuartzPluginData, f2: QuartzPluginData) => number {
  return (f1, f2) => {
    if (f1.dates && f2.dates) {
      const date1 = getDate(cfg, f1)
      const date2 = getDate(cfg, f2)
      return date1 && date2 ? date2.getTime() - date1.getTime() : 0
    }
    if (f1.dates) return -1
    if (f2.dates) return 1

    const f1Title = f1.frontmatter?.title?.toLowerCase() ?? ""
    const f2Title = f2.frontmatter?.title?.toLowerCase() ?? ""
    return f1Title.localeCompare(f2Title, locale)
  }
}

type Props = {
  limit?: number
} & QuartzComponentProps

/** The listed page's title, linking to it from the page at `fileDataSlug`. */
export function createPageTitleElement(
  formattedTitle: string,
  fileDataSlug: FullSlug,
  pageSlug: FullSlug,
): Element {
  return h("p", { class: "page-listing-title" }, [
    h(
      "a.internal.can-trigger-popover",
      { href: resolveRelative(fileDataSlug, pageSlug) },
      renderTitleNodes(formattedTitle),
    ),
  ])
}

/** A list of links to each tag's page, relative to the page at `fileDataSlug`. */
export function createTagsElement(tags: readonly string[], fileDataSlug: FullSlug): Element {
  return h(
    "ul.tags",
    tags.map((tag) =>
      h("li", [
        h(
          "a.internal.tag-link.can-trigger-popover",
          { href: resolveRelative(fileDataSlug, `tags/${tag}` as FullSlug) },
          formatTag(tag),
        ),
      ]),
    ),
  )
}

/** One listing row: the page's date, title, and tags (longest first). */
export function createPageItemElement(
  page: QuartzPluginData,
  fileDataSlug: FullSlug,
  cfg: GlobalConfiguration,
): Element {
  const title = page.frontmatter?.title
  const formattedTitle = title ? formatTitle(title) : ""
  const tags = [...(page.frontmatter?.tags ?? [])].sort((a, b) => b.length - a.length)
  const dateObj = getDate(cfg, page)
  const date = dateObj?.toLocaleDateString(locale) || ""
  const datetime = dateObj ? toISODate(dateObj) : ""
  const pageSlug = page.slug || ("" as FullSlug)

  return h("div.page-listing-row", [
    page.dates && h("time.meta", { datetime }, [date]),
    h("div.page-listing-description", [
      createPageTitleElement(formattedTitle, fileDataSlug, pageSlug),
      createTagsElement(tags, fileDataSlug),
    ]),
  ])
}

/**
 * The page list: pages sorted newest first (then alphabetically), optionally
 * limited to `limit`, with a divider between rows. Shaped as:
 * <div class="page-listing">
 *   <ul class="page-listing-list">
 *     <li class="page-listing-item">
 *       <div class="page-listing-row">...</div>
 *       <hr class="page-divider" />
 *     </li>
 *   </ul>
 * </div>
 */
export function createPageListHast(
  cfg: GlobalConfiguration,
  fileData: QuartzPluginData,
  allFiles: QuartzPluginData[],
  limit?: number,
): Element {
  const sorted = [...allFiles].sort(byDateAndAlphabetical(cfg))
  const list = limit ? sorted.slice(0, limit) : sorted

  const fileDataSlug = fileData.slug || ("" as FullSlug)

  return h("div.page-listing", [
    h(
      "ul.page-listing-list",
      list.map((page, index) =>
        h("li.page-listing-item", [
          createPageItemElement(page, fileDataSlug, cfg),
          ...(index < list.length - 1 ? [h("hr.page-divider")] : []),
        ]),
      ),
    ),
  ])
}

/** Renders a list of pages with their dates, titles, and tags. */
export const PageList: QuartzComponent = ({ cfg, fileData, allFiles, limit }: Props) => {
  const pageListHast = createPageListHast(cfg, fileData, allFiles, limit)
  return toJsxRuntime(pageListHast, { Fragment, jsx, jsxs } as Options)
}
