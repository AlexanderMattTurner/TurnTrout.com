import type { QuartzTransformerPlugin } from "../types"

export type MaybeDate = undefined | string | number

// Match a day-only "YYYY-MM-DD" string to parse as local midnight.
// Without this, JS parses such strings as UTC midnight, causing display dates
// to shift back a day in timezones behind UTC.
const DAY_ONLY_DATE_RE = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/

/** Parses a "YYYY-MM-DD" string as local midnight, throwing on an impossible date. */
function parseDayOnlyDate(fp: string, d: string, groups: Record<string, string>): Date {
  const monthNum = Number(groups.month)
  const dayNum = Number(groups.day)
  if (monthNum < 1 || monthNum > 12 || dayNum < 1 || dayNum > 31) {
    throw new Error(`Invalid date "${d}" in \`${fp}\`: month must be 1-12 and day must be 1-31`)
  }
  const date = new Date(Number(groups.year), monthNum - 1, dayNum)
  if (date.getMonth() !== monthNum - 1 || date.getDate() !== dayNum) {
    throw new Error(`Invalid date "${d}" in \`${fp}\`: day is out of range for the given month`)
  }
  return date
}

/**
 * Parses a frontmatter date; an absent date becomes now. Throws on an
 * unparseable date, naming the file `fp`.
 */
export function coerceDate(fp: string, d: MaybeDate): Date {
  const dayOnlyGroups = typeof d === "string" ? DAY_ONLY_DATE_RE.exec(d)?.groups : undefined
  const parsedDate = dayOnlyGroups
    ? parseDayOnlyDate(fp, d as string, dayOnlyGroups)
    : new Date(d as string | number)
  const isInvalidDate = isNaN(parsedDate.getTime()) || parsedDate.getTime() === 0
  if (isInvalidDate && d !== undefined) {
    throw new Error(
      `Invalid date "${d}" in \`${fp}\`. Supported formats: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date#date_time_string_format`,
    )
  }
  return isInvalidDate ? new Date() : parsedDate
}

export const CreatedModifiedDate: QuartzTransformerPlugin = () => ({
  name: "CreatedModifiedDate",
  markdownPlugins() {
    return [
      () => (_tree, file) => {
        const fp = file.data.filePath || ""
        const published = file.data.frontmatter?.date_published as MaybeDate
        const modified = file.data.frontmatter?.date_updated as MaybeDate

        file.data.dates = {
          created: coerceDate(fp, published),
          modified: coerceDate(fp, modified),
          published: coerceDate(fp, published),
        }
      },
    ]
  },
})

declare module "vfile" {
  interface DataMap {
    dates: {
      created: Date
      modified: Date
      published: Date
    }
  }
}
