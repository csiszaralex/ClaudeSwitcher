import type { PlanUsage, SessionStatus } from '@claudeswitcher/core'
import { CLI_ENTRYPOINT } from '../shared/entrypoint.js'
import { t } from '../shared/i18n.js'
import { USAGE_SEPARATOR, liveWindow, percentText, resetTime } from '../shared/plan-usage.js'
import { wallClock } from '../shared/wall-clock.js'
import { dayAndTime, sessionUsageLimit } from './usage-limit.js'

/**
 * The plan usage in the overlay (the daemon's `DaemonState.usage`, from the statusLine of terminal
 * sessions): its status bar note, when it counts as stale, and when the overlay gets its red border.
 * Pure; the times follow App's one-second clock, so a reset or the stale time takes effect without a
 * new state.
 */

/**
 * After this long without a report the shown usage counts as stale. The statusLine command started
 * 6 times in about 50 s of use (design doc, "The plan usage from the statusLine"); how often it runs
 * while a session sits idle was not measured. A bound, not a measurement.
 */
export const PLAN_USAGE_STALE_MS = 10 * 60_000

/** What the status bar needs of a session: its status, where it runs, its transcript's activity. */
interface SessionLike {
  status: SessionStatus
  entrypoint?: string | undefined
  activity?: { usageLimit?: unknown } | undefined
}

/**
 * Whether the usage is stale: its last report is older than `PLAN_USAGE_STALE_MS`, or no terminal
 * session runs (registry `entrypoint` `cli`), so nothing can report a newer one. Only terminal
 * sessions run the statusLine command; a VS Code session does not (design doc).
 */
export function planUsageStale(usage: PlanUsage, sessions: readonly SessionLike[], now: number): boolean {
  return now - usage.reportedAt > PLAN_USAGE_STALE_MS || !sessions.some((session) => session.entrypoint === CLI_ENTRYPOINT)
}

/** The status bar's note of the plan usage. */
export interface PlanUsageNote {
  /** For example `5 óra: 7% (0:40) · hét: 1%`, with `(régi adat)` when stale. */
  text: string
  /**
   * The tooltip: the full text on its own line, since the status bar may cut the note with an
   * ellipsis, then the source, the last report's time, what the 5-hour window's time is (its reset)
   * and when the weekly one resets, and why stale.
   */
  title: string
  /** Drawn grey (`planUsageStale`). */
  stale: boolean
}

/**
 * The status bar's note of the plan usage, or `undefined` before any report, and when no window of
 * the last one is live (`liveWindow`: every reset passed). A stale value stays, marked.
 */
export function planUsageNote(
  usage: PlanUsage | undefined,
  sessions: readonly SessionLike[],
  now: number,
  timeZone?: string,
): PlanUsageNote | undefined {
  if (usage === undefined) return undefined
  const { fiveHour, sevenDay } = usage
  const parts: string[] = []
  const titles = [t('usage.title', { time: wallClock(usage.reportedAt, timeZone).time })]
  if (liveWindow(fiveHour, now)) {
    const time = resetTime(fiveHour, timeZone)
    parts.push(t('usage.fiveHour', { percent: percentText(fiveHour), time }))
    titles.push(t('usage.titleFiveHour', { time }))
  }
  if (liveWindow(sevenDay, now)) {
    parts.push(t('usage.sevenDay', { percent: percentText(sevenDay) }))
    titles.push(t('usage.titleWeek', { when: dayAndTime(sevenDay.resetsAt, timeZone) }))
  }
  if (parts.length === 0) return undefined
  const stale = planUsageStale(usage, sessions, now)
  if (stale) titles.push(t('usage.titleStale', { count: PLAN_USAGE_STALE_MS / 60_000 }))
  const joined = parts.join(USAGE_SEPARATOR)
  const text = stale ? t('usage.stale', { usage: joined }) : joined
  return { text, title: `${text}\n${titles.join(' ')}`, stale }
}

/**
 * Whether the overlay shows its red border: a live window of the plan usage (`liveWindow`) is at
 * 100 % or more, or a session stopped at its usage limit (`sessionUsageLimit`) whose `resetsAt` is
 * still ahead. Both end at their reset time, on App's clock, with or without a new state. A stale
 * usage counts too: the limit holds until its reset whether or not a terminal session still reports.
 * A usage limit without `resetsAt` does not: nothing would end the border.
 */
export function atUsageLimit(usage: PlanUsage | undefined, sessions: readonly SessionLike[], now: number): boolean {
  const windows = [usage?.fiveHour, usage?.sevenDay]
  if (windows.some((window) => liveWindow(window, now) && window.usedPercentage >= 100)) return true
  return sessions.some((session) => {
    const resetsAt = sessionUsageLimit(session)?.resetsAt
    return resetsAt !== undefined && resetsAt > now
  })
}
