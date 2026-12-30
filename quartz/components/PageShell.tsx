import { readFileSync } from "fs"
// skipcq: JS-W1028
import React from "react"

import { accurateInvertSvgFile } from "./constants.server"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import accurateInvertScript from "./scripts/accurateInvert.inline"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import clipboardScript from "./scripts/clipboard.inline"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import dropcapCopyScript from "./scripts/dropcap-copy.inline"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import elvishToggleScript from "./scripts/elvish-toggle.inline"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import punctilioDemoScript from "./scripts/punctilio-demo.inline"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import scrollIndicatorScript from "./scripts/scroll-indicator.inline"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import smallCapsCopyScript from "./scripts/smallcaps-copy.inline"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import spoilerScript from "./scripts/spoiler.inline"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import tweetMediaFadeScript from "./scripts/tweet-media-fade.inline"
// @ts-expect-error Not a module but a script
// skipcq: JS-W1028
import wideInlineScript from "./scripts/wide-inline.inline"
import clipboardStyle from "./styles/clipboard.scss"
import {
  type QuartzComponent,
  type QuartzComponentConstructor,
  type QuartzComponentProps,
} from "./types"

const searchInterface = (
  <div className="search" role="region" aria-label="Displays search results.">
    <div id="search-container">
      <div id="search-space">
        <input
          autoComplete="off"
          id="search-bar"
          name="search"
          type="text"
          role="combobox"
          aria-label="Search"
          aria-expanded="false"
          aria-autocomplete="list"
          aria-controls="results-container"
          placeholder="Search"
        />
        <div id="search-layout" data-preview />
      </div>
    </div>
  </div>
)

// Flips HSL lightness while keeping hue and saturation, matching the
// precomputed images from `scripts/generate_inverted_variants.py`: each
// channel x becomes x + 1 - max(r, g, b) - min(r, g, b). The steps copy each
// channel to its own gray layer, blend those into max and min, and shift the
// source by 1 - max - min. The shift is applied as 2 * (1 - average) - 1
// because filter layers can't hold negative values. All of this runs on an
// opaque copy, and the last step restores the source's transparency.
// Mobile Firefox skips layout for `<svg width="0" height="0">` and drops
// referenced `<filter>`s along with it, so `filter: url(#accurate-invert)`
// renders as blank on `<img>` elements at iPhone-sized viewports. Give the
// SVG a 1×1 box and hide it via `overflow: hidden` + offscreen positioning
// so the filter stays referenceable everywhere.
const accurateInvertSvg = readFileSync(accurateInvertSvgFile, "utf8")

const PageShell: QuartzComponent = ({ children }: QuartzComponentProps) => {
  // The page-columns children are the three main sections of the page: left, center, and right bars
  return (
    <>
      <div
        style={{ display: "contents" }}
        dangerouslySetInnerHTML={{ __html: accurateInvertSvg }}
      />
      {searchInterface}
      <div id="page-columns">{children}</div>
    </>
  )
}

PageShell.afterDOMLoaded = [
  clipboardScript,
  elvishToggleScript,
  wideInlineScript,
  smallCapsCopyScript,
  dropcapCopyScript,
  scrollIndicatorScript,
  punctilioDemoScript,
  spoilerScript,
  tweetMediaFadeScript,
]
// Runs synchronously in `<head>` before any `<img>` is parsed — required so
// the capture-phase `load` listener catches every img load before first paint.
PageShell.beforeDOMLoaded = accurateInvertScript
PageShell.css = clipboardStyle

export default (() => PageShell) satisfies QuartzComponentConstructor
