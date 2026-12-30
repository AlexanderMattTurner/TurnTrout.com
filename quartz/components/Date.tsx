import type { JSX } from "preact"

// skipcq: JS-W1028
import React from "react"

import { type QuartzPluginData } from "../plugins/vfile"
import { type GlobalConfiguration } from "../util/config"
import { locale } from "./constants"

/** The page's date of the configured `defaultDateType`, if it has one. */
export function getDate(cfg: GlobalConfiguration, data: QuartzPluginData): Date | undefined {
  if (!cfg.defaultDateType) {
    throw new Error(
      "Field 'defaultDateType' was not set in the configuration object of quartz.config.ts. See https://quartz.jzhao.xyz/configuration#general-configuration for more details.",
    )
  }
  return data.dates?.[cfg.defaultDateType]
}

/** The ordinal suffix for a day of the month: "st", "nd", "rd", or "th" (11th–13th included). */
export function getOrdinalSuffix(number: number): string {
  if (number > 31 || number < 0) {
    throw new Error("Number must be between 0 and 31")
  }

  if (number >= 11 && number <= 13) {
    return "th"
  }
  switch (number % 10) {
    case 1:
      return "st"
    case 2:
      return "nd"
    case 3:
      return "rd"
    default:
      return "th"
  }
}

/**
 * Formats a Date object into HTML for its month and day, e.g. "August 1st" with a styled suffix.
 */
export function formatMonthDay(
  d: Date,
  monthFormat: "long" | "short",
  extraOrdinalStyling?: string,
): string {
  const month = d.toLocaleDateString(locale, { month: monthFormat })
  const day = d.getDate()
  const style = extraOrdinalStyling ? ` style="${extraOrdinalStyling}"` : ""
  return `${month} <span class="date-ordinal-num">${day}</span><span class="ordinal-suffix"${style}>${getOrdinalSuffix(day)}</span>`
}

/**
 * Formats a date as e.g. "August 1st, 2023". With `formatOrdinalSuffix`, the day
 * and suffix are wrapped in spans for superscript styling, so the result is HTML.
 */
export function formatDate(
  d: Date,
  monthFormat: "long" | "short" = "short",
  includeOrdinalSuffix = true,
  formatOrdinalSuffix = true,
  extraOrdinalStyling?: string,
): string {
  const year = d.getFullYear()
  if (includeOrdinalSuffix && formatOrdinalSuffix) {
    return `${formatMonthDay(d, monthFormat, extraOrdinalStyling)}, ${year}`
  }
  const month = d.toLocaleDateString(locale, { month: monthFormat })
  const day = d.getDate()
  return `${month} ${day}${includeOrdinalSuffix ? getOrdinalSuffix(day) : ""}, ${year}`
}

interface DateElementProps {
  monthFormat?: "long" | "short"
  includeOrdinalSuffix?: boolean
  date: Date | string
  formatOrdinalSuffix?: boolean
}

/**
 * Parses a frontmatter date at local midnight, so the rendered day and the
 * `datetime` attribute don't shift by one in timezones behind UTC. YAML parses
 * `date: 2024-01-15` to a Date at UTC midnight, so a Date is rebuilt from its
 * UTC calendar fields; a "YYYY-MM-DD" string is read as a local date.
 */
const parseDate = (date: Date | string): Date => {
  if (date instanceof Date) {
    return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  }
  const match = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/.exec(date)
  if (match?.groups) {
    const { year, month, day } = match.groups
    return new Date(Number(year), Number(month) - 1, Number(day))
  }
  return new Date(date)
}

/**
 * Formats a Date as `YYYY-MM-DD` from its local calendar fields, matching how
 * the visible date is rendered.
 */
export function toISODate(d: Date): string {
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

/** A `<time>` element showing the formatted date, with a `YYYY-MM-DD` `datetime`. */
export const DateElement = ({
  date,
  monthFormat,
  includeOrdinalSuffix,
  formatOrdinalSuffix,
}: DateElementProps): JSX.Element => {
  const dateObj = parseDate(date)

  if (isNaN(dateObj.getTime())) {
    throw new Error(`date must be a valid Date object or date string: ${date}`)
  }

  return (
    <time
      dateTime={toISODate(dateObj)}
      // skipcq: JS-0440
      dangerouslySetInnerHTML={{
        __html: formatDate(dateObj, monthFormat, includeOrdinalSuffix, formatOrdinalSuffix, ""),
      }}
    />
  )
}
