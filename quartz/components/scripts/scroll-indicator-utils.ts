interface ScrollableEntry {
  readonly wrapper: HTMLElement
  readonly scrollable: HTMLElement
}

interface HorizontalScrollState {
  readonly canScrollLeft: boolean
  readonly canScrollRight: boolean
}

function measureHorizontalScroll(scrollable: HTMLElement): HorizontalScrollState {
  const { scrollLeft, scrollWidth, clientWidth } = scrollable
  const overflows = scrollWidth > clientWidth
  return {
    canScrollLeft: overflows && scrollLeft > 1,
    canScrollRight: overflows && scrollLeft + clientWidth < scrollWidth - 1,
  }
}

function applyHorizontalScroll(wrapper: HTMLElement, state: HorizontalScrollState): void {
  wrapper.classList.toggle("can-scroll-left", state.canScrollLeft)
  wrapper.classList.toggle("can-scroll-right", state.canScrollRight)
}

/**
 * Measures every entry before writing any class. Interleaving a layout read
 * with a class write per element forces one synchronous reflow per element,
 * which blocks the main thread for seconds on pages with many tables/equations.
 */
function updateAll(entries: readonly ScrollableEntry[]): void {
  const states = entries.map(({ scrollable }) => measureHorizontalScroll(scrollable))
  entries.forEach(({ wrapper }, i) => applyHorizontalScroll(wrapper, states[i]))
}

/**
 * Keeps `element`'s can-scroll-up/down classes in step with how far it can
 * still scroll vertically. Returns the resize observer.
 */
export function attachVerticalScrollIndicator(
  element: HTMLElement,
  signal?: AbortSignal,
): ResizeObserver {
  const update = () => {
    const { scrollTop, scrollHeight, clientHeight } = element
    const overflows = scrollHeight > clientHeight
    element.classList.toggle("can-scroll-up", overflows && scrollTop > 1)
    element.classList.toggle(
      "can-scroll-down",
      overflows && scrollTop + clientHeight < scrollHeight - 1,
    )
  }

  element.addEventListener("scroll", update, { passive: true, signal })
  const observer = new ResizeObserver(update)
  observer.observe(element)
  update()
  return observer
}

/**
 * Wraps each scrollable in a `.scroll-indicator` and keeps its edge-shadow
 * classes current. All wrapping happens before any measuring, and one shared
 * observer serves every element, so the cost is a single layout pass.
 */
export function wrapScrollables(container: HTMLElement, signal?: AbortSignal): ResizeObserver[] {
  const entries: ScrollableEntry[] = []
  for (const scrollable of container.querySelectorAll<HTMLElement>(
    ".table-container, .katex-display",
  )) {
    const parent = scrollable.parentElement
    if (!parent) continue

    // Already wrapped (e.g. cloned from server-rendered HTML) — just re-attach listeners
    if (parent.classList.contains("scroll-indicator")) {
      entries.push({ wrapper: parent, scrollable })
      continue
    }

    const wrapper = document.createElement("div")
    wrapper.className = "scroll-indicator"
    parent.insertBefore(wrapper, scrollable)
    wrapper.appendChild(scrollable)
    entries.push({ wrapper, scrollable })
  }
  if (entries.length === 0) return []

  const observer = new ResizeObserver(() => updateAll(entries))
  for (const { wrapper, scrollable } of entries) {
    scrollable.addEventListener(
      "scroll",
      () => applyHorizontalScroll(wrapper, measureHorizontalScroll(scrollable)),
      { passive: true, signal },
    )
    observer.observe(scrollable)
  }
  updateAll(entries)
  return [observer]
}
