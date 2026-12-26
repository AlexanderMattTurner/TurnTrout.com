import fs from "fs"

import type { QuartzEmitterPlugin } from "../types"

import { localTroutFaviconBasenameDefault, simpleConstants } from "../../components/constants"
import DepGraph from "../../depgraph"
import { type BuildCtx } from "../../util/ctx"
import { glob } from "../../util/glob"
import { type FilePath, joinSegments, QUARTZ } from "../../util/path"

export function isLocalFavicon(fp: FilePath): boolean {
  return fp.startsWith(`${localTroutFaviconBasenameDefault}.`)
}

/** Files served from the site root rather than `/static/`. */
export const ROOT_FILES: readonly string[] = ["robots.txt", "_headers", "_redirects"]

export function shouldCopyToRoot(fp: FilePath): boolean {
  return ROOT_FILES.includes(fp) || isLocalFavicon(fp)
}

/**
 * The esbuild `define` map that replaces identifiers in static scripts
 * (e.g. `SAVED_THEME_KEY`) with their values from constants.json at build time,
 * so the scripts don't hardcode values that also appear there.
 */
export function buildStaticScriptDefines(): Record<string, string> {
  return {
    SAVED_THEME_KEY: JSON.stringify(simpleConstants.savedThemeKey),
    AUTOPLAY_STORAGE_KEY: JSON.stringify(simpleConstants.autoplayStorageKey),
    INSTANT_SCROLL_RESTORE_KEY: JSON.stringify(simpleConstants.instantScrollRestoreKey),
    SCROLL_POSITION_KEY_PREFIX: JSON.stringify(simpleConstants.scrollPositionKeyPrefix),
    SCROLL_POSITION_TIMESTAMP_KEY_PREFIX: JSON.stringify(
      simpleConstants.scrollPositionTimestampKeyPrefix,
    ),
    SCROLL_POSITION_MAX_AGE_MS: JSON.stringify(simpleConstants.scrollPositionMaxAgeMs),
    DROPCAP_COLORS: JSON.stringify(simpleConstants.dropcapColors),
    COLOR_DROPCAP_PROBABILITY: JSON.stringify(simpleConstants.colorDropcapProbability),
  }
}

/** Injects build-time constants into a static script, leaving it unminified for debugging. */
async function processStaticScript(source: string): Promise<string> {
  // Dynamic import avoids esbuild's Buffer invariant check at module load
  // time, which fails in Jest's test environment.
  const { transform } = await import("esbuild")
  const result = await transform(source, {
    define: buildStaticScriptDefines(),
  })
  return result.code
}

const STATIC_DIR = joinSegments(QUARTZ, "static")

/** Every file under `quartz/static`, relative to it. */
function listStaticFiles(cfg: BuildCtx["cfg"]): Promise<FilePath[]> {
  return glob("**", STATIC_DIR, cfg.configuration.ignorePatterns)
}

/** Copies the root files and local favicons that exist to the output root. */
async function copyRootFiles(fps: readonly FilePath[], output: string): Promise<FilePath[]> {
  const rootFiles = [...ROOT_FILES, ...fps.filter(isLocalFavicon)]
  const copied: FilePath[] = []
  for (const file of rootFiles) {
    const sourcePath = joinSegments(STATIC_DIR, file)
    if (!fs.existsSync(sourcePath)) continue
    const destPath = joinSegments(output, file) as FilePath
    await fs.promises.copyFile(sourcePath, destPath)
    copied.push(destPath)
  }
  return copied
}

/** Rewrites each copied `scripts/*.js` file with its build-time constants injected. */
async function injectScriptConstants(fps: readonly FilePath[], output: string): Promise<void> {
  const scriptDir = joinSegments(output, "static", "scripts")
  const scriptFiles = fps.filter((fp) => fp.startsWith("scripts/") && fp.endsWith(".js"))
  for (const scriptFile of scriptFiles) {
    const outputPath = joinSegments(scriptDir, scriptFile.slice("scripts/".length))
    const source = await fs.promises.readFile(outputPath, "utf-8")
    await fs.promises.writeFile(outputPath, await processStaticScript(source))
  }
}

/** Copies `quartz/static` to `/static/`, with root files and favicons also at the site root. */
export const Static: QuartzEmitterPlugin = () => ({
  name: "Static",
  getQuartzComponents() {
    return []
  },
  async getDependencyGraph({ argv, cfg }) {
    const graph = new DepGraph<FilePath>()
    for (const fp of await listStaticFiles(cfg)) {
      const dest = shouldCopyToRoot(fp)
        ? joinSegments(argv.output, fp)
        : joinSegments(argv.output, "static", fp)
      graph.addEdge(joinSegments("static", fp) as FilePath, dest as FilePath)
    }
    return graph
  },
  async emit({ argv, cfg }): Promise<FilePath[]> {
    const fps = await listStaticFiles(cfg)
    const emittedFiles = await copyRootFiles(fps, argv.output)

    await fs.promises.cp(STATIC_DIR, joinSegments(argv.output, "static"), {
      recursive: true,
      dereference: true,
      filter: (source: string) => !source.endsWith(".test.ts") && !source.endsWith(".test.js"),
    })
    await injectScriptConstants(fps, argv.output)

    const staticFiles = fps
      .filter((fp) => !shouldCopyToRoot(fp))
      .map((fp) => joinSegments(argv.output, "static", fp) as FilePath)
    return [...emittedFiles, ...staticFiles]
  },
})
