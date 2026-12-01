import type { DiagnosticEvent } from '@claudeswitcher/daemon'
import { CLOSE_REASON_ORDER, type DaemonCloseReason } from '../daemon-host/protocol.js'

/**
 * Why a held request ended, as the `[diag]` line counts it: the daemon's reasons
 * (`DaemonCloseReason`) and main's own, `host-lost`: the request was held when its daemon host was
 * lost, so main dropped it from its mirror (`daemon-client.ts`).
 */
type ClosedReason = DaemonCloseReason | 'host-lost'

/** Every diagnostic event main counts: the daemon's (`DiagnosticEvent`, from its host) and main's own. */
export type DiagEvent = DiagnosticEvent | { kind: 'closed'; reason: 'host-lost' }

/** The reasons in the line's order: the daemon's, then main's. */
const CLOSED_ORDER: readonly ClosedReason[] = [...CLOSE_REASON_ORDER, 'host-lost']

/** The counts of one period, or since the start. */
export interface DiagCounts {
  /** Registry files the scan could not use (`dropped-record`). */
  dropped: number
  /** `Notification` hooks of a type the app does not know (`unknown-notification`). */
  unknownTypes: number
  /** Claude Code versions seen for the first time since the app started (`version`). */
  newVersions: number
  /** Decisions of the app that Claude Code did not acknowledge in time (`unacknowledged`). */
  unacknowledged: number
  /** Held requests that ended, by why. */
  closed: Readonly<Record<ClosedReason, number>>
}

function emptyCounts(): DiagCounts & { closed: Record<ClosedReason, number> } {
  return {
    dropped: 0,
    unknownTypes: 0,
    newVersions: 0,
    unacknowledged: 0,
    closed: Object.fromEntries(CLOSED_ORDER.map((reason) => [reason, 0])) as Record<ClosedReason, number>,
  }
}

/** The sum of the closed requests, without the releases (a released request's row ends later, counted again). */
export function closedTotal(counts: DiagCounts): number {
  return CLOSED_ORDER.reduce((sum, reason) => (reason === 'released' ? sum : sum + counts.closed[reason]), 0)
}

/**
 * The `[diag]` line of one period: `key=value` fields separated by spaces, as the `[perf]` line
 * (`perf-log.ts`), so a day of lines can be grepped and summed. `closed` lists the reasons with a
 * count, `<reason>:<n>` separated by commas, in `CLOSED_ORDER`, or `0` when none. `undefined` when
 * every count is zero: a quiet period writes no line.
 */
export function formatDiagLine(counts: DiagCounts): string | undefined {
  const closed = CLOSED_ORDER.filter((reason) => counts.closed[reason] > 0).map((reason) => `${reason}:${String(counts.closed[reason])}`)
  const { dropped, unknownTypes, newVersions, unacknowledged } = counts
  if (dropped + unknownTypes + newVersions + unacknowledged === 0 && closed.length === 0) return undefined
  return (
    `[diag] dropped=${String(dropped)} unknownTypes=${String(unknownTypes)} newVersions=${String(newVersions)} ` +
    `unacked=${String(unacknowledged)} closed=${closed.length > 0 ? closed.join(',') : '0'}`
  )
}

export interface Diagnostics {
  /** Counts one event, and logs what is logged on its own: a type or a version seen first, an unacknowledged decision. */
  record: (event: DiagEvent) => void
  /** The line of the period since the last flush (or the start), `undefined` for a quiet one, and a new period from now. */
  flush: () => string | undefined
  /** The counts since the app started, for the tray's status submenu. */
  totals: () => DiagCounts
  /** The Claude Code versions seen since the app started, in the order they were first seen. */
  versions: () => readonly string[]
}

/**
 * The diagnostic counters of the main process, the one home of every counter: the daemon reports
 * each event where it happens (`DaemonOptions.onDiagnostic`, through its host), main's daemon client
 * the requests a lost host held, and `record` counts them here, for the `[diag]` line (`flush`, every
 * `PERF_LOG_INTERVAL_MS` beside `[perf]`, and once at quit) and the status submenu (`totals`). The
 * versions and the unknown types are remembered for the app's run, across host restarts, so each is
 * logged once by name. No line carries a secret or a command: a session id and a tool's name at most.
 */
export function createDiagnostics(log: (line: string) => void): Diagnostics {
  let period = emptyCounts()
  const total = emptyCounts()
  const versions: string[] = []
  const types = new Set<string>()

  function count(change: (counts: ReturnType<typeof emptyCounts>) => void): void {
    change(period)
    change(total)
  }

  return {
    record(event) {
      switch (event.kind) {
        case 'dropped-record':
          count((c) => (c.dropped += 1))
          return
        case 'unknown-notification':
          count((c) => (c.unknownTypes += 1))
          if (types.has(event.type)) return
          types.add(event.type)
          log(`[diag] unknown notification type: ${event.type}`)
          return
        case 'version':
          if (versions.includes(event.version)) return
          versions.push(event.version)
          count((c) => (c.newVersions += 1))
          log(`[diag] Claude Code version seen first: ${event.version}`)
          return
        case 'unacknowledged':
          count((c) => (c.unacknowledged += 1))
          log(`[diag] decision not acknowledged: session ${event.sessionId}, tool ${event.toolName}`)
          return
        case 'closed':
          count((c) => (c.closed[event.reason] += 1))
          return
      }
    },
    flush() {
      const line = formatDiagLine(period)
      period = emptyCounts()
      return line
    },
    totals: () => total,
    versions: () => versions,
  }
}
