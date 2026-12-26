function attachScrollListeners(
  wrapper: HTMLElement,
  scrollable: HTMLElement,
  signal?: AbortSignal,
): ResizeObserver {
  const update = () => {
    const { scrollLeft, scrollWidth, clientWidth } = scrollable
    const overflows = scrollWidth > clientWidth
    wrapper.classList.toggle("can-scroll-left", overflows && scrollLeft > 1)
    wrapper.classList.toggle(
      "can-scroll-right",
      overflows && scrollLeft + clientWidth < scrollWidth - 1,
    )
  }

  scrollable.addEventListener("scroll", update, { passive: true, signal })
  const observer = new ResizeObserver(update)
  observer.observe(scrollable)
  update()
  return observer
}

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

export function wrapScrollables(container: HTMLElement, signal?: AbortSignal): ResizeObserver[] {
  const wrapped: { wrapper: HTMLElement; scrollable: HTMLElement }[] = []
  for (const scrollable of container.querySelectorAll<HTMLElement>(
    ".table-container, .katex-display",
  )) {
    const parent = scrollable.parentElement
    if (!parent) continue

    // Already wrapped (e.g. cloned from server-rendered HTML) — just re-attach listeners
    if (parent.classList.contains("scroll-indicator")) {
      wrapped.push({ wrapper: parent, scrollable })
      continue
    }

    const wrapper = document.createElement("div")
    wrapper.className = "scroll-indicator"
    parent.insertBefore(wrapper, scrollable)
    wrapper.appendChild(scrollable)
    wrapped.push({ wrapper, scrollable })
  }

  // Attaching measures the element, which lays out the page if the DOM changed
  // since the last measurement, so every wrapper goes in before the first one.
  return wrapped.map(({ wrapper, scrollable }) =>
    attachScrollListeners(wrapper, scrollable, signal),
  )
}
