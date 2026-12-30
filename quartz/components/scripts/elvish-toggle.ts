/** Switches Elvish passages between Tengwar and their English translation on click or key press. */

/** CSS fallback for readers without JavaScript: shows both Tengwar and translation. */
export const ELVISH_NOSCRIPT_CSS = `
  .elvish { cursor: default; text-decoration: none; }
  .elvish .elvish-tengwar::after { content: " — "; }
  .elvish .elvish-translation { display: inline !important; font-family: var(--font-main); }
`

/** Toggles the show-translation class and syncs aria-pressed. */
export function toggleElvish(this: HTMLElement): void {
  const isShowing = this.classList.toggle("show-translation")
  this.setAttribute("aria-pressed", String(isShowing))
}

/** Toggles on Enter or Space. */
export function handleElvishKeydown(this: HTMLElement, e: KeyboardEvent): void {
  if (e.key !== "Enter" && e.key !== " ") return
  e.preventDefault()
  toggleElvish.call(this)
}

/** Toggles on click, unless the click lands on a link inside. */
export function handleElvishClick(this: HTMLElement, e: MouseEvent): void {
  if ((e.target as HTMLElement).closest("a")) return
  toggleElvish.call(this)
}

/** The visually hidden help text that each Elvish element's aria-describedby points to. */
export function createHelpText(): HTMLSpanElement {
  const helpText = document.createElement("span")
  helpText.id = "elvish-help"
  helpText.className = "visually-hidden"
  helpText.textContent = "Toggle between Elvish and English translation"
  return helpText
}

/** Makes each Elvish element on the page a toggle button, once per element. */
export function initializeElvishElements(): void {
  const elvishElements = document.querySelectorAll(".elvish")

  for (const el of elvishElements) {
    const element = el as HTMLElement
    // Elements morphed in place by SPA navigation already have listeners.
    if (element.dataset.elvishInitialized) continue
    element.dataset.elvishInitialized = "true"

    element.setAttribute("tabindex", "0")
    element.setAttribute("role", "button")
    element.setAttribute("aria-pressed", "false")
    element.setAttribute("aria-describedby", "elvish-help")

    element.addEventListener("click", handleElvishClick as EventListener)
    element.addEventListener("keydown", handleElvishKeydown as EventListener)
  }

  if (elvishElements.length === 0 || document.getElementById("elvish-help")) return
  const main = document.getElementById("center-content") ?? document.body
  main.appendChild(createHelpText())
}
