import { twemojiBaseUrl } from "./constants"

/**
 * Returns the LCP-eligible content image `src` for an `<img>` tag, or `null`
 * when the tag is a favicon, a Twemoji glyph, or has no `src`.
 */
function lcpImageSrc(imgTag: string): string | null {
  if (/\bfavicon\b/.test(imgTag)) return null
  const src = imgTag.match(/\bsrc="(?<srcValue>[^"]*)"/)?.groups?.["srcValue"]
  if (src === undefined) return null
  // Twemoji glyphs are tiny inline characters, never the LCP element.
  if (src.startsWith(twemojiBaseUrl)) return null
  return src
}

/** Sets `name="value"` on an `<img>` tag string, replacing any existing value. */
function setImgAttribute(imgTag: string, name: string, value: string): string {
  const existing = new RegExp(`\\b${name}="[^"]*"`)
  if (existing.test(imgTag)) return imgTag.replace(existing, `${name}="${value}"`)
  return imgTag.replace("<img ", `<img ${name}="${value}" `)
}

/** Promotes an `<img>` tag string to `loading="eager"` and `fetchpriority="high"`. */
function promoteImgTag(imgTag: string): string {
  return setImgAttribute(setImgAttribute(imgTag, "loading", "eager"), "fetchpriority", "high")
}

type ImgCandidate = { index: number; tag: string; src: string }

/** The LCP-eligible `<img>` tags that start in `html` between `start` and `end`, in order. */
function findCandidates(html: string, start: number, end: number): ImgCandidate[] {
  const imgRegex = /<img\s[^>]*>/g
  imgRegex.lastIndex = start

  const candidates: ImgCandidate[] = []
  let match: RegExpExecArray | null
  while ((match = imgRegex.exec(html)) !== null && match.index < end) {
    const src = lcpImageSrc(match[0])
    if (src !== null) candidates.push({ index: match.index, tag: match[0], src })
  }
  return candidates
}

/**
 * If `imgIdx` falls inside an `<img-comparison-slider>` within the article,
 * returns the slider's inner `[start, end)` range; otherwise `null`.
 */
function enclosingSliderRange(
  html: string,
  articleIdx: number,
  imgIdx: number,
): { start: number; end: number } | null {
  const openIdx = html.lastIndexOf("<img-comparison-slider", imgIdx)
  if (openIdx < articleIdx) return null

  const start = html.indexOf(">", openIdx) + 1
  const end = html.indexOf("</img-comparison-slider>", start)
  // The image is enclosed only when the slider closes after it.
  if (end <= imgIdx) return null

  return { start, end }
}

/**
 * Adds a `<link rel="preload">` to `<head>` for each `src` not already preloaded.
 * `crossorigin` on the preload must match the <img>'s CORS mode. All content
 * images are CDN-sourced and carry `crossorigin="anonymous"`.
 */
function addImagePreloads(html: string, srcs: readonly string[]): string {
  for (const src of srcs) {
    if (!html.includes(`<link rel="preload" href="${src}" as="image"`)) {
      html = html.replace(
        "</head>",
        `<link rel="preload" href="${src}" as="image" crossorigin="anonymous"/></head>`,
      )
    }
  }
  return html
}

/**
 * Post-processes rendered HTML to ensure the LCP image has `loading="eager"`,
 * `fetchpriority="high"`, and a matching `<link rel="preload">` in `<head>`.
 *
 * The LCP candidate is the first content image in the article. Inside an
 * `<img-comparison-slider>`, two equally sized images overlap and the browser
 * can pick the second (overlay) image as the LCP element, so every image in the
 * slider is promoted.
 *
 * Catches images from React components that bypass the CrawlLinks transformer
 * pipeline. Idempotent: pages already optimized by the transformer are
 * unchanged.
 */
export function optimizeLcpImage(html: string): string {
  const articleIdx = html.indexOf("<article")
  if (articleIdx === -1) return html

  const articleEndIdx = html.indexOf("</article>", articleIdx)
  if (articleEndIdx === -1) return html

  const candidates = findCandidates(html, articleIdx, articleEndIdx)
  if (candidates.length === 0) return html

  const sliderRange = enclosingSliderRange(html, articleIdx, candidates[0].index)
  const targets = sliderRange
    ? candidates.filter((c) => c.index < sliderRange.end)
    : [candidates[0]]

  // Rewrite tags back-to-front so earlier indices stay valid as the string grows.
  for (const { index, tag } of targets.toReversed()) {
    html = html.slice(0, index) + promoteImgTag(tag) + html.slice(index + tag.length)
  }

  return addImagePreloads(
    html,
    targets.map(({ src }) => src),
  )
}
