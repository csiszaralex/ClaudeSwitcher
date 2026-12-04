import type { UserDecision } from '@claudeswitcher/core'
import type { AutoDecidedOutcome } from '../daemon-host/host.js'
import { ALLOW_DECISION, autoAcceptTakes, type AutoAcceptRequest } from '../shared/auto-accept.js'
import type { HostDecideResult } from '../shared/decision-refusal.js'
import type { AllowCount, CountSession } from './allow-count.js'

/** The part of a pending request the controller reads; the daemon's `PendingDecisionView` fits it. */
interface ModeRequest extends AutoAcceptRequest {
  id: string
  sessionId: string
  toolName: string
}

/** The part of the daemon's state the controller reads; `DaemonState` fits it. */
export interface ModeState {
  sessions: readonly CountSession[]
  decisions: readonly ModeRequest[]
}

/** The part of the daemon the controller uses at switch-on; `main/daemon-client.ts` `DaemonClient` fits it. */
export interface ModeDaemon {
  state(): ModeState
  decide(id: string, decision: UserDecision): Promise<HostDecideResult>
}

export interface AutoAcceptOptions {
  /**
   * The shared counter (`main/allow-count.ts`), whose `auto-accept` counts are the sessions in the
   * mode: a session is in the mode exactly while it has one. The overlay's push reads its `entries`.
   */
  counts: AllowCount
  /** Writes one line to the main log; `console.log` in the app. */
  log: (line: string) => void
  /** Called after every change of the sessions in the mode or of their counts (the overlay's push). */
  onChange: () => void
  /**
   * Called with the sessions in the mode whenever that set changes, before any of its requests is
   * allowed: the daemon host's decider needs it (`DaemonClient.setAutoAccept`).
   */
  onSessions: (sessionIds: string[]) => void
}

export interface AutoAccept {
  /**
   * The outcome of an allow the host's decider gave by the mode (`daemon-host/host.ts`
   * `createHostAutoDecider`, `source: 'auto-accept'`; an app rule's allow never comes here):
   * counted and logged for a session still in the mode. One for a session that left the mode while
   * the new set was on its way to the host is logged, not counted.
   */
  decided(outcome: Extract<AutoDecidedOutcome, { source: 'auto-accept' }>): void
  /**
   * Turns the mode on or off for a session. On needs a session the daemon knows now (listed, or with
   * a pending request), and allows every request of it that waits and that the mode takes
   * (`autoAcceptTakes`); the count starts at what it allowed. Resolves once those decisions came
   * back, so its reply carries the count. Both directions are idempotent. True when the set
   * changed. The session's last own prompt at that moment is the count's start: only a later one
   * resets it (`observe`).
   */
  set(sessionId: string, on: boolean, daemon: ModeDaemon): Promise<boolean>
  /**
   * From the daemon's state at `now`, through the shared counter's one rule (`AllowCount.observe`):
   * sets the count of a session in the mode back to 0 when the session shows an own prompt later
   * than the one the count started at (the user spoke to it), and drops the sessions that have been
   * gone for `ALLOW_COUNT_GONE_AFTER_MS` (neither listed nor with a pending request). Called with
   * every tray tick, so it works while the overlay is closed. Calls `onChange` for a count that
   * changed; true when the set changed.
   */
  observe(state: ModeState, now: number): boolean
}

/**
 * The per-session auto-accept mode in the main process, so it works while the overlay is closed. In
 * memory only: empty after a restart of the app. A new request is decided in the daemon host, by its
 * `AutoDecider` inside the broker's `hold` (`daemon-host/host.ts` `createHostAutoDecider`, from the
 * set this controller hands out through `onSessions`): a request it allows is closed before any
 * listener hears of it, so neither the broadcast nor the tray tick's read of the state, and with it
 * the toasts (`main/notifier.ts`) and the tray (`main/tray-state.ts`), ever see it. A request it
 * does not take is held as without the mode. The host reports each outcome (`decided`).
 *
 * The sessions in the mode and how many requests it allowed for each since the user's last own
 * prompt to it (or since it was turned on, when that is later) are the shared counter's
 * `auto-accept` counts (`options.counts`), which also says when a session counts as gone.
 */
export function createAutoAccept(options: AutoAcceptOptions): AutoAccept {
  const { counts } = options

  /**
   * Counts and logs one request the mode allowed, for a session still in it (a count is never
   * started by an allow alone). Never the command or the file's content.
   */
  function record(request: { sessionId: string; toolName: string }): void {
    const count = counts.add('auto-accept', request.sessionId)
    if (count === undefined) {
      options.log(`[claudeswitcher] auto-accept: allowed ${request.toolName} of session ${request.sessionId}, which had left the mode meanwhile`)
      return
    }
    options.log(
      `[claudeswitcher] auto-accept: allowed ${request.toolName} of session ${request.sessionId} (${String(count)} since the last own prompt)`,
    )
  }

  const sessionsChanged = (): void => {
    options.onSessions(counts.sessions('auto-accept'))
  }

  return {
    decided(outcome) {
      // A refusal leaves the request held as usual (`AutoDecider.decided`): it shows and notifies.
      if (!outcome.result.ok) {
        options.log(
          `[claudeswitcher] auto-accept: the allow of ${outcome.toolName} of session ${outcome.sessionId} was refused: ${outcome.result.reason}`,
        )
        return
      }
      record(outcome)
      options.onChange()
    },
    async set(sessionId, on, daemon) {
      if (!on) {
        if (!counts.drop('auto-accept', sessionId)) return false
        sessionsChanged()
        options.log(`[claudeswitcher] auto-accept: off for session ${sessionId}`)
        options.onChange()
        return true
      }
      if (counts.has('auto-accept', sessionId)) return false
      const state = daemon.state()
      const known =
        state.sessions.some((s) => s.sessionId === sessionId) || state.decisions.some((d) => d.sessionId === sessionId)
      if (!known) return false
      counts.start('auto-accept', sessionId, state.sessions.find((s) => s.sessionId === sessionId)?.activity?.lastOwnPromptAt)
      // Before the waiting requests are allowed: a request that arrives meanwhile is the host's to decide.
      sessionsChanged()
      options.log(`[claudeswitcher] auto-accept: on for session ${sessionId}`)
      // The requests that wait already (the owner's choice: the one waiting is allowed too). The
      // daemon's `decide` checks each again, so one decided meanwhile is only refused.
      const waiting = state.decisions.filter((request) => request.sessionId === sessionId && autoAcceptTakes(request))
      const results = await Promise.all(waiting.map((request) => daemon.decide(request.id, ALLOW_DECISION)))
      waiting.forEach((request, index) => {
        if (results[index]?.ok === true) record(request)
      })
      options.onChange()
      return true
    },
    observe(state, now) {
      const { restarted, gone } = counts.observe('auto-accept', state, now)
      for (const sessionId of restarted) {
        options.log(`[claudeswitcher] auto-accept: a new own prompt of session ${sessionId}; the count starts again`)
      }
      if (restarted.length > 0) options.onChange()
      for (const sessionId of gone) options.log(`[claudeswitcher] auto-accept: session ${sessionId} is gone; off`)
      if (gone.length === 0) return false
      sessionsChanged()
      options.onChange()
      return true
    },
  }
}
