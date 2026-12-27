import type { SessionStatus } from '@claudeswitcher/core'
import { recipientsOf, type LinkedSession } from './prompt-links.js'

/** The part of a session the finish rules read; the daemon's `SessionView` fits it. */
export interface FinishView {
  sessionId: string
  status: SessionStatus
  stoppedAt?: number | undefined
  messagingSocketPath?: string | undefined
}

/** The part the rules of an unread answer read beside it (`unreadAnswerAt`); the daemon's `SessionView` fits it. */
export interface AnswerView extends FinishView {
  activity?: (LinkedSession['activity'] & { buriedAnswerAt?: number | undefined }) | undefined
}

/** The session's turn has ended: it has a `stoppedAt` (`SessionView.stoppedAt`) and neither runs nor waits. */
function stoppedIdle(view: FinishView): boolean {
  return view.stoppedAt !== undefined && view.status === 'idle'
}

/**
 * The sessions a session waits on: while its own turn has ended (`stoppedIdle`), the other live
 * sessions that still work on a message it sent them (`recipientsOf`, by name). Empty otherwise. A
 * session that waits on any has not finished (`hasFinished`): its turn often only says "handed
 * over". When the last of them goes idle, the session is finished again with its unchanged
 * `stoppedAt`.
 */
export function waitsOn<S extends LinkedSession>(view: FinishView, sessions: readonly S[]): S[] {
  return stoppedIdle(view) ? recipientsOf(view, sessions) : []
}

/**
 * Whether the session's work goes on: it runs or waits, or it waits on the sessions it prompted
 * (`waitsOn`, the list's ◌). An orchestrator's own turns are short, so its row is mostly ◌.
 */
export function inProgress(view: FinishView, sessions: readonly LinkedSession[]): boolean {
  return view.status !== 'idle' || waitsOn(view, sessions).length > 0
}

/**
 * Whether a session has just finished its turn: it has a `stoppedAt` (`SessionView.stoppedAt`),
 * neither runs nor waits, and waits on no other session (`waitsOn`; `sessions` are all the live
 * sessions). A session working again next to an old `stoppedAt` has not "finished". The list's ✓
 * marker (`renderer/session-marker.ts`), the tray's done mark (`main/tray-state.ts`) and the
 * seen-elsewhere watch (`main/seen-elsewhere.ts`) follow it through `finishState`, and the finish
 * toast (`main/notifier.ts`) through `waitsOn`.
 */
export function hasFinished(view: FinishView, sessions: readonly LinkedSession[]): boolean {
  return stoppedIdle(view) && waitsOn(view, sessions).length === 0
}

/**
 * Whether an API error ended the session's last turn (core `SessionActivity.apiError`), while it is
 * idle. Such a turn finishes too (its `StopFailure` sets `stoppedAt`), so it is seen and cleared as
 * any finish (`finishState`); the list, the tray and the toast only show it as failed, not as done.
 * The daemon's message is not checked field by field, hence `unknown`.
 */
export function turnFailed(view: { status: SessionStatus; activity?: { apiError?: unknown } | undefined }): boolean {
  return view.status === 'idle' && view.activity?.apiError === true
}

/**
 * A finish the user has seen (`acknowledgeFinish`): its `stoppedAt`, and whether they also cleared
 * its ✓ (`clearFinish`).
 */
export interface SeenFinish {
  stoppedAt: number
  cleared: boolean
}

/** The finishes the user has seen: session id to the finish seen (`SeenFinish`). */
export type SeenFinishes = ReadonlyMap<string, SeenFinish>

/**
 * When the session wrote the answer the user has not read yet, though a message of another session
 * has started it again since (core `SessionActivity.buriedAnswerAt`); `undefined` without one. Its
 * finish (`finishState`) is gone while it runs, so this stands for it: the row's `✓ válasz` tag and its
 * place among the green ✓ rows (`renderer/rows.ts`), and the tray's done mark. The user has read it
 * once they have seen or cleared any finish or answer of the session from then or later: a `Stop`
 * arrives after its turn's records were written, so a finish's `stoppedAt` is later than its answer.
 */
export function unreadAnswerAt(view: AnswerView, seen: SeenFinishes): number | undefined {
  const at = view.activity?.buriedAnswerAt
  if (at === undefined) return undefined
  const mark = seen.get(view.sessionId)
  return mark === undefined || mark.stoppedAt < at ? at : undefined
}

/**
 * Records that the user has seen a session's finish: `main/index.ts` calls it whenever the user
 * opens the session from the overlay (`focusSession`), whether or not a window came to the front,
 * or its peek (`OVERLAY_CHANNELS.seeFinish`), and when the session's VS Code tab stayed in front
 * (`main/seen-elsewhere.ts` `createSeenWatch`).
 * Per session and `stoppedAt`: the next finish of the session has a new `stoppedAt`, so it counts as
 * unseen again. A new turn clears the finish anyway, since `stoppedAt` goes. A `stoppedAt` that
 * disappears while a subagent runs comes back with the same value, which stays seen, so entries are
 * never pruned (one entry per session id). Kept across a restart by `main/kept-finishes.ts`: the
 * entry of every finish the daemon still shows, or may still restore, goes to `finishes.json`, and
 * seeds the map again at the next start. A finish already recorded keeps its entry, so seeing a cleared finish again does
 * not bring its ✓ back.
 *
 * A session that waits on others (`waitsOn`) is no finish to acknowledge: opening it then records
 * nothing, so when the last recipient goes idle its finish shows as unseen.
 *
 * An unread answer (`unreadAnswerAt`) still there after that, of a session that runs again or waits
 * on others, is recorded with its own time in place of a `stoppedAt`: it is older than any finish to
 * come, so the next one still shows as unseen.
 */
export function acknowledgeFinish(
  seen: Map<string, SeenFinish>,
  session: AnswerView,
  sessions: readonly LinkedSession[],
): void {
  const { sessionId, stoppedAt } = session
  if (stoppedAt !== undefined && waitsOn(session, sessions).length === 0 && seen.get(sessionId)?.stoppedAt !== stoppedAt) {
    seen.set(sessionId, { stoppedAt, cleared: false })
  }
  const answerAt = unreadAnswerAt(session, seen)
  if (answerAt !== undefined) seen.set(sessionId, { stoppedAt: answerAt, cleared: false })
}

/**
 * Clears a finish's ✓ (Delete or Backspace on its row, `main/index.ts` `OVERLAY_CHANNELS.clearFinish`): the
 * finish then counts as seen and shows no ✓ (`finishState` `none`), until the session's next finish
 * (a new `stoppedAt`). Only a finish the session shows now (`finishState` not `none`), read from the
 * state the caller passes, so a session that started a new turn meanwhile is left alone. True when
 * it cleared something; clearing a cleared finish again changes nothing. Without a finish to clear
 * it takes off the unread answer (`unreadAnswerAt`), where there is one.
 */
export function clearFinish(
  seen: Map<string, SeenFinish>,
  session: AnswerView,
  sessions: readonly LinkedSession[],
): boolean {
  const at = finishState(session, seen, sessions) === 'none' ? unreadAnswerAt(session, seen) : session.stoppedAt
  if (at === undefined) return false
  seen.set(session.sessionId, { stoppedAt: at, cleared: true })
  return true
}

/**
 * Whether the session has finished (`hasFinished`, `sessions` being all the live sessions), and if
 * so, whether the user has seen that finish (`acknowledgeFinish`). The one rule of "seen": the
 * tray's done mark counts the `unseen` ones (`main/tray-state.ts` `trayState`), and the list shows
 * `unseen` as a green ✓ and `seen` as a blue one (`renderer/session-marker.ts` `statusMarker`), so
 * the two always agree. One exception: a turn the usage limit ended finishes too (its `StopFailure`
 * sets `stoppedAt`), but the list shows its usage limit marker instead of the ✓, while the tray
 * still counts an unseen one.
 *
 * A cleared finish (`clearFinish`) is `none`, not a state of its own: every reader treats it as no
 * finish at all (no ✓ in the list, no done mark in the tray, nothing for the seen watch to
 * acknowledge), so a fourth state would only make each of them map it to `none` again.
 */
export function finishState(
  view: FinishView,
  seen: SeenFinishes,
  sessions: readonly LinkedSession[],
): 'none' | 'unseen' | 'seen' {
  if (!hasFinished(view, sessions)) return 'none'
  const mark = seen.get(view.sessionId)
  if (mark === undefined || mark.stoppedAt !== view.stoppedAt) return 'unseen'
  return mark.cleared ? 'none' : 'seen'
}

/**
 * The seen finishes as the overlay gets them over IPC (`OVERLAY_CHANNELS.finishesSeen` and
 * `clearFinish`): `[sessionId, stoppedAt, cleared]` triples. The renderer reads them back with a
 * check (`renderer/useSeenFinishes.ts` `readSeenFinishes`).
 */
export function seenFinishesReply(seen: SeenFinishes): [string, number, boolean][] {
  return [...seen].map(([sessionId, mark]) => [sessionId, mark.stoppedAt, mark.cleared])
}
