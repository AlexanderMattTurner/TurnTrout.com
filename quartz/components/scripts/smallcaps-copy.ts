/**
 * Fixes clipboard content for small caps text.
 *
 * Small caps are rendered by lowercasing the text and applying CSS font-variant-caps,
 * so a plain copy yields lowercase text. On copy/cut, this module restores the text of
 * `.small-caps` elements from their `data-original-text` attribute (set by the smallcaps
 * transform), falling back to uppercasing when the attribute is missing.
 */

/** Uppercases every text node under `element`. */
function uppercaseAllText(element: Element): void {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let textNode = walker.nextNode() as Text | null
  while (textNode) {
    textNode.textContent = (textNode.textContent as string).toUpperCase()
    textNode = walker.nextNode() as Text | null
  }
}

/** Restores one small-caps element's text from `data-original-text`, else uppercases it. */
function restoreOriginalText(el: Element): void {
  const originalText = el.getAttribute("data-original-text")
  if (originalText) {
    el.textContent = originalText
  } else {
    uppercaseAllText(el)
  }
}

/** Restores every small-caps element under `root`, in place. */
function restoreAllSmallCaps(root: Document | Element): void {
  for (const el of root.querySelectorAll(".small-caps")) {
    restoreOriginalText(el)
  }
}

/** Restores original text within small-caps elements in an HTML string. */
export function restoreSmallCapsInHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html")
  restoreAllSmallCaps(doc)
  return doc.body.innerHTML
}

/**
 * Restores a selection that lies entirely inside one small-caps element, whose
 * cloned contents therefore hold no `.small-caps` element. Maps the selected
 * characters onto `data-original-text` by position, or uppercases them when the
 * attribute is missing.
 */
function restoreWithinSmallCaps(smallCapsAncestor: Element, selected: HTMLElement): void {
  const originalText = smallCapsAncestor.getAttribute("data-original-text")
  if (!originalText) {
    uppercaseAllText(selected)
    return
  }

  // indexOf always succeeds: the selected text was cloned from within the element.
  const fullText = smallCapsAncestor.textContent
  const selectedText = selected.textContent
  /* istanbul ignore next -- requires specific partial DOM selection state */
  if (fullText && selectedText) {
    const startIdx = fullText.indexOf(selectedText)
    selected.textContent = originalText.slice(startIdx, startIdx + selectedText.length)
  }
}

/** Handles copy/cut events to fix small caps text. */
export function handleSmallCapsCopy(event: ClipboardEvent): void {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed) return

  const range = selection.getRangeAt(0)
  const container = range.commonAncestorContainer
  const containerEl =
    container.nodeType === Node.ELEMENT_NODE ? (container as Element) : container.parentElement
  const smallCapsAncestor = containerEl?.closest(".small-caps")

  const selected = document.createElement("div")
  selected.appendChild(range.cloneContents())

  let html: string
  if (smallCapsAncestor) {
    restoreWithinSmallCaps(smallCapsAncestor, selected)
    html = selected.innerHTML
  } else {
    if (selected.querySelector(".small-caps") === null) return
    html = restoreSmallCapsInHtml(selected.innerHTML)
    restoreAllSmallCaps(selected)
  }

  event.preventDefault()
  event.clipboardData?.setData("text/plain", String(selected.textContent))
  event.clipboardData?.setData("text/html", html)
}

/** Initialize copy and cut event listeners. */
export function initSmallCapsCopy(): void {
  document.addEventListener("copy", handleSmallCapsCopy)
  document.addEventListener("cut", handleSmallCapsCopy)
}
