/**
 * The wall clock of a moment, the one home of the `H:mm` format the app shows times in (the usage
 * limit's row and status bar note, `renderer/usage-limit.ts`; the plan usage's status bar and the
 * statusLine's line, `shared/plan-usage.ts`). Compiled by the main and the renderer projects, so it
 * imports no `node:` module.
 */

/**
 * The `en-US` short weekdays `Intl.DateTimeFormat` gives, in `Date.getDay` order. The shown name is
 * the language file's (`renderer/until-time.ts` `weekdayName`), not the locale's, so the text does
 * not depend on which locale data the runtime carries.
 */
const SHORT_WEEKDAYS: readonly string[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export interface WallClock {
  /** `H:mm`: the hour without a leading zero (`1:05`, `22:20`). */
  time: string
  /** The weekday in `Date.getDay` order (0 is Sunday), or the raw short name for one `SHORT_WEEKDAYS` lacks. */
  weekday: number | string
  /** The calendar day (`YYYY-MM-DD`), to tell whether two times fall on the same day. */
  day: string
}

/**
 * The wall clock of a moment. `timeZone` is for the tests (an IANA name); the app leaves it out, so
 * the machine's own zone applies.
 */
export function wallClock(at: number, timeZone?: string): WallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    ...(timeZone === undefined ? {} : { timeZone }),
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at)
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? ''
  const weekday = part('weekday')
  return {
    time: `${String(Number(part('hour')))}:${part('minute')}`,
    weekday: SHORT_WEEKDAYS.includes(weekday) ? SHORT_WEEKDAYS.indexOf(weekday) : weekday,
    day: `${part('year')}-${part('month')}-${part('day')}`,
  }
}
