import { normalizeRelativeURLs } from "../../util/path"
import { CAN_TRIGGER_POPOVER_CLASS, popoverPadding, popoverRemovalDelayMs } from "../constants"
import { addMissingStylesheets } from "./component_script_utils"
import { modifyElementIds, renderHTMLContent } from "./content_renderer"

/** Footnote forward links, e.g. `#user-content-fn-1` or `#user-content-fn-some-name`. */
export const footnoteForwardRefRegex = /^#user-content-fn-(?<footnoteId>[\w-]+)$/
/** Footnote back-arrow links, which never get a popover. */
const footnoteBackRefRegex = /^#user-content-fnref-\d+$/

/** Navigation helper. Uses a mutable object so tests can spy on it (jsdom locks down window.location). */
export const navigation = {
  /* istanbul ignore next -- jsdom does not implement navigation */
  goTo(url: string): void {
    window.location.href = url
  },
}

export interface PopoverOptions {
  targetUrl: URL
  linkElement: HTMLLinkElement
  customFetch?: typeof fetch
}

/**
 * Clones a footnote's content for a popover: drops its back arrow, normalizes
 * links, suffixes ids with `-popover`, and strips nested popover triggers.
 */
function processFootnoteForPopover(
  footnoteElement: HTMLElement,
  html: Document,
  targetUrl: URL,
): DocumentFragment {
  const clonedFootnote = footnoteElement.cloneNode(true) as HTMLElement

  clonedFootnote.querySelector("[data-footnote-backref]")?.remove()

  const tempContainer = html.createElement("div")
  tempContainer.appendChild(clonedFootnote)

  normalizeRelativeURLs(tempContainer, targetUrl)

  // modifyElementIds only modifies descendants, so also modify the element's own ID
  /* istanbul ignore next -- footnotes always have IDs in practice */
  if (clonedFootnote.id) {
    clonedFootnote.id = `${clonedFootnote.id}-popover`
  }
  modifyElementIds([clonedFootnote], "-popover")

  // Prevent meta-popovers: strip popover triggers from links inside footnote content
  for (const link of clonedFootnote.querySelectorAll(`.${CAN_TRIGGER_POPOVER_CLASS}`)) {
    link.classList.remove(CAN_TRIGGER_POPOVER_CLASS)
  }

  // Extract the content from the <li> wrapper and return as a fragment
  const fragment = html.createDocumentFragment()
  while (clonedFootnote.firstChild) {
    fragment.appendChild(clonedFootnote.firstChild)
  }

  return fragment
}

/** Appends footnote `footnoteId` from the fetched page to the popover. */
function renderFootnoteContent(
  popoverInner: HTMLElement,
  html: Document,
  targetUrl: URL,
  footnoteId: string,
): void {
  const footnoteElement = html.getElementById(`user-content-fn-${footnoteId}`)
  if (!footnoteElement) {
    throw new Error(`Footnote element not found: user-content-fn-${footnoteId}`)
  }
  popoverInner.appendChild(processFootnoteForPopover(footnoteElement, html, targetUrl))
}

/** The close button for click-opened footnote popovers. */
function createCloseButton(): HTMLButtonElement {
  const closeBtn = document.createElement("button")
  closeBtn.classList.add("popover-close")
  closeBtn.setAttribute("aria-label", "Close footnote")
  closeBtn.setAttribute("type", "button")
  closeBtn.textContent = "\u00d7" // × multiplication sign
  return closeBtn
}

/**
 * Fetches the link target and builds its popover: the footnote alone for
 * footnote links, otherwise the whole page.
 */
export async function createPopover(options: PopoverOptions): Promise<HTMLElement> {
  const { targetUrl, linkElement, customFetch = fetch } = options
  const href = linkElement.getAttribute("href") || ""
  if (footnoteBackRefRegex.test(href)) {
    throw new Error("Footnote back arrow links are not supported for popovers")
  }

  const popoverElement = document.createElement("div")
  popoverElement.classList.add("popover")
  const popoverInner = document.createElement("div")
  popoverInner.classList.add("popover-inner")
  popoverElement.appendChild(popoverInner)

  const response = await fetchWithMetaRedirect(targetUrl, customFetch)
  if (!response.ok) {
    throw new Error(`HTTP error! status: ${response.status}`)
  }

  const html = new DOMParser().parseFromString(await response.text(), "text/html")
  addMissingStylesheets(html.head)

  const footnoteId = href.match(footnoteForwardRefRegex)?.groups?.footnoteId
  if (footnoteId === undefined) {
    renderHTMLContent(popoverInner, html, { targetUrl, idSuffix: "-popover" })
    return popoverElement
  }

  renderFootnoteContent(popoverInner, html, targetUrl, footnoteId)
  popoverElement.classList.add("footnote-popover")
  // Appended to the outer .popover so it doesn't scroll with .popover-inner content
  popoverElement.appendChild(createCloseButton())
  return popoverElement
}

/** A fresh response carrying `html`, for a body that has already been read. */
function rebuildResponse(html: string, response: Response): Response {
  return new Response(html, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  })
}

/** Fetches `url`, following up to `maxRedirects` same-origin HTML meta refreshes. */
export async function fetchWithMetaRedirect(
  url: URL,
  customFetch: typeof fetch = fetch,
  maxRedirects = 3,
): Promise<Response> {
  const initialOrigin = url.origin
  let currentUrl = url
  let redirectCount = 0

  while (redirectCount < maxRedirects) {
    const response = await customFetch(currentUrl.toString())

    const contentType = response.headers.get("Content-Type")
    if (!response.ok || !contentType?.includes("text/html")) {
      return response
    }

    const html = await response.text()
    const metaRefresh = html.match(/<meta[^>]*?http-equiv=["']?refresh[^>]*>/i)

    if (!metaRefresh) {
      return rebuildResponse(html, response)
    }

    // Extract URL from content="[timeout]; url=[url]"
    const urlMatch = metaRefresh[0].match(/url=(?<url>.*?)["'\s>]/i)
    if (!urlMatch?.groups) {
      return response
    }

    const nextUrl = new URL(urlMatch.groups.url, currentUrl)
    // The caller injects this HTML into the live page, so never follow a
    // meta refresh off-origin; return the same-origin page already fetched.
    if (nextUrl.origin !== initialOrigin) {
      return rebuildResponse(html, response)
    }
    currentUrl = nextUrl
    redirectCount++
  }

  throw new Error(`Maximum number of redirects (${maxRedirects}) exceeded`)
}

/** Left edge placing the popover beside the link, clamped to the viewport. */
export function computeLeft(linkRect: DOMRect, popoverWidth: number): number {
  const initialLeft = linkRect.left - popoverWidth - popoverPadding

  // Ensure the popover doesn't go off the left or right edge of the screen
  const maxLeft = window.innerWidth - popoverWidth - popoverPadding
  const minLeft = popoverPadding

  return Math.max(minLeft, Math.min(initialLeft, maxLeft))
}

/** Top edge centering the popover on the link, clamped to the viewport. */
export function computeTop(linkRect: DOMRect, popoverHeight: number): number {
  const initialTop = 0.5 * (linkRect.top + linkRect.bottom) - 0.5 * popoverHeight + window.scrollY

  // Ensure the popover doesn't go off the top or bottom of the screen
  const minTop = window.scrollY + popoverPadding
  const maxTop = window.scrollY + window.innerHeight - popoverHeight - popoverPadding

  return Math.max(minTop, Math.min(initialTop, maxTop))
}

/** Absolutely positions the popover beside its link. */
export function setPopoverPosition(
  popoverElement: HTMLElement,
  linkElement: HTMLLinkElement,
): void {
  const linkRect = linkElement.getBoundingClientRect()
  const popoverWidth = popoverElement.offsetWidth
  const popoverHeight = popoverElement.offsetHeight

  const left = computeLeft(linkRect, popoverWidth)
  const top = computeTop(linkRect, popoverHeight)

  Object.assign(popoverElement.style, {
    position: "absolute",
    left: `${left}px`,
    top: `${top}px`,
  })
}

/**
 * Wires click navigation and hover-driven dismissal to a popover. `onRemove`
 * runs once the popover leaves the DOM. Returns a cleanup function.
 */
export function attachPopoverEventListeners(
  popoverElement: HTMLElement,
  linkElement: HTMLLinkElement,
  onRemove: () => void,
): () => void {
  const isFootnote = popoverElement.classList.contains("footnote-popover")
  const controller = new AbortController()

  popoverElement.addEventListener(
    "click",
    (e) => {
      const clickedLink = (e.target as HTMLElement).closest("a")
      if (clickedLink instanceof HTMLAnchorElement) {
        navigation.goTo(clickedLink.href)
      } else if (!isFootnote) {
        // Footnote popovers are readable text; only non-footnote popovers
        // navigate to the link target when the body is clicked.
        navigation.goTo(linkElement.href)
      }
    },
    { signal: controller.signal },
  )

  // Footnote popovers are click-only: opened by clicking the footnote ref,
  // dismissed by clicking outside, pressing Escape, or clicking the close
  // button. They don't need hover tracking.
  if (!isFootnote) {
    removeWhenHoverLeaves(popoverElement, linkElement, onRemove, controller.signal)
  }

  return () => {
    controller.abort()
    popoverElement.remove()
    onRemove()
  }
}

/** Calls `onEnter` and `onLeave` as the pointer enters and leaves `element`. */
function onHoverChange(
  element: HTMLElement,
  onEnter: () => void,
  onLeave: () => void,
  signal: AbortSignal,
): void {
  element.addEventListener("mouseenter", onEnter, { signal })
  element.addEventListener("mouseleave", onLeave, { signal })
}

/**
 * Shows the popover while the pointer is on its link, and removes it once the
 * pointer has been off both link and popover for `popoverRemovalDelayMs`.
 * Pinned popovers stay. Aborting `signal` detaches everything.
 */
function removeWhenHoverLeaves(
  popoverElement: HTMLElement,
  linkElement: HTMLLinkElement,
  onRemove: () => void,
  signal: AbortSignal,
): void {
  let isMouseOverLink = false
  let isMouseOverPopover = false
  let pendingRemovalTimer: ReturnType<typeof setTimeout> | undefined

  const scheduleRemoval = () => {
    if (popoverElement.dataset.pinned) return
    clearTimeout(pendingRemovalTimer)
    pendingRemovalTimer = setTimeout(() => {
      if (isMouseOverLink || isMouseOverPopover) return
      popoverElement.classList.remove("popover-visible")
      popoverElement.remove()
      onRemove()
    }, popoverRemovalDelayMs)
  }
  signal.addEventListener("abort", () => clearTimeout(pendingRemovalTimer), { once: true })

  onHoverChange(
    linkElement,
    () => {
      isMouseOverLink = true
      popoverElement.classList.add("popover-visible")
    },
    () => {
      isMouseOverLink = false
      scheduleRemoval()
    },
    signal,
  )
  onHoverChange(
    popoverElement,
    () => {
      isMouseOverPopover = true
    },
    () => {
      isMouseOverPopover = false
      scheduleRemoval()
    },
    signal,
  )
}

/** Prefixes `_` to a `#` id that starts with a digit, making it a valid selector. */
export function escapeLeadingIdNumber(text: string): string {
  return text.replace(/#(?<id>\d+)/, "#_$<id>")
}

export const focusableSelector =
  'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"]), input, select, textarea'

/**
 * Returns focusable descendants of the popover, excluding any with
 * `display:none` or `visibility:hidden`.
 */
export function getVisibleFocusable(popoverElement: HTMLElement): HTMLElement[] {
  return [...popoverElement.querySelectorAll<HTMLElement>(focusableSelector)].filter((el) => {
    if (el.offsetParent === null) return false // fast path: handles display:none
    return getComputedStyle(el).visibility !== "hidden"
  })
}

/**
 * Traps keyboard focus within a popover element for pinned (click-opened)
 * popovers. Cycles focus between the first and last focusable descendants
 * so Tab/Shift+Tab wrap around instead of moving into the underlying page.
 * Returns a cleanup function to remove the event listener.
 */
export function trapFocusInPopover(popoverElement: HTMLElement): () => void {
  const handleKeydown = (e: KeyboardEvent) => {
    if (e.key !== "Tab") return

    const focusableElements = getVisibleFocusable(popoverElement)
    if (focusableElements.length === 0) return

    const first = focusableElements[0]
    const last = focusableElements[focusableElements.length - 1]

    const [edge, wrapTo] = e.shiftKey ? [first, last] : [last, first]
    if (document.activeElement !== edge) return
    e.preventDefault()
    wrapTo.focus()
  }

  document.addEventListener("keydown", handleKeydown)
  return () => document.removeEventListener("keydown", handleKeydown)
}
