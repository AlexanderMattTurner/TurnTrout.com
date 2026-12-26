/** Calendar days, both included. Each is UTC midnight of the day it names. */
export interface DateRange {
  readonly start: Date
  readonly end: Date
}

function calendarDay(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day))
}

function addDays(date: Date, days: number): Date {
  return calendarDay(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate() + days)
}

export function christmas(year: number): Date {
  return calendarDay(year, 12, 25)
}

/** The fourth Thursday of November. */
export function thanksgiving(year: number): Date {
  const thursday = 4
  const firstWeekday = calendarDay(year, 11, 1).getUTCDay()
  return calendarDay(year, 11, 22 + ((thursday - firstWeekday + 7) % 7))
}

/** Western Easter Sunday, by the anonymous Gregorian algorithm. */
export function easter(year: number): Date {
  const goldenNumber = year % 19
  const century = Math.floor(year / 100)
  const yearOfCentury = year % 100
  const lunarCorrection = Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3)
  const epact = (19 * goldenNumber + century - Math.floor(century / 4) - lunarCorrection + 15) % 30
  const weekday =
    (32 + 2 * (century % 4) + 2 * Math.floor(yearOfCentury / 4) - epact - (yearOfCentury % 4)) % 7
  const lateMoonCorrection = Math.floor((goldenNumber + 11 * epact + 22 * weekday) / 451)
  const daysFromMarchStart = epact + weekday - 7 * lateMoonCorrection + 114
  return calendarDay(year, Math.floor(daysFromMarchStart / 31), (daysFromMarchStart % 31) + 1)
}

/** The holiday, the week before it, and the week after it. */
export function weekEitherSideOf(holiday: (year: number) => Date): (year: number) => DateRange {
  return (year) => ({ start: addDays(holiday(year), -7), end: addDays(holiday(year), 7) })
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
