import FlexSearch, {
  type ContextOptions,
  type DefaultDocumentSearchResults,
  type DocumentData,
} from "flexsearch"

import { replaceEmojiConvertArrows } from "../../plugins/transformers/twemoji"
import { type ContentDetails } from "../../plugins/vfile"
import { tabletBreakpoint } from "../../styles/variables"
import { escapeHTML } from "../../util/escape"
import { type FullSlug, resolveRelative } from "../../util/path"
import { NBSP, SEARCH_MATCH_CLASS, simpleConstants } from "../constants"
import { debounce, registerEscapeHandler, removeAllChildren } from "./component_script_utils"
import { fetchHTMLContent, processPreviewables } from "./content_renderer"
import { wrapScrollables } from "./scroll-indicator-utils"

// Global content-index loader injected by renderPage.tsx. Pass `forceRefresh` to
// discard a cached (possibly hung) fetch and start a new one.
declare global {
  function getContentIndex(forceRefresh?: boolean): Promise<{ [key: string]: ContentDetails }>
  interface Window {
    /** Set by onNav() after search event handlers are fully registered. */
    __searchHandlersReady: boolean
    /** Set once the search index has been built; never reset across SPA navigations. */
    __searchIndexReady: boolean
  }
}

const { debounceSearchDelay, mouseFocusDelay, searchPlaceholderDesktop, searchPlaceholderMobile } =
  simpleConstants

interface Item extends DocumentData {
  id: number
  slug: FullSlug
  title: string
  content: string
  authors: string // Stored as comma-joined string for search indexing
}

const NBSP_REGEX = new RegExp(NBSP, "gu")
const contextWindowWords = 30
const numSearchResults = 8
// How far outside the visible results a card's preview starts to render
const cardPreviewRootMargin = "50% 0px"

const documentType = FlexSearch.Document<DocumentData>

type SearchablePages = Readonly<Record<FullSlug, ContentDetails>>

/** The searchable pages and a full-text index of them, whose ids are positions in `pages`. */
interface SearchIndex {
  fullText: InstanceType<typeof documentType>
  pages: SearchablePages
}

// Persists across SPA navigations. Null until search is first used, and again
// after a failed build, so that the next use retries.
let searchIndex: Promise<SearchIndex | null> | null = null

// These belong to the current page, and onNav replaces them.
let currentSlug: FullSlug
let pageListeners: AbortController | null = null
let previewManager: PreviewManager | null = null

/** What the reader has done since opening search; replaced whenever it closes. */
interface SearchSession {
  /** The query whose results are showing. */
  term: string
  currentHover: HTMLElement | null
  /**
   * Whether `currentHover` was set by keyboard navigation. If so, leaving a card
   * with the mouse doesn't clear it: mobile Safari's .focus() on <a> elements can
   * fire spurious mouseleave events.
   */
  hoverSetByKeyboard: boolean
  ignoreMouseUntil: number
  /** Renders each card's preview when the card nears the visible part of the results. */
  cardPreviewObserver: IntersectionObserver | null
}

const newSession = (): SearchSession => ({
  term: "",
  currentHover: null,
  hoverSetByKeyboard: false,
  ignoreMouseUntil: 0,
  cardPreviewObserver: null,
})
let session = newSession()

// The latest query, from its keystroke until its results show. Aborted when
// the reader types again or closes search.
let latestQuery: AbortController | null = null

/** Short metadata fields, which share one lower resolution. */
const metadataFields = ["tags", "slug", "aliases", "authors"] as const

/** Creates a FlexSearch index that weights titles above content above metadata. */
function createSearchIndex(): InstanceType<typeof documentType> {
  return new documentType({
    encoder: "LatinAdvanced",
    tokenize: "strict",
    resolution: 1,
    context: {
      depth: 2,
      bidirectional: false,
    } as ContextOptions,
    document: {
      id: "id",
      index: [
        // Highest resolution for titles, the most important field
        { field: "title", tokenize: "forward", resolution: 7 },
        // Balanced resolution for content, the largest field
        { field: "content", tokenize: "strict", resolution: 6 },
        ...metadataFields.map((field) => ({ field, tokenize: "strict" as const, resolution: 5 })),
      ],
    },
  })
}

interface Frontmatter {
  no_dropcap?: boolean | string
  no_dropcap_color?: boolean | string
}

/**
 * Whether a page's preview should render a dropcap. The dropcap is used unless
 * `no_dropcap` is explicitly truthy (boolean `true` or string `"true"`); boolean
 * `false`, string `"false"`, and absence all enable it. Mirrors the canonical
 * interpretation in `Content.tsx`.
 */
export function shouldUseDropcap(frontmatter: Frontmatter): boolean {
  return frontmatter.no_dropcap !== true && frontmatter.no_dropcap !== "true"
}

/**
 * Whether a page's dropcap opts out of the random color flourish. Returns true
 * only when `no_dropcap_color` is explicitly truthy (boolean `true` or string
 * `"true"`). Mirrors the canonical interpretation in `Content.tsx`.
 */
export function noDropcapColor(frontmatter: Frontmatter): boolean {
  return frontmatter.no_dropcap_color === true || frontmatter.no_dropcap_color === "true"
}

interface FetchResult {
  content: Element[]
  frontmatter: Frontmatter
}

/**
 * LRU cache of the pages fetched for previews, kept across SPA navigations and
 * bounded to limit memory growth in long sessions. A `Map` iterates in insertion
 * order, so the least recently used entry comes first.
 */
const previewPageCacheMaxEntries = 50
const previewPageCache = new Map<FullSlug, Promise<FetchResult>>()

/**
 * Tokenizes a search term into individual words and their prefix phrases,
 * sorted longest first so the longest terms always match first.
 * @example
 * tokenizeTerm("hello world") // returns ["hello world", "hello", "world"]
 */
export const tokenizeTerm = (term: string): string[] => {
  const words = term.split(/\s+/).filter((word) => word.trim() !== "")
  const prefixPhrases = words.slice(1).map((_, index) => words.slice(0, index + 2).join(" "))
  return [...words, ...prefixPhrases].sort((a, b) => b.length - a.length)
}

/**
 * Index of the first token of the `contextWindowWords`-wide window holding the
 * most tokens that start with a search term. Ties go to the later window.
 */
function densestWindowStart(tokens: readonly string[], terms: readonly string[]): number {
  const isHit = tokens.map((tok) =>
    terms.some((term) => tok.toLowerCase().startsWith(term.toLowerCase())),
  )

  let bestSum = 0
  let bestIndex = 0
  let runningSum = 0
  for (let i = 0; i < isHit.length; i++) {
    runningSum += isHit[i] ? 1 : 0
    if (i >= contextWindowWords) {
      runningSum -= isHit[i - contextWindowWords] ? 1 : 0
    }
    if (runningSum >= bestSum) {
      bestSum = runningSum
      bestIndex = Math.max(0, i - contextWindowWords + 1)
    }
  }
  return bestIndex
}

/** Escapes `tok` and wraps the first search term it contains in a match span. */
function highlightToken(
  tok: string,
  compiledTerms: readonly { lowered: string; regex: RegExp }[],
): string {
  const escaped = escapeHTML(tok)
  const lowerTok = tok.toLowerCase()
  for (const { lowered, regex } of compiledTerms) {
    if (lowerTok.includes(lowered)) {
      return escaped.replace(
        regex,
        (match) => `<span class="${SEARCH_MATCH_CLASS}">${match}</span>`,
      )
    }
  }
  return escaped
}

/**
 * Highlights search terms in plain text, returning escaped HTML with matches
 * wrapped in match spans. With `trim`, keeps only the window of words densest
 * in matches and marks cut ends with "...".
 */
export function match(searchTerm: string, text: string, trim?: boolean) {
  const tokenizedTerms = tokenizeTerm(searchTerm)
  const allTokens = text.split(/\s+/).filter((token) => token !== "")

  let startIndex = 0
  let endIndex = allTokens.length - 1
  if (trim) {
    const bestIndex = densestWindowStart(allTokens, tokenizedTerms)
    startIndex = Math.max(bestIndex - contextWindowWords, 0)
    endIndex = Math.min(startIndex + 2 * contextWindowWords, allTokens.length - 1)
  }

  // Compile each term's highlight regex once, rather than once per text token.
  const compiledTerms = tokenizedTerms.map((searchTok) => ({
    lowered: searchTok.toLowerCase(),
    regex: new RegExp(RegExp.escape(escapeHTML(searchTok)), "gi"),
  }))

  const slice = allTokens
    .slice(startIndex, endIndex + 1)
    .map((tok) => highlightToken(tok, compiledTerms))
    .join(" ")

  const beginning = startIndex !== 0 ? "..." : ""
  const end = endIndex < allTokens.length - 1 ? "..." : ""
  return `${beginning}${slice}${end}`
}

/**
 * Creates a span element with the class "match" and the given text
 */
export const createMatchSpan = (text: string): HTMLSpanElement => {
  const span = document.createElement("span")
  span.className = SEARCH_MATCH_CLASS
  span.textContent = text
  return span
}

const wordCharRegex = /[\p{L}\p{N}_]/u

/**
 * Whether the match span sits at word boundaries on both sides.
 * Searching "table" inside "comfortable" returns false (left sibling
 * text ends with 'r'); inside "the table" it returns true.
 */
function isWholeWordMatch(matchSpan: HTMLElement): boolean {
  const { previousSibling: prev, nextSibling: next } = matchSpan
  const prevAbuts =
    prev?.nodeType === Node.TEXT_NODE && wordCharRegex.test((prev.nodeValue ?? "").slice(-1))
  const nextAbuts =
    next?.nodeType === Node.TEXT_NODE && wordCharRegex.test((next.nodeValue ?? "").slice(0, 1))
  return !prevAbuts && !nextAbuts
}

/**
 * Find the best `.search-match` element to scroll a preview to.
 * Whole-word matches outrank substring-only matches (so searching
 * "table" scrolls to the literal word, not to "table" inside
 * "comfortable"). Within each tier the longest text wins — a phrase
 * span beats a single-token span. Ties broken by DOM order.
 */
export function findBestMatchToScrollTo(container: HTMLElement): HTMLElement | null {
  const matches = container.querySelectorAll<HTMLElement>(`.${SEARCH_MATCH_CLASS}`)
  if (matches.length === 0) return null

  // `.search-match` spans are created via createMatchSpan with explicit
  // textContent, so the cast is safe.
  const score = (m: HTMLElement): [number, number] => [
    isWholeWordMatch(m) ? 1 : 0,
    (m.textContent as string).length,
  ]
  let best = matches[0]
  let bestScore = score(best)
  for (let i = 1; i < matches.length; i++) {
    const candidateScore = score(matches[i])
    if (
      candidateScore[0] > bestScore[0] ||
      (candidateScore[0] === bestScore[0] && candidateScore[1] > bestScore[1])
    ) {
      best = matches[i]
      bestScore = candidateScore
    }
  }
  return best
}

/**
 * Scroll a container so that a match element is positioned at the given fraction
 * of the container's visible height. Uses getBoundingClientRect for reliable
 * positioning with inline elements and intermediate positioned ancestors.
 */
export function scrollContainerToMatch(
  container: HTMLElement,
  match: HTMLElement,
  scrollFraction: number,
): void {
  const matchRect = match.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  const relativeTop = matchRect.top - containerRect.top + container.scrollTop
  container.scrollTop = Math.max(0, relativeTop - container.clientHeight * scrollFraction)
}

/**
 * Syncs the display-results class with the actual search bar content
 * This handles cases where JS state is lost but DOM state persists
 */
export function syncSearchLayoutState() {
  if (document.hidden) return

  const container = document.getElementById("search-container")
  if (!container?.classList.contains("active")) return

  const searchBar = document.getElementById("search-bar") as HTMLInputElement | null
  const searchLayout = document.getElementById("search-layout")
  if (!searchBar || !searchLayout) return

  const hasSearchText = searchBar.value.trim() !== ""
  searchLayout.classList.toggle("display-results", hasSearchText)
}

/**
 * Matches search terms within HTML content while preserving HTML structure.
 * @param node - HTML element to search within
 * @param term - Term to match
 */
export const matchTextNodes = (node: Node, term: string) => {
  if (node.nodeType === Node.TEXT_NODE) {
    highlightTextNode(node, term)
    return
  }
  /* istanbul ignore next -- only element and text nodes appear in search results */
  if (node.nodeType !== Node.ELEMENT_NODE) return

  const element = node as HTMLElement
  if (element.closest("#toc-content-mobile")) return
  if (element.classList.contains(SEARCH_MATCH_CLASS)) return

  Array.from(node.childNodes).forEach((child) => matchTextNodes(child, term))
}

/** Replaces text node `node` with a fragment whose occurrences of `term` sit in match spans. */
function highlightTextNode(node: Node, term: string): void {
  // Punctilio inserts NBSPs; normalizing them lets multi-word terms match across them.
  /* istanbul ignore next */
  const text = (node.nodeValue ?? "").replace(NBSP_REGEX, " ")
  const parts = text.split(new RegExp(`(${RegExp.escape(term)})`, "gi"))
  if (parts.length === 1) return

  const fragment = document.createDocumentFragment()
  for (const part of parts) {
    if (part.toLowerCase() === term.toLowerCase()) {
      fragment.appendChild(createMatchSpan(part))
    } else if (part) {
      fragment.appendChild(document.createTextNode(part))
    }
  }

  node.parentNode?.replaceChild(fragment, node)
}

/** Resolves `slug` to an absolute URL relative to the page at `baseSlug`. */
/* istanbul ignore next */
function resolveSlug(slug: FullSlug, baseSlug: FullSlug): URL {
  return new URL(resolveRelative(baseSlug, slug), location.toString())
}

/**
 * Manages the lifecycle and rendering of the search result preview panel.
 * Creates an inner article element, fetches the target content, applies
 * matching, and handles show/hide/clear operations.
 */
export class PreviewManager {
  private readonly container: HTMLDivElement
  private readonly inner: HTMLElement
  private currentSlug: FullSlug | null = null

  constructor(container: HTMLDivElement) {
    this.container = container
    this.inner = document.createElement("article")
    this.inner.classList.add("search-preview")
    this.container.appendChild(this.inner)
  }

  /** Shows the page of result card `el`, highlighting `term` and resolving links against `baseSlug`. */
  /* istanbul ignore next */
  public update(el: HTMLElement, term: string, baseSlug: FullSlug) {
    const slug = el.id as FullSlug
    this.currentSlug = slug
    this.show()
    // skipcq: JS-0098
    void this.fetchAndUpdateContent(slug, term, baseSlug)
  }

  /** Fetches `slug` and renders it, unless another card became current meanwhile. */
  /* istanbul ignore next */
  private async fetchAndUpdateContent(slug: FullSlug, term: string, baseSlug: FullSlug) {
    try {
      const { content, frontmatter } = await fetchContent(slug)
      if (this.currentSlug !== slug) return

      this.inner.setAttribute("data-use-dropcap", shouldUseDropcap(frontmatter).toString())
      this.inner.setAttribute("data-no-dropcap-color", noDropcapColor(frontmatter).toString())

      const fragment = matchedFragment(content, term)
      this.inner.innerHTML = ""
      this.inner.appendChild(fragment)
      // Wrap scrollable tables/equations so they get fade-gradient indicators
      wrapScrollables(this.inner)

      // Always delegate scroll targeting to the SPA using the current search term:
      // it re-runs the same match logic and scrolls to the first match.
      this.inner.onclick = () => {
        navigateWithSearchTerm(resolveSlug(slug, baseSlug).toString(), term)
      }

      // Wait for layout before scrolling to first match
      requestAnimationFrame(() => this.scrollToFirstmatch())
    } catch (error) {
      console.error("Error loading preview:", error)
      if (this.currentSlug === slug) {
        this.inner.innerHTML = '<div class="preview-error">Error loading preview</div>'
      }
    }
  }

  /** Makes the preview container visible. */
  /* istanbul ignore next */
  public show(): void {
    this.container.classList.add("active")
    this.container.style.visibility = "visible"
  }

  /** Hides the preview container. */
  /* istanbul ignore next */
  public hide(): void {
    this.container.classList.remove("active")
    this.container.style.visibility = "hidden"
  }

  /** Empties the preview content. */
  /* istanbul ignore next */
  public clear(): void {
    this.currentSlug = null
    this.inner.innerHTML = ""
  }

  /** Removes the preview, discarding any fetch still in flight. */
  /* istanbul ignore next */
  public destroy(): void {
    this.inner.remove()
    this.currentSlug = null
  }

  /**
   * Scroll the preview container to properly orient the first match in the viewport.
   */
  /* istanbul ignore next */
  public scrollToFirstmatch(): void {
    const target = findBestMatchToScrollTo(this.container)
    if (!target) return

    target.scrollIntoView({ block: "center", behavior: "instant" })
  }
}

/** Returns a clone of `el` with every search term wrapped in a match span. */
/* istanbul ignore next */
export function matchHTML(searchTerm: string, el: HTMLElement) {
  const tokenizedTerms = tokenizeTerm(searchTerm)
  // Clone the element to preserve DOM state (like checkbox checked property)
  const cloned = el.cloneNode(true) as HTMLElement

  for (const term of tokenizedTerms) {
    matchTextNodes(cloned, term)
  }

  return cloned
}

/** Builds an off-screen fragment of `content` with `term` highlighted. */
/* istanbul ignore next */
function matchedFragment(content: readonly Element[], term: string): DocumentFragment {
  const fragment = document.createDocumentFragment()
  for (const el of content) {
    fragment.appendChild(matchHTML(term, el as HTMLElement))
  }
  return fragment
}

/** Sets the search bar placeholder for the current viewport width. */
export function updatePlaceholder(searchBar?: HTMLInputElement | null) {
  if (!searchBar) return
  const placeholder =
    window.innerWidth > tabletBreakpoint ? searchPlaceholderDesktop : searchPlaceholderMobile
  searchBar.setAttribute("placeholder", placeholder)
}

/** Shows the search UI and focuses the search bar, building the index on first open. */
export async function showSearch(
  container: HTMLElement | null,
  searchBar: HTMLInputElement | null,
): Promise<void> {
  if (!container || !searchBar) return

  // Decided before focusing the bar, whose focus listener starts initialization
  // itself.
  const isFirstOpen = searchIndex === null

  // Show the UI before waiting on the index
  const navbar = document.getElementById("navbar")
  /* istanbul ignore next -- navbar always present in production DOM */
  if (navbar) {
    navbar.style.zIndex = "1"
  }
  container.classList.add("active")
  document.body.classList.add("no-mix-blend-mode")
  document.body.style.overflow = "hidden"
  searchBar.focus()

  if (isFirstOpen) {
    await initializeSearch()
    return
  }

  searchBar.select() // Needed for firefox
  updatePlaceholder(searchBar)
  syncSearchLayoutState()
}

/** Hides the search interface and resets its state. */
export function hideSearch(previewManagerArg: PreviewManager | null) {
  resetSearchSession()
  const container = document.getElementById("search-container")
  const searchBar = document.getElementById("search-bar") as HTMLInputElement | null
  const results = document.getElementById("results-container")

  /* istanbul ignore next -- DOM element null guards for search UI cleanup */
  container?.classList.remove("active")
  document.body.classList.remove("no-mix-blend-mode")
  document.body.style.overflow = ""
  /* istanbul ignore next -- DOM element null guard */
  if (searchBar) {
    searchBar.value = ""
    searchBar.setAttribute("aria-expanded", "false")
    searchBar.removeAttribute("aria-activedescendant")
  }
  if (results) {
    removeAllChildren(results)
  }

  // Clear display-results so the search helper doesn't see stale state
  // when search is reopened after Escape.
  const layout = document.getElementById("search-layout")
  layout?.classList.remove("display-results")

  // Ensure no residual information is left in the preview
  if (previewManagerArg) {
    previewManagerArg.hide()
    previewManagerArg.clear()
  }
}

/** Cancels the latest query and forgets the results and selection. */
function resetSearchSession() {
  latestQuery?.abort()
  session.cardPreviewObserver?.disconnect()
  session = newSession()
}

/** Whether the search layout renders a page preview beside the results. */
/* istanbul ignore next */
function isPreviewEnabled(): boolean {
  return document.getElementById("search-layout")?.dataset.preview === "true"
}

/**
 * The element with this `id` in the search layout, created if absent. It is
 * already there when following an in-page link, which dispatches `nav` without
 * replacing the page.
 */
/* istanbul ignore next */
function findOrCreateInLayout(id: string): HTMLDivElement {
  const searchLayout = document.getElementById("search-layout")
  const existing = searchLayout?.querySelector<HTMLDivElement>(`#${id}`)
  if (existing) return existing
  const created = document.createElement("div")
  created.id = id
  searchLayout?.appendChild(created)
  return created
}

/** The first result card, if any. */
/* istanbul ignore next */
function firstResultCard(): HTMLElement | null {
  return document.getElementsByClassName("result-card")[0] as HTMLElement | null
}

/**
 * Focuses and previews a result card from the keyboard, briefly ignoring mouse
 * events so a stationary pointer doesn't steal the selection back.
 */
/* istanbul ignore next */
function focusAndPreview(target: HTMLElement | null): void {
  if (!target) return
  session.ignoreMouseUntil = performance.now() + mouseFocusDelay
  session.hoverSetByKeyboard = true
  displayPreview(target)
}

/** The sibling of the hovered card, else of the focused card, else the first result. */
/* istanbul ignore next */
function getNavigationTarget(
  sibling: "previousElementSibling" | "nextElementSibling",
): HTMLElement | null {
  // Keyboard navigation can move focus from the search bar onto a card.
  const focusedCard = document.activeElement?.closest(".result-card")
  const current = session.currentHover ?? focusedCard
  return current ? (current[sibling] as HTMLElement | null) : firstResultCard()
}

/** Opens the focused, hovered, or first result. */
/* istanbul ignore next */
function openSelectedResult(): void {
  if (document.activeElement?.classList.contains("result-card")) {
    const active = document.activeElement as HTMLElement
    if (!active.classList.contains("no-match")) {
      active.click()
    }
    return
  }

  if (session.currentHover?.classList.contains("focus")) {
    session.currentHover.click()
    return
  }

  const first = firstResultCard()
  if (first && !first.classList.contains("no-match")) {
    focusAndPreview(first)
    first.click()
  }
}

/** Handles Enter, arrow keys, and Tab while the search UI is open. */
/* istanbul ignore next */
function handleResultNavigation(
  e: KeyboardEvent,
  container: HTMLElement | null,
  searchBar: HTMLInputElement | null,
): void {
  if (!container?.classList.contains("active")) return

  const canNavigate =
    document.activeElement === searchBar ||
    document.activeElement?.classList.contains("result-card") ||
    session.currentHover !== null

  switch (e.key) {
    case "Enter":
      openSelectedResult()
      break
    case "ArrowUp":
      e.preventDefault()
      if (session.currentHover) {
        focusAndPreview(session.currentHover.previousElementSibling as HTMLElement | null)
      }
      break
    case "ArrowDown":
      e.preventDefault()
      if (canNavigate) {
        focusAndPreview(getNavigationTarget("nextElementSibling"))
      }
      break
    case "Tab":
      e.preventDefault()
      if (canNavigate) {
        focusAndPreview(
          getNavigationTarget(e.shiftKey ? "previousElementSibling" : "nextElementSibling"),
        )
      }
      break
    default:
      break
  }
}

/** Creates the results listbox (and the preview pane, if enabled) inside the search layout. */
/* istanbul ignore next */
function mountResultContainers(): void {
  const results = findOrCreateInLayout("results-container")
  results.setAttribute("role", "listbox")
  results.setAttribute("aria-label", "Search results")

  if (isPreviewEnabled()) {
    findOrCreateInLayout("preview-container")
  }
}

/** Debounces typing into queries and starts building the index on first focus. */
/* istanbul ignore next */
function registerSearchBarListeners(searchBar: HTMLInputElement, signal: AbortSignal): void {
  // Debounce typing independently of whether the browser schedules a paint.
  searchBar.addEventListener(
    "input",
    () => {
      latestQuery?.abort()
      latestQuery = new AbortController()
      const { signal: querySignal } = latestQuery
      const term = searchBar.value
      const timer = window.setTimeout(() => void onType(term, querySignal), debounceSearchDelay)
      querySignal.addEventListener("abort", () => window.clearTimeout(timer))
    },
    { signal },
  )
  searchBar.addEventListener("focus", () => void initializeSearch(), { signal })
}

/**
 * On resize, adds card previews when the viewport crosses into tablet width
 * and re-scrolls previews to their match, since content reflows with width.
 */
/* istanbul ignore next */
function registerResizeHandler(signal: AbortSignal): void {
  let previousWidth = window.innerWidth
  const debouncedResizeHandler = debounce(() => {
    const width = window.innerWidth
    if (previousWidth > tabletBreakpoint && width <= tabletBreakpoint && isPreviewEnabled()) {
      document
        .querySelectorAll<HTMLElement>(".result-card:not(.no-match)")
        .forEach((card) => addCardPreview(card))
    }
    // No rAF needed — debounce already fires from within a rAF callback,
    // and reading offsetTop in scrollToFirstmatch forces a synchronous reflow
    previewManager?.scrollToFirstmatch()
    if (shouldRescrollCardPreviews(width, previousWidth)) {
      document.querySelectorAll<HTMLElement>(".card-preview").forEach(scrollCardPreviewToMatch)
    }
    previousWidth = width
  }, 150)
  window.addEventListener("resize", debouncedResizeHandler, { signal })
  signal.addEventListener("abort", () => debouncedResizeHandler.cancel(), { once: true })
}

/**
 * Fetches the content index in the background, so it is cached by the time
 * initializeSearch needs it. The index is about a megabyte, so the fetch waits
 * until the page has loaded, leaving bandwidth for the largest image. Opening
 * search earlier fetches the index right away. `signal` cancels a fetch that is
 * still waiting for the page to load.
 */
export function prefetchContentIndex(signal: AbortSignal): void {
  if (document.readyState === "complete") {
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    void getContentIndex()
    return
  }
  window.addEventListener("load", () => void getContentIndex(), { once: true, signal })
}

/** Opens and closes search from its icon, `/`, and Escape, and sends other keys to the results. */
/* istanbul ignore next */
function registerSearchControls(
  container: HTMLElement | null,
  searchBar: HTMLInputElement | null,
  signal: AbortSignal,
): void {
  const openSearch = () => {
    showSearch(container, searchBar).catch((error) => {
      console.error("Failed to show search:", error)
    })
  }
  const closeSearch = () => hideSearch(previewManager)

  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "/") {
        handleResultNavigation(event, container, searchBar)
        return
      }
      event.preventDefault()
      if (container?.classList.contains("active")) {
        closeSearch()
      } else {
        openSearch()
      }
    },
    { signal },
  )
  document.getElementById("search-icon")?.addEventListener("click", openSearch, { signal })

  const detachEscape = registerEscapeHandler(container, closeSearch)
  signal.addEventListener("abort", detachEscape, { once: true })
}

/** Rebinds every search listener to the page an SPA navigation just loaded. */
/* istanbul ignore next */
function onNav(e: CustomEventMap["nav"]) {
  window.__searchHandlersReady = false
  pageListeners?.abort()
  pageListeners = new AbortController()
  const { signal } = pageListeners
  resetSearchSession()

  previewManager?.destroy()
  previewManager = null

  // Ensure body scroll is restored if search was open during navigation
  document.body.style.overflow = ""

  currentSlug = e.detail.url

  // Verify getContentIndex was injected by renderPage.tsx
  if (typeof getContentIndex !== "function") {
    throw new Error("getContentIndex not initialized - check script injection order")
  }

  prefetchContentIndex(signal)

  const container = document.getElementById("search-container")
  const searchBar = document.getElementById("search-bar") as HTMLInputElement | null
  mountResultContainers()

  registerSearchControls(container, searchBar, signal)
  if (searchBar) {
    registerSearchBarListeners(searchBar, signal)
  }
  document.addEventListener("visibilitychange", syncSearchLayoutState, { signal })
  registerResizeHandler(signal)

  window.__searchHandlersReady = true
}

/** Reads a fetched page's frontmatter from its embedded JSON script. */
/* istanbul ignore next */
function parseFrontmatter(html: Document, slug: FullSlug): Frontmatter {
  const frontmatterScript = html.querySelector('script[type="application/json"]')
  if (!frontmatterScript) return {}
  try {
    return JSON.parse(frontmatterScript.textContent || "{}")
  } catch {
    console.error(`Failed to parse frontmatter JSON for ${slug}`)
    return {}
  }
}

/** Fetches a page's previewable content and frontmatter. */
/* istanbul ignore next */
async function loadPreviewPage(slug: FullSlug): Promise<FetchResult> {
  const targetUrl = resolveSlug(slug, currentSlug)
  const html = await fetchHTMLContent(targetUrl)
  return {
    content: processPreviewables(html, targetUrl),
    frontmatter: parseFrontmatter(html, slug),
  }
}

/** Fetches a page to preview, through the LRU cache. */
/* istanbul ignore next */
function fetchContent(slug: FullSlug): Promise<FetchResult> {
  const page = previewPageCache.get(slug) ?? loadPreviewPage(slug)
  // Re-inserting the page makes it the most recently used
  previewPageCache.delete(slug)
  previewPageCache.set(slug, page)
  if (previewPageCache.size > previewPageCacheMaxEntries) {
    const [leastRecentlyUsed] = previewPageCache.keys()
    previewPageCache.delete(leastRecentlyUsed)
  }
  return page
}

/** Marks `el` as the selected card and optionally focuses it. */
/* istanbul ignore next */
function focusCard(el: HTMLElement, keyboardFocus = true) {
  document.querySelectorAll(".result-card").forEach((card) => {
    card.classList.remove("focus")
    card.setAttribute("aria-selected", "false")
  })

  el.classList.add("focus")
  el.setAttribute("aria-selected", "true")
  session.currentHover = el
  document.getElementById("search-bar")?.setAttribute("aria-activedescendant", el.id)
  if (keyboardFocus) {
    el.focus()
  }
}

/** Selects no result, for when the selected card is about to be removed. */
/* istanbul ignore next */
function clearSelection(): void {
  document.getElementById("search-bar")?.removeAttribute("aria-activedescendant")
  session.currentHover = null
  session.hoverSetByKeyboard = false
}

/** The page's preview pane, set up on first use, or null when previews are disabled. */
/* istanbul ignore next */
function getPreviewManager(): PreviewManager | null {
  const container = document.querySelector<HTMLDivElement>("#preview-container")
  if (!container) return null
  previewManager ??= new PreviewManager(container)
  return previewManager
}

/** Selects card `el` and shows its page in the preview pane, when previews are enabled. */
/* istanbul ignore next */
function displayPreview(el: HTMLElement, keyboardFocus = true) {
  const manager = getPreviewManager()
  if (!manager) return

  focusCard(el, keyboardFocus)
  manager.update(el, session.term, currentSlug)
}

/** Scrolls a card preview so its best match sits a third of the way down. */
/* istanbul ignore next */
function scrollCardPreviewToMatch(cardPreview: HTMLElement): void {
  const target = findBestMatchToScrollTo(cardPreview)
  if (target) {
    scrollContainerToMatch(cardPreview, target, 1 / 3)
  }
}

/* istanbul ignore next */
function getCardPreviewObserver(): IntersectionObserver {
  session.cardPreviewObserver ??= new IntersectionObserver(
    (entries, observer) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue
        observer.unobserve(target)
        const card = target.closest<HTMLElement>(".result-card")
        if (card) renderCardPreview(target as HTMLElement, card.id as FullSlug)
      }
    },
    { root: document.getElementById("results-container"), rootMargin: cardPreviewRootMargin },
  )
  return session.cardPreviewObserver
}

/**
 * Add a card preview to a result card. The preview holds a whole article, so it
 * stays an empty box of its final size until the card nears view.
 * @param card - The result card element, whose ID is the slug to preview
 */
/* istanbul ignore next */
function addCardPreview(card: HTMLElement): void {
  if (card.querySelector(".card-preview")) return

  const cardPreview = document.createElement("div")
  cardPreview.classList.add("card-preview")
  card.appendChild(cardPreview)
  getCardPreviewObserver().observe(cardPreview)
}

/**
 * Fetch a page and render it into a card's preview box, with search matches
 * highlighted and the best match scrolled into view.
 * @param cardPreview - The preview box
 * @param slug - The slug for the page to preview
 */
/* istanbul ignore next */
function renderCardPreview(cardPreview: HTMLElement, slug: FullSlug): void {
  // A card from a superseded or closed search must not spend main-thread time
  // cloning a full article into a detached preview.
  const cardSession = session
  // skipcq: JS-0098 -- void marks this fire-and-forget promise as intentionally unhandled
  void fetchContent(slug).then(({ content }) => {
    if (cardSession !== session || !cardPreview.isConnected) return
    const article = document.createElement("article")
    article.classList.add("search-preview")
    article.appendChild(matchedFragment(content, session.term))
    cardPreview.appendChild(article)
    // Wrap scrollable tables/equations so they get fade-gradient indicators
    wrapScrollables(cardPreview)

    // Wait for layout before scrolling to first match
    requestAnimationFrame(() => scrollCardPreviewToMatch(cardPreview))
  })
}

/**
 * Decide whether a resize tick must scroll the card previews to their matches again.
 * Above the tablet breakpoint the previews are `display:none` (pure
 * waste), and on height-only resizes match positions don't shift
 * horizontally so a rescroll would be a no-op. Skipping these cases
 * avoids a per-card forced reflow that can crash the renderer on
 * result-heavy pages during a sustained resize.
 */
export function shouldRescrollCardPreviews(currentWidth: number, prevWidth: number): boolean {
  if (currentWidth > tabletBreakpoint) return false
  return currentWidth !== prevWidth
}

/** Wires a result card's hover, focus, and click handling. */
/* istanbul ignore next */
function addCardListeners(itemTile: HTMLAnchorElement): void {
  itemTile.addEventListener("mouseenter", (ev) => {
    if (performance.now() < session.ignoreMouseUntil) return
    if (!ev.currentTarget) return
    session.hoverSetByKeyboard = false
    displayPreview(ev.currentTarget as HTMLElement, false)
  })
  itemTile.addEventListener("mouseleave", () => {
    if (performance.now() < session.ignoreMouseUntil) return
    // Don't clear currentHover if it was set by keyboard navigation: mobile
    // browsers (especially Safari) fire spurious mouseleave events when .focus()
    // is called on an <a> element.
    if (session.hoverSetByKeyboard) return
    if (session.currentHover === itemTile) {
      session.currentHover = null
    }
  })
  itemTile.addEventListener("focus", () => focusCard(itemTile, false))
  itemTile.addEventListener("click", (event) => {
    event.preventDefault()
    navigateWithSearchTerm(itemTile.href, session.term)
  })
}

/**
 * Builds the result card for one search hit. `content` is already-escaped
 * snippet HTML with match spans; the title is plain text highlighted here.
 */
/* istanbul ignore next */
const resultToHTML = ({ slug, title, content }: Item, enablePreview: boolean) => {
  const itemTile = document.createElement("a")
  itemTile.classList.add("result-card")
  itemTile.id = slug
  itemTile.setAttribute("role", "option")
  itemTile.href = resolveSlug(slug, currentSlug).toString()

  // Build the title using DOM methods + matchTextNodes to avoid innerHTML
  // with raw HTML strings (which can render as visible tags in some cases)
  const titleSpan = document.createElement("span")
  titleSpan.className = "h4"
  titleSpan.textContent = title
  for (const term of tokenizeTerm(session.term)) {
    matchTextNodes(titleSpan, term)
  }
  itemTile.appendChild(titleSpan)
  itemTile.appendChild(document.createElement("br"))

  if (!enablePreview) {
    const contentPreview = document.createElement("p")
    contentPreview.innerHTML = replaceEmojiConvertArrows(content)
    itemTile.appendChild(contentPreview)
  }

  // On mobile/tablet, embed a small card preview slice in each card. CSS hides
  // .card-preview above the tablet breakpoint; registerResizeHandler adds
  // previews to cards rendered at desktop width once the viewport narrows.
  if (enablePreview && window.innerWidth <= tabletBreakpoint) {
    addCardPreview(itemTile)
  }

  addCardListeners(itemTile)
  return itemTile
}

/**
 * Navigate to a URL and highlight/scroll to the search term on the destination
 * page. The term rides on SPA navigation options so the URL stays clean.
 *
 * @param href - The destination URL
 * @param searchTerm - The search term to highlight and scroll to
 */
export function navigateWithSearchTerm(href: string, searchTerm: string) {
  if (!searchTerm) {
    throw new Error("[navigateWithSearchTerm] No search term available for result card navigation")
  }

  hideSearch(null)
  // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
  void window.spaNavigate(new URL(href), { searchTerm })
}

/**
 * Per-field match score. compareMatchScore ranks lexicographically, so
 * any whole-word hit (in any field) outranks any substring-only hit, and
 * title > authors > content within each tier. Each entry is the length
 * of the longest matching pre-lowercased token.
 */
export type MatchScore = readonly [
  titleWordLen: number,
  authorsWordLen: number,
  contentWordLen: number,
  titleSubLen: number,
  authorsSubLen: number,
  contentSubLen: number,
]

// Cache the whole-word regex per token: `longestMatchedTokenLengths` runs for
// every scored document with the same token set. The regex is non-global, so
// `.test()` is stateless and safe to reuse.
const wholeWordRegexCache = new Map<string, RegExp>()

/** Whole-word regex for `token`, with Unicode-aware word boundaries. */
const getWholeWordRegex = (token: string): RegExp => {
  let regex = wholeWordRegexCache.get(token)
  if (!regex) {
    regex = new RegExp(`(?<![\\p{L}\\p{N}_])${RegExp.escape(token)}(?![\\p{L}\\p{N}_])`, "u")
    wholeWordRegexCache.set(token, regex)
  }
  return regex
}

/**
 * Returns [wholeWordLen, substringLen] — the length of the longest token
 * that matches the haystack as a whole word, and as any substring.
 * Tokens must be sorted longest-first; the first match in each category
 * wins. Word boundaries respect Unicode letters/digits so "rétable"
 * doesn't count as a whole-word match for "table".
 */
const longestMatchedTokenLengths = (
  lowercasedHaystack: string,
  lowercasedTokens: readonly string[],
): readonly [wholeWordLen: number, substringLen: number] => {
  let wholeWordLen = 0
  let substringLen = 0
  for (const token of lowercasedTokens) {
    if (!lowercasedHaystack.includes(token)) continue
    if (substringLen === 0) substringLen = token.length
    const wholeWordRe = getWholeWordRegex(token)
    if (wholeWordRe.test(lowercasedHaystack)) {
      wholeWordLen = token.length
      break
    }
  }
  return [wholeWordLen, substringLen]
}

/**
 * Score a document by the longest query token it contains, tiered by
 * whole-word vs substring match and by field. Caller must pass tokens
 * sorted longest-first (as tokenizeTerm returns them) and pre-lowercased.
 */
export const scoreDocByMatchDegree = (
  details: ContentDetails,
  lowercasedTokens: readonly string[],
): MatchScore => {
  const [titleWord, titleSub] = longestMatchedTokenLengths(
    details.title.toLowerCase(),
    lowercasedTokens,
  )
  const [authorsWord, authorsSub] = longestMatchedTokenLengths(
    details.authors.join(" ").toLowerCase(),
    lowercasedTokens,
  )
  const [contentWord, contentSub] = longestMatchedTokenLengths(
    details.content.toLowerCase(),
    lowercasedTokens,
  )
  return [titleWord, authorsWord, contentWord, titleSub, authorsSub, contentSub]
}

/**
 * Lexicographic comparator for MatchScore tuples, descending. Returns
 * a negative number when `a` should rank above `b`.
 */
export const compareMatchScore = (a: MatchScore, b: MatchScore): number => {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return b[i] - a[i]
  }
  return 0
}

/** Renders the result cards and selects the first one. */
/* istanbul ignore next */
function displayResults(finalResults: readonly Item[], resultsEl: HTMLElement): void {
  session.cardPreviewObserver?.disconnect()
  clearSelection()
  removeAllChildren(resultsEl)
  const searchBar = document.getElementById("search-bar")
  searchBar?.setAttribute("aria-expanded", finalResults.length > 0 ? "true" : "false")
  if (finalResults.length === 0) {
    resultsEl.innerHTML = `<a class="result-card no-match">
        <h3>No results</h3>
        <p>Try another search term?</p>
    </a>`
    getPreviewManager()?.clear()
    return
  }

  const enablePreview = isPreviewEnabled()
  resultsEl.append(...finalResults.map((result) => resultToHTML(result, enablePreview)))

  // focusCard sets aria-selected even when displayPreview returns early (preview disabled).
  const firstChild = resultsEl.firstElementChild as HTMLElement
  focusCard(firstChild, false)
  displayPreview(firstChild, false)
}

/**
 * Orders FlexSearch hits by degree of match, tiered by field: title hits
 * outrank authors hits outrank content hits, and within each tier a longer
 * matched token (e.g. the full phrase) outranks a shorter one. Array.sort is
 * stable (ES2019+), so ties keep the slug → title → authors → content order in
 * which the ids are collected.
 */
export function rankResults(
  term: string,
  searchResults: DefaultDocumentSearchResults,
  pages: SearchablePages,
): Item[] {
  const allIds = new Set(
    ["slug", "title", "authors", "content"].flatMap(
      (field) => searchResults.find((candidate) => candidate.field === field)?.result ?? [],
    ) as number[],
  )
  const slugs = Object.keys(pages) as FullSlug[]
  const lowercasedTokens = tokenizeTerm(term).map((token) => token.toLowerCase())

  return [...allIds]
    .map((id) => {
      const slug = slugs[id]
      const details = pages[slug]
      if (!details) {
        throw new Error(`[search] no ContentDetails for slug ${slug} (id ${id})`)
      }
      return { id, slug, details, score: scoreDocByMatchDegree(details, lowercasedTokens) }
    })
    .sort((a, b) => compareMatchScore(a.score, b.score))
    .map(({ id, slug, details }) => ({
      ...toItem(id, slug, details),
      content: match(term, details.content, true),
    }))
}

/** Runs a debounced query and shows its results, unless `signal` aborts first. */
/* istanbul ignore next */
async function onType(term: string, signal: AbortSignal): Promise<void> {
  const searchable = await initializeSearch()
  if (!searchable || signal.aborted) return

  const searchResults = (await searchable.fullText.searchAsync({
    query: term,
    limit: numSearchResults,
    index: ["title", "content", "slug", "authors"],
    suggest: false,
  })) as DefaultDocumentSearchResults
  if (signal.aborted) return

  const searchLayout = document.getElementById("search-layout")
  const results = document.getElementById("results-container")
  if (!searchLayout || !results) return

  session.term = term
  searchLayout.classList.toggle("display-results", term !== "")
  displayResults(rankResults(term, searchResults, searchable.pages), results)

  // Reading offsetHeight forces a synchronous reflow so WebKit paints the new
  // results before Playwright polls for visibility.
  // skipcq: JS-0098
  void results.offsetHeight
  session.ignoreMouseUntil = performance.now() + mouseFocusDelay
}

/** Entry point invoked from page scripts: subscribes search to SPA `nav` events. */
/* istanbul ignore next */
export function setupSearch(): void {
  document.addEventListener("nav", onNav)
}

/** The index entry for page `slug`, with its full content. */
function toItem(id: number, slug: FullSlug, details: ContentDetails): Item {
  return {
    id,
    slug,
    title: details.title,
    content: details.content,
    authors: details.authors.join(", "),
  }
}

/** Fetches every page's content and indexes it. */
async function buildSearchIndex(): Promise<SearchIndex> {
  // prefetchContentIndex fetches after page load; the loader injected by
  // renderPage.tsx caches the result and self-heals on tab refocus.
  const pages: SearchablePages | null = await getContentIndex()
  if (!pages) throw new Error("The content index is unavailable")

  const fullText = createSearchIndex()
  await Promise.all(
    Object.entries(pages).map(([slug, details], id) =>
      fullText.addAsync(id, toItem(id, slug as FullSlug, details)),
    ),
  )

  // Signal to tests that the index is ready. Unlike __searchHandlersReady,
  // this is never reset — the index persists across SPA navigations.
  window.__searchIndexReady = true
  document.dispatchEvent(new CustomEvent("search-index-ready", { detail: undefined }))
  return { fullText, pages }
}

/**
 * Returns the search index, building it on first use while the search bar shows
 * a loading message. Every caller shares one build. A failed build logs its
 * error and resolves to null, and the next call retries.
 */
export function initializeSearch(): Promise<SearchIndex | null> {
  searchIndex ??= (async () => {
    const searchBar = document.getElementById("search-bar") as HTMLInputElement | null
    searchBar?.setAttribute("placeholder", "Loading search...")
    try {
      return await buildSearchIndex()
    } catch (error) {
      console.error("Error initializing search:", error)
      searchIndex = null
      return null
    } finally {
      updatePlaceholder(searchBar)
      // Ensure focus is maintained (needed for non-Chromium browsers)
      searchBar?.focus()
    }
  })()
  return searchIndex
}
