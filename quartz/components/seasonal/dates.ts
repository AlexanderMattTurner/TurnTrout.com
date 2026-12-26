/** Calendar days, both included. Each is UTC midnight of the day it names. */
export interface DateRange {
  readonly start: Date
  readonly end: Date
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

function calendarDay(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day))
}

export function christmas(year: number): Date {
  return calendarDay(year, 12, 25)
}

/** The holiday, the week before it, and the week after it. */
export function weekEitherSideOf(holiday: (year: number) => Date): (year: number) => DateRange {
  return (year) => {
    const day = holiday(year).getTime()
    return { start: new Date(day - WEEK_MS), end: new Date(day + WEEK_MS) }
  }
}

/** Whether the visitor's local calendar day is inside the range of any nearby year. */
export function isInSeason(dates: (year: number) => DateRange, now: Date): boolean {
  const today = calendarDay(now.getFullYear(), now.getMonth() + 1, now.getDate())
  // A range around New Year belongs to the year before or after today's
  return [-1, 0, 1].some((offset) => {
    const { start, end } = dates(now.getFullYear() + offset)
    return start <= today && today <= end
  })
}
