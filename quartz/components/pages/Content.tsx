import { h } from "hastscript"
// skipcq: JS-W1028
import { JSX } from "preact"
// skipcq: JS-C1003
import * as React from "react"

import type { FilePath } from "../../util/path"
import type { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "../types"

import { insertFavicon } from "../../plugins/transformers/favicons"
import { htmlToJsx } from "../../util/jsx"
import { EXTERNAL_LINK_REL, PREVIEWABLE_CLASS, specialFaviconPaths } from "../constants"
import { buildNestedList } from "../TableOfContents"

/** A link with its favicon attached, rendered to JSX. */
export function createLinkWithFavicon(
  text: string,
  href: string,
  faviconPath: string,
  props: Record<string, unknown> = {},
): JSX.Element {
  const linkNode = h("a", { href, ...props }, text)
  insertFavicon(faviconPath, linkNode)
  return htmlToJsx("" as FilePath, linkNode) as JSX.Element
}

const WarningLink = createLinkWithFavicon(
  "Reward is not the optimization target",
  "./reward-is-not-the-optimization-target",
  specialFaviconPaths.turntrout,
  {
    class: "internal can-trigger-popover",
    "data-slug": "reward-is-not-the-optimization-target",
  },
)

// istanbul ignore next
const WarningTitle = () => (
  <div className="admonition-title">
    <span className="admonition-title-inner">
      <span className="admonition-icon"></span>
      {WarningLink}
    </span>
  </div>
)

const RewardTargetLink = createLinkWithFavicon(
  "Reward Is Not The Optimization Target,",
  "/reward-is-not-the-optimization-target",
  specialFaviconPaths.turntrout,
  {
    class: "internal can-trigger-popover",
    "data-slug": "reward-is-not-the-optimization-target",
  },
)

const rewardPostWarning = (
  <blockquote className="admonition warning" data-admonition="warning">
    <WarningTitle />
    <p>
      This post treats reward functions as &ldquo;specifying goals&rdquo;, in some sense. As I
      explained in {RewardTargetLink} this is a misconception that can seriously damage your ability
      to understand how AI works. Rather than &ldquo;incentivizing&rdquo; behavior, reward signals
      are (in many cases) akin to a per-datapoint learning rate. Reward chisels circuits into the
      AI. That&rsquo;s it!
    </p>
  </blockquote>
)

/** True if a frontmatter flag is set, as either a boolean or the string "true". */
const isFlagSet = (value: unknown): boolean => value === true || value === "true"

/**
 * The page's article: the mobile table of contents, any LessWrong question or
 * reward-post notice, then the rendered Markdown.
 */
const Content: QuartzComponent = ({ fileData, tree }: QuartzComponentProps) => {
  if (fileData.filePath === undefined) return null

  const frontmatter = fileData.frontmatter
  const showWarning = frontmatter?.["lw-reward-post-warning"] === "true"
  const isQuestion = frontmatter?.["lw-is-question"] === "true"
  const originalURL = frontmatter?.["original_url"]

  const content = htmlToJsx(fileData.filePath, tree)
  const classes: readonly string[] = frontmatter?.cssclasses ?? []
  const classString = [PREVIEWABLE_CLASS, ...classes].join(" ")
  const toc = renderTableOfContents(fileData)
  return (
    <article
      id="top"
      className={classString}
      data-use-dropcap={!isFlagSet(frontmatter?.no_dropcap)}
      data-no-dropcap-color={isFlagSet(frontmatter?.no_dropcap_color)}
    >
      {/* A div (flow content), not a span: the TOC renders as a block
          admonition, which is invalid inside a phrasing-content span. */}
      <div className="mobile-only">{toc}</div>
      {isQuestion && originalURL && lessWrongQuestion(originalURL as string)}
      {showWarning && rewardPostWarning}
      {content}
    </article>
  )
}

/** The collapsible table of contents shown at the top of the article on mobile. */
function renderTableOfContents(fileData: QuartzComponentProps["fileData"]): JSX.Element | null {
  if (!fileData.toc || fileData.frontmatter?.toc === "false") {
    return null
  }
  // Popovers are desktop-only, so the mobile ToC's links stay non-popover-capable.
  const toc = buildNestedList(fileData.toc, 0, 0, false)[0]
  if (!toc || toc.length === 0) {
    return null
  }
  return (
    <blockquote
      className="admonition example is-collapsible"
      data-admonition="example"
      data-admonition-fold=""
    >
      <div className="admonition-title">
        <span className="admonition-title-inner">
          <span className="admonition-icon"></span>
          Table of Contents
        </span>
        <div className="fold-admonition-icon"></div>
      </div>
      <div id="toc-content-mobile" className="admonition-content">
        <ol>{toc}</ol>
      </div>
    </blockquote>
  )
}

/** A notice that the post was originally a LessWrong question, linking to it. */
// istanbul ignore next
function lessWrongQuestion(url: string): JSX.Element {
  const lessWrongLink = createLinkWithFavicon(
    "originally posted as a question on LessWrong.",
    url,
    specialFaviconPaths.lesswrong,
    {
      class: "external",
      target: "_blank",
      rel: EXTERNAL_LINK_REL,
    },
  )

  return (
    <blockquote className="admonition question" data-admonition="question">
      <div className="admonition-title">
        <span className="admonition-title-inner">
          <span className="admonition-icon"></span>
          Question
        </span>
      </div>
      <p>This was {lessWrongLink}</p>
    </blockquote>
  )
}

export default (() => Content) satisfies QuartzComponentConstructor
