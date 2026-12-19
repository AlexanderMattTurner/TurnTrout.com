import type { QuartzTransformerPlugin } from "../types"

export interface Options {
  /** Replace {{ relref }} with quartz wikilinks []() */
  wikilinks: boolean
  /** Remove pre-defined anchor (see https://ox-hugo.scripter.co/doc/anchors/) */
  removePredefinedAnchor: boolean
  /** Remove hugo shortcode syntax */
  removeHugoShortcode: boolean
  /** Replace <figure/> with ![]() */
  replaceFigureWithMdImg: boolean

  /** Replace org latex fragments with $ and $$ */
  replaceOrgLatex: boolean
}

const defaultOptions: Options = {
  wikilinks: true,
  removePredefinedAnchor: true,
  removeHugoShortcode: true,
  replaceFigureWithMdImg: true,
  replaceOrgLatex: true,
}

const relrefRegex = new RegExp(/\[(?<text>[^\]]+)\]\(\{\{< relref "(?<link>[^"]+)" >\}\}\)/, "g")
const predefinedHeadingIdRegex = new RegExp(/(?<headingText>.*) \{#.*\}/, "g")
const hugoShortcodeRegex = new RegExp(/\{\{(?<content>.*)\}\}/, "g")
const figureTagRegex = new RegExp(/< ?figure src="(?<src>.*)" ?>/, "g")
// Regex for inline LaTeX: matches \\( ... \\)
const inlineLatexRegex = new RegExp(/\\\\\((?<equation>.+?)\\\\\)/, "g")
// Regex for block LaTeX: matches various LaTeX delimiters
const blockLatexRegex = new RegExp(
  /(?:\\begin\{equation\}|\\\\\(|\\\\\[)(?<equation>[\s\S]*?)(?:\\\\\]|\\\\\)|\\end\{equation\})/,
  "g",
)
// Regex for Quartz-style LaTeX: matches both inline ($...$) and block ($$...$$) equations
const quartzLatexRegex = new RegExp(/\$\$[\s\S]*?\$\$|\$.*?\$/, "g")

/** Replaces each match of `regex` with `replace` applied to the match's named groups. */
function replaceGroups(
  text: string,
  regex: RegExp,
  replace: (groups: Record<string, string>) => string,
): string {
  return text.replaceAll(regex, (...args) =>
    replace(args[args.length - 1] as Record<string, string>),
  )
}

/** Converts org-mode LaTeX delimiters to `$`/`$$` and unescapes `\_` inside equations. */
function replaceOrgLatex(text: string): string {
  const inline = replaceGroups(text, inlineLatexRegex, (groups) => `$${groups.equation}$`)
  const block = replaceGroups(inline, blockLatexRegex, (groups) => `$$${groups.equation}$$`)
  return block.replaceAll(quartzLatexRegex, (value) => value.replaceAll("\\_", "_"))
}

/**
 * ox-hugo is an org exporter backend that exports org files to hugo-compatible
 * markdown in an opinionated way. This plugin adds some tweaks to the generated
 * markdown to make it compatible with quartz but the list of changes applied it
 * is not exhaustive.
 * */
export const OxHugoFlavouredMarkdown: QuartzTransformerPlugin<Partial<Options> | undefined> = (
  userOpts,
) => {
  const opts = { ...defaultOptions, ...userOpts }
  return {
    name: "OxHugoFlavouredMarkdown",
    textTransform(_ctx, src) {
      let text = src.toString()
      if (opts.wikilinks) {
        text = replaceGroups(text, relrefRegex, (groups) => `[${groups.text}](${groups.link})`)
      }
      if (opts.removePredefinedAnchor) {
        text = replaceGroups(text, predefinedHeadingIdRegex, (groups) => groups.headingText)
      }
      if (opts.removeHugoShortcode) {
        text = replaceGroups(text, hugoShortcodeRegex, (groups) => groups.content)
      }
      if (opts.replaceFigureWithMdImg) {
        text = replaceGroups(text, figureTagRegex, (groups) => `![](${groups.src})`)
      }
      if (opts.replaceOrgLatex) {
        text = replaceOrgLatex(text)
      }
      return text
    },
  }
}
