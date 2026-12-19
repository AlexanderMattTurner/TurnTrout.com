import type { ProcessedContent } from "../plugins/vfile"
import type { BuildCtx } from "../util/ctx"

import { injectCriticalCSSIntoHTMLFiles } from "../cli/handlers"
import { getStaticResourcesFromPlugins } from "../plugins"
import { createWinstonLogger } from "../util/log"
import { PerfTimer } from "../util/perf"
import { trace } from "../util/trace"

/** Logs each emitted file path when `--verbose` is set. */
function logEmittedFiles(emitterName: string, emitted: readonly string[], verbose: boolean): void {
  if (!verbose) return
  for (const file of emitted) {
    console.log(`[emit:${emitterName}] ${file}`)
  }
}

export async function emitContent(ctx: BuildCtx, content: ProcessedContent[]) {
  const { argv, cfg } = ctx
  const perf = new PerfTimer()
  const log = createWinstonLogger("emit")

  log.info("Emitting output files")

  const emittedPaths: string[] = []
  const staticResources = getStaticResourcesFromPlugins(ctx)

  for (const emitter of cfg.plugins.emitters) {
    try {
      const emitted = await emitter.emit(ctx, content, staticResources)
      emittedPaths.push(...emitted)

      logEmittedFiles(emitter.name, emitted, argv.verbose)
    } catch (err) {
      trace(`Failed to emit from plugin \`${emitter.name}\``, err)
    }
  }

  const htmlFiles = emittedPaths.filter((fp) => fp.endsWith(".html"))
  if (htmlFiles.length > 0 && !argv.skipCriticalCSS) {
    log.info("Generating critical CSS")
    await injectCriticalCSSIntoHTMLFiles(htmlFiles, argv.output)
    log.info(`Injected critical CSS into ${htmlFiles.length} files`)
  }

  log.info(`Emitted ${emittedPaths.length} files to \`${argv.output}\` in ${perf.timeSince()}`)
  return emittedPaths.length
}
