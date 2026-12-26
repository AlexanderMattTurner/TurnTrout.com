import {
  TOC_DETECTION_BAND_FRACTION,
  TOC_DETECTION_ROOT_MARGIN,
  TOC_MANUAL_SCROLL_GRACE_MS,
} from "../constants"
import { scrollActiveTocLinkIntoView } from "./toc-autoscroll-utils"

let tocAbortController: AbortController | null = null

/** The fragment a TOC link points to. */
function slugOf(link: Element): string | undefined {
  return link.getAttribute("href")?.split("#")[1]
}

/** In the mobile TOC, a click on a list item's padding follows its link. */
function setupMobileTocClickDelegation(signal: AbortSignal): void {
  const mobileToc = document.getElementById("toc-content-mobile")
  if (!mobileToc) return

  mobileToc.addEventListener(
    "click",
    (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (target.tagName !== "LI") return
      target.querySelector<HTMLAnchorElement>(":scope > a")?.click()
    },
    { signal },
  )
}

/** The TOC title button returns to the top of the page. */
function setupTocTitleScrollToTop(signal: AbortSignal): void {
  const tocTitleButton = document.querySelector("#toc-title button")
  if (!tocTitleButton) return

  tocTitleButton.addEventListener(
    "click",
    () => {
      const url = new URL(window.location.pathname, window.location.origin)
      // skipcq: JS-0098 — fire-and-forget; void marks the intentionally floating promise
      void window.spaNavigate(url)
      window.scrollTo({ top: 0, behavior: "instant" })
    },
    { signal },
  )
}

/**
 * The last heading scrolled above the detection band — the fallback when no
 * heading sits in the band (e.g. on a fresh load scrolled partway down).
 */
function getActiveSectionByScroll(sections: readonly Element[]): string {
  const boundary = window.innerHeight * TOC_DETECTION_BAND_FRACTION
  let active = ""
  for (const section of sections) {
    if (section.getBoundingClientRect().top > boundary) break
    active = section.id
  }
  return active
}

/** The last visible section, else the last section scrolled past, else the first section. */
function resolveActiveSection(
  sections: readonly Element[],
  visibleSections: ReadonlySet<string>,
): string {
  for (let i = sections.length - 1; i >= 0; i--) {
    if (visibleSections.has(sections[i].id)) return sections[i].id
  }
  return getActiveSectionByScroll(sections) || sections[0].id
}

/** The article's h1 and h2 headings that the TOC links to, in document order. */
function linkedSections(navLinks: readonly HTMLAnchorElement[]): Element[] {
  const navLinkSlugs = new Set(navLinks.map(slugOf))
  return Array.from(
    document.querySelectorAll("#center-content article h1, #center-content article h2"),
  ).filter((section) => section.id && navLinkSlugs.has(section.id))
}

/** Returns a check for whether the reader scrolled `sidebar` by hand in the last moments. */
function watchManualScroll(sidebar: HTMLElement, signal: AbortSignal): () => boolean {
  let lastManualScroll = -Infinity
  const markManualScroll = () => {
    lastManualScroll = performance.now()
  }
  // Wheel or touch scrolling within the sidebar marks manual browsing; a
  // pointerdown on the sidebar itself (its scrollbar, not a link) covers
  // thumb-drags where the platform exposes a classic scrollbar.
  sidebar.addEventListener("wheel", markManualScroll, { passive: true, signal })
  sidebar.addEventListener("touchmove", markManualScroll, { passive: true, signal })
  sidebar.addEventListener(
    "pointerdown",
    (event) => {
      if (event.target === sidebar) markManualScroll()
    },
    { signal },
  )
  return () => performance.now() - lastManualScroll < TOC_MANUAL_SCROLL_GRACE_MS
}

/**
 * Returns a function that highlights the link to a section and scrolls the
 * sidebar to it, unless the reader just scrolled the sidebar by hand.
 */
function createTocHighlighter(
  navLinks: readonly HTMLAnchorElement[],
  signal: AbortSignal,
): (section: string) => void {
  const sidebar = document.getElementById("right-sidebar")
  const scrolledByHand = sidebar && watchManualScroll(sidebar, signal)
  let currentSection = ""
  // Instant only on the first update after a nav (nothing on screen to snap
  // from); a smooth glide thereafter.
  let behavior: ScrollBehavior = "instant"

  return (section) => {
    if (section === currentSection) return
    currentSection = section
    const activeIndex = navLinks.findIndex((link) => slugOf(link) === section)
    navLinks.forEach((link) => {
      link.classList.toggle("active", Boolean(section && slugOf(link) === section))
    })
    if (sidebar && !scrolledByHand?.() && activeIndex !== -1) {
      scrollActiveTocLinkIntoView(sidebar, navLinks, activeIndex, behavior)
    }
    behavior = "auto"
  }
}

/** Highlights the TOC link for the section in view. */
function setupTocActiveHighlighting(signal: AbortSignal): void {
  window.tocObserver?.disconnect()

  const navLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>("#toc-content a"))
  const sections = linkedSections(navLinks)
  if (sections.length === 0 || navLinks.length === 0) return

  const highlight = createTocHighlighter(navLinks, signal)
  const visibleSections = new Set<string>()
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          visibleSections.add(entry.target.id)
        } else {
          visibleSections.delete(entry.target.id)
        }
      })
      highlight(resolveActiveSection(sections, visibleSections))
    },
    { rootMargin: TOC_DETECTION_ROOT_MARGIN, threshold: 0 },
  )
  window.tocObserver = observer
  sections.forEach((section) => observer.observe(section))

  const hash = window.location.hash.slice(1)
  highlight(hash || resolveActiveSection(sections, visibleSections))
}

document.addEventListener("nav", () => {
  // Clicks landing before the listeners below are attached are dropped, so tests
  // gate their clicks on this flag.
  window.__tocHandlersReady = false

  tocAbortController?.abort()
  tocAbortController = new AbortController()
  const { signal } = tocAbortController

  setupMobileTocClickDelegation(signal)
  setupTocTitleScrollToTop(signal)
  setupTocActiveHighlighting(signal)

  window.__tocHandlersReady = true
})
