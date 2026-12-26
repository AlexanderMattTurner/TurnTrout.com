/* eslint-disable react/no-unknown-property */
import type { JSX } from "react"

import { fromHtml } from "hast-util-from-html"
// skipcq: JS-W1028
import React from "react"

import { QuartzPluginData } from "../plugins/vfile"
import { GlobalConfiguration } from "../util/config"
import { renderHead } from "../util/head"
import { htmlToJsx } from "../util/jsx"
import { type FilePath, FullSlug } from "../util/path"
import { JSResourceToScriptElement } from "../util/resources"
import { backlinkExcerptsUseKatex } from "./Backlinks"
import { cdnBaseUrl } from "./constants"
import { ELVISH_NOSCRIPT_CSS } from "./scripts/elvish-toggle"
import {
  type QuartzComponent,
  type QuartzComponentConstructor,
  type QuartzComponentProps,
} from "./types"

/** Parser-blocking scripts that set theme and scroll state before first paint, preventing FOUC. */
const BLOCKING_SCRIPTS = [
  { id: "detect-initial-state", src: "/static/scripts/detectInitialState.js" },
  { id: "instant-scroll-restoration", src: "/static/scripts/instantScrollRestoration.js" },
] as const

/** Scripts under /static/scripts/ that run after parsing. */
const DEFERRED_SCRIPTS = [
  "collapsible-listeners",
  "safari-autoplay",
  "remove-css",
  "lockVideoPlaybackRate",
  "katex-a11y-tabindex",
  "img-comparison-slider",
] as const

const PRELOADED_FONTS = [
  // Main body font — preloading it prevents a font-swap LCP delay (text first
  // renders with a fallback font, then repaints with the web font, and that
  // repaint IS the LCP event on text-heavy pages).
  "EBGaramond/EBGaramond08-Regular",
  "EBGaramond/EBGaramond-InitialsF1",
  "EBGaramond/EBGaramond-InitialsF2",
] as const

/** Shows Elvish translations and stacks before/after images when JavaScript is disabled. */
const NOSCRIPT_CSS = `${ELVISH_NOSCRIPT_CSS}
img-comparison-slider:not(.rendered) { display: block; }
img-comparison-slider:not(.rendered) > [slot="first"] { clip-path: none; }`

/** A parser-blocking script tag that survives SPA navigation. */
function renderBlockingScript(id: string, src: string): JSX.Element {
  return (
    <script
      data-cfasync="false" // Prevent Cloudflare Rocketloader from delaying the script
      id={id}
      src={src}
      data-spa-preserve
    />
  )
}

/** The JSON blob that client scripts read frontmatter flags from. */
function renderFrontmatterScript(fileData: QuartzPluginData): JSX.Element {
  const exposedFrontmatter = {
    no_dropcap: fileData.frontmatter?.no_dropcap,
    no_dropcap_color: fileData.frontmatter?.no_dropcap_color,
  }
  return (
    <script
      type="application/json"
      id="page-frontmatter"
      // skipcq: JS-0440
      dangerouslySetInnerHTML={{ __html: JSON.stringify(exposedFrontmatter) }}
    />
  )
}

/** The page's meta tags (title, description, social cards), as JSX. */
export function renderMetaJsx(cfg: GlobalConfiguration, fileData: QuartzPluginData): JSX.Element {
  const headHtml = renderHead({
    cfg,
    fileData,
    slug: fileData.slug as FullSlug,
    redirect: undefined,
  })

  const headHast = fromHtml(headHtml, { fragment: true })
  const slug = fileData.slug || "head"
  const headJsx = htmlToJsx(slug as unknown as FilePath, headHast)
  // istanbul ignore next -- too hard to test
  if (!headJsx) {
    throw new Error(`Head JSX conversion failed for slug: ${slug}`)
  }
  return headJsx
}

/** A hint to start downloading a CORS-fetched resource early. */
function renderPreload(href: string, as: string, type: string): JSX.Element {
  return (
    <link
      key={href}
      rel="preload"
      href={href}
      as={as}
      type={type}
      crossorigin="anonymous"
      data-spa-preserve
    />
  )
}

/** The tags that depend on what this page contains: robots rules, KaTeX styles, and icons. */
function renderPageSpecificTags(
  fileData: QuartzPluginData,
  allFiles: QuartzPluginData[],
): JSX.Element {
  return (
    <>
      {fileData.frontmatter?.avoidIndexing && (
        <meta name="robots" content="noindex, noimageindex, nofollow" />
      )}
      {(fileData.usesKatex || backlinkExcerptsUseKatex(allFiles, fileData)) && (
        <link rel="stylesheet" href="/static/styles/katex.min.css" data-spa-preserve />
      )}
      {(fileData.usedAdmonitionIcons ?? []).map((icon) =>
        renderPreload(`${cdnBaseUrl}/static/icons/${icon}.svg`, "image", "image/svg+xml"),
      )}
    </>
  )
}

/** The site-wide scripts that run after parsing, and the styles that stand in for them. */
function renderDeferredScripts(): JSX.Element {
  return (
    <>
      {DEFERRED_SCRIPTS.map((name) => (
        <script key={name} defer src={`/static/scripts/${name}.js`} data-spa-preserve />
      ))}
      <noscript>
        <style
          // skipcq: JS-0440 - Safe: static CSS string, not user input
          dangerouslySetInnerHTML={{ __html: NOSCRIPT_CSS }}
        />
      </noscript>
      <script
        defer
        src="https://cloud.umami.is/script.js"
        data-website-id="fa8c3e1c-3a3c-4f6d-a913-6f580765bfae"
        data-spa-preserve
      />
    </>
  )
}

export default (() => {
  /** Document `<head>`: meta tags, fonts, analytics, and external JS/CSS resources. */
  const Head: QuartzComponent = ({
    cfg,
    fileData,
    allFiles,
    externalResources,
  }: QuartzComponentProps) => {
    return (
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {/* Preload hints and preconnects BEFORE sync scripts so the browser
            starts downloading CSS and establishing connections while scripts
            block the parser. */}
        <link rel="preconnect" href={cdnBaseUrl} crossOrigin="anonymous" />
        <link rel="preconnect" href="https://cloud.umami.is" crossOrigin="anonymous" />
        <link rel="preload" href="/index.css" as="style" data-spa-preserve />
        {/* First content image preload is handled by optimizeLcpImage() in
            the render pipeline — it post-processes the final HTML to add a
            <link rel="preload"> for the LCP image on every page. */}
        {BLOCKING_SCRIPTS.map(({ id, src }) => renderBlockingScript(id, src))}
        <link rel="stylesheet" href="/index.css" data-spa-preserve />
        {renderMetaJsx(cfg, fileData)}
        {renderPageSpecificTags(fileData, allFiles)}
        {PRELOADED_FONTS.map((font) =>
          renderPreload(`/static/styles/fonts/${font}.woff2`, "font", "font/woff2"),
        )}
        {renderDeferredScripts()}
        {externalResources.js
          .filter((resource) => resource.loadTime === "beforeDOMReady")
          .map((res) => JSResourceToScriptElement(res))}
        {renderFrontmatterScript(fileData)}
      </head>
    )
  }

  return Head
}) satisfies QuartzComponentConstructor
