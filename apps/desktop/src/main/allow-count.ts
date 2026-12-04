import { POLL_INTERVAL_MS } from '@claudeswitcher/core'
import type { AutoAcceptEntry } from '../shared/auto-accept.js'

/**
 * How long a session with a count must be missing from the daemon's state, without a break, before
 * its count is dropped (`AllowCount.observe`); for the auto-accept mode that is when the session
 * leaves the mode. Ten polls (`POLL_INTERVAL_MS`), as the daemon's `ABSENT_SESSION_GRACE_MS`: a
 * scan drops a session whose registry file it cannot read at that moment (daemon `scanner.ts`), and
 * one such scan must not end a count. A bound, not a measurement.
 */
export const ALLOW_COUNT_GONE_AFTER_MS = 10 * POLL_INTERVAL_MS

/**
 * What allowed a request by itself: the auto-accept mode (`main/auto-accept.ts`) or an app rule
 * (`daemon-host/host.ts` `createHostAutoDecider`, `source: 'app-rule'`).
 */
type AllowSource = 'auto-accept' | 'app-rule'

/** The part of a listed session the counter reads; the daemon's `SessionView` fits it. */
export interface CountSession {
  sessionId: string
  /** When the user last sent the session a prompt of his own (core `SessionActivity.lastOwnPromptAt`). */
  activity?: { lastOwnPromptAt?: number | undefined } | undefined
}

/** The part of the daemon's state the counter reads; `DaemonState` fits it. */
export interface CountState {
  sessions: readonly CountSession[]
  decisions: readonly { sessionId: string }[]
}

/** What one `observe` changed for one source. */
interface CountChanges {
  /** The sessions whose count went back to 0 at a new own prompt (only counts that were above 0). */
  restarted: string[]
  /** The sessions whose count was dropped because they are gone (`ALLOW_COUNT_GONE_AFTER_MS`). */
  gone: string[]
}

export interface AllowCount {
  /**
   * Starts a count of `source` for the session at 0; the own prompt at `promptAt` (the session's
   * last one now, if it shows one) is the count's start, so only a later one sets it back to 0.
   * False when the session has a count of `source` already.
   */
  start(source: AllowSource, sessionId: string, promptAt: number | undefined): boolean
  /** Adds one allow to a running count and returns the new count; `undefined` when none runs. */
  add(source: AllowSource, sessionId: string): number | undefined
  /**
   * Adds one app rule allow and keeps its rule as the session's last; starts the count first, from
   * the own prompt at `promptAt`, when the session has none. Returns the new count.
   */
  addRule(sessionId: string, rule: string, promptAt: number | undefined): number
  /** Whether a count of `source` runs for the session. */
  has(source: AllowSource, sessionId: string): boolean
  /** Ends the count of `source` for the session; true when one ran. */
  drop(source: AllowSource, sessionId: string): boolean
  /** The sessions with a count of `source`, in the order their counts started. */
  sessions(source: AllowSource): string[]
  /**
   * From the daemon's state at `now`, for the counts of `source`: sets a count back to 0 when its
   * session shows an own prompt later than the one the count started at (the user spoke to it),
   * and drops the counts of the sessions gone for `ALLOW_COUNT_GONE_AFTER_MS` (neither listed nor
   * with a pending request). The one rule of both, for every source.
   */
  observe(source: AllowSource, state: CountState, now: number): CountChanges
  /** Every session with a count, as the overlay's push carries it (`shared/auto-accept.ts` `AutoAcceptEntry`). */
  entries(): AutoAcceptEntry[]
}

/** One running count. */
interface Tally {
  count: number
  /**
   * The own prompt the count started at or was last set back to 0 at (`lastOwnPromptAt`, epoch ms),
   * so a later one sets it back to 0; `undefined` while the session showed none. A transcript time
   * compared with a transcript time, never with the clock.
   */
  from: number | undefined
  /** The rule of the last app rule allow; `undefined` for the auto-accept mode's count. */
  lastRule: string | undefined
}

/**
 * The per-session count of the requests allowed without the user since the user's last own prompt
 * to the session, by source (the auto-accept mode, an app rule), in the main process, so it counts
 * while the overlay is closed. In memory only: empty after a restart of the app. Both sources share
 * the one rule of setting a count back to 0 and of dropping the count of a session that is gone
 * (`observe`).
 *
 * When a session counts as gone: as for the excluded sessions (`main/excluded-sessions.ts`), an
 * empty session list is no picture (before the first scan, a scan without a process snapshot), so
 * it restarts every absence (`missingSince`) and drops nothing; a session with a pending request is
 * never gone.
 */
export function createAllowCount(): AllowCount {
  const tallies: Record<AllowSource, Map<string, Tally>> = { 'auto-accept': new Map(), 'app-rule': new Map() }
  /** Since when each session with a count has been missing from a non-empty state, by source. */
  const missingSince: Record<AllowSource, Map<string, number>> = { 'auto-accept': new Map(), 'app-rule': new Map() }

  function forget(source: AllowSource, sessionId: string): boolean {
    missingSince[source].delete(sessionId)
    return tallies[source].delete(sessionId)
  }

  return {
    start(source, sessionId, promptAt) {
      if (tallies[source].has(sessionId)) return false
      tallies[source].set(sessionId, { count: 0, from: promptAt, lastRule: undefined })
      return true
    },
    add(source, sessionId) {
      const tally = tallies[source].get(sessionId)
      if (tally === undefined) return undefined
      tally.count += 1
      return tally.count
    },
    addRule(sessionId, rule, promptAt) {
      let tally = tallies['app-rule'].get(sessionId)
      if (tally === undefined) {
        tally = { count: 0, from: promptAt, lastRule: rule }
        tallies['app-rule'].set(sessionId, tally)
      }
      tally.count += 1
      tally.lastRule = rule
      return tally.count
    },
    has: (source, sessionId) => tallies[source].has(sessionId),
    drop: forget,
    sessions: (source) => [...tallies[source].keys()],
    observe(source, state, now) {
      const counts = tallies[source]
      const restarted: string[] = []
      for (const session of state.sessions) {
        const promptAt = session.activity?.lastOwnPromptAt
        const tally = counts.get(session.sessionId)
        if (tally === undefined || promptAt === undefined) continue
        if (tally.from !== undefined && promptAt <= tally.from) continue
        tally.from = promptAt
        if (tally.count === 0) continue
        tally.count = 0
        restarted.push(session.sessionId)
      }
      const gone: string[] = []
      if (state.sessions.length === 0) {
        missingSince[source].clear()
        return { restarted, gone }
      }
      const live = new Set([...state.sessions, ...state.decisions].map((item) => item.sessionId))
      for (const sessionId of counts.keys()) {
        if (live.has(sessionId)) {
          missingSince[source].delete(sessionId)
          continue
        }
        const since = missingSince[source].get(sessionId)
        if (since === undefined) {
          missingSince[source].set(sessionId, now)
        } else if (now - since >= ALLOW_COUNT_GONE_AFTER_MS) {
          gone.push(sessionId)
        }
      }
      for (const sessionId of gone) forget(source, sessionId)
      return { restarted, gone }
    },
    entries() {
      const entries = new Map<string, AutoAcceptEntry>()
      for (const [sessionId, tally] of tallies['auto-accept']) entries.set(sessionId, { sessionId, allowed: tally.count })
      for (const [sessionId, tally] of tallies['app-rule']) {
        if (tally.lastRule === undefined) continue
        entries.set(sessionId, { ...(entries.get(sessionId) ?? { sessionId }), ruleAllowed: tally.count, lastRule: tally.lastRule })
      }
      return [...entries.values()]
    },
  }
}
