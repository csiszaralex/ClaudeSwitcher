import type { WeeklyReset } from '../shared/excluded-sessions.js'
import { t } from '../shared/i18n.js'
import { foldForSearch } from './session-search.js'

/**
 * The times of a timed exclusion (Shift+Delete or Shift+Backspace on a row, the bar under it,
 * `UntilBar.tsx`): the Hungarian time phrases the bar's field takes in every GUI language (`parseUntil`, pure, no AI:
 * what the user types is not translated), the bar's presets
 * (`untilPresets`), the next weekly reset (`nextWeeklyReset`), how a time reads in the bar's
 * preview and in the row's tags (`untilClock`), and the warning after midnight (`midnightWarning`).
 * Every time is the machine's local time, computed with the `Date` setters, so a change of the
 * clocks (DST) is the platform's.
 */

/** The bar's texts, each read in the active language when it is used. */
export const UNTIL_TEXT = {
  get oneHour(): string {
    return t('until.preset.oneHour')
  },
  get tomorrowMorning(): string {
    return t('until.preset.tomorrowMorning')
  },
  get mondayMorning(): string {
    return t('until.preset.mondayMorning')
  },
  /** The preset of this morning, only after midnight (`isAfterMidnight`). */
  get thisMorning(): string {
    return t('until.preset.thisMorning')
  },
  /** The preset of the weekly reset, while `config.json` has one (`weeklyReset`). */
  get weeklyReset(): string {
    return t('until.preset.weeklyReset')
  },
  /** The preset of the session's own usage limit, while its reset time is ahead. */
  get limitReset(): string {
    return t('until.preset.limitReset')
  },
  get placeholder(): string {
    return t('until.placeholder')
  },
  get fieldLabel(): string {
    return t('until.fieldLabel')
  },
  /** The preview of a text the parser does not take: Enter does nothing then. */
  get unknown(): string {
    return t('until.unknown')
  },
  /** The preview of a text that names a time already gone (`ma reggel` at noon): Enter does nothing then. */
  get past(): string {
    return t('until.past')
  },
  /** The preview of a resolved time. */
  preview: (until: number, now: number): string => t('until.until', { when: untilClock(until, now) }),
  /** The warning under the preview after midnight (`midnightWarning`): the time by its weekday, never as `holnap`. */
  afterMidnight: (until: number): string => t('until.afterMidnight', { when: weekdayClock(until) }),
  get keys(): string {
    return t('until.keys')
  },
}

/**
 * The weekday names the parser takes, Hungarian in every GUI language, in the order `Date.getDay`
 * counts them (Sunday first).
 */
const PARSED_WEEKDAYS: readonly string[] = ['vasárnap', 'hétfő', 'kedd', 'szerda', 'csütörtök', 'péntek', 'szombat']

/** The message of each weekday's name, in `Date.getDay` order (Sunday first). */
const WEEKDAY_KEYS = [
  'time.weekday.sunday',
  'time.weekday.monday',
  'time.weekday.tuesday',
  'time.weekday.wednesday',
  'time.weekday.thursday',
  'time.weekday.friday',
  'time.weekday.saturday',
] as const

/** A weekday's name in the active language, by its `Date.getDay` number; the usage limit's texts use it too. */
export function weekdayName(day: number): string {
  const key = WEEKDAY_KEYS[day]
  return key === undefined ? '' : t(key)
}

/** The parts of the day and their time. */
const PARTS: Readonly<Record<string, readonly [number, number]>> = {
  reggel: [8, 0],
  delelott: [11, 0],
  del: [12, 0],
  delutan: [17, 0],
  este: [20, 0],
}

/** The time a day named alone means: its morning. */
const MORNING = PARTS['reggel'] ?? [8, 0]

/** The days named relative to today, by how many days ahead. */
const RELATIVE_DAYS: Readonly<Record<string, number>> = { ma: 0, holnap: 1, holnaputan: 2 }

/** The weekday names as the parser compares them (folded, `foldForSearch`), to their `Date.getDay` number. */
const WEEKDAYS: ReadonlyMap<string, number> = new Map(PARSED_WEEKDAYS.map((name, day) => [foldForSearch(name), day]))

/** The units of a duration, in minutes; `nap` is a calendar day (`addDays`), not 1440 minutes. */
const MINUTES_OF_UNIT: Readonly<Record<string, number>> = { perc: 1, ora: 60 }

/** The time forms: `9`, `9:30`, `09:30`, and `14h`. */
const CLOCK = /^(\d{1,2})(?::(\d{2}))?$/
const CLOCK_H = /^(\d{1,2})h$/

/**
 * A resolved time. `relativeDays` is set when the phrase named its day from today (`ma` 0, `holnap`
 * 1, `holnapután` 2): after midnight such a day counts from the day that has just begun
 * (`midnightWarning`).
 */
export interface UntilTime {
  kind: 'time'
  until: number
  relativeDays?: number
}

/** What the bar's field reads: a time, a time already gone, or nothing it understands. */
export type UntilParse = UntilTime | { kind: 'past' } | { kind: 'unknown' }

const UNKNOWN: UntilParse = { kind: 'unknown' }

/** `now`'s day plus `days` (calendar days) at `hour:minute`, local time. */
function atDay(now: number, days: number, hour: number, minute: number): number {
  const date = new Date(now)
  date.setDate(date.getDate() + days)
  date.setHours(hour, minute, 0, 0)
  return date.getTime()
}

/** `now` plus `days` calendar days, at the same clock time. */
function addDays(now: number, days: number): number {
  const date = new Date(now)
  date.setDate(date.getDate() + days)
  return date.getTime()
}

/** The time a part of the day or a time form in one word means, as `[hour, minute]`, or `undefined`. */
function clockOf(word: string): readonly [number, number] | undefined {
  const part = PARTS[word]
  if (part !== undefined) return part
  const match = CLOCK.exec(word) ?? CLOCK_H.exec(word)
  if (match === null) return undefined
  const hour = Number(match[1])
  const minute = match[2] === undefined ? 0 : Number(match[2])
  return hour <= 23 && minute <= 59 ? [hour, minute] : undefined
}

/** A positive whole number of the duration's amount, or `undefined`. */
function amountOf(word: string): number | undefined {
  if (!/^\d+$/.test(word)) return undefined
  const amount = Number(word)
  return amount >= 1 ? amount : undefined
}

/**
 * A duration from now: `N perc`, `N óra`, `fél óra`, `másfél óra`, `N nap`, each with an optional
 * `múlva` after it. `undefined` when the words are not one.
 */
function durationOf(words: readonly string[], now: number): number | undefined {
  const [amount, unit, after, ...rest] = words
  if (amount === undefined || unit === undefined || rest.length > 0 || (after !== undefined && after !== 'mulva')) return undefined
  if (amount === 'fel' || amount === 'masfel') return unit === 'ora' ? now + (amount === 'fel' ? 30 : 90) * 60_000 : undefined
  const count = amountOf(amount)
  if (count === undefined) return undefined
  if (unit === 'nap') return addDays(now, count)
  const minutes = MINUTES_OF_UNIT[unit]
  return minutes === undefined ? undefined : now + count * minutes * 60_000
}

/** A day and a time of it: `[day] [part or time]`, at least one of the two. `undefined` when the words are not one. */
function dayTimeOf(words: readonly string[], now: number): UntilParse | undefined {
  if (words.length === 0 || words.length > 2) return undefined
  const [first = '', second] = words
  const firstClock = clockOf(first)
  if (words.length === 1 && firstClock !== undefined) {
    // A part or a time alone: today if it is still ahead, else tomorrow.
    const today = atDay(now, 0, firstClock[0], firstClock[1])
    return { kind: 'time', until: today > now ? today : atDay(now, 1, firstClock[0], firstClock[1]) }
  }
  const clock = second === undefined ? MORNING : clockOf(second)
  if (clock === undefined) return undefined
  const [hour, minute] = clock
  const relative = RELATIVE_DAYS[first]
  if (relative !== undefined) {
    const until = atDay(now, relative, hour, minute)
    return until > now ? { kind: 'time', until, relativeDays: relative } : { kind: 'past' }
  }
  const weekday = WEEKDAYS.get(first)
  if (weekday === undefined) return undefined
  // The next such day; today only while the time is still ahead, else a week later.
  const ahead = (weekday - new Date(now).getDay() + 7) % 7
  const until = atDay(now, ahead, hour, minute)
  return { kind: 'time', until: until > now ? until : atDay(now, ahead + 7, hour, minute) }
}

/**
 * The time a phrase of the bar's field means, from `now`, in local time. Accents and case do not
 * matter (`csutortok` is `csütörtök`, `foldForSearch`), and the words are split at any whitespace.
 * It takes:
 * - a duration (`durationOf`): `30 perc`, `2 óra`, `fél óra`, `másfél óra`, `3 nap`, each with an
 *   optional `múlva` (`2 óra múlva`); `N nap` is N calendar days from now, at the same clock time;
 * - a part of the day: `reggel` 08:00, `délelőtt` 11:00, `dél` 12:00, `délután` 17:00, `este` 20:00;
 * - a time: `9`, `9:30`, `09:30`, `14h` (0:00 to 23:59);
 * - a day: `ma`, `holnap`, `holnapután`, or a weekday name (`hétfő` … `vasárnap`), alone (its
 *   morning, 08:00) or followed by a part or a time (`csütörtök reggel`, `holnap 9`);
 * - `limit` alone: the next weekly reset, when `weeklyReset` is set.
 * A part or a time alone is today while it is ahead, else tomorrow. A weekday is its next day; if
 * that is today and the time has passed, a week later. A day named with `ma`, `holnap` or
 * `holnapután` whose time has passed gives `past`. Anything else, an unknown word left over
 * included, gives `unknown`: never a partial guess.
 */
export function parseUntil(text: string, now: number, weeklyReset: WeeklyReset | undefined): UntilParse {
  const words = foldForSearch(text).split(/\s+/).filter((word) => word !== '')
  if (words.length === 1 && words[0] === 'limit') {
    return weeklyReset === undefined ? UNKNOWN : { kind: 'time', until: nextWeeklyReset(weeklyReset, now) }
  }
  const duration = durationOf(words, now)
  const result = duration === undefined ? dayTimeOf(words, now) : { kind: 'time' as const, until: duration }
  // A time outside the range of a `Date` (a duration of a billion days) is no time.
  if (result === undefined || (result.kind === 'time' && Number.isNaN(new Date(result.until).getTime()))) return UNKNOWN
  return result
}

/** The next weekly reset after `now`: this week's, while it is ahead, else next week's. */
export function nextWeeklyReset(reset: WeeklyReset, now: number): number {
  const ahead = (reset.weekday - new Date(now).getDay() + 7) % 7
  const until = atDay(now, ahead, reset.hour, reset.minute)
  return until > now ? until : atDay(now, ahead + 7, reset.hour, reset.minute)
}

/** One preset of the bar: its label and its time. */
export interface UntilPreset {
  label: string
  time: UntilTime
}

/**
 * The hour the night ends: from midnight until this hour (04:00) a `holnap` most likely means the
 * coming morning, which is already today (`isAfterMidnight`).
 */
const NIGHT_ENDS_HOUR = 4

/** Whether `now` is after midnight and before `NIGHT_ENDS_HOUR`, local time. */
function isAfterMidnight(now: number): boolean {
  return new Date(now).getHours() < NIGHT_ENDS_HOUR
}

/**
 * The fixed presets: the phrase the parser reads for its time, its label in the active language,
 * and whether it shows only after midnight (`isAfterMidnight`).
 */
const FIXED_PRESETS: readonly { phrase: string; label: () => string; afterMidnightOnly?: true }[] = [
  // After midnight "this morning" is the morning the user usually means (the owner, 2026-12-03).
  { phrase: 'ma reggel', label: () => UNTIL_TEXT.thisMorning, afterMidnightOnly: true },
  { phrase: '1 óra', label: () => UNTIL_TEXT.oneHour },
  { phrase: 'holnap reggel', label: () => UNTIL_TEXT.tomorrowMorning },
  { phrase: 'hétfő reggel', label: () => UNTIL_TEXT.mondayMorning },
]

/**
 * The bar's presets at `now`, in their order: after midnight (`isAfterMidnight`) this morning (`ma
 * reggel`, the same clock time as `holnap reggel`) first, then one hour (`1 óra`), tomorrow morning
 * (`holnap reggel`), Monday morning (`hétfő reggel`), then the weekly reset while `config.json` has
 * one, and the session's usage limit reset while it (`limitResetsAt`, renderer `usage-limit.ts`
 * `sessionUsageLimit`) is in the future. The first one is what Enter takes on an empty field.
 */
export function untilPresets(now: number, weeklyReset: WeeklyReset | undefined, limitResetsAt: number | undefined): UntilPreset[] {
  const presets: UntilPreset[] = []
  for (const preset of FIXED_PRESETS) {
    if (preset.afterMidnightOnly === true && !isAfterMidnight(now)) continue
    const parsed = parseUntil(preset.phrase, now, undefined)
    if (parsed.kind === 'time') presets.push({ label: preset.label(), time: parsed })
  }
  if (weeklyReset !== undefined) presets.push({ label: UNTIL_TEXT.weeklyReset, time: { kind: 'time', until: nextWeeklyReset(weeklyReset, now) } })
  if (limitResetsAt !== undefined && limitResetsAt > now) presets.push({ label: UNTIL_TEXT.limitReset, time: { kind: 'time', until: limitResetsAt } })
  return presets
}

/**
 * The warning the bar shows under its preview (`UNTIL_TEXT.afterMidnight`), or `undefined`: after
 * midnight (`isAfterMidnight`), for a time whose phrase named a later day from today
 * (`UntilTime.relativeDays`: `holnap`, `holnapután`, the `holnap reggel` preset included), because
 * at 01:30 a user who says `holnap` most likely means the coming morning, which is today. Not for a
 * phrase that names today (`ma reggel`), a weekday (it names its day outright), a duration (`1 óra`,
 * `2 nap`: counted from now), a part of the day or a time alone (today while it is ahead), or the
 * weekly and the limit reset. It never blocks: Enter still takes the time.
 */
export function midnightWarning(choice: UntilParse, now: number): string | undefined {
  if (choice.kind !== 'time' || choice.relativeDays === undefined || choice.relativeDays < 1 || !isAfterMidnight(now)) return undefined
  return UNTIL_TEXT.afterMidnight(choice.until)
}

const DAY_MS = 86_400_000

/** The local midnight of the moment's day. */
function midnight(at: number): number {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * How a time reads, seen from `now`, in local time: its day and its `HH:MM`. The day is today,
 * tomorrow or yesterday (`ma`, `holnap`, `tegnap`); 2 to 6 days ahead its weekday name; any other day
 * its date (`2026. 12. 03.`, `time.date`), so a time more than six days away never reads as a
 * weekday of this week.
 */
export function untilClock(at: number, now: number): string {
  const date = new Date(at)
  // Rounded: a day with a change of the clocks is 23 or 25 hours long.
  const days = Math.round((midnight(at) - midnight(now)) / DAY_MS)
  return t('time.dayAndTime', { day: dayWord(days, date), time: clockText(date) })
}

/** A time as its weekday and its `HH:MM`, whatever day it is (`csütörtök 08:00`), for the warning after midnight. */
function weekdayClock(at: number): string {
  const date = new Date(at)
  return t('time.dayAndTime', { day: weekdayName(date.getDay()), time: clockText(date) })
}

/** The `HH:MM` of a local time. */
function clockText(date: Date): string {
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`
}

/** The day of `date`, `days` days from today, as `untilClock` names it. */
function dayWord(days: number, date: Date): string {
  if (days === 0) return t('time.today')
  if (days === 1) return t('time.tomorrow')
  if (days === -1) return t('time.yesterday')
  if (days >= 2 && days <= 6) return weekdayName(date.getDay())
  return t('time.date', { year: date.getFullYear(), month: twoDigits(date.getMonth() + 1), day: twoDigits(date.getDate()) })
}
