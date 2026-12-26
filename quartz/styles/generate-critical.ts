import fs from "fs"
import path from "path"
import prettier from "prettier"
import { fileURLToPath } from "url"

import { darkPalette, lightPalette } from "./variables"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const prettierConfigPath = path.resolve(__dirname, "../../config/prettier/.prettierrc")

/** Run the project's prettier on an SCSS string so emitted output matches the
 *  format that `pnpm check` enforces (otherwise CI flags every regen). */
async function formatScss(content: string): Promise<string> {
  const config = await prettier.resolveConfig(prettierConfigPath)
  return prettier.format(content, { ...config, parser: "scss" })
}

/**
 * Hand-written critical styles, inlined after the generated critical CSS once
 * the build replaces SCSS variables (like $midground-faint-light) with their
 * values. The inlined output is parsed as plain CSS downstream (e.g. by
 * subfont's PostCSS tracer), so it must not contain SCSS-only syntax such as
 * `//` comments.
 */
const CRITICAL_SCSS_TEMPLATE = `:root {
  font-family: var(--font-main);
}

:root[data-theme="light"] {
  --midground-faint: color-mix(in srgb, var(--foreground) #{$midground-faint-pct}, var(--background));
  --midground: color-mix(in srgb, var(--foreground) #{$midground-pct}, var(--background));
}

:root[data-theme="dark"] {
  --midground-faint: color-mix(in srgb, var(--foreground) #{$midground-faint-pct}, var(--background));
  --midground: color-mix(in srgb, var(--foreground) #{$midground-pct}, var(--background));
}

#navbar-left h2 {
  color: var(--midground);
}

code,
pre {
  font-family: "FiraCode__subset", FiraCode, monospace;
}

article[data-use-dropcap="true"] {
  --dropcap-vertical-offset: #{$dropcap-vertical-offset};
  --dropcap-font-size: #{$dropcap-font-size};
  --before-color: var(--random-dropcap-color, var(--midground-faint));
  --font-main: "EBGaramond__subset", "EBGaramond";
  --font-italic: "EBGaramondItalic__subset", "EBGaramondItalic";
  --font-italic-situational: var(--font-italic);
  --font-dropcap-foreground: "EBGaramondInitialsF2__subset", "EBGaramondInitialsF2";
  --font-dropcap-background: "EBGaramondInitialsF1__subset", "EBGaramondInitialsF1";
}

article[data-use-dropcap="true"][data-no-dropcap-color="true"] {
  --before-color: var(--midground-faint);
}

article[data-use-dropcap="true"] > p:first-of-type {
  position: relative;
  min-height: #{$dropcap-min-height};
}

article[data-use-dropcap="true"] > p:first-of-type::before {
  content: attr(data-first-letter);
  text-transform: uppercase;
  float: left;
  width: var(--dropcap-font-size);
  font-size: var(--dropcap-font-size);
  line-height: 1;
  padding-right: #{$dropcap-padding-right};
  padding-top: var(--dropcap-vertical-offset);
  font-family: var(--font-dropcap-background);
  color: var(--before-color);
}

article[data-use-dropcap="true"] > p:first-of-type::first-letter {
  margin-left: calc(-1 * var(--dropcap-font-size) - #{$dropcap-padding-right});
  padding-top: var(--dropcap-vertical-offset);
  text-transform: uppercase;
  font-style: normal !important;
  float: left;
  color: var(--foreground);
  font-size: var(--dropcap-font-size);
  line-height: 1;
  padding-right: #{$dropcap-padding-right};
  font-family: var(--font-dropcap-foreground);
  font-weight: 500 !important;
}

article[data-use-dropcap="true"] > p:first-of-type::first-line {
  --font-italic-situational: var(--font-main) !important;
}

em {
  font-family: var(--font-italic-situational);
}

:root[data-theme="dark"],
.dark-mode {
  --background: #{$background-dark};
  --foreground: #{$foreground-dark};
  --red: ${darkPalette.red};
  --green: ${darkPalette.green};
  --blue: ${darkPalette.blue};
}

:root[data-theme="light"],
.light-mode {
  --background: #{$background-light};
  --foreground: #{$foreground-light};
  --red: ${lightPalette.red};
  --green: ${lightPalette.green};
  --blue: ${lightPalette.blue};
}

.float-right {
  float: right;
  max-width: 45%;
  margin: calc(1.5 * $base-margin) 0 calc(1.5 * $base-margin) calc(2 * $base-margin);
}

.sidebar {
  display: flex;
  flex-direction: column;
  margin-top: $top-spacing;
  box-sizing: border-box;
  flex-shrink: 0;
  height: fit-content;
}

@media all and (min-width: $min-desktop-width) {
  #page-columns {
    display: flex;
    flex-direction: row;
    justify-content: center;
    align-items: flex-start;
    gap: calc(0.5 * #{$max-sidebar-gap});
    margin: 0 auto;
  }

  .sidebar {
    position: sticky;
    top: $top-spacing;
    overflow-y: auto;
    max-height: calc(100vh - #{$top-spacing});
  }

  #left-sidebar {
    flex-basis: $left-sidebar-width;
    flex-shrink: 0.25;
    margin-left: calc(0.25 * #{$max-sidebar-gap});
    z-index: 1;
    order: 1;
  }

  #right-sidebar {
    padding-right: calc(0.5 * #{$max-sidebar-gap});
    flex-basis: $right-sidebar-width;
    flex-shrink: 1;
    order: 3;
  }

  #center-content {
    flex-grow: 1;
    flex-shrink: 1;
    max-width: $page-width;
    overflow-x: hidden;
    width: 100%;
    order: 2;
  }
}

@media all and (min-width: $min-desktop-width) and (hover: hover) and (pointer: fine) {
  .sidebar {
    scrollbar-width: thin;
    scrollbar-color: var(--background) var(--background);
  }
}

@media all and (min-width: $wider-gap-breakpoint) {
  #page-columns {
    gap: $max-sidebar-gap;
  }

  #left-sidebar {
    margin-left: 0;
  }

  #right-sidebar {
    margin-right: 0;
  }
}
`

/** Writes the formatted critical styles to `critical.scss` next to this file. */
export async function generateCritical(): Promise<void> {
  const scss = await formatScss(CRITICAL_SCSS_TEMPLATE)
  fs.writeFileSync(path.join(__dirname, "critical.scss"), scss)
}

/* istanbul ignore next */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  ;(async () => {
    await generateCritical()
    console.log("Critical SCSS generated successfully!")
  })().catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
}
