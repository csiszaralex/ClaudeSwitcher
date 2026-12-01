import type { PlanUsageWindow } from '@claudeswitcher/core'
import type { StatusLineReport } from '@claudeswitcher/daemon'
import { t } from './i18n.js'
import { wallClock } from './wall-clock.js'

/**
 * The plan usage's texts that both the daemon host (the statusLine's line, `statusLineText`) and
 * the overlay (the status bar, `renderer/plan-usage.ts`) build, the one home of how a window's
 * percentage reads and when a window still counts. Compiled by the main and the renderer projects,
 * so it imports no `node:` module.
 */

/** Between the windows (and the model's name) in the statusLine's line and the status bar's note. */
export const USAGE_SEPARATOR = ' · '

/**
 * Whether a window still says something at `now`: before its reset. After it, the reported
 * percentage belongs to a window that is over (Claude Code drops the window from its input then,
 * as documented; not measured), so it is not shown.
 */
export function liveWindow(window: PlanUsageWindow | undefined, now: number): window is PlanUsageWindow {
  return window !== undefined && window.resetsAt > now
}

/**
 * A window's percentage as shown: rounded down to a whole number, so `99.6` never reads as `100`,
 * which the overlay's red border means (`renderer/plan-usage.ts` `atUsageLimit`).
 */
export function percentText(window: PlanUsageWindow): string {
  return String(Math.floor(window.usedPercentage))
}

/** A window's reset time on the wall clock (`H:mm`, `shared/wall-clock.ts`). */
export function resetTime(window: PlanUsageWindow, timeZone?: string): string {
  return wallClock(window.resetsAt, timeZone).time
}

/**
 * The line the statusLine command prints (the daemon's `DaemonOptions.statusLineText`, in the daemon
 * host): the model's name, then the 5-hour window with its reset time, then the weekly window, each
 * only while it is live (`liveWindow`), in the active GUI language. For example
 * `Opus 5.5 · 5ó 7% (0:40) · hét 1%`.
 */
export function statusLineText(report: StatusLineReport, timeZone?: string): string {
  const { model, usage, now } = report
  const parts: string[] = []
  if (model !== undefined) parts.push(model)
  if (liveWindow(usage?.fiveHour, now)) {
    parts.push(t('statusLine.fiveHour', { percent: percentText(usage.fiveHour), time: resetTime(usage.fiveHour, timeZone) }))
  }
  if (liveWindow(usage?.sevenDay, now)) parts.push(t('statusLine.sevenDay', { percent: percentText(usage.sevenDay) }))
  return parts.join(USAGE_SEPARATOR)
}
