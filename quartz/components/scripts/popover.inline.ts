import { CAN_TRIGGER_POPOVER_CLASS, popoverRemovalDelayMs, popoverScrollOffset } from "../constants"
import {
  attachPopoverEventListeners,
  createPopover,
  escapeLeadingIdNumber,
  focusableSelector,
  footnoteForwardRefRegex,
  setPopoverPosition,
  trapFocusInPopover,
} from "./popover_helpers"
import { wrapScrollables } from "./scroll-indicator-utils"
import { markWideInlinesOnResize } from "./wide-inline"

// Safari fires spurious mouseenter events when SPA navigation morphs the DOM
// under a stationary cursor, so hover popovers wait for a real mousemove.
let mouseMovedSinceNav = true
// Holds the current page's listeners; aborted on each navigation.
let linkListenerController: AbortController | null = null
// Closes the open popover, if there is one.
let activePopoverRemover: (() => void) | null = null
// Runs from hovering a link until its popover starts loading.
let pendingPopoverTimer: number | null = null
// Aborted to cancel in-flight async popover creation. A fresh controller is
// installed synchronously at the start of each showPopover call, so a stale
// call's signal is already aborted by the time its fetch resolves and it
// discards its result.
let popoverFetchController: AbortController | null = null

function removeActivePopover(): void {
  activePopoverRemover?.()
}

function clearPendingPopoverTimer(): void {
  if (pendingPopoverTimer) {
    clearTimeout(pendingPopoverTimer)
    pendingPopoverTimer = null
  }
}

/** Abandons a popover that is waiting out its hover delay or still loading. */
function cancelPendingPopover(): void {
  clearPendingPopoverTimer()
  popoverFetchController?.abort()
}

function currentPopover(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".popover")
}

function isPopoverOpenFor(link: HTMLLinkElement): boolean {
  return currentPopover()?.dataset.linkHref === link.href
}

/** Traps focus in a pinned popover and moves focus to its close button or first focusable element. */
function focusPinnedPopover(popoverElement: HTMLElement): () => void {
  const removeFocusTrap = trapFocusInPopover(popoverElement)
  const initialFocus =
    popoverElement.querySelector<HTMLElement>(".popover-close") ??
    popoverElement.querySelector<HTMLElement>(focusableSelector)
  if (initialFocus) {
    // The popover opens by pointer, so this programmatic focus must not paint
    // a `:focus-visible` ring (WebKit resolves one non-deterministically)
    // until the user navigates by keyboard.
    popoverElement.classList.add("suppress-focus-ring")
    popoverElement.addEventListener(
      "keydown",
      () => popoverElement.classList.remove("suppress-focus-ring"),
      { once: true },
    )
    initialFocus.focus()
  }
  return removeFocusTrap
}

/** Scrolls the popover's inner container to the element the link's hash targets. */
function scrollPopoverToHash(popoverElement: HTMLElement, hash: string): void {
  if (hash === "") return

  const heading = popoverElement.querySelector<HTMLElement>(
    escapeLeadingIdNumber(`${hash}-popover`),
  )
  if (!heading) return

  const popoverInner = popoverElement.querySelector<HTMLElement>(".popover-inner")
  popoverInner?.scroll({ top: heading.offsetTop - popoverScrollOffset, behavior: "instant" })
}

/** Keeps the popover beside its link and its wide content scrollable until `signal` aborts. */
function maintainPopoverLayout(
  popoverElement: HTMLElement,
  link: HTMLLinkElement,
  signal: AbortSignal,
): void {
  const scrollObservers = wrapScrollables(popoverElement)
  // Popovers are narrower than the article, so their wide boxes are measured anew.
  const stopMarkingWideInlines = markWideInlinesOnResize(popoverElement)
  signal.addEventListener("abort", () => {
    for (const observer of scrollObservers) observer.disconnect()
    stopMarkingWideInlines()
  })

  const updatePosition = () => setPopoverPosition(popoverElement, link)
  updatePosition()
  window.addEventListener("resize", updatePosition, { signal })
}

/** Adds a created popover to the page and wires up its dismissal and, when pinned, its focus. */
function mountPopover(
  popoverElement: HTMLElement,
  link: HTMLLinkElement,
  parent: HTMLElement,
  pinned: boolean,
): void {
  // Read by the click toggle to detect whether this link's popover is already open.
  popoverElement.dataset.linkHref = link.href
  if (pinned) popoverElement.dataset.pinned = "true"
  parent.prepend(popoverElement)

  const controller = new AbortController()
  const { signal } = controller
  maintainPopoverLayout(popoverElement, link, signal)

  let removeFocusTrap: (() => void) | null = null
  activePopoverRemover = attachPopoverEventListeners(popoverElement, link, () => {
    activePopoverRemover = null
    controller.abort()
    removeFocusTrap?.()
    // Return focus to the link that triggered a pinned popover
    if (pinned) link.focus()
  })
  // Hover popovers are ephemeral and close on scroll; pinned ones persist.
  if (!pinned) window.addEventListener("scroll", removeActivePopover, { passive: true, signal })

  // skipcq: JS-0098 - Force reflow so the browser commits the initial hidden
  // state before the drop-in animation class is added.
  void popoverElement.offsetWidth
  popoverElement.classList.add("popover-visible")

  popoverElement.querySelector(".popover-close")?.addEventListener("click", (event) => {
    event.stopPropagation()
    removeActivePopover()
  })

  if (pinned) removeFocusTrap = focusPinnedPopover(popoverElement)
}

/**
 * Fetches and shows the popover for a link, unless a newer request supersedes
 * this one. A pinned popover persists until closed via X, Escape, or a click;
 * others follow the pointer.
 */
async function showPopover(link: HTMLLinkElement, { pinned }: { pinned: boolean }): Promise<void> {
  const parentOfPopover = document.getElementById("site-root")
  if (!parentOfPopover || link.dataset.noPopover === "true") return

  popoverFetchController?.abort()
  popoverFetchController = new AbortController()
  const { signal } = popoverFetchController

  const targetUrl = new URL(link.href)
  const { hash } = targetUrl
  targetUrl.hash = ""
  targetUrl.search = ""

  const popoverElement = await createPopover({ targetUrl, linkElement: link })
  if (signal.aborted) return

  // Hover popovers are dismissed by mouseleave on the link or the popover, so
  // they must only attach while the pointer is still over the link; otherwise
  // they have no dismissal path.
  if (!pinned && !link.matches(":hover")) return

  mountPopover(popoverElement, link, parentOfPopover, pinned)
  scrollPopoverToHash(popoverElement, hash)
}

/** Shows a link's popover after a hover delay; leaving the link cancels it at every stage. */
function attachHoverListeners(link: HTMLLinkElement, signal: AbortSignal): void {
  const showAfterDelay = () => {
    pendingPopoverTimer = null
    // Checked when the timer fires because mousemove can arrive slightly after
    // mouseenter when the pointer teleports to an element. A hover never
    // replaces a pinned popover.
    if (!mouseMovedSinceNav || currentPopover()?.dataset.pinned) return

    removeActivePopover()
    // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
    void showPopover(link, { pinned: false })
  }

  const handleMouseEnter = () => {
    clearPendingPopoverTimer()
    if (isPopoverOpenFor(link)) return
    // The show delay matches the removal delay, so moving between links swaps popovers in step.
    pendingPopoverTimer = window.setTimeout(showAfterDelay, popoverRemovalDelayMs)
  }

  link.addEventListener("mouseenter", handleMouseEnter, { signal })
  // The post-await `:hover` check in showPopover can read stale hover state when
  // the fetch resolves in the same frame as the leave, so leaving also aborts any
  // in-flight creation.
  link.addEventListener("mouseleave", cancelPendingPopover, { signal })
}

/** Clicking a footnote reference toggles a pinned popover for it. */
function attachFootnoteClickToggle(link: HTMLLinkElement, signal: AbortSignal): void {
  link.addEventListener(
    "click",
    (event: MouseEvent) => {
      event.preventDefault()
      // Keeps the SPA router's document-level click handler from navigating to
      // the hash (which scrolls the page and dispatches a nav event that cleans
      // up the popover), and the click-outside handler from closing the popover
      // immediately.
      event.stopPropagation()

      const wasOpen = isPopoverOpenFor(link)
      removeActivePopover()
      if (wasOpen) return

      // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
      void showPopover(link, { pinned: true })
    },
    { signal },
  )
}

/** Escape closes a pinned popover; a click outside closes a footnote popover. */
function attachDismissalListeners(signal: AbortSignal): void {
  document.addEventListener(
    "keydown",
    (event: KeyboardEvent) => {
      if (event.key === "Escape" && currentPopover()?.dataset.pinned) {
        removeActivePopover()
      }
    },
    { signal },
  )

  document.addEventListener(
    "click",
    (event: MouseEvent) => {
      const popover = document.querySelector(".popover.footnote-popover")
      if (popover && !popover.contains(event.target as Node)) {
        removeActivePopover()
      }
    },
    { signal },
  )
}

document.addEventListener("nav", () => {
  // A popover still loading would otherwise attach to the new page, orphaned.
  removeActivePopover()
  cancelPendingPopover()

  mouseMovedSinceNav = false
  document.addEventListener(
    "mousemove",
    () => {
      mouseMovedSinceNav = true
    },
    { once: true },
  )

  // Elements morphed in place keep their listeners, so the previous batch is aborted.
  linkListenerController?.abort()
  linkListenerController = new AbortController()
  const { signal } = linkListenerController

  attachDismissalListeners(signal)

  const links = [...document.getElementsByClassName(CAN_TRIGGER_POPOVER_CLASS)] as HTMLLinkElement[]
  for (const link of links) {
    // Footnote links are click-only.
    if (footnoteForwardRefRegex.test(link.getAttribute("href") || "")) {
      attachFootnoteClickToggle(link, signal)
    } else {
      attachHoverListeners(link, signal)
    }
  }

  // Hover listeners attach on `nav`, which fires after `domcontentloaded`, so
  // a pointer that arrives earlier lands on an unwired link. The marker gives
  // that readiness a state to observe.
  document.body.dataset.popoverListeners = "attached"
})
