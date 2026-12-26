import type { Element, Parent, Text } from "hast"
import type { Node } from "unist"

import { h } from "hastscript"
import { type Plugin } from "unified"
import { visit } from "unist-util-visit"

import {
  emojiReplacement,
  emojisToReplace,
  twemojiBaseUrl,
  twemojiIgnoreChars,
} from "../../components/constants"
import { glueNodeSequence } from "./inlineAtomGlue"
import { twemoji } from "./modules/twemoji.min"

export interface TwemojiOptions {
  folder: string
  ext: string
  callback: (icon: string, options: TwemojiOptions) => string
}

/** Builds the CDN URL for a Twemoji glyph given its codepoint and extension. */
export function constructTwemojiUrl(icon: string, options: TwemojiOptions): string {
  return `${twemojiBaseUrl}${icon}${options.ext}`
}

/** Parses the double-quoted `key="value"` attributes of an img tag string. */
export function parseAttributes(imgTag: string): Record<string, string> {
  const regex = /(?<key>\w+)="(?<value>[^"]*)"?/g
  const result: Record<string, string> = {}
  for (const match of imgTag.matchAll(regex)) {
    /* istanbul ignore next -- named capture groups always produce .groups when matched */
    if (match.groups) {
      result[match.groups.key] = match.groups.value
    }
  }
  return result
}

/**
 * Replaces emoji characters in content with Twemoji SVG img tags.
 * Also handles special emoji replacements defined in emojisToReplace array.
 */
export function replaceEmoji(content: string): string {
  let twemojiContent = twemoji.parse(content, {
    folder: "svg",
    ext: ".svg",
    callback: constructTwemojiUrl,
  } as TwemojiOptions)

  emojisToReplace.forEach((emoji) => {
    twemojiContent = twemojiContent.replaceAll(
      `twemoji/${emoji}.svg`,
      () => `twemoji/replacements/${emoji}.svg`,
    )
  })

  return twemojiContent
}

/** Splits Twemoji-processed HTML into text nodes and `<img>` elements, in order. */
export function createNodes(twemojiContent: string): (Text | Element)[] {
  const imgTags = [...twemojiContent.matchAll(/<img.*?>/g)].map((match) => match[0])
  const parts = twemojiContent.split(/<img.*?>/)

  const newNodes: (Text | Element)[] = []
  parts.forEach((part, index) => {
    if (part) newNodes.push({ type: "text", value: part })
    const imgTag = imgTags.at(index)
    if (imgTag) newNodes.push(h("img", parseAttributes(imgTag)))
  })
  return newNodes
}

// Characters to protect from twemoji processing by temporarily replacing with PUA characters
export const ignoreMap: ReadonlyMap<string, string> = new Map<string, string>([
  [emojiReplacement, twemojiIgnoreChars.emojiReplacement],
  ["⇔", twemojiIgnoreChars.doubleArrow],
  ["↗", twemojiIgnoreChars.upRightArrow],
])

// Pre-compiled regex pairs for ignoreMap to avoid creating RegExp objects on every call
const ignoreRegexPairs: readonly {
  keyRegex: RegExp
  valueRegex: RegExp
  key: string
  value: string
}[] = [...ignoreMap.entries()].map(([key, value]) => ({
  keyRegex: new RegExp(key, "g"),
  valueRegex: new RegExp(value, "g"),
  key,
  value,
}))

/**
 * Converts ↩ to ⤴, then replaces emoji with Twemoji images, shielding the
 * characters in {@link ignoreMap} from conversion.
 */
export function replaceEmojiConvertArrows(content: string): string {
  let twemojiContent = content.replaceAll(/↩/gu, "⤴")
  for (const { keyRegex, value } of ignoreRegexPairs) {
    twemojiContent = twemojiContent.replaceAll(keyRegex, value)
  }
  twemojiContent = replaceEmoji(twemojiContent)
  for (const { valueRegex, key } of ignoreRegexPairs) {
    twemojiContent = twemojiContent.replaceAll(valueRegex, key)
  }
  return twemojiContent
}

/** Replaces emoji (and ↩) in every text node of `tree` with Twemoji images, glued to their neighbors. */
export function processTree(tree: Node): Node {
  visit(
    tree,
    "text",
    (node: Text, index: number, parent: Parent) => {
      const twemojiContent = replaceEmojiConvertArrows(node.value)
      if (twemojiContent === node.value) return
      const nodes = glueNodeSequence(createNodes(twemojiContent))
      parent.children = [
        ...parent.children.slice(0, index),
        ...nodes,
        ...parent.children.slice(index + 1),
      ]
    },
    true, // Reverse so that we don't re-visit newly created text nodes
  )

  return tree
}

/** Quartz transformer that swaps Unicode emoji for inline Twemoji `<img>` tags. */
export const Twemoji = (): {
  name: string
  htmlPlugins: () => Plugin[]
} => {
  return {
    name: "Twemoji",
    htmlPlugins() {
      return [() => processTree]
    },
  }
}
