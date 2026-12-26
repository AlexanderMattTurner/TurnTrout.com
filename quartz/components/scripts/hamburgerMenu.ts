let cleanupController: AbortController | null = null

/** Wires the mobile hamburger button: click toggles the menu; outside clicks and Escape close it. */
export function setupHamburgerMenu() {
  cleanupController?.abort()
  cleanupController = new AbortController()
  const { signal } = cleanupController

  const hamburger = document.querySelector<HTMLElement>("#menu-button")
  const menu = document.querySelector(".menu")
  const bars = document.querySelectorAll(".bar")

  const isMenuOpen = () => menu?.classList.contains("visible") ?? false

  /** Shows or hides the menu, morphs the bars into an X, and syncs aria-expanded. */
  function setMenuOpen(open: boolean) {
    menu?.classList.toggle("visible", open)
    bars.forEach((bar) => bar.classList.toggle("x", open))
    hamburger?.setAttribute("aria-expanded", String(isMenuOpen()))
  }

  const closeOnOutsideClick = (event: MouseEvent) => {
    const target = event.target as Node
    if (isMenuOpen() && !menu?.contains(target) && !hamburger?.contains(target)) {
      setMenuOpen(false)
    }
  }

  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape" && isMenuOpen()) {
      setMenuOpen(false)
      hamburger?.focus()
    }
  }

  hamburger?.addEventListener("click", () => setMenuOpen(!isMenuOpen()), { signal })
  document.addEventListener("click", closeOnOutsideClick, { signal })
  document.addEventListener("keydown", closeOnEscape, { signal })
}
