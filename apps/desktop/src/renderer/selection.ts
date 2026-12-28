import { decidableHere } from '../shared/request-kind.js'
import { compareWaitStart } from './rows.js'

/**
 * The index of the selected session in the current list, or -1 if the list is empty.
 *
 * The selection is tracked by session id, not by index. The list is sorted (rows.ts `buildRows`:
 * waiting sessions jump to the top), so an index-based selection would silently point to a
 * DIFFERENT session after a reorder, and Enter would jump to the wrong window. If the selected
 * session is gone, it falls back to the first one.
 */
export function resolveSelectedIndex(
  ids: readonly string[],
  selectedId: string | undefined,
): number {
  if (ids.length === 0) return -1
  const index = selectedId === undefined ? -1 : ids.indexOf(selectedId)
  return index === -1 ? 0 : index
}

/** Moves the selection by `delta` steps, stopping at the ends of the list. */
export function moveSelection(
  ids: readonly string[],
  selectedId: string | undefined,
  delta: number,
): string | undefined {
  if (ids.length === 0) return undefined
  const current = resolveSelectedIndex(ids, selectedId)
  const next = Math.min(Math.max(current + delta, 0), ids.length - 1)
  return ids[next]
}

interface SessionLike {
  sessionId: string
  status: string
  /**
   * The daemon's wait start (`SessionView.waitingSince`, an orphan row's oldest request). It counts
   * only for a session without a held request the app can decide (`compareWaitStart`).
   */
  waitingSince?: number | undefined
  /** The row's marker (rows.ts `Row.marker`): `selectOnShow` picks an unseen finish (`failed`, `done`) by it. */
  marker?: { tone: string } | undefined
  /** The session's unread answer (rows.ts `Row.answerAt`): picked as an unseen finish. */
  answerAt?: number | undefined
  /** The session is muted (rows.ts `Row.muted`): its finish is not picked. */
  muted?: boolean | undefined
}

interface DecisionLike {
  id: string
  sessionId: string
  /** When the request arrived: the wait start of a session that has it held (`compareWaitStart`). */
  createdAt: number
  /** The app has already released it (`PERMISSION_RELEASE_AFTER_MS`): from here only VS Code can decide. */
  released: boolean
  /** Only the session's own prompt can allow it (`PendingDecisionView.promptOnly`). */
  promptOnly?: boolean | undefined
}

/**
 * The id of the session waiting longest (`compareWaitStart`), on two tiers; between equal waits the
 * first in list order. Not simply the first in list order: the list puts the yes/no requests before
 * the choice requests and sorts the released ones by recent activity (rows.ts `buildRows`), but the
 * one to preselect is the one that has waited longest, whatever its group.
 *
 * Tier 1: the app can still decide something. The session has a decision the app can decide (`decidableHere`), or
 *    it has no held decision but its `status` is `waiting` (a Notification wait, e.g. a question in
 *    the terminal). A held decision counts as waiting even if the `status` has not caught up yet.
 * Tier 2: only the session's own prompt can decide: every held decision of the session is released or
 *    `promptOnly`, or its marker says so without one (`released`, a decision Claude Code did not take). The daemon shows such a session as
 *    `waiting` too (its `#pending` keeps the released decision as well), so the `status` does not
 *    matter here: this tier is the fallback only when nobody is on tier 1.
 */
function firstWaiting(
  sessions: readonly SessionLike[],
  decisions: readonly DecisionLike[],
  skip?: string,
): string | undefined {
  const held = new Map<string, DecisionLike[]>()
  const decidable = new Set<string>()
  for (const d of decisions) {
    const list = held.get(d.sessionId)
    if (list === undefined) held.set(d.sessionId, [d])
    else list.push(d)
    if (decidableHere(d)) decidable.add(d.sessionId)
  }
  const candidates = sessions.filter((s) => s.sessionId !== skip)
  const first = longestWaiting(
    candidates.filter((s) => decidable.has(s.sessionId) || (!held.has(s.sessionId) && s.status === 'waiting' && s.marker?.tone !== 'released')),
    held,
  )
  return (first ?? longestWaiting(candidates.filter((s) => held.has(s.sessionId) || s.marker?.tone === 'released'), held))?.sessionId
}

/**
 * The session waiting longest (`compareWaitStart`, with the session's held requests from `held`);
 * between equal waits the first one in the list.
 */
function longestWaiting(
  sessions: readonly SessionLike[],
  held: ReadonlyMap<string, readonly DecisionLike[]>,
): SessionLike | undefined {
  const wait = (session: SessionLike) => ({ waitingSince: session.waitingSince, decisions: held.get(session.sessionId) ?? [] })
  let best: SessionLike | undefined
  for (const session of sessions) if (best === undefined || compareWaitStart(wait(session), wait(best)) < 0) best = session
  return best
}

/**
 * The first unseen finish in list order (marker tone `failed`, the red ⚠, then `done`, the green ✓,
 * and the rows with an unread answer among them, in each the one that has waited longest, rows.ts `compareWithinGroup`; not a muted session's): the next thing to look at when nothing waits. `selectOnShow` and
 * `nextAfterDecision` both pick it.
 */
function firstUnseenFinish(sessions: readonly SessionLike[]): string | undefined {
  return sessions.find((s) => s.muted !== true && (s.marker?.tone === 'failed' || s.marker?.tone === 'done' || s.answerAt !== undefined))?.sessionId
}

/**
 * The selection when the overlay appears: the session waiting longest, matching the user's flow
 * "open it, decide the oldest". It jumps to a released request only if nothing else waits (see
 * `firstWaiting`). If nobody waits, the first unseen finish (`firstUnseenFinish`). Without one the current
 * selection stays while it is in the list; otherwise the first row is selected by its id. An
 * `undefined` selection would make the list highlight its first row (`resolveSelectedIndex`), so
 * the highlight would move whenever another row came to the top.
 *
 * `preferred` is the session a clicked notification asked for: it wins if it is still in the list.
 * Otherwise (it ended meanwhile) the rule above applies.
 */
export function selectOnShow(
  sessions: readonly SessionLike[],
  decisions: readonly DecisionLike[],
  current: string | undefined,
  preferred?: string,
): string | undefined {
  if (preferred !== undefined && sessions.some((s) => s.sessionId === preferred)) return preferred
  const waiting = firstWaiting(sessions, decisions)
  if (waiting !== undefined) return waiting
  const finished = firstUnseenFinish(sessions)
  if (finished !== undefined) return finished
  if (current !== undefined && sessions.some((s) => s.sessionId === current)) return current
  return sessions[0]?.sessionId
}

export interface AfterDecision {
  /** The selection moves here; if absent, it stays where it was. */
  select?: string | undefined
  /** Whether the overlay hides. */
  hide: boolean
  /**
   * Whether the decided session still has a request the app can decide, so the selection stays on
   * it: the remembered pull (`Pull`) is kept for that request's decision. Every other outcome uses
   * the pull up or makes it stale.
   */
  staysOnSession: boolean
}

/**
 * A new request that pulled the selection to its row (`selectOnArrival`): the row it pulled to and
 * the row the selection was on just before. App keeps the latest one only, and forgets it when the
 * user moves the selection himself (the arrows, a click, the search), when the overlay hides, and
 * after a decision used it (`AfterDecision.staysOnSession`).
 */
export interface Pull {
  from: string
  to: string
}

/**
 * What happens after a SUCCESSFUL decision made in the app.
 *
 * `sessions` and `decisions` can be one step behind: the decision's reply and the daemon's next
 * state travel separately. So the decided request is excluded by id, and the decided session is
 * not taken as waiting either; once answered it moves to the group its new marker belongs to.
 * In this order:
 *
 * 1. The same session has ANOTHER request that can still be decided (parallel tool calls): the
 *    selection stays there and the overlay does not hide, because there is still something to
 *    decide. A released sibling is no reason to stay.
 * 2. Another session waits (`firstWaiting`): the selection moves to it.
 * 3. The decided request pulled the selection to its row (`pull`, its `to` is the decided session)
 *    and the item it came from is still among the list's items (`listed`, list-cleanup.ts
 *    `listView` `ids`, by default the sessions): the selection goes back there, and the overlay
 *    stays.
 * 4. Nothing is left to decide: with `hideEnabled` the overlay hides; without it the selection moves
 *    to the first unseen finish (`firstUnseenFinish`), and without one it stays.
 */
export function nextAfterDecision(
  sessions: readonly SessionLike[],
  decisions: readonly DecisionLike[],
  decided: DecisionLike,
  hideEnabled: boolean,
  pull?: Pull,
  listed: readonly string[] = sessions.map((s) => s.sessionId),
): AfterDecision {
  const rest = decisions.filter((d) => d.id !== decided.id)
  // Only a sibling that can still be decided holds the selection: the app can no longer decide a released one.
  if (rest.some((d) => d.sessionId === decided.sessionId && decidableHere(d))) {
    return { select: decided.sessionId, hide: false, staysOnSession: true }
  }
  const next = firstWaiting(sessions, rest, decided.sessionId)
  if (next !== undefined) return { select: next, hide: false, staysOnSession: false }
  if (pull !== undefined && pull.to === decided.sessionId && listed.includes(pull.from)) {
    return { select: pull.from, hide: false, staysOnSession: false }
  }
  if (hideEnabled) return { hide: true, staysOnSession: false }
  return { select: firstUnseenFinish(sessions), hide: false, staysOnSession: false }
}

interface ArrivalState {
  /** The rows in list order (rows.ts `buildRows`). */
  sessions: readonly SessionLike[]
  decisions: readonly DecisionLike[]
  /** The id of the selected row, as the list resolves it (`resolveSelectedIndex`). */
  selectedId: string | undefined
  /** The user is doing something in the overlay (key-guard.ts `userActive`, or a view other than the list is open). */
  busy: boolean
}

interface ArrivalInput extends ArrivalState {
  /** The ids of the requests already known in the previous state: anything not among them just arrived. */
  known: ReadonlySet<string>
}

/**
 * Where the selection jumps when a new request the app can decide has arrived; `undefined` if it stays.
 *
 * It jumps only if the selected row has no held decision (not even a released one: that is for the
 * user to read), and the user is not `busy`. An open form (deny, rule, question, plan) exists only
 * with a held decision, so the first condition covers it. The
 * target is never a released request. With several new requests the first row in list order wins.
 *
 * The jump cannot decide by accident: the new request's panel mounts again (App's `key={decision.id}`),
 * and its allowing buttons and key letters are not armed for `SHORTCUT_ARM_MS` (DecisionPanel `mountArmedAt`).
 */
export function selectOnArrival(input: ArrivalInput): string | undefined {
  const arrived = new Set(input.decisions.filter((d) => decidableHere(d) && !input.known.has(d.id)).map((d) => d.sessionId))
  if (arrived.size === 0) return undefined
  if (input.busy || holdsDecision(input)) return undefined
  return input.sessions.find((s) => arrived.has(s.sessionId))?.sessionId
}

/** Whether the selected row has a held decision, released or not. */
function holdsDecision(state: ArrivalState): boolean {
  return state.selectedId !== undefined && state.decisions.some((d) => d.sessionId === state.selectedId)
}

/**
 * `selectOnArrival` with a memory of the previous state: every call measures the new requests
 * against the ones seen so far. A request that arrives while the user is `busy` stays new, so it
 * pulls the selection once they stop, if it can still be decided then. Otherwise a request can pull
 * only on arrival: if the selection stayed because its row held a decision, it does not jump there
 * later either; its row in the list shows that it waits. `dealtWith` are the requests known from
 * the start: a show starts a new memory with all it finds, else one postponed while the overlay was
 * hidden with a view open would pull long after.
 */
export function trackArrivals(dealtWith: readonly DecisionLike[] = []): (state: ArrivalState) => string | undefined {
  let known: ReadonlySet<string> = new Set(dealtWith.map((decision) => decision.id))
  return (state) => {
    const next = selectOnArrival({ ...state, known })
    const before = known
    const postponed = state.busy && !holdsDecision(state)
    known = new Set(state.decisions.map((d) => d.id).filter((id) => !postponed || before.has(id)))
    return next
  }
}
