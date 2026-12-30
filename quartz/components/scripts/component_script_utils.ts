/**
 * Delays calling `func` until `wait` ms pass with no further calls; each call
 * restarts the wait. Polls once per animation frame, so the call lands on a frame.
 *
 * Example:
 * const debouncedSearch = debounce(() => console.log("Searching..."), 500)
 */
export function debounce<Args extends unknown[], R>(
  func: (...args: Args) => R,
  wait: number,
): ((...args: Args) => void) & { cancel: () => void } {
  let frameId: number | null = null
  let lastCallTime = 0

  const debounced = (...args: Args) => {
    lastCallTime = performance.now()
    if (frameId !== null) {
      cancelAnimationFrame(frameId)
    }

    const checkTime = () => {
      if (performance.now() - lastCallTime < wait) {
        frameId = requestAnimationFrame(checkTime)
        return
      }
      frameId = null
      func(...args)
    }
    frameId = requestAnimationFrame(checkTime)
  }

  debounced.cancel = () => {
    console.debug("cancelling debounce")
    /* istanbul ignore next -- defensive null check for rAF cleanup */
    if (frameId !== null) {
      cancelAnimationFrame(frameId)
    }
    frameId = null
  }

  return debounced
}

/**
 * Runs `cb` on Escape or on a click landing directly on `outsideContainer`
 * (a modal's backdrop). Returns a function that removes both listeners.
 */
export function registerEscapeHandler(
  outsideContainer: HTMLElement | null,
  cb: () => void,
): () => void {
  if (!outsideContainer) return () => undefined

  function click(e: MouseEvent) {
    if (e.target !== outsideContainer) return
    e.preventDefault()
    cb()
  }

  function esc(e: KeyboardEvent) {
    if (e.key !== "Escape") return
    e.preventDefault()
    cb()
  }

  outsideContainer.addEventListener("click", click)
  window.addEventListener("keydown", esc)

  return () => {
    outsideContainer.removeEventListener("click", click)
    window.removeEventListener("keydown", esc)
  }
}

/** Detaches every child of `node`. */
export function removeAllChildren(node: HTMLElement) {
  while (node.firstChild) {
    node.removeChild(node.firstChild)
  }
}

// Icons for the copy buttons that setupCopyButton wires.
export const svgCopy =
  '<svg aria-hidden="true" height="16" viewBox="0 0 16 16" version="1.1" width="16" data-view-component="true"><path fill-rule="evenodd" d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 010 1.5h-1.5a.25.25 0 00-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 00.25-.25v-1.5a.75.75 0 011.5 0v1.5A1.75 1.75 0 019.25 16h-7.5A1.75 1.75 0 010 14.25v-7.5z"></path><path fill-rule="evenodd" d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0114.25 11h-7.5A1.75 1.75 0 015 9.25v-7.5zm1.75-.25a.25.25 0 00-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 00.25-.25v-7.5a.25.25 0 00-.25-.25h-7.5z"></path></svg>'
export const svgCheck =
  '<svg aria-hidden="true" height="16" viewBox="0 0 16 16" version="1.1" width="16" data-view-component="true"><path fill-rule="evenodd" fill="rgb(63, 185, 80)" d="M13.78 4.22a.75.75 0 010 1.06l-7.25 7.25a.75.75 0 01-1.06 0L2.22 9.28a.75.75 0 011.06-1.06L6 10.94l6.72-6.72a.75.75 0 011.06 0z"></path></svg>'

/** How long the copy button shows the checkmark before reverting to the copy icon. */
export const COPY_BUTTON_RESET_DELAY_MS = 2000

/**
 * Reconstructs a code block's source text for copying.
 *
 * `rehype-pretty-code` renders each source line as a grid-row `[data-line]`
 * span, and `innerText` over that layout adds a blank line between rows, so
 * join each row's text with one newline instead. This preserves every source
 * line, including intentional blank ones. (An empty source line renders as a
 * lone-space row and so copies back as a single space.)
 *
 * Falls back to the element's own text when the block has no `[data-line]` rows
 * (it did not pass through the syntax highlighter).
 */
export function getCodeBlockCopyText(codeBlock: HTMLElement): string {
  const lines = codeBlock.querySelectorAll("[data-line]")
  const sources = lines.length ? lines : [codeBlock]
  // NodeList/array `.join` coerces a null textContent to an empty string.
  return Array.from(sources, (line) => line.textContent).join("\n")
}

/**
 * Sets up a clipboard copy button with icon swap animation.
 * Shared between code block copy buttons and the punctilio demo.
 */
export function setupCopyButton(
  button: HTMLButtonElement,
  getText: () => string,
  options?: AddEventListenerOptions,
): void {
  button.innerHTML = svgCopy
  button.addEventListener(
    "click",
    () => {
      navigator.clipboard.writeText(getText()).then(
        () => {
          button.blur()
          button.innerHTML = svgCheck
          setTimeout(() => {
            button.innerHTML = svgCopy
          }, COPY_BUTTON_RESET_DELAY_MS)
        },
        (error) => console.error(error),
      )
    },
    options,
  )
}

/**
 * Adds stylesheets that `newHead` links but the document lacks (e.g. KaTeX CSS, emitted only on
 * pages with math). A new version of a stylesheet, which differs only in its query, replaces the
 * old one once it has loaded, so that the page always has styles.
 */
export function addMissingStylesheets(newHead: HTMLHeadElement): void {
  for (const link of newHead.querySelectorAll('link[rel="stylesheet"][href]')) {
    const href = link.getAttribute("href") as string
    const current = Array.from(document.head.querySelectorAll('link[rel="stylesheet"][href]'))
    if (current.some((sheet) => sheet.getAttribute("href") === href)) continue

    const added = link.cloneNode() as HTMLLinkElement
    const [path] = href.split("?")
    const outdated = current.filter((sheet) => sheet.getAttribute("href")?.split("?")[0] === path)
    if (outdated.length === 0) {
      document.head.appendChild(added)
      continue
    }
    added.addEventListener("load", () => outdated.forEach((sheet) => sheet.remove()), {
      once: true,
    })
    // Without the failed link, the next navigation tries again
    added.addEventListener("error", () => added.remove(), { once: true })
    outdated[outdated.length - 1].after(added)
  }
}
