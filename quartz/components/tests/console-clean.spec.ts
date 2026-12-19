import { expect, test } from "./fixtures"
import { gotoPage } from "./visual_utils"

// The set of pages covered mirrors `.github/lighthouse-full-config.json`'s
// urls, so anything that fails the Lighthouse `errors-in-console` audit
// also fails here — plus warnings, which Lighthouse can't check.
const PAGES_TO_CHECK: readonly string[] = [
  "/",
  "/design",
  "/about",
  "/professional",
  "/test-page",
  "/posts",
]

// PLAYWRIGHT_BASE_URL lets CI rerun this spec against the deployed CF Pages
// preview URL. Localhost catches code-side bugs; the preview run catches
// edge-only failures (CF Speed Brain, CSP, CORS misconfigs, Page Functions)
// that the local dev server can't reproduce.
const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:8080"
const ENV_LABEL = process.env.PLAYWRIGHT_BASE_URL ? "PREVIEW" : "LOCAL"

// This spec asserts console cleanliness of the page as users receive it, so
// every asset request must hit the real CDN.
test.use({ stubCdnAssets: false })

// Known-benign console output, each entry outside our control.
const ALLOWED_PATTERNS: readonly RegExp[] = [
  // Third-party analytics; fails under ad-blockers or without outbound network.
  /umami\.is/i,
  /umami\.dev/i,
  // Firefox can't decode the hvc1 <source>, warns, then plays the H.264 fallback.
  /codecs=hvc1/i,
  /Trying to load from next <source> element/i,
  // Firefox deprecation warning for `mathvariant`, which KaTeX still emits.
  /mathvariant.*deprecated/i,
  // Firefox builds MathML frames as the parser flushes, so a flush mid-<mfrac>
  // complains about an unfinished subtree. The parsed DOM is correct; truly
  // broken math becomes a `.katex-error`, which the build already rejects.
  /Invalid markup: Incorrect number of children for <\w+\/> tag\./,
  // Admonition icons preloaded for types absent from this page.
  /was preloaded using link preload but not used/i,
  // The /about feedback embed bundles a PouchDB that logs a deprecation warning.
  /palform\.app/i,
  // Preconnect is a speculative hint; the real fetch is judged on its own.
  /^Failed to preconnect to \S+ Error: The request timed out\.$/,
]

function isAllowed(text: string): boolean {
  return ALLOWED_PATTERNS.some((pattern) => pattern.test(text))
}

// WebKit's resource-timeout console error carries the URL in
// `msg.location().url`, not the message text.
const RESOURCE_TIMEOUT_PATTERN = /^Failed to load resource: The request timed out\.$/

// Firefox wraps its warnings as `[JavaScript Warning: "..." {file: "..." line: N}]`
// and reports the affected URL in `msg.location().url`.
const ORB_BLOCKED_PATTERN = /A resource is blocked by OpaqueResponseBlocking/
const MEDIA_LOAD_PAUSED_PATTERN = /All candidate resources failed to load\. Media load paused\./
const MEDIA_URL_PATTERN = /\.(?:webm|mp4|mov|m4v|mp3|m4a|ogg|wav)(?:[?#]|$)/i

// A network-layer failure is excused only for another origin: this spec
// fetches real CDN assets, and a cross-origin fetch rides the public
// network, where a timeout is weather rather than a code signal — a wrong
// URL 404s deterministically and still fails. A same-origin asset is served
// by the deployment under test, so a failure there (or one with no
// attributable URL) is a real failure.
function isCrossOriginUrl(locationUrl: string): boolean {
  return locationUrl !== "" && !locationUrl.startsWith(BASE_URL)
}

function isCrossOriginResourceTimeout(text: string, locationUrl: string): boolean {
  return RESOURCE_TIMEOUT_PATTERN.test(text) && isCrossOriginUrl(locationUrl)
}

// Firefox's OpaqueResponseBlocking can reject a cross-origin media response
// when the CDN's reply arrives degraded (e.g. a range request answered
// without the headers ORB requires). The blocked URL is in
// `msg.location().url`, so a same-origin block — a header bug in the
// deployment under test — still fails.
function isCrossOriginOrbBlock(text: string, locationUrl: string): boolean {
  return ORB_BLOCKED_PATTERN.test(text) && isCrossOriginUrl(locationUrl)
}

interface ConsoleSuspect {
  readonly type: string
  readonly text: string
  readonly locationUrl: string
}

// "All candidate resources failed to load. Media load paused." names only the
// page, not the failed resource, and Firefox can emit it before the ORB
// warning that explains it — so it is judged after the run, against the full
// message set: excused only when some cross-origin media URL on the page
// already failed for an excused network reason. With no such failure, every
// candidate died same-origin and the warning stays a real failure.
function isExcusedConsoleMessage(
  suspect: ConsoleSuspect,
  allSuspects: readonly ConsoleSuspect[],
): boolean {
  const { text, locationUrl } = suspect
  if (isCrossOriginResourceTimeout(text, locationUrl)) return true
  if (isCrossOriginOrbBlock(text, locationUrl)) return true
  if (MEDIA_LOAD_PAUSED_PATTERN.test(text)) {
    return allSuspects.some(
      (other) =>
        MEDIA_URL_PATTERN.test(other.locationUrl) &&
        (isCrossOriginResourceTimeout(other.text, other.locationUrl) ||
          isCrossOriginOrbBlock(other.text, other.locationUrl)),
    )
  }
  return false
}

for (const slug of PAGES_TO_CHECK) {
  test(`no unexpected console output on ${ENV_LABEL} ${slug}`, async ({ page }) => {
    const suspects: ConsoleSuspect[] = []
    const pageErrors: string[] = []

    page.on("console", (msg) => {
      const type = msg.type()
      if (type !== "error" && type !== "warning") return
      const text = msg.text()
      // WebKit puts a failed resource's URL in the location, not the text.
      const locationUrl = msg.location()?.url ?? ""
      if (isAllowed(text) || isAllowed(locationUrl)) return
      suspects.push({ type, text, locationUrl })
    })

    page.on("pageerror", (err) => {
      if (isAllowed(err.message)) return
      pageErrors.push(`[pageerror] ${err.message}`)
    })

    await gotoPage(page, `${BASE_URL}${slug}`)
    // Sub-resource fetches can log after `load`; that late output is this
    // spec's subject, so network idle is the condition under test.
    // eslint-disable-next-line playwright/no-networkidle
    await page.waitForLoadState("networkidle")

    const offenders = suspects
      .filter((suspect) => !isExcusedConsoleMessage(suspect, suspects))
      .map(
        ({ type, text, locationUrl }) =>
          `[${type}] ${text}${locationUrl ? ` (${locationUrl})` : ""}`,
      )
      .concat(pageErrors)

    expect(
      offenders,
      `Unexpected console output on ${ENV_LABEL} ${slug}:\n${offenders.join("\n")}`,
    ).toEqual([])
  })
}
