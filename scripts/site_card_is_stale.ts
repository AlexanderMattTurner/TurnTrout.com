/**
 * Prints `stale=true` when the live site's link-preview card isn't the one in
 * season today, else `stale=false`, in the form GITHUB_OUTPUT expects.
 *
 * Usage: npx tsx scripts/site_card_is_stale.ts
 */
import { cdnBaseUrl } from "../quartz/components/constants"
import { pacificToday } from "../quartz/components/seasonalThemes"
import { siteCardOn } from "../quartz/components/siteCard"
import { escapeHTML } from "../quartz/util/escape"

/** The home page sets no card of its own, so it shows the site card. */
const HOME_PAGE_URL = "https://turntrout.com/"

/** Whether a page showing the site card was built when a different card was in season. */
export function hasStaleCard(html: string, today: Date): boolean {
  if (!html.includes(`property="og:image" content="${cdnBaseUrl}/`)) {
    throw new Error("The page has no og:image card to compare")
  }
  return !html.includes(`property="og:image" content="${escapeHTML(siteCardOn(today).url)}"`)
}

// istanbul ignore next - CLI entrypoint
async function main(): Promise<void> {
  const response = await fetch(HOME_PAGE_URL)
  if (!response.ok) throw new Error(`${HOME_PAGE_URL} returned ${response.status}`)
  console.log(`stale=${hasStaleCard(await response.text(), pacificToday())}`)
}

// istanbul ignore next - CLI entrypoint
if (process.argv[1]?.endsWith("site_card_is_stale.ts")) {
  main().catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
}
