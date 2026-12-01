import type { SessionStatus, UsageLimit } from '@claudeswitcher/core'
import { isRecord, USAGE_LIMIT_KIND } from '@claudeswitcher/core/browser'
import { t } from '../shared/i18n.js'
import { wallClock } from '../shared/wall-clock.js'
import { weekdayName } from './until-time.js'

interface Clock {
  /** `H:mm` (`shared/wall-clock.ts`). */
  time: string
  /** The weekday's name in the GUI language (`weekdayName`). */
  weekday: string
  /** The calendar day (`YYYY-MM-DD`). */
  day: string
}

/** The wall clock of a moment (`wallClock`), its weekday named from the language file. */
function clockOf(at: number, timeZone: string | undefined): Clock {
  const clock = wallClock(at, timeZone)
  return { ...clock, weekday: typeof clock.weekday === 'number' ? weekdayName(clock.weekday) : clock.weekday }
}

/** A moment as its weekday and its time, `csütörtök 7:00` (`time.dayAndTime`). */
export function dayAndTime(at: number, timeZone?: string): string {
  const clock = clockOf(at, timeZone)
  return t('time.dayAndTime', { day: clock.weekday, time: clock.time })
}

/** A reset time of the generic limit: the time alone on the same day, else with the weekday. */
function laterTime(at: number, now: number, timeZone: string | undefined): string {
  const clock = clockOf(at, timeZone)
  return clock.day === clockOf(now, timeZone).day ? clock.time : t('time.dayAndTime', { day: clock.weekday, time: clock.time })
}

/** The limits the texts tell apart; any other `rateLimitType`, or none, is `other`. */
type LimitKind = 'fiveHour' | 'sevenDay' | 'other'

function limitKind(kind: string | undefined): LimitKind {
  if (kind === USAGE_LIMIT_KIND.fiveHour) return 'fiveHour'
  if (kind === USAGE_LIMIT_KIND.sevenDay) return 'sevenDay'
  return 'other'
}

/**
 * The usage limit of a session's activity, checked: the daemon's message is not validated field by
 * field (`state-message.ts` `sanitizeState`), so a malformed value is dropped here instead of
 * reaching the row text. A `kind` that is not a string, or a `resetsAt` that is not a finite
 * number, is left out; the limit itself stays.
 */
function readUsageLimit(value: unknown): UsageLimit | undefined {
  if (!isRecord(value)) return undefined
  const kind = value['kind']
  const resetsAt = value['resetsAt']
  return {
    kind: typeof kind === 'string' ? kind : undefined,
    resetsAt: typeof resetsAt === 'number' && Number.isFinite(resetsAt) ? resetsAt : undefined,
  }
}

/**
 * The usage limit the session's row shows, the one rule of it: the transcript's limit record
 * (`SessionActivity.usageLimit`), while the session is idle. The core clears the limit at the next
 * prompt or answer in the transcript; a session that works or waits again (a hook, the registry)
 * before the transcript shows it does not count as stopped by the limit.
 */
export function sessionUsageLimit(view: {
  status: SessionStatus
  activity?: { usageLimit?: unknown } | undefined
}): UsageLimit | undefined {
  return view.status === 'idle' ? readUsageLimit(view.activity?.usageLimit) : undefined
}

/**
 * The row's text of a usage limit: which limit, and when it resets, in the machine's local time.
 * Once `resetsAt` has passed, that the session can go on. Without `resetsAt` the sentence has no
 * reset part. An unknown kind gets the generic sentence, never a guess.
 */
export function usageLimitRowText(limit: UsageLimit, now: number, timeZone?: string): string {
  const { kind, resetsAt } = limit
  if (resetsAt !== undefined && resetsAt <= now) return t('limit.over')
  switch (limitKind(kind)) {
    case 'fiveHour':
      return resetsAt === undefined ? t('limit.fiveHour') : t('limit.fiveHourUntil', { when: clockOf(resetsAt, timeZone).time })
    case 'sevenDay':
      return resetsAt === undefined ? t('limit.sevenDay') : t('limit.sevenDayUntil', { when: dayAndTime(resetsAt, timeZone) })
    case 'other':
      return resetsAt === undefined ? t('limit.other') : t('limit.otherUntil', { when: laterTime(resetsAt, now, timeZone) })
  }
}

/**
 * The status bar's note of the account's usage limit, or `undefined` when no session reports one
 * that is still running. Among several, the one that resets last: until then the account cannot
 * work, whichever limit resets first. A limit without `resetsAt` is left out: its end is unknown,
 * so the bar could not say until when, and it would never go away.
 */
export function usageLimitStatusText(
  sessions: readonly { status: SessionStatus; activity?: { usageLimit?: unknown } | undefined }[],
  now: number,
  timeZone?: string,
): string | undefined {
  let latest: { kind?: string | undefined; resetsAt: number } | undefined
  for (const session of sessions) {
    const limit = sessionUsageLimit(session)
    const resetsAt = limit?.resetsAt
    if (resetsAt === undefined || resetsAt <= now) continue
    if (latest === undefined || resetsAt > latest.resetsAt) latest = { kind: limit?.kind, resetsAt }
  }
  if (latest === undefined) return undefined
  const clock = clockOf(latest.resetsAt, timeZone)
  switch (limitKind(latest.kind)) {
    case 'fiveHour':
      return t('limit.status.fiveHour', { when: clock.time })
    case 'sevenDay':
      return t('limit.status.sevenDay', { when: dayAndTime(latest.resetsAt, timeZone) })
    case 'other':
      return t('limit.status.other', { when: laterTime(latest.resetsAt, now, timeZone) })
  }
}
