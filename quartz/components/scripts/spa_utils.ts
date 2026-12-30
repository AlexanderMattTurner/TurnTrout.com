import { type SpaNavigateOptions } from "../../../globals"
import {
  nodeTypeElement,
  scrollPositionKeyPrefix,
  scrollPositionMinThreshold,
  scrollPositionTimestampKeyPrefix,
  SEARCH_MATCH_CLASS,
} from "../constants"
import { addMissingStylesheets } from "./component_script_utils"
import { matchHTML } from "./search"

/**
 * Whether `href` resolves to the current window's origin. Relative and
 * protocol-relative inputs resolve against the current page; unparsable ones
 * are not local.
 */
export function isLocalUrl(href: string): boolean {
  try {
    const url = new URL(href, window.location.href)
    return window.location.origin === url.origin
  } catch {
    return false
  }
}

/** Whether an event target is an Element. */
export const isElement = (target: EventTarget | null): target is Element =>
  (target as Node)?.nodeType === nodeTypeElement

/**
 * Extracts navigation options from a click event.
 * Returns URL and scroll behavior settings, or `undefined` when the click
 * should not be intercepted by the SPA router (e.g. external links,
 * `target="_blank"` anchors, anchors with `data-router-ignore`, `download`
 * anchors, or modified clicks).
 */
export const getNavigationOpts = (event: Event): { url: URL; scroll?: boolean } | undefined => {
  const { target } = event
  if (!isElement(target)) return undefined

  const closestLink = target.closest("a")
  if (!closestLink) return undefined

  // Check target="_blank" on the ancestor anchor, not just the clicked node,
  // so clicks on nested children (e.g. <span> inside <a target="_blank">) still
  // open in a new tab.
  if (closestLink.getAttribute("target") === "_blank") return undefined

  if ("routerIgnore" in closestLink.dataset) return undefined

  // A `download` anchor saves the target to disk with the given filename; the
  // SPA fetch path can't honor that, so let the browser handle it natively.
  if (closestLink.hasAttribute("download")) return undefined

  // Modified clicks carry native intent — open-in-new-window (shift),
  // open-in-background-tab / download (ctrl/meta/alt) — that must not be
  // hijacked into an in-place SPA navigation.
  const { metaKey, ctrlKey, shiftKey, altKey } = event as MouseEvent
  if (metaKey || ctrlKey || shiftKey || altKey) return undefined

  const href = closestLink.href
  if (!href || !isLocalUrl(href)) return undefined

  return {
    url: new URL(href),
    scroll: "routerNoScroll" in closestLink.dataset ? false : undefined,
  }
}

/**
 * Persists the current scroll position for the given pathname in localStorage,
 * alongside a save timestamp so positions older than scrollPositionMaxAgeMs can
 * be evicted when a returning reader loads the page. Positions below
 * {@link scrollPositionMinThreshold} (i.e. near the top) are removed so
 * returning readers scroll to the top rather than a tiny offset.
 */
export function saveScrollToLocalStorage(pathname: string, scrollY: number): void {
  /* istanbul ignore next -- Storage is always defined in jsdom */
  if (typeof Storage === "undefined") return

  const key = `${scrollPositionKeyPrefix}${pathname}`
  const timestampKey = `${scrollPositionTimestampKeyPrefix}${pathname}`
  if (scrollY < scrollPositionMinThreshold) {
    localStorage.removeItem(key)
    localStorage.removeItem(timestampKey)
    return
  }

  localStorage.setItem(key, scrollY.toString())
  localStorage.setItem(timestampKey, Date.now().toString())
}

// How far down the viewport the first in-page search match is placed.
const SEARCH_MATCH_VIEWPORT_FRACTION = 0.25

/**
 * Scroll to the first in-page match for a search query by injecting
 * `.search-match` spans into the article and (optionally) the `#article-title`.
 *
 * Returns `true` if the article was updated to show a match, `false` if no
 * matches were found or there is no `<article>` element to search in.
 *
 * If the match lives in the article title, the page stays scrolled to the top
 * (the title is already visible).
 */
export function scrollToMatch(searchText: string): boolean {
  const article = document.querySelector("article") as HTMLElement | null
  if (!article) return false

  const matchedArticle = matchHTML(searchText, article)
  article.replaceWith(matchedArticle)

  const titleEl = document.getElementById("article-title")
  let hasTitleMatch = false
  if (titleEl) {
    const matchedTitle = matchHTML(searchText, titleEl)
    hasTitleMatch = matchedTitle.querySelectorAll(`.${SEARCH_MATCH_CLASS}`).length > 0
    titleEl.replaceWith(matchedTitle)
  }

  // If the search term matched in the article title, stay at the top of the page:
  // the title is already visible, and scrolling down is disorienting.
  if (hasTitleMatch) return true

  const firstMatch = matchedArticle.querySelector<HTMLElement>(`.${SEARCH_MATCH_CLASS}`)
  if (!firstMatch) return false

  const targetPos =
    firstMatch.getBoundingClientRect().top +
    window.scrollY -
    window.innerHeight * SEARCH_MATCH_VIEWPORT_FRACTION
  window.scrollTo({ top: targetPos, behavior: "instant" })
  return true
}

/**
 * Reads an element's computed `scroll-margin-top` in pixels, falling back to 0
 * when it is unset or unparsable.
 */
function getScrollMarginTop(elt: Element): number {
  const parsed = parseFloat(window.getComputedStyle(elt).getPropertyValue("scroll-margin-top"))
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Standard `#<id>` hash navigation: scroll the element with the given ID into view.
 *
 * `window.scrollTo` ignores `scroll-margin-top`, so it is subtracted here to
 * leave the same breathing room above the target that native hash navigation
 * and scroll restoration provide.
 *
 * @param urlTarget - The raw `location.hash` value, including the leading `#`.
 */
export function scrollToUrlTarget(urlTarget: string): void {
  if (!urlTarget) return

  const id = decodeURIComponent(urlTarget.substring(1))
  const elt = document.getElementById(id)
  if (!elt) return

  const targetPos = elt.getBoundingClientRect().top + window.scrollY - getScrollMarginTop(elt)
  window.scrollTo({ top: targetPos, behavior: "instant" })
}

/**
 * Handles scrolling after navigation based on options and final URL hash.
 * Does not use scroll positions from history state.
 *
 * When `opts.searchTerm` is supplied (in-site search result navigation), the
 * destination page is highlighted and scrolled to that term directly.
 */
export function handleNavigationScroll(
  finalUrl: URL,
  opts?: Pick<SpaNavigateOptions, "scroll" | "searchTerm">,
): void {
  if (opts?.scroll === false) return
  if (opts?.searchTerm && scrollToMatch(opts.searchTerm)) return
  if (finalUrl.hash) {
    scrollToUrlTarget(finalUrl.hash)
    return
  }
  window.scrollTo({ top: 0, behavior: "instant" })
}

/**
 * Extracts the `url=` target from a `<meta http-equiv="refresh">` tag, if any.
 * Returns `null` when no meta refresh is present in the input HTML.
 */
export function extractMetaRefreshUrl(html: string): string | null {
  const match = html.match(
    /<meta[^>]*http-equiv\s*=\s*["']?refresh[^>]*content\s*=\s*["']?\d+;\s*url=(?<url>[^"'>\s]+)["']?/i,
  )
  return match?.groups?.url ?? null
}

const SPA_PRESERVE_ATTR = "data-spa-preserve"
const SYNCABLE_META = `meta:not([${SPA_PRESERVE_ATTR}])`
const META_KEY_ATTRS = ["name", "property", "http-equiv"] as const

/**
 * Selector matching a meta by its key attribute, or null for a keyless meta.
 * Metas sharing a key but differing only by `media` (e.g. the light/dark
 * `theme-color` pair) get distinct selectors, so each syncs to its own element
 * and neither overwrites the other or keeps a stale sibling alive.
 */
function metaSelector(meta: Element): string | null {
  const keyAttr = META_KEY_ATTRS.find((attr) => meta.getAttribute(attr))
  if (!keyAttr) return null

  const media = meta.getAttribute("media")
  const mediaSelector = media ? `[media="${media}"]` : ""
  return `meta[${keyAttr}="${meta.getAttribute(keyAttr)}"]${mediaSelector}`
}

/** Writes the new meta's content onto its counterpart in `head`, appending one if absent. */
function syncMeta(newMeta: Element, head: HTMLHeadElement): void {
  const selector = metaSelector(newMeta)
  const content = newMeta.getAttribute("content") || ""
  const existing = selector && head.querySelector(`${selector}:not([${SPA_PRESERVE_ATTR}])`)
  if (existing) {
    existing.setAttribute("content", content)
    return
  }

  const meta = document.createElement("meta")
  // Copying the media scope lets the next sync's media-aware selector find this
  // element, so navigations don't accumulate duplicates.
  for (const attr of [...META_KEY_ATTRS, "media"]) {
    const value = newMeta.getAttribute(attr)
    if (value) meta.setAttribute(attr, value)
  }
  meta.setAttribute("content", content)
  head.appendChild(meta)
}

/** Removes metas from `currentHead` that have no counterpart in `newHead`. */
function removeStaleMetas(currentHead: HTMLHeadElement, newHead: HTMLHeadElement): void {
  for (const currentMeta of currentHead.querySelectorAll(SYNCABLE_META)) {
    const selector = metaSelector(currentMeta)
    if (selector && !newHead.querySelector(selector)) {
      currentMeta.remove()
    }
  }
}

/**
 * Syncs the document's title, meta tags, and stylesheets to a freshly fetched
 * document. Elements tagged `data-spa-preserve` are left alone.
 *
 * Head updates are driven manually rather than through micromorph because of the
 * `data-spa-preserve` escape hatch and because Safari/Firefox cache head state
 * inconsistently.
 */
export function updateHeadElements(html: Document): void {
  const newHead = html.head
  const currentHead = document.head

  const newTitle = newHead.querySelector("title")?.textContent
  if (newTitle) {
    document.title = newTitle
  }

  // The charset meta is page-invariant and carries no name/property/http-equiv
  // key, so it can't be matched against the existing head. Syncing it would
  // append a keyless <meta content=""> on every SPA navigation that
  // removeStaleMetas never reclaims, so skip it.
  for (const newMeta of newHead.querySelectorAll(`${SYNCABLE_META}:not([charset])`)) {
    syncMeta(newMeta, currentHead)
  }

  removeStaleMetas(currentHead, newHead)
  addMissingStylesheets(newHead)
}

/** The versions of a page's styles and scripts, in order. All pages of one build have the same. */
export function getAssetVersions(page: Document): string {
  return Array.from(
    page.querySelectorAll('link[rel="stylesheet"][href*="?v="], script[src*="?v="]'),
    (asset) => (asset.getAttribute("href") ?? asset.getAttribute("src"))?.split("?v=")[1],
  ).join()
}
