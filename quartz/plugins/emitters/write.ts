import fs from "fs"
import path from "path"

import { type BuildCtx } from "../../util/ctx"
import { type FilePath, type FullSlug, joinSegments } from "../../util/path"

type WriteOptions = {
  ctx: BuildCtx
  slug: FullSlug
  ext: `.${string}` | ""
  content: string
}

/** Writes `content` to `<output>/<slug><ext>`, creating parent directories. */
export const write = async ({ ctx, slug, ext, content }: WriteOptions): Promise<FilePath> => {
  const pathToPage = joinSegments(ctx.argv.output, slug + ext) as FilePath
  const dir = path.dirname(pathToPage)
  await fs.promises.mkdir(dir, { recursive: true })
  // Write atomically: a crash mid-write must not leave a truncated page on disk.
  const tempFile = `${pathToPage}.tmp`
  await fs.promises.writeFile(tempFile, content)
  await fs.promises.rename(tempFile, pathToPage)
  return pathToPage
}
