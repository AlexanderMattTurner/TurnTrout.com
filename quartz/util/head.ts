import { formatAuthors } from "../components/Authors"
import { formatTitle } from "../components/component_utils"
import { faviconUrl, simpleConstants } from "../components/constants"
import { seasonalThemes } from "../components/seasonalThemes"
import { applyTextTransforms } from "../plugins/transformers/formatting_improvement_html"
import { type QuartzPluginData } from "../plugins/vfile"
import { backgroundDark, backgroundLight } from "../styles/variables"
import { type GlobalConfiguration } from "./config"
import { escapeHTML } from "./escape"
import { type FullSlug, simplifySlug } from "./path"

const {
  defaultCardUrl,
  defaultDescription,
  defaultTitle,
  appleTouchIconUrl,
  faviconMimeType,
  defaultCardAlt,
  cardImageWidth,
  cardImageHeight,
  seasonalCards,
} = simpleConstants

interface HeadProps {
  cfg: GlobalConfiguration
  fileData: QuartzPluginData
  slug: FullSlug
  redirect?: {
    slug: FullSlug
    to: FullSlug
  }
}

/** Twitter card author meta tags, or empty string when no authors are configured. */
function maybeRenderAuthorTags(authors: readonly string[] | undefined): string {
  if (!authors || authors.length === 0) {
    return ""
  }
  const authorsString = formatAuthors(authors)
  return `
    <meta name="twitter:label1" content="Written by" />
    <meta name="twitter:data1" content="${escapeHTML(authorsString)}" />
  `
}

/** Open Graph video meta tag for the given preview URL, or empty string when undefined. */
export function maybeProduceVideoTag(videoPreview: string | undefined): string {
  if (!videoPreview) {
    return ""
  }
  return `<meta property="og:video" content="${escapeHTML(videoPreview)}" />`
}

/** Open Graph image meta tags for the social card image. */
function renderImageTags(cardImage: string, altText: string): string {
  return `
    <meta property="og:image" content="${escapeHTML(cardImage)}" />
    <meta property="og:image:width" content="${cardImageWidth}" />
    <meta property="og:image:height" content="${cardImageHeight}" />
    <meta property="og:image:alt" content="${escapeHTML(altText)}" />
  `
}

interface Card {
  readonly url: string
  readonly alt: string
}

/**
 * Card for pages without their own: the in-season theme's, else the site default.
 * Link-preview crawlers don't run scripts, so the build date decides.
 */
export function siteCardOn(today: Date): Card {
  const seasonal = Object.entries(seasonalCards).find(([themeId]) =>
    seasonalThemes.get(themeId)?.isInSeason(today),
  )
  return seasonal?.[1] ?? { url: defaultCardUrl, alt: defaultCardAlt }
}

/** Path the page's og:url points at: the canonical page for redirects, else its permalink. */
function ogUrlPath(
  fileData: QuartzPluginData,
  slug: FullSlug,
  redirect: HeadProps["redirect"],
): string {
  if (redirect) {
    return simplifySlug(redirect.to)
  }
  return (fileData.permalink as string) || (fileData.frontmatter?.permalink as string) || slug
}

/** Returns the inner HTML for the document `<head>`: title, OG/Twitter cards, icons, theme colors. */
export function renderHead({ cfg, fileData, slug, redirect }: HeadProps): string {
  const title = formatTitle(fileData.frontmatter?.title ?? defaultTitle)
  const description = applyTextTransforms(
    fileData.frontmatter?.description?.trim() ?? defaultDescription,
    { useNbsp: false },
  )

  const url = new URL(`https://${cfg.baseUrl ?? "turntrout.com"}`)
  const pageUrl = new URL(slug, url).href
  // og:url must be absolute; frontmatter permalinks are bare slugs like "design".
  const ogUrl = new URL(ogUrlPath(fileData, slug, redirect), url).href

  const siteCard = siteCardOn(new Date())
  const cardImageString = fileData.frontmatter?.card_image as string
  const cardImageUrl = cardImageString ?? siteCard.url
  const hasCustomCardImage = cardImageUrl !== siteCard.url
  let altCardText = siteCard.alt
  if (hasCustomCardImage) {
    altCardText = (fileData.frontmatter?.card_image_alt as string | undefined) ?? description
  }
  const imageTags = renderImageTags(cardImageUrl, altCardText)

  const authors = fileData.frontmatter?.authors
  const videoPreview = fileData.frontmatter?.video_preview_link as string | undefined
  const videoTags = videoPreview ? maybeProduceVideoTag(videoPreview) : ""

  return `
    <title>${escapeHTML(title)}</title>
    <meta name="description" content="${escapeHTML(description)}">
    <link rel="canonical" href="${escapeHTML(pageUrl)}" />
    <meta name="theme-color" content="${backgroundLight}" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="${backgroundDark}" media="(prefers-color-scheme: dark)" />
    <meta property="og:title" content="${escapeHTML(title)}" />
    <meta property="og:type" content="article" />
    <meta property="og:url" content="${escapeHTML(ogUrl)}" />
    <meta property="og:site_name" content="${escapeHTML(defaultTitle)}" />
    <meta property="og:description" content="${escapeHTML(description)}">
    ${videoTags}
    ${imageTags}

    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHTML(title)}" />
    <meta
      name="twitter:description"
      content="${escapeHTML(description)}"
    />
    <meta name="twitter:image" content="${escapeHTML(cardImageUrl)}" />
    <meta name="twitter:site" content="@Turn_Trout" />
    ${maybeRenderAuthorTags(authors)}

    <link rel="icon" href="${escapeHTML(faviconUrl)}" type="${escapeHTML(faviconMimeType)}" />
    <link rel="apple-touch-icon" href="${escapeHTML(appleTouchIconUrl)}" />
  `
}
