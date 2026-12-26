/** Names of the renderers that draw on the CPU: Chromium, Mesa, and Windows. */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|software|basic render/i

/** Whether the browser reports a graphics processor to draw with. */
export function hasGpu(): boolean {
  const context = document.createElement("canvas").getContext("webgl")
  if (!context) return false

  const debugInfo = context.getExtension("WEBGL_debug_renderer_info")
  const renderer: unknown = context.getParameter(
    debugInfo ? debugInfo.UNMASKED_RENDERER_WEBGL : context.RENDERER,
  )
  context.getExtension("WEBGL_lose_context")?.loseContext()
  return !SOFTWARE_RENDERER.test(String(renderer))
}

/**
 * Adds the layers of snow, out of view. The site's own go directly in <html>,
 * where SPA navigation keeps them.
 */
export function addSnowfall(container: HTMLElement): void {
  const snowfall = document.createElement("div")
  snowfall.className = "snowfall"
  snowfall.setAttribute("aria-hidden", "true")
  for (const distance of ["far", "middle", "near"]) {
    const layer = document.createElement("div")
    layer.className = `snow-layer snow-${distance}`
    snowfall.appendChild(layer)
  }
  container.appendChild(snowfall)
}

/**
 * Starts the snow. It glides at the display's frame rate on a GPU, and steps a
 * few times per second otherwise, because each frame redraws the whole viewport.
 * The flag lives on <html> because SPA navigation morphs <body> and would strip
 * it there.
 */
export function startSnowfall(): void {
  document.documentElement.dataset.snowfall = hasGpu() ? "smooth" : "stepped"
}
