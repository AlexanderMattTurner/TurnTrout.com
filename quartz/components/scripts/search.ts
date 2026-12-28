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
let index: InstanceType<typeof documentType> | null = null
let data: { [key: FullSlug]: ContentDetails } | undefined
let searchInitialized = false
let searchInitializing = false
let initializationPromise: Promise<void> | null = null

let currentSearchTerm = ""
let searchGeneration = 0
let searchTimer: number | undefined
let currentSlug: FullSlug
let searchListenerController: AbortController | null = null

let searchLayout: HTMLElement | null = null
let results: HTMLElement
let preview: HTMLDivElement | undefined
let previewManager: PreviewManager | null = null

let currentHover: HTMLElement | null = null
let ignoreMouseUntil = 0
// Tracks whether currentHover was set by keyboard navigation. When true,
// onMouseLeave should not clear currentHover (mobile Safari's .focus() on
// <a> elements can fire spurious mouseleave events).
let hoverSetByKeyboard = false

/** Whether the viewport was at mobile/tablet width on the last resize check. */
let wasMobileWidth = typeof window !== "undefined" && window.innerWidth <= tabletBreakpoint
/** Last width the card-preview rescroll ran at. */
let lastRescrollWidth = 0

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
 * LRU cache for fetched content. Bounded to avoid unbounded memory growth
 * during long-lived SPA sessions. The `Map` preserves insertion order, so
 * the "least recently used" entry is always the first key.
 */
const fetchContentCacheMaxEntries = 50
const fetchContentCache = new Map<FullSlug, Promise<FetchResult>>()

/* istanbul ignore next -- consumer (fetchContent) is browser-only and ignored */
function fetchContentCacheGet(slug: FullSlug): Promise<FetchResult> | undefined {
  const value = fetchContentCache.get(slug)
  if (value !== undefined) {
    // Refresh recency: delete and re-insert so this becomes the newest key
    fetchContentCache.delete(slug)
    fetchContentCache.set(slug, value)
  }
  return value
}

/* istanbul ignore next -- consumer (fetchContent) is browser-only and ignored */
function fetchContentCacheSet(slug: FullSlug, value: Promise<FetchResult>): void {
  if (fetchContentCache.has(slug)) {
    fetchContentCache.delete(slug)
  } else if (fetchContentCache.size >= fetchContentCacheMaxEntries) {
    const oldestKey = fetchContentCache.keys().next().value
    if (oldestKey !== undefined) {
      fetchContentCache.delete(oldestKey)
    }
  }
  fetchContentCache.set(slug, value)
}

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

  /**
   * Shows the preview for result card `el` (or hides the panel when `el` is
   * null), highlighting `term` and resolving links against `baseSlug`.
   */
  /* istanbul ignore next */
  public update(el: HTMLElement | null, term: string, baseSlug: FullSlug) {
    if (!el) {
      this.hide()
      return
    }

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
  const isFirstOpen = !searchInitialized && !searchInitializing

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
    updatePlaceholder(searchBar)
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

/** Invalidates any debounced or in-flight query. */
function cancelPendingQuery() {
  searchGeneration++
  window.clearTimeout(searchTimer)
  searchTimer = undefined
}

/** Cancels pending queries and forgets the term and hovered card. */
function resetSearchSession() {
  disconnectCardPreviews()
  cancelPendingQuery()
  currentSearchTerm = ""
  currentHover = null
  hoverSetByKeyboard = false
  ignoreMouseUntil = 0
}

/** Whether the search layout renders a page preview beside the results. */
/* istanbul ignore next */
function isPreviewEnabled(): boolean {
  return searchLayout?.dataset?.preview === "true"
}

/**
 * The element with this `id` in the search layout, created if absent. It is
 * already there when following an in-page link, which dispatches `nav` without
 * replacing the page.
 */
/* istanbul ignore next */
function findOrCreateInLayout(id: string): HTMLDivElement {
  const existing = searchLayout?.querySelector<HTMLDivElement>(`#${id}`)
  if (existing) return existing
  const created = document.createElement("div")
  created.id = id
  searchLayout?.appendChild(created)
  return created
}

/* istanbul ignore next */
function prevSibling(el: HTMLElement): HTMLElement | null {
  return el.previousElementSibling as HTMLElement | null
}

/* istanbul ignore next */
function nextSibling(el: HTMLElement): HTMLElement | null {
  return el.nextElementSibling as HTMLElement | null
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
  ignoreMouseUntil = performance.now() + mouseFocusDelay
  hoverSetByKeyboard = true
  displayPreview(target)
}

/**
 * The card `step` reaches from the hovered card, else from the focused card,
 * else the first result.
 */
/* istanbul ignore next */
function getNavigationTarget(step: (el: HTMLElement) => HTMLElement | null): HTMLElement | null {
  if (currentHover) {
    return step(currentHover)
  }
  // Keyboard navigation can move focus from the search bar onto a card.
  if (document.activeElement?.classList.contains("result-card")) {
    return step(document.activeElement as HTMLElement)
  }
  return firstResultCard()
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

  if (currentHover?.classList.contains("focus")) {
    currentHover.click()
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
    currentHover !== null

  switch (e.key) {
    case "Enter":
      openSelectedResult()
      break
    case "ArrowUp":
      e.preventDefault()
      if (canNavigate && currentHover) {
        focusAndPreview(prevSibling(currentHover))
      }
      break
    case "ArrowDown":
      e.preventDefault()
      if (canNavigate) {
        focusAndPreview(getNavigationTarget(nextSibling))
      }
      break
    case "Tab":
      e.preventDefault()
      if (canNavigate) {
        focusAndPreview(getNavigationTarget(e.shiftKey ? prevSibling : nextSibling))
      }
      break
    default:
      break
  }
}

/** Creates the results listbox (and the preview pane, if enabled) inside the search layout. */
/* istanbul ignore next */
function mountResultContainers(): void {
  results = findOrCreateInLayout("results-container")
  results.setAttribute("role", "listbox")
  results.setAttribute("aria-label", "Search results")

  if (isPreviewEnabled()) {
    preview = findOrCreateInLayout("preview-container")
  }
}

/** Debounces typing into queries and starts building the index on first focus. */
/* istanbul ignore next */
function registerSearchBarListeners(searchBar: HTMLInputElement, signal: AbortSignal): void {
  // Debounce typing independently of whether the browser schedules a paint.
  searchBar.addEventListener(
    "input",
    () => {
      cancelPendingQuery()
      const term = searchBar.value
      const generation = searchGeneration
      searchTimer = window.setTimeout(() => {
        searchTimer = undefined
        void onType(term, generation)
      }, debounceSearchDelay)
    },
    { signal },
  )
  searchBar.addEventListener(
    "focus",
    () => {
      if (!searchInitialized && !searchInitializing) {
        initializeSearch().catch((error) => {
          console.error("Failed to initialize search:", error)
        })
      }
    },
    { signal },
  )
}

/**
 * On resize, adds card previews when the viewport crosses into tablet width
 * and re-scrolls previews to their match, since content reflows with width.
 */
/* istanbul ignore next */
function registerResizeHandler(signal: AbortSignal): void {
  const debouncedResizeHandler = debounce(() => {
    handleResizeForCardPreviews()
    // No rAF needed — debounce already fires from within a rAF callback,
    // and reading offsetTop in scrollToFirstmatch forces a synchronous reflow
    previewManager?.scrollToFirstmatch()
    const width = window.innerWidth
    if (shouldRescrollCardPreviews(width, lastRescrollWidth)) {
      lastRescrollWidth = width
      rescrollCardPreviews()
    }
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
  searchListenerController?.abort()
  searchListenerController = new AbortController()
  const { signal } = searchListenerController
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
  searchLayout = document.getElementById("search-layout")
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

/** Fetches a page's previewable content and frontmatter, through the LRU cache. */
/* istanbul ignore next */
function fetchContent(slug: FullSlug): Promise<FetchResult> {
  const cached = fetchContentCacheGet(slug)
  if (cached !== undefined) return cached

  const fetchPromise = (async () => {
    const targetUrl = new URL(resolveSlug(slug, currentSlug).toString())
    const html = await fetchHTMLContent(targetUrl)
    return {
      content: processPreviewables(html, targetUrl),
      frontmatter: parseFrontmatter(html, slug),
    }
  })()

  fetchContentCacheSet(slug, fetchPromise)
  return fetchPromise
}

/** Marks `el` as the selected card (or clears the selection) and optionally focuses it. */
/* istanbul ignore next */
function focusCard(el: HTMLElement | null, keyboardFocus = true) {
  document.querySelectorAll(".result-card").forEach((card) => {
    card.classList.remove("focus")
    card.setAttribute("aria-selected", "false")
  })

  const searchBar = document.getElementById("search-bar")
  if (!el) {
    searchBar?.removeAttribute("aria-activedescendant")
    return
  }

  el.classList.add("focus")
  el.setAttribute("aria-selected", "true")
  currentHover = el
  searchBar?.setAttribute("aria-activedescendant", el.id)
  if (keyboardFocus) {
    el.focus()
  }
}

/** Selects card `el` and shows its page in the preview pane, when previews are enabled. */
/* istanbul ignore next */
function displayPreview(el: HTMLElement | null, keyboardFocus = true) {
  if (!isPreviewEnabled() || !preview) return

  previewManager ??= new PreviewManager(preview)
  focusCard(el, keyboardFocus)
  previewManager.update(el, currentSearchTerm, currentSlug)
}

/** IDs FlexSearch returned for `field`, in rank order. */
/* istanbul ignore next */
const getByField = (field: string, searchResults: DefaultDocumentSearchResults): number[] => {
  const fieldResult = searchResults.find((candidate) => candidate.field === field)
  return fieldResult ? ([...fieldResult.result] as number[]) : []
}

/** Scrolls a card preview so its best match sits a third of the way down. */
/* istanbul ignore next */
function scrollCardPreviewToMatch(cardPreview: HTMLElement): void {
  const target = findBestMatchToScrollTo(cardPreview)
  if (target) {
    scrollContainerToMatch(cardPreview, target, 1 / 3)
  }
}

/** Renders each card's preview when the card nears the visible part of the results. */
let cardPreviewObserver: IntersectionObserver | null = null

/* istanbul ignore next */
function getCardPreviewObserver(): IntersectionObserver {
  cardPreviewObserver ??= new IntersectionObserver(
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
  return cardPreviewObserver
}

/* istanbul ignore next */
function disconnectCardPreviews(): void {
  cardPreviewObserver?.disconnect()
  cardPreviewObserver = null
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
  // skipcq: JS-0098 -- void marks this fire-and-forget promise as intentionally unhandled
  void fetchContent(slug).then(({ content }) => {
    const article = document.createElement("article")
    article.classList.add("search-preview")
    article.appendChild(matchedFragment(content, currentSearchTerm))
    cardPreview.appendChild(article)
    // Wrap scrollable tables/equations so they get fade-gradient indicators
    wrapScrollables(cardPreview)

    // Wait for layout before scrolling to first match
    requestAnimationFrame(() => scrollCardPreviewToMatch(cardPreview))
  })
}

/**
 * Decide whether `rescrollCardPreviews` needs to run for a resize tick.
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

/**
 * When the viewport narrows from desktop to tablet width, adds card previews
 * to result cards that were rendered without them.
 */
/* istanbul ignore next */
function handleResizeForCardPreviews(): void {
  const isMobileNow = window.innerWidth <= tabletBreakpoint
  if (isMobileNow === wasMobileWidth) return
  wasMobileWidth = isMobileNow

  if (!isMobileNow || !isPreviewEnabled()) return

  document.querySelectorAll(".result-card:not(.no-match)").forEach((card) => {
    addCardPreview(card as HTMLElement)
  })
}

/** Re-scrolls every card preview to its match after a reflow. */
/* istanbul ignore next */
function rescrollCardPreviews(): void {
  document.querySelectorAll<HTMLElement>(".card-preview").forEach(scrollCardPreviewToMatch)
}

/** Wires a result card's hover, focus, and click handling. */
/* istanbul ignore next */
function addCardListeners(itemTile: HTMLAnchorElement): void {
  itemTile.addEventListener("mouseenter", (ev) => {
    if (performance.now() < ignoreMouseUntil) return
    if (!ev.currentTarget) return
    hoverSetByKeyboard = false
    displayPreview(ev.currentTarget as HTMLElement, false)
  })
  itemTile.addEventListener("mouseleave", () => {
    if (performance.now() < ignoreMouseUntil) return
    // Don't clear currentHover if it was set by keyboard navigation: mobile
    // browsers (especially Safari) fire spurious mouseleave events when .focus()
    // is called on an <a> element.
    if (hoverSetByKeyboard) return
    if (currentHover === itemTile) {
      currentHover = null
    }
  })
  itemTile.addEventListener("focus", () => focusCard(itemTile, false))
  itemTile.addEventListener("click", (event) => {
    event.preventDefault()
    navigateWithSearchTerm(itemTile.href, currentSearchTerm)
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
  for (const term of tokenizeTerm(currentSearchTerm)) {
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
  // .card-preview above the tablet breakpoint; handleResizeForCardPreviews adds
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
function displayResults(
  finalResults: Item[],
  resultsEl: HTMLElement,
  enablePreview: boolean,
): void {
  if (!resultsEl) return

  disconnectCardPreviews()
  removeAllChildren(resultsEl)
  const searchBar = document.getElementById("search-bar")
  searchBar?.setAttribute("aria-expanded", finalResults.length > 0 ? "true" : "false")
  if (finalResults.length === 0) {
    resultsEl.innerHTML = `<a class="result-card no-match">
        <h3>No results</h3>
        <p>Try another search term?</p>
    </a>`

    if (enablePreview && preview) {
      previewManager ??= new PreviewManager(preview)
      previewManager.clear()
    }
    return
  }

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
/* istanbul ignore next */
function rankResults(
  term: string,
  searchResults: DefaultDocumentSearchResults,
  docData: { [key: FullSlug]: ContentDetails },
): Item[] {
  const allIds = new Set([
    ...getByField("slug", searchResults),
    ...getByField("title", searchResults),
    ...getByField("authors", searchResults),
    ...getByField("content", searchResults),
  ])
  const idDataMap = Object.keys(docData) as FullSlug[]
  const lowercasedTokens = tokenizeTerm(term).map((t) => t.toLowerCase())

  return [...allIds]
    .map((id) => {
      const slug = idDataMap[id]
      const details = docData[slug]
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

/** Run a debounced query while its search session and input are still current. */
/* istanbul ignore next */
async function onType(term: string, generation: number): Promise<void> {
  if (!searchLayout || generation !== searchGeneration) return

  await initializeSearch()

  if (!index || generation !== searchGeneration) return

  const enablePreview = isPreviewEnabled()
  const searchResults = (await index.searchAsync({
    query: term,
    limit: numSearchResults,
    index: ["title", "content", "slug", "authors"],
    suggest: false,
  })) as DefaultDocumentSearchResults
  if (generation !== searchGeneration || !data) return

  const finalResults = rankResults(term, searchResults, data)

  currentSearchTerm = term
  searchLayout.classList.toggle("display-results", term !== "")
  displayResults(finalResults, results, enablePreview)

  // Reading offsetHeight forces a synchronous reflow so WebKit paints the new
  // results before Playwright polls for visibility.
  // skipcq: JS-0098
  void results.offsetHeight
  ignoreMouseUntil = performance.now() + mouseFocusDelay
}

/** Entry point invoked from page scripts: subscribes search to SPA `nav` events. */
/* istanbul ignore next */
export function setupSearch(): void {
  document.addEventListener("nav", onNav)
}

/** The index entry for page `slug`, with its full content. */
/* istanbul ignore next */
function toItem(id: number, slug: FullSlug, details: ContentDetails): Item {
  return {
    id,
    slug,
    title: details.title,
    content: details.content,
    authors: details.authors.join(", "),
  }
}

/**
 * Creates the index and fills it with every page in the content index. When
 * the content index is unavailable, leaves search uninitialized for a retry.
 */
/* istanbul ignore next */
async function buildIndex(): Promise<void> {
  const searchIndex = createSearchIndex()
  index = searchIndex

  // prefetchContentIndex fetches after page load; the loader injected by
  // renderPage.tsx caches the result and self-heals on tab refocus.
  // getContentIndex may not exist in unit tests.
  if (!data && typeof getContentIndex === "function") {
    data = await getContentIndex()
  }
  if (!data) {
    index = null
    console.error("Search data fetch returned null — will retry on next attempt")
    return
  }

  await Promise.all(
    Object.entries(data).map(([slug, details], id) =>
      searchIndex.addAsync(id, toItem(id, slug as FullSlug, details)),
    ),
  )

  searchInitialized = true
  // Signal to tests that the index is ready. Unlike __searchHandlersReady,
  // this is never reset — the index persists across SPA navigations.
  window.__searchIndexReady = true
  document.dispatchEvent(new CustomEvent("search-index-ready", { detail: undefined }))
}

/**
 * Builds the search index on first use, showing a loading placeholder
 * meanwhile. Concurrent callers share one build; a failed build leaves search
 * uninitialized so the next call retries.
 */
/* istanbul ignore next */
export async function initializeSearch(): Promise<void> {
  if (searchInitialized) return

  if (searchInitializing && initializationPromise) {
    await initializationPromise
    return
  }

  const searchBar = document.getElementById("search-bar") as HTMLInputElement | null
  if (!searchBar) {
    console.error("Can't locate the #search-bar element.")
    return
  }

  searchInitializing = true

  initializationPromise = (async () => {
    const originalPlaceholder = searchBar.placeholder
    searchBar.placeholder = "Loading search..."

    try {
      await buildIndex()
    } catch (error) {
      console.error("Error initializing search:", error)
      searchBar.placeholder = "Search failed to load."
      index = null
    } finally {
      searchInitializing = false

      if (originalPlaceholder) {
        searchBar.placeholder = originalPlaceholder
      }
      updatePlaceholder(searchBar)

      // Ensure focus is maintained (needed for non-Chromium browsers)
      searchBar.focus()
    }
  })()

  await initializationPromise
}

// Test hooks for module state

export function setSearchLayoutForTesting(layout: HTMLElement | null) {
  searchLayout = layout
}

export function getSearchStateForTesting() {
  return {
    searchInitialized,
    hasData: data !== undefined && data !== null,
    hasIndex: index !== null,
  }
}

export function resetSearchStateForTesting() {
  searchInitialized = false
  searchInitializing = false
  initializationPromise = null
  data = undefined
  index = null
}

export function setSearchInitializedForTesting(value: boolean) {
  searchInitialized = value
}
