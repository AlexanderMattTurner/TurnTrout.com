import type { JSX } from "preact"

// skipcq: JS-W1028
import React from "react"
import readingTime from "reading-time"

import { type QuartzPluginData } from "../plugins/vfile"
import { Backlinks } from "./Backlinks"
import { formatTitle, renderTitleJsx } from "./component_utils"
import { DateElement } from "./Date"
import style from "./styles/contentMeta.scss"
import { TagList } from "./TagList"
import { type QuartzComponentConstructor, type QuartzComponentProps } from "./types"

// skipcq: JS-W1042 -- TagList's type annotation requires an opts argument; passing undefined is the canonical no-options form
const TagListComponent = TagList(undefined)

const GITHUB_CONTENT_URL =
  "https://github.com/AlexanderMattTurner/TurnTrout.com/blob/main/website_content/"

/** Parses a URL from frontmatter `field`, throwing if it is malformed. */
function parseFrontmatterUrl(value: string, field: string): URL {
  try {
    return new URL(value)
  } catch {
    throw new Error(`Invalid ${field} in frontmatter: ${value}`)
  }
}

/** A date written out as e.g. "October 30th, 2024". */
function renderLongDate(date: Date | string): JSX.Element {
  return <DateElement date={date} monthFormat="long" includeOrdinalSuffix formatOrdinalSuffix />
}

/** "Published on <date>", linking to the original URL for crossposts. */
export function renderPublicationInfo(fileData: QuartzPluginData): JSX.Element | null {
  const frontmatter = fileData.frontmatter
  const datePublished = frontmatter?.date_published as Date
  if (!datePublished || frontmatter?.hide_metadata) {
    return null
  }

  const dateElement = renderLongDate(datePublished)

  const originalUrl = frontmatter?.original_url
  if (typeof originalUrl === "string") {
    const url = parseFrontmatterUrl(originalUrl, "original_url")
    return (
      <span className="publication-str">
        <a href={url.toString()} className="external" target="_blank" rel="noopener noreferrer">
          Published
        </a>
        {" on "}
        {dateElement}
      </span>
    )
  }

  return <span className="publication-str">Published on {dateElement}</span>
}

/** "Updated on <date>", linking to the page's source on GitHub. */
export function renderLastUpdated(fileData: QuartzPluginData): JSX.Element | null {
  const frontmatter = fileData.frontmatter
  if (!frontmatter?.date_updated || frontmatter.hide_metadata) {
    return null
  }

  const githubUrl = `${GITHUB_CONTENT_URL}${fileData.relativePath}`
  const githubLink = (
    <a href={githubUrl} className="external" target="_blank" rel="noopener noreferrer">
      Updated
    </a>
  )
  return (
    <span className="last-updated-str">
      {githubLink} on {renderLongDate(frontmatter.date_updated)}
    </span>
  )
}

/** Formats minutes as e.g. "30 minutes", "1 hour", or "2 hours 30 minutes"; "" for zero. */
export function processReadingTime(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const remainingMinutes = Math.ceil(minutes % 60)

  let timeString = ""

  if (hours > 0) {
    timeString += `${hours} hour${hours > 1 ? "s" : ""}`
    if (remainingMinutes > 0) {
      timeString += " "
    }
  }

  if (remainingMinutes > 0) {
    timeString += `${remainingMinutes} minute${remainingMinutes > 1 ? "s" : ""}`
  }

  return timeString
}

/** "Read time: <duration>", or an empty fragment when hidden or zero. */
export const renderReadingTime = (fileData: QuartzPluginData): JSX.Element => {
  if (fileData.frontmatter?.hide_reading_time) {
    // skipcq: JS-0424
    return <></>
  }

  const text = (fileData.readingTimeText ?? fileData.text) as string
  const { minutes } = readingTime(text)
  const displayedTime = processReadingTime(Math.ceil(minutes))
  if (!displayedTime) {
    // skipcq: JS-0424
    return <></>
  }

  return <span className="reading-time">Read time: {displayedTime}</span>
}

/** "Originally posted on <host>" for LessWrong linkposts. */
export const renderLinkpostInfo = (fileData: QuartzPluginData): JSX.Element | null => {
  const linkpostUrl = fileData.frontmatter?.["lw-linkpost-url"]
  if (typeof linkpostUrl !== "string") return null

  const url = parseFrontmatterUrl(linkpostUrl, "lw-linkpost-url")
  const displayText = url.hostname.replace(/^www\./, "")

  return (
    <span className="linkpost-info">
      Originally posted on{" "}
      <a href={linkpostUrl} className="external" target="_blank" rel="noopener noreferrer">
        <code>{displayText}</code>
      </a>
    </span>
  )
}

/** The "Tags" admonition, or an empty fragment for untagged pages. */
export const renderTags = (props: QuartzComponentProps): JSX.Element => {
  const tags = props.fileData.frontmatter?.tags
  if (!tags || tags.length === 0) {
    // skipcq: JS-0424
    return <></>
  }

  return (
    <blockquote className="admonition admonition-metadata" data-admonition="tag">
      <div className="admonition-title">
        <div className="admonition-title-inner">
          <div className="admonition-icon" />
          Tags
        </div>
      </div>
      <div className="admonition-content" id="tags">
        <TagListComponent {...props} />
      </div>
    </blockquote>
  )
}

/** "Sequence: <title>", linking to the sequence; null outside a sequence. */
export const renderSequenceTitleJsx = (fileData: QuartzPluginData) => {
  const sequence = fileData.frontmatter?.["lw-sequence-title"]
  if (!sequence) return null
  const sequenceLink = fileData.frontmatter?.["sequence-link"] as string | undefined
  if (!sequenceLink) return null

  return (
    <span>
      <b>Sequence:</b>{" "}
      <a href={sequenceLink} className="internal can-trigger-popover" style={{ cursor: "pointer" }}>
        {sequence}
      </a>
    </span>
  )
}

/** A "Previous:" or "Next:" line linking to a neighboring post in a sequence. */
function renderSequenceNeighbor(
  label: string,
  slug: string,
  title: string,
  style: JSX.CSSProperties,
): JSX.Element | null {
  if (!slug) return null
  return (
    <p style={style}>
      <b>{label}:</b>{" "}
      <a href={slug} className="internal can-trigger-popover">
        {renderTitleJsx(formatTitle(title))}
      </a>
    </p>
  )
}

/** Renders the previous post in a sequence. */
export const renderPreviousPostJsx = (fileData: QuartzPluginData) =>
  renderSequenceNeighbor(
    "Previous",
    (fileData.frontmatter?.["prev-post-slug"] as string) || "",
    (fileData.frontmatter?.["prev-post-title"] as string) || "",
    { margin: 0 },
  )

/** Renders the next post in a sequence. */
export const renderNextPostJsx = (fileData: QuartzPluginData) =>
  renderSequenceNeighbor(
    "Next",
    (fileData.frontmatter?.["next-post-slug"] as string) || "",
    (fileData.frontmatter?.["next-post-title"] as string) || "",
    { marginTop: ".5rem" },
  )

/** The sequence admonition: its title plus links to the previous and next posts. */
export const renderSequenceInfo = (fileData: QuartzPluginData): JSX.Element | null => {
  const sequenceTitleJsx = renderSequenceTitleJsx(fileData)
  if (!sequenceTitleJsx) return null

  const previousPostJsx = renderPreviousPostJsx(fileData)
  const nextPostJsx = renderNextPostJsx(fileData)

  return (
    <blockquote className="admonition admonition-metadata" data-admonition="example">
      <div className="admonition-title">
        <div className="admonition-title-inner">
          <span className="admonition-icon"></span>
          {sequenceTitleJsx}
        </div>
      </div>
      <div className="admonition-content">
        {previousPostJsx}
        {nextPostJsx}
      </div>
    </blockquote>
  )
}

/** The "About this post" admonition: reading time, linkpost source, and dates. */
export function renderPostStatistics(props: QuartzComponentProps): JSX.Element {
  const readingTime = renderReadingTime(props.fileData)
  const linkpostInfo = renderLinkpostInfo(props.fileData)
  const publicationInfo = renderPublicationInfo(props.fileData)
  const lastUpdated = renderLastUpdated(props.fileData)

  return (
    <blockquote
      id="post-statistics"
      className="admonition admonition-metadata"
      data-admonition="info"
    >
      <div className="admonition-title">
        <div className="admonition-title-inner">
          <div className="admonition-icon" />
          About this post
        </div>
      </div>
      <div className="admonition-content">
        <ul>
          {readingTime && <li>{readingTime}</li>}
          {linkpostInfo && <li>{linkpostInfo}</li>}
          {publicationInfo && <li>{publicationInfo}</li>}
          {lastUpdated && <li>{lastUpdated}</li>}
        </ul>
      </div>
    </blockquote>
  )
}

/** The metadata below a post: sequence info, tags, post statistics, and backlinks. */
export const ContentMetadata = (props: QuartzComponentProps) => {
  if (props.fileData.frontmatter?.hide_metadata) {
    return <div id="content-meta" />
  }

  const text = props.fileData.text
  const metadataElements = text
    ? [renderSequenceInfo(props.fileData), renderTags(props), renderPostStatistics(props)]
    : []

  return (
    <div id="content-meta">
      {metadataElements.filter(Boolean)}
      {text ? <Backlinks {...props} /> : null}
    </div>
  )
}

ContentMetadata.css = style

export default (() => ContentMetadata) satisfies QuartzComponentConstructor
