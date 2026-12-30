import type { Root } from "mdast"

import remarkFrontmatter from "remark-frontmatter"
import { VFile } from "vfile"

import type { QuartzTransformerPlugin } from "../types"
import type { QuartzPluginData } from "../vfile"

import { parseFrontmatter, resolveTitle } from "../../util/frontmatter"
import { slugTag } from "../../util/path"
import { gatherAllText, gatherReadingTimeText, processGatheredText } from "./extractText"

export interface Options {
  delimiters: string | [string, string]
  language: "yaml" | "toml"
}

const defaultOptions: Options = {
  delimiters: "---",
  language: "yaml",
}

/** Lowercases and hyphenates a tag so tags aren't case-sensitive; "AI" stays as written. */
function transformTag(tag: string): string {
  const trimmedTag = tag.trim()
  if (trimmedTag === "AI") return trimmedTag
  return trimmedTag.toLowerCase().replace(/\s+/g, "-")
}

/** Splits a comma-separated string into a list; keeps only the strings and numbers of a list. */
function coerceToArray(input: unknown, lowercase: boolean): string[] {
  if (!Array.isArray(input)) {
    const parts = String(input)
      .split(",")
      .map((part) => part.trim())
    return lowercase ? parts.map((part) => part.toLowerCase()) : parts
  }
  return input
    .filter((item: unknown) => typeof item === "string" || typeof item === "number")
    .map(String)
}

/** The first set field among `keys` (e.g. "tags" or "tag"), as a list of strings. */
function readList(
  data: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  lowercase = true,
): string[] {
  const value = keys
    .map((key) => data[key])
    .find((candidate) => candidate !== undefined && candidate !== null)
  return coerceToArray(value || [], lowercase)
}

export const FrontMatter: QuartzTransformerPlugin<Partial<Options> | undefined> = (userOpts) => {
  const opts = { ...defaultOptions, ...userOpts }
  return {
    name: "FrontMatter",
    markdownPlugins() {
      return [
        [remarkFrontmatter, ["yaml", "toml"]],
        () => (tree: Root, file: VFile) => {
          const data = parseFrontmatter(file.value?.toString() ?? "", opts)
          data.title = resolveTitle(data, file.stem)
          data.tags = [
            ...new Set(readList(data, ["tags", "tag"]).map((tag) => slugTag(transformTag(tag)))),
          ]
          data.aliases = readList(data, ["aliases", "alias"])
          data.cssclasses = readList(data, ["cssclasses", "cssclass"])
          data.authors = readList(data, ["authors", "author"], false)
          file.data.frontmatter = data as QuartzPluginData["frontmatter"]

          file.data.text = processGatheredText(gatherAllText(tree))
          file.data.readingTimeText = processGatheredText(gatherReadingTimeText(tree))
        },
      ]
    },
  }
}

declare module "vfile" {
  interface DataMap {
    frontmatter: { [key: string]: unknown } & {
      title: string
    } & Partial<{
        tags: readonly string[]
        aliases: readonly string[]
        authors: readonly string[]
        description: string
        draft: boolean
        lang: string
        enableToc: string
        cssclasses: readonly string[]
        similar_posts: readonly string[]
      }>
  }
}
