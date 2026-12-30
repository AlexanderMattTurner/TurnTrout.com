import type { Root as HTMLRoot } from "hast"
import type { Root } from "mdast"

import esbuild from "esbuild"
import path from "path"
import rehypeMermaid from "rehype-mermaid"
import remarkAttributes from "remark-attributes"
import { defListHastHandlers, remarkDefinitionList } from "remark-definition-list"
import remarkParse from "remark-parse"
import remarkRehype from "remark-rehype"
import { read } from "to-vfile"
import { type Plugin, Processor, unified } from "unified"
import { visit } from "unist-util-visit"
import workerpool, { Promise as WorkerPromise } from "workerpool"

import type { ProcessedContent } from "../plugins/vfile"
import type { BuildCtx } from "../util/ctx"

import { foregroundDark, foregroundLight, midgroundDark, midgroundLight } from "../styles/variables"
import { createWinstonLogger } from "../util/log"
import { type FilePath, QUARTZ, slugifyFilePath } from "../util/path"
import { PerfTimer } from "../util/perf"
import { trace } from "../util/trace"
import { validateDescriptionLists } from "./descriptionLists"
// @ts-expect-error: no types
const remarkCaptions = (await import("remark-captions")).default

// https://github.com/zestedesavoir/zmarkdown/issues/490
const remarkCaptionsCodeFix = () => (tree: HTMLRoot) => {
  visit(tree, "figure", (figure: Element) => {
    if ("value" in figure) {
      delete figure.value
    }
  })
}

/** Mermaid's classic look, with lines and labels in the site palette. */
function mermaidTheme(theme: "default" | "dark", lineColor: string, textColor: string) {
  return {
    theme,
    look: "classic" as const,
    themeVariables: {
      lineColor,
      primaryTextColor: textColor,
      nodeTextColor: textColor,
      labelTextColor: textColor,
    },
  }
}

export type QuartzProcessor = Processor<Root, Root, HTMLRoot>
export function createProcessor(ctx: BuildCtx): QuartzProcessor {
  const transformers = ctx.cfg.plugins.transformers

  return (
    unified()
      // Markdown plugins
      .use(remarkParse)
      .use(remarkAttributes as unknown as Plugin<[], Root, Root>)
      .use(
        transformers
          .filter((p) => p.markdownPlugins)
          .flatMap((plugin) => plugin.markdownPlugins?.(ctx) ?? []),
      )
      .use(remarkDefinitionList)
      .use(validateDescriptionLists)
      .use(remarkCaptions)
      .use(remarkCaptionsCodeFix)
      .use(remarkRehype, { allowDangerousHtml: true, handlers: defListHastHandlers })
      // Rehype plugins
      .use(rehypeMermaid, {
        strategy: "inline-svg",
        mermaidConfig: mermaidTheme("default", midgroundLight, foregroundLight),
        dark: mermaidTheme("dark", midgroundDark, foregroundDark),
      })
      // HTML plugins
      .use(
        transformers
          .filter((p) => p.htmlPlugins)
          .flatMap((plugin) => plugin.htmlPlugins?.(ctx) ?? []),
      )
  )
}

function* chunks<T>(arr: T[], n: number) {
  for (let i = 0; i < arr.length; i += n) {
    yield arr.slice(i, i + n)
  }
}

function transpileWorkerScript() {
  const cacheFile = "./.quartz-cache/transpiled-worker.mjs"
  const fp = "./quartz/worker.ts"
  return esbuild.build({
    entryPoints: [fp],
    outfile: path.join(QUARTZ, cacheFile),
    bundle: true,
    keepNames: true,
    platform: "node",
    format: "esm",
    packages: "external",
    sourcemap: true,
    sourcesContent: false,
    plugins: [
      {
        // Workers only parse; styles and client scripts load as empty text.
        name: "css-and-scripts-as-text",
        setup(build) {
          build.onLoad({ filter: /\.scss$|\.inline\.(?:ts|js)$/ }, () => ({
            contents: "",
            loader: "text",
          }))
        },
      },
    ],
  })
}

export function createFileParser(ctx: BuildCtx, fps: FilePath[]) {
  const { argv, cfg } = ctx
  return async (processor: QuartzProcessor) => {
    const res: ProcessedContent[] = []
    for (const fp of fps) {
      try {
        const perf = new PerfTimer()
        const file = await read(fp)

        file.value = file.value.toString().trim()
        for (const plugin of cfg.plugins.transformers.filter((p) => p.textTransform)) {
          file.value = plugin.textTransform?.(ctx, file.value.toString()) ?? file.value
        }

        // Base data properties that plugins may use
        file.data.filePath = file.path as FilePath
        file.data.relativePath = path.posix.relative(argv.directory, file.path) as FilePath
        file.data.slug = slugifyFilePath(file.data.relativePath)

        res.push([await processor.run(processor.parse(file), file), file])

        if (argv.verbose) {
          console.log(`[process] ${fp} -> ${file.data.slug} (${perf.timeSince()})`)
        }
      } catch (err) {
        trace(`\nFailed to process \`${fp}\``, err)
      }
    }

    return res
  }
}

const clamp = (num: number, min: number, max: number) =>
  Math.min(Math.max(Math.round(num), min), max)

// Small chunks let worker threads parse in parallel: 155 files make 5 chunks
// for 4 workers.
const CHUNK_SIZE = 32

/** Parses `fps` in chunks on `concurrency` worker threads. */
async function parseWithWorkers(
  ctx: BuildCtx,
  fps: FilePath[],
  concurrency: number,
): Promise<ProcessedContent[]> {
  await transpileWorkerScript()
  const pool = workerpool.pool("./quartz/bootstrap-worker.mjs", {
    minWorkers: "max",
    maxWorkers: concurrency,
    workerType: "thread",
  })

  try {
    const childPromises: WorkerPromise<ProcessedContent[]>[] = [...chunks(fps, CHUNK_SIZE)].map(
      (chunk) => pool.exec("parseFiles", [ctx.argv, chunk, ctx.allSlugs]),
    )

    const results: ProcessedContent[][] = await WorkerPromise.all(childPromises).catch((err) => {
      const errString = err.toString().slice("Error:".length)
      throw new Error(errString)
    })
    return results.flat()
  } catch (err) {
    throw new Error(`Failed to parse Markdown files with worker pool: ${String(err)}`, {
      cause: err,
    })
  } finally {
    await pool.terminate()
  }
}

/** Parses Markdown files to HTML trees, on worker threads when there are many. */
export async function parseMarkdown(ctx: BuildCtx, fps: FilePath[]): Promise<ProcessedContent[]> {
  const perf = new PerfTimer()
  const log = createWinstonLogger("parse")

  const concurrency = ctx.argv.concurrency ?? clamp(fps.length / CHUNK_SIZE, 1, 4)
  log.info(`Parsing input files using ${concurrency} threads`)
  const res =
    concurrency === 1
      ? await createFileParser(ctx, fps)(createProcessor(ctx))
      : await parseWithWorkers(ctx, fps, concurrency)

  log.info(`Parsed ${res.length} Markdown files in ${perf.timeSince()}`)
  return res
}
