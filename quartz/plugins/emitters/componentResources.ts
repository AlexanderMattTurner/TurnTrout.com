import { transform as transpile } from "esbuild"
import { Features, transform } from "lightningcss"

// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import popoverScript from "../../components/scripts/popover.inline"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import spaRouterScript from "../../components/scripts/spa.inline"
import popoverStyle from "../../components/styles/popover.scss"
import { type QuartzComponent } from "../../components/types"
import DepGraph from "../../depgraph"
import styles from "../../styles/custom.scss"
import { type BuildCtx } from "../../util/ctx"
import { type FilePath, type FullSlug } from "../../util/path"
import { type QuartzEmitterPlugin } from "../types"
import { write } from "./write"

type ComponentResources = {
  css: string[]
  beforeDOMLoaded: string[]
  afterDOMLoaded: string[]
}

/** Collects the deduplicated CSS and scripts of every component any emitter renders. */
function getComponentResources(ctx: BuildCtx): ComponentResources {
  const components = new Set<QuartzComponent>(
    ctx.cfg.plugins.emitters.flatMap((emitter) => emitter.getQuartzComponents(ctx)),
  )
  const css = new Set<string>()
  const beforeDOMLoaded = new Set<string>()
  const afterDOMLoaded = new Set<string>()

  for (const component of components) {
    if (component.css) css.add(component.css)
    if (component.beforeDOMLoaded) beforeDOMLoaded.add(component.beforeDOMLoaded)
    // A component may declare several scripts; each gets its own IIFE in joinScripts.
    const scripts = component.afterDOMLoaded ? [component.afterDOMLoaded].flat() : []
    for (const script of scripts) afterDOMLoaded.add(script)
  }

  return {
    css: [...css],
    beforeDOMLoaded: [...beforeDOMLoaded],
    afterDOMLoaded: [...afterDOMLoaded],
  }
}

interface JoinedScript {
  code: string
  sourceMap?: string
}

/**
 * Wraps each script in an IIFE (so their scopes don't collide), concatenates,
 * and minifies them. With `sourcemapSlug`, also returns an external source map.
 */
async function joinScripts(scripts: string[], sourcemapSlug?: string): Promise<JoinedScript> {
  const script = scripts.map((script) => `(function () {${script}})();`).join("\n")

  const res = await transpile(script, {
    minify: true,
    sourcemap: sourcemapSlug ? "external" : false,
    sourcefile: sourcemapSlug ? `${sourcemapSlug}.js` : undefined,
  })

  let code = res.code
  if (sourcemapSlug && res.map) {
    code += `\n//# sourceMappingURL=${sourcemapSlug}.js.map\n`
  }

  return { code, sourceMap: res.map }
}

/** Encodes a browser version the way lightningcss expects. */
const browserVersion = (major: number, minor = 0): number => (major << 16) | (minor << 8)

const CSS_TARGETS = {
  safari: browserVersion(15, 6),
  ios_saf: browserVersion(15, 6),
  edge: browserVersion(115),
  firefox: browserVersion(102),
  chrome: browserVersion(109),
}

/** Minifies the site stylesheet for the supported browsers. */
function minifyCss(stylesheet: string): string {
  return transform({
    filename: "index.css",
    code: Buffer.from(stylesheet),
    minify: true,
    targets: CSS_TARGETS,
    include: Features.MediaQueries,
  }).code.toString()
}

/** Appends the site-wide popover, analytics, and SPA router resources. */
function addGlobalPageResources(ctx: BuildCtx, componentResources: ComponentResources): void {
  const config = ctx.cfg.configuration

  if (config.enablePopovers) {
    componentResources.afterDOMLoaded.push(popoverScript)
    componentResources.css.push(popoverStyle)
  }

  if (config.analytics?.provider === "umami") {
    componentResources.afterDOMLoaded.push(`
      const umamiScript = document.createElement("script")
      umamiScript.src = "${config.analytics.host ?? "https://analytics.umami.is"}/script.js"
      umamiScript.setAttribute("data-website-id", "${config.analytics.websiteId}")
      umamiScript.async = true

      document.head.appendChild(umamiScript)
    `)
  }

  componentResources.afterDOMLoaded.push(spaRouterScript)
}

/**
 * Emits the bundled `index.css`, `prescript.js`, and `postscript.js` (with its
 * source map). Must not mutate the `resources` parameter, or partial rebuilds break.
 */
export const ComponentResources: QuartzEmitterPlugin = () => {
  return {
    name: "ComponentResources",
    getQuartzComponents() {
      return []
    },
    getDependencyGraph() {
      return new DepGraph<FilePath>()
    },
    async emit(ctx): Promise<FilePath[]> {
      const componentResources = getComponentResources(ctx)
      // Global scripts go *after* component scripts: the SPA router fires the
      // "nav" event, so every component must have registered its listener first.
      addGlobalPageResources(ctx, componentResources)

      const stylesheet = `${componentResources.css.join("\n\n")}\n\n${styles}`
      const [prescript, postscript] = await Promise.all([
        joinScripts(componentResources.beforeDOMLoaded),
        joinScripts(componentResources.afterDOMLoaded, "postscript"),
      ])

      const promises = [
        write({ ctx, slug: "index" as FullSlug, ext: ".css", content: minifyCss(stylesheet) }),
        write({ ctx, slug: "prescript" as FullSlug, ext: ".js", content: prescript.code }),
        write({ ctx, slug: "postscript" as FullSlug, ext: ".js", content: postscript.code }),
      ]
      if (postscript.sourceMap) {
        promises.push(
          write({
            ctx,
            slug: "postscript.js" as FullSlug,
            ext: ".map",
            content: postscript.sourceMap,
          }),
        )
      }

      return await Promise.all(promises)
    },
  }
}
