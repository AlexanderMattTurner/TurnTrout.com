/**
 * Repairs the rendered HTML for accessibility: valid definition lists,
 * keyboard-reachable code blocks and diagrams, lean mermaid SVGs, and caption
 * tracks on silent looping videos.
 */

import type { Element, Root } from "hast"

import { visit } from "unist-util-visit"

import { isInlineLoopingVideo } from "./invertInDarkMode"

/** Adds `tabindex="0"` to <pre> and their <code> children for keyboard scrollability. */
function makePreElementsKeyboardAccessible(tree: Root): void {
  visit(tree, "element", (node: Element) => {
    if (node.tagName !== "pre") return
    node.properties = node.properties || {}
    node.properties.tabIndex = 0
    // Also make <code> children focusable since they may be the actual
    // scrollable element (e.g. Shiki code blocks with display:grid)
    for (const child of node.children) {
      /* istanbul ignore next -- pre elements may contain text nodes or other non-code children */
      if (child.type === "element" && child.tagName === "code") {
        child.properties = child.properties || {}
        child.properties.tabIndex = 0
      }
    }
  })
}

/** Adds keyboard accessibility to mermaid-rendered inline SVGs. */
function makeMermaidSvgsAccessible(tree: Root): void {
  visit(tree, "element", (node: Element) => {
    if (node.tagName !== "svg") return
    if (!node.properties?.id?.toString().includes("mermaid")) return

    node.properties.tabIndex = 0
    node.properties.role = "img"
    node.properties.ariaLabel = "Mermaid diagram"
  })
}

/**
 * Adds an empty placeholder `<track kind="captions">` only to silent
 * GIF-replacement videos (autoplay+loop+muted), which carry no audio and just
 * need a track to satisfy the axe captions rule. Audio-bearing videos must
 * carry a real `.vtt` track (or a `label="No audio"` marker) injected by
 * `transcribe_videos.py`; the built-site caption check flags any that don't.
 */
function ensureVideoCaptionTracks(tree: Root): void {
  visit(tree, "element", (node: Element) => {
    if (!isInlineLoopingVideo(node)) return
    const hasTrack = node.children.some(
      (child) => child.type === "element" && child.tagName === "track",
    )
    if (!hasTrack) {
      node.children.push({
        type: "element",
        tagName: "track",
        properties: { kind: "captions", src: "data:text/vtt,WEBVTT" },
        children: [],
      })
    }
  })
}

const VALID_DL_CHILD_TAGS: ReadonlySet<string> = new Set(["dt", "dd", "div", "script", "template"])

/**
 * Validates that a <dl> element's structure complies with the axe definition-list rule:
 * - All direct element children must be <dt>, <dd>, <div>, <script>, or <template>
 * - Every <dt> group must be followed by at least one <dd> (no trailing/interrupted groups)
 * - Every <dd> must be preceded by at least one <dt> (no orphaned <dd>)
 */
export function isValidDlStructure(children: Element["children"]): boolean {
  let state: "none" | "dt" | "dd" = "none"
  let hasPairs = false

  for (const child of children) {
    if (child.type !== "element") continue

    if (!VALID_DL_CHILD_TAGS.has(child.tagName)) return false

    if (child.tagName === "dt") {
      state = "dt"
    } else if (child.tagName === "dd") {
      if (state !== "dt" && state !== "dd") return false
      state = "dd"
      hasPairs = true
    } else {
      // div/script/template: dt before this without dd is orphaned
      if (state === "dt") return false
      state = "none"
    }
  }

  // Trailing <dt> without <dd> is invalid
  if (state === "dt") return false

  return hasPairs
}

/**
 * When a <dl> has only orphaned <dd> children (no <dt>), tries to adopt the
 * immediately preceding <p> sibling as a <dt>, producing a valid definition
 * list. This fixes the common pattern where a blank line between term and
 * `: ` syntax breaks the remark-definition-list association:
 *
 *   Markdown:           HTML before fix:              HTML after fix:
 *   Term                <p>Term</p>                   <dl>
 *                       <dl><dd>Def</dd></dl>           <dt>Term</dt>
 *   : Def                                               <dd>Def</dd>
 *                                                     </dl>
 *
 * Mutates parentChildren in place (splices out the adopted <p>).
 * @returns true if a <p> was successfully adopted as <dt>
 */
export function adoptPrecedingSiblingAsDt(
  dl: Element,
  dlIndex: number,
  parentChildren: Element["children"],
): boolean {
  // Walk backwards past whitespace text nodes to find preceding element
  let prevIdx = dlIndex - 1
  while (prevIdx >= 0 && parentChildren[prevIdx].type !== "element") {
    prevIdx--
  }

  if (prevIdx < 0) return false

  const prev = parentChildren[prevIdx] as Element
  if (prev.tagName !== "p") return false

  // Convert <p> contents to <dt> and prepend to <dl>
  const dt: Element = {
    type: "element",
    tagName: "dt",
    properties: {},
    children: prev.children,
  }

  // Remove <p> and any whitespace between it and <dl>
  parentChildren.splice(prevIdx, dlIndex - prevIdx)
  dl.children.unshift(dt)

  return true
}

/**
 * Fixes <dl> elements that have only orphaned <dd> (no <dt>) by either:
 * 1. Adopting a preceding <p> sibling as a <dt> (preserves definition list semantics)
 * 2. Falling back to <dl> → <div> and <dd> → <p> when no <p> is available
 *
 * Also converts stray <dd>/<dt> elements found outside any <dl> to <p>.
 */
function fixOrphanedDefinitionLists(tree: Root): void {
  const dlNodes: Array<{ node: Element; index: number; parentChildren: Element["children"] }> = []

  visit(tree, "element", (node: Element, index: number | undefined, parent) => {
    if (node.tagName === "dl" && index !== undefined && parent) {
      dlNodes.push({ node, index, parentChildren: parent.children as Element["children"] })
    }
  })

  // Process in reverse so parent splices don't invalidate earlier indices
  for (const { node: dl, index: dlIndex, parentChildren } of dlNodes.reverse()) {
    const hasDt = dl.children.some((c) => c.type === "element" && c.tagName === "dt")
    if (hasDt) continue

    if (adoptPrecedingSiblingAsDt(dl, dlIndex, parentChildren)) continue

    // Fallback: degrade to <div> with <p> children
    dl.tagName = "div"
    for (const child of dl.children) {
      /* istanbul ignore next -- dl children may include non-dd elements or text nodes */
      if (child.type === "element" && child.tagName === "dd") {
        child.tagName = "p"
      }
    }
  }

  // Convert stray <dd>/<dt> outside any <dl> to <p>
  visit(tree, "element", (node: Element) => {
    if (!node.children) return
    for (const child of node.children) {
      if (child.type !== "element") continue
      if ((child.tagName === "dd" || child.tagName === "dt") && node.tagName !== "dl") {
        child.tagName = "p"
      }
    }
  })
}

/** Strips unused CSS and unnecessary attributes from mermaid SVG output.
 * Mermaid ≥11.14.0 emits neo look CSS selectors and verbose data-* attributes
 * that aren't needed for static server-rendered SVGs. */
export function optimizeMermaidSvgs(tree: Root): void {
  visit(tree, "element", (node: Element) => {
    if (node.tagName !== "svg") return
    if (!node.properties?.id?.toString().startsWith("mermaid")) return

    // Strip unused [data-look="neo"] CSS rules from inline <style>
    visit(node, "element", (child: Element) => {
      if (child.tagName !== "style") return
      for (const textChild of child.children) {
        if (textChild.type !== "text") continue
        textChild.value = textChild.value.replace(/[^{}]*\[data-look="neo"\][^{]*\{[^}]*\}/g, "")
      }
    })

    // Strip runtime data-* attributes not needed for static rendering
    const unnecessaryAttrs = ["dataPoints", "dataId", "dataEt", "dataEdge", "dataLook"]
    visit(node, "element", (child: Element) => {
      if (!child.properties) return
      for (const attr of unnecessaryAttrs) {
        Reflect.deleteProperty(child.properties, attr)
      }
    })

    // Remove unreferenced <marker> elements (mermaid 11.14.0 adds margin
    // variants that are defined but never used in url() references)
    removeUnreferencedMarkers(node)

    // Mermaid nests flow content inside its phrasing-content label spans:
    // a plain label becomes <span class="nodeLabel"><p>…</p></span> and a
    // KaTeX/rich label becomes <span class="edgeLabel"><div>…</div></span>,
    // both invalid. Retag those <p>/<div> blocks to <span> so the markup is
    // valid while preserving any layout styling (e.g. the flex centering
    // mermaid puts on rich labels).
    normalizeMermaidLabelBlocks(node)
  })
}

/** Retags `<p>`/`<div>` descendants of mermaid label `<span>`s to `<span>`, so
 * label markup stays valid phrasing content without losing layout styling. */
export function normalizeMermaidLabelBlocks(svg: Element): void {
  visit(svg, "element", (node: Element) => {
    if (node.tagName !== "span") return
    visit(node, "element", (child: Element) => {
      if (child.tagName === "p" || child.tagName === "div") {
        child.tagName = "span"
      }
    })
  })
}

/** Collects all url(#id) references in an SVG, then removes any `<marker>`
 * elements whose IDs are not referenced. */
export function removeUnreferencedMarkers(svg: Element): void {
  const referencedIds = new Set<string>()
  visit(svg, "element", (child: Element) => {
    if (!child.properties) return
    for (const value of Object.values(child.properties)) {
      if (typeof value !== "string") continue
      for (const match of value.matchAll(/url\(#(?<id>[^)]+)\)/g)) {
        const id = match.groups?.id
        /* istanbul ignore next -- regex requires [^)]+ so id is always defined */
        if (id) referencedIds.add(id)
      }
    }
  })

  visit(svg, "element", (parent: Element) => {
    parent.children = parent.children.filter((child) => {
      if (child.type !== "element" || child.tagName !== "marker") return true
      const id = child.properties?.id?.toString()
      return !id || referencedIds.has(id)
    })
  })
}

/** Rehype plugin applying every accessibility repair in this module. */
export function htmlAccessibilityPlugin() {
  return (tree: Root) => {
    fixOrphanedDefinitionLists(tree)

    // Validate remaining <dl> elements and demote invalid ones
    visit(tree, "element", (node: Element) => {
      if (node.tagName !== "dl") return
      if (!isValidDlStructure(node.children)) {
        node.tagName = "div"
      }
    })

    makePreElementsKeyboardAccessible(tree)
    makeMermaidSvgsAccessible(tree)
    optimizeMermaidSvgs(tree)
    ensureVideoCaptionTracks(tree)
  }
}
