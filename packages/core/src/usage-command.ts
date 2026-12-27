import { isRecord } from './guards.js'
import type { PlanUsage, PlanUsageWindow } from './types.js'

/**
 * Claude Code's own `/usage` command run headless, the one home of how it is asked and how its
 * answer reads. Measured on 2.1.358 (2026-12-27, Windows): it ran no turn and cost nothing
 * (`num_turns` 0, `total_cost_usd` 0) and answered in 3.5 to 5 s. The JSON's `result` is English
 * text, one line per window, for example
 * `Current session: 12% used · resets Dec 27, 3:10am (Europe/Budapest)`. Without `DISABLE_TELEMETRY`
 * in the environment, so in the app, more parts may stand before the reset
 * (`12% used · 1h 38m of 5h · resets …`). The format is not documented, so a text that reads otherwise gives nothing. Design doc, "The plan usage from
 * `claude -p "/usage"`".
 *
 * `--setting-sources ""` keeps the user's settings out, so no hook of the run reaches the daemon;
 * `--strict-mcp-config` starts no MCP server; `--no-session-persistence` leaves no transcript.
 */
export const USAGE_COMMAND_ARGS: readonly string[] = [
  '-p',
  '/usage',
  '--output-format',
  'json',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--setting-sources',
  '',
]

/** The names the text gives the two windows the app shows; a per-model weekly line is not read. */
const WINDOW_NAME = { fiveHour: 'Current session', sevenDay: 'Current week (all models)' } as const

/** After the window's name: the percentage, any parts between two `·` (not read), then the reset as month, day, hour, minutes when not 0, am or pm, and zone. */
const WINDOW_VALUE = /^: (\d+(?:\.\d+)?)% used · (?:[^·]+ · )*resets ([A-Z][a-z]{2}) (\d{1,2}), (\d{1,2})(?::(\d{2}))?(am|pm) \(([^()]+)\)$/

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The wall clock of `timeZone` at `at`, written as if it were UTC (epoch ms, whole seconds). Throws on an unknown zone. */
function wallAsUtc(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(at)
  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value)
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'))
}

/** The moment at which the clocks of `timeZone` show `wall` (a wall clock written as UTC, `wallAsUtc`). */
function momentOf(wall: number, timeZone: string): number {
  const guess = wall - (wallAsUtc(wall, timeZone) - wall)
  // Once more from the guess: the offset at `wall` read as UTC may be the other side of a clock change.
  return guess - (wallAsUtc(guess, timeZone) - wall)
}

/** One window's line (`WINDOW_VALUE`), or `undefined` when the text has none that reads so. */
function windowOf(lines: readonly string[], name: string, now: number): PlanUsageWindow | undefined {
  const line = lines.find((candidate) => candidate.startsWith(`${name}:`))
  const match = line === undefined ? null : WINDOW_VALUE.exec(line.slice(name.length))
  if (match === null) return undefined
  const [, used, monthName = '', day, hour, minute = '0', half, timeZone = ''] = match
  const month = MONTHS.indexOf(monthName)
  const hour12 = Number(hour)
  if (month < 0 || hour12 < 1 || hour12 > 12 || Number(minute) > 59) return undefined
  const hour24 = (hour12 % 12) + (half === 'pm' ? 12 : 0)
  const year = new Date(now).getUTCFullYear()
  try {
    // The text has no year: of the three around now, the one that puts the reset closest to now.
    const candidates = [year - 1, year, year + 1].map((y) => momentOf(Date.UTC(y, month, Number(day), hour24, Number(minute)), timeZone))
    const resetsAt = candidates.reduce((best, at) => (Math.abs(at - now) < Math.abs(best - now) ? at : best))
    return { usedPercentage: Number(used), resetsAt }
  } catch {
    // `Intl` does not know the zone.
    return undefined
  }
}

/** The lines of the text in the standard output of the run, or why it has none. Never throws. */
function linesOf(stdout: string): { lines: string[] } | { problem: string } {
  let raw: unknown
  try {
    raw = JSON.parse(stdout)
  } catch {
    return { problem: stdout.trim() === '' ? 'it is empty' : 'it is not JSON' }
  }
  if (!isRecord(raw)) return { problem: 'it is not a JSON object' }
  if (raw['is_error'] === true) return { problem: 'it reports an error' }
  if (typeof raw['result'] !== 'string') return { problem: 'it has no text' }
  return { lines: raw['result'].split(/\r?\n/).map((line) => line.trim()) }
}

/**
 * Why `planUsageOfCommand` gave nothing for this output, for the log: a fixed text, never a piece of
 * the output.
 */
export function usageProblemOfCommand(stdout: string): string {
  const read = linesOf(stdout)
  if ('problem' in read) return read.problem
  const named = Object.values(WINDOW_NAME).some((name) => read.lines.some((line) => line.startsWith(`${name}:`)))
  return named ? 'the lines of the windows read in an unknown form' : 'it has no line of a window'
}

/**
 * The plan usage in the standard output of `claude` run with `USAGE_COMMAND_ARGS`, received at
 * `reportedAt`, or `undefined` when it is not the JSON of a successful run or neither window in its
 * text is readable. Never throws.
 */
export function planUsageOfCommand(stdout: string, reportedAt: number): PlanUsage | undefined {
  const read = linesOf(stdout)
  if ('problem' in read) return undefined
  const fiveHour = windowOf(read.lines, WINDOW_NAME.fiveHour, reportedAt)
  const sevenDay = windowOf(read.lines, WINDOW_NAME.sevenDay, reportedAt)
  if (fiveHour === undefined && sevenDay === undefined) return undefined
  return {
    ...(fiveHour === undefined ? {} : { fiveHour }),
    ...(sevenDay === undefined ? {} : { sevenDay }),
    reportedAt,
  }
}
