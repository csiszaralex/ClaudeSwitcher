import type { SessionStatus } from '@claudeswitcher/core'
import { t } from '../shared/i18n.js'
import type { LinkedSession } from '../shared/prompt-links.js'
import { requestSource } from '../shared/request-source.js'
import { clip, pendingRowText, untakenRowText } from '../shared/row-text.js'
import { turnFailed, waitsOn } from '../shared/session-finished.js'
import { sessionName } from '../shared/session-name.js'

/** The part of a session the notifier reads; the daemon's `SessionView` fits it. */
export interface NotifierSession extends LinkedSession {
  sessionId: string
  name: string
  status: SessionStatus
  /** The registry `entrypoint`, for the source label of a request (`requestSource`). */
  entrypoint?: string | undefined
  /** The time of the session's last `Stop`, while it has shown no new activity (`SessionView.stoppedAt`). */
  stoppedAt?: number | undefined
  /** The tool of a decision made in the app that Claude Code did not take (`SessionView.untakenTool`). */
  untakenTool?: string | undefined
  activity?: (LinkedSession['activity'] & { lastAssistantText?: string | undefined; tabTitle?: string | undefined; apiError?: unknown }) | undefined
}

/** The part of a pending request the notifier reads; the daemon's `PendingDecisionView` fits it. */
export interface NotifierDecision {
  id: string
  sessionId: string
  toolName: string
  summary: string
  /** Released by the app (`PERMISSION_RELEASE_AFTER_MS`): it can no longer be decided here, so it is no news. */
  released: boolean
}

export interface NotifierState {
  sessions: readonly NotifierSession[]
  decisions: readonly NotifierDecision[]
}

export interface NotifierInput {
  state: NotifierState
  settings: { notifyOnRequest: boolean; notifyOnFinish: boolean }
  /** The overlay is on screen: the user is looking at the list already, so nothing is shown. */
  overlayVisible: boolean
  /**
   * The sessions the user moved out of the list, and those back from a timed exclusion whose last
   * finish is from before their time (`main/excluded-sessions.ts` `quietFinishes`): their finishes
   * notify nothing. Their requests notify as any session's.
   */
  excluded: ReadonlySet<string>
  /** The current time (ms, `Date.now()`), for `FINISH_SETTLE_MS`. */
  now: number
}

/**
 * A finish notifies only this long after its `stoppedAt`: the `Stop` hook arrives first, and the scan
 * it starts reads the turn's last answer, or the error that ended it, a moment later (a scan takes
 * about 0.1 s). The tick is one second, so the toast comes at most one tick later.
 */
export const FINISH_SETTLE_MS = 500

/** One toast to show. A click opens the list with `sessionId` selected. */
export interface Notice {
  kind: 'request' | 'finished'
  sessionId: string
  title: string
  body: string
}

/**
 * The toast of a new permission request: the session's shown name (`sessionName`) in the title, the
 * row's text, with the source label first when it stands out.
 */
function requestNotice(decision: NotifierDecision, session: NotifierSession | undefined): Notice {
  const source = requestSource(session?.entrypoint)
  const text = pendingRowText(decision)
  return {
    kind: 'request',
    sessionId: decision.sessionId,
    // A session not in the list (it ended in the same moment) gets the unnamed title.
    title: session === undefined ? t('toast.requestUnnamed') : t('toast.request', { name: sessionName(session) }),
    body: source.standsOut ? `${source.label} · ${text}` : text,
  }
}

/**
 * The toast of a session whose own prompt still waits after the user decided it in the app: they
 * think it is done, and the overlay is usually gone by then.
 */
function untakenNotice(session: NotifierSession, tool: string): Notice {
  return {
    kind: 'request',
    sessionId: session.sessionId,
    title: t('toast.untaken', { name: sessionName(session) }),
    body: untakenRowText(tool, requestSource(session.entrypoint).host),
  }
}

/**
 * The toast of a session that finished its turn, or whose turn an API error ended (`turnFailed`): its
 * shown name (`sessionName`), the start of its last answer, or of the error's text.
 */
function finishedNotice(session: NotifierSession): Notice {
  return {
    kind: 'finished',
    sessionId: session.sessionId,
    title: t(turnFailed(session) ? 'toast.failed' : 'toast.finished', { name: sessionName(session) }),
    body: clip(session.activity?.lastAssistantText ?? ''),
  }
}

/**
 * Decides which toasts a state change deserves. Call `observe` with every tick (the one-second
 * tray tick); it remembers what it has seen.
 *
 * - The first call only learns the state: a request pending at start-up (after a restart or an
 *   update) and a stop that already happened notify nothing, the tray count shows them.
 * - A request notifies once, by its decision `id`, so a second request of the same session notifies
 *   again. A released request is no news.
 * - A decision Claude Code did not take (`untakenTool`) notifies once while it stands, as a request.
 * - A session notifies once per new `stoppedAt`, and only once it waits on no session it prompted
 *   (`waitsOn`): while it waits, its `stoppedAt` is neither shown nor remembered, so the toast comes
 *   when the last recipient goes idle, with the same `stoppedAt`. A finish already notified before
 *   the wait began does not notify again. `stoppedAt` disappears while a subagent runs and
 *   comes back with the same value, which is not a new finish, so the last value is kept, also for a
 *   session that drops out of the list for a moment (one number per session id, never pruned).
 * - A `stoppedAt` from before `startedAt` (the time the notifier was created) notifies nothing: it
 *   is a finish restored from an earlier run of the app, or one the daemon stamped with the time of
 *   a transcript record written while the app was off (daemon `session-store.ts`
 *   `SessionStore.keep`), so no news; the tray and the list show it. A live finish is later: the
 *   daemon stamps a `Stop` with its own `Date.now()` when the hook arrives.
 * - A finish notifies only `FINISH_SETTLE_MS` after its `stoppedAt`, neither shown nor remembered before.
 * - An excluded session's finish notifies nothing (`NotifierInput.excluded`); its requests do.
 * - The memory is updated on every call, also when a toast is held back (a setting off, the overlay
 *   visible, the session excluded): a request or a finish that arrived then never notifies later, and
 *   turning a setting on or bringing a session back does not replay the past.
 */
export function createNotifier(startedAt: number): { observe: (input: NotifierInput) => Notice[] } {
  let started = false
  let knownDecisions: ReadonlySet<string> = new Set()
  let knownUntaken: ReadonlySet<string> = new Set()
  const lastStoppedAt = new Map<string, number>()

  return {
    observe({ state, settings, overlayVisible, excluded, now }) {
      const bySession = new Map(state.sessions.map((session) => [session.sessionId, session]))

      const requests: Notice[] = []
      for (const decision of state.decisions) {
        if (started && !knownDecisions.has(decision.id) && !decision.released) {
          requests.push(requestNotice(decision, bySession.get(decision.sessionId)))
        }
      }
      knownDecisions = new Set(state.decisions.map((decision) => decision.id))
      const untaken = state.sessions.filter((session) => session.untakenTool !== undefined)
      for (const session of untaken) {
        if (started && session.untakenTool !== undefined && !knownUntaken.has(session.sessionId)) {
          requests.push(untakenNotice(session, session.untakenTool))
        }
      }
      knownUntaken = new Set(untaken.map((session) => session.sessionId))

      const finished: Notice[] = []
      for (const session of state.sessions) {
        const { stoppedAt } = session
        if (stoppedAt === undefined || waitsOn(session, state.sessions).length > 0) continue
        if (started && now - stoppedAt < FINISH_SETTLE_MS) continue
        const fresh = started && stoppedAt >= startedAt && lastStoppedAt.get(session.sessionId) !== stoppedAt
        if (fresh && !excluded.has(session.sessionId)) finished.push(finishedNotice(session))
        lastStoppedAt.set(session.sessionId, stoppedAt)
      }

      started = true
      if (overlayVisible) return []
      return [...(settings.notifyOnRequest ? requests : []), ...(settings.notifyOnFinish ? finished : [])]
    },
  }
}
