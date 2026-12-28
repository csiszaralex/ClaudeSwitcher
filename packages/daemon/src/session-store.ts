import {
  byTaskStart,
  lastPathSegment,
  POLL_INTERVAL_MS,
  subagentWorking,
  type BackgroundTaskView,
  type LiveSession,
  type SessionActivity,
  type SessionStatus,
  type SessionView,
  type SubagentView,
} from '@claudeswitcher/core'
import type { LifecycleEvent, NotificationEvent } from './hook-server.js'
import type { SubagentReading } from './scanner.js'
import { WAITING_TYPES } from './notification-types.js'

/**
 * What the app knows of a session from the registry alone, for deciding about its requests (the
 * `AutoDecider`): where it works and which client runs it. Only the registry says so; a hook payload
 * carries neither.
 */
export interface SessionFacts {
  /** The registry record's `cwd`. */
  cwd: string
  /** The registry record's `entrypoint` (`cli`, `claude-vscode` and so on); `undefined` when the record has none. */
  entrypoint: string | undefined
}

/** What the UI gets of a subagent: the reading without `turnOpen`, which only the daemon uses. */
function subagentView(reading: SubagentReading): SubagentView {
  const view: SubagentReading = { ...reading }
  delete view.turnOpen
  return view
}

/**
 * How long a wait is kept whose session is not in the snapshot yet. Well over one poll
 * (`POLL_INTERVAL_MS`), but not forever, so a session that never shows up does not leak.
 */
const UNMATCHED_WAIT_GRACE_MS = 10_000

/**
 * For this long after the app's decision a `permission_prompt` Notification is not taken as a wait.
 * Claude Code sends it about 6 s AFTER the PermissionRequest (measured live), even when the app has
 * decided by then. Without this window a quickly decided session would turn "waiting" again when
 * the Notification arrives, and stay so until the Stop. 10 s leaves headroom over the measured 6 s,
 * and a really new prompt is not lost: its own PermissionRequest shows the session as waiting
 * through the pending decision anyway.
 */
const LATE_PROMPT_WINDOW_MS = 10_000

/**
 * The longest an allow from the app keeps its session working by itself (`#allowedAt`). After the
 * allow the registry's new status shows at the first scan (one `POLL_INTERVAL_MS`), and the mark
 * gives way to it then; three polls leave room for a slow or failed scan. A record without a status
 * (Claude Code before 2.1.296) has only this bound, and the transcript's running tool by then.
 */
const ALLOW_WORKING_MS = 3 * POLL_INTERVAL_MS

/**
 * A finish of an earlier run of the daemon, handed back at start (`SessionStore.keep`): the session
 * and the `stoppedAt` its view carried then.
 */
export interface KeptFinish {
  sessionId: string
  /** The kept `SessionView.stoppedAt` (epoch ms), restored as this very number. */
  stoppedAt: number
}

/**
 * How much later than a kept `stoppedAt` the transcript's last turn record (`lastTurnAt`) may be
 * stamped while the kept finish still holds. `stoppedAt` is the daemon's `Date.now()` when the Stop
 * hook arrived (`applyLifecycle`), after the turn's records were written, so a record of the ended
 * turn is stamped earlier; this only absorbs a record of that turn stamped a moment later. Not
 * measured. Too small only drops a mark that would have held; too large could keep the old finish
 * of a session that ran a whole turn within it while the app was off.
 */
export const KEPT_FINISH_TOLERANCE_MS = 1_000

/**
 * How long a candidate (a kept finish or a session running at quit, `keep`) waits for its session
 * once a scan has listed any session: it is dropped at the first scan that lists a session and runs
 * this long or longer after the first such scan. Two polls (`POLL_INTERVAL_MS`): the next poll lists
 * a session whose registry file a scan caught mid-write, and the second is the spare. An empty
 * listing never drops one: until the process probe has a snapshot every scan lists nothing.
 */
export const KEPT_FINISH_WAIT_MS = 2 * POLL_INTERVAL_MS

interface WaitState {
  since: number
  text?: string | undefined
}

function displayName(record: LiveSession['record']): string {
  if (record.name !== undefined && record.name !== '') return record.name
  return lastPathSegment(record.cwd) ?? record.sessionId
}

/**
 * The single source of the state sent to the UI. It merges four inputs: the periodic snapshot
 * (registry + transcript), the hook events, the lifecycle events and the pending decisions. On a
 * conflict the hook wins: the snapshot comes from the transcript and can lag behind, while the hook
 * arrives the moment something happens.
 *
 * A session is waiting when it has a Notification wait, a pending decision, OR the registry shows
 * `status: 'waiting'`.
 *
 * The order of `views()` is only by session id, so the snapshot is deterministic. The list's order
 * is the renderer's (`rows.ts` `buildRows`).
 *
 * The registry source is for an app restart: a PermissionRequest that went to the old daemon and
 * the one-off Notification are not repeated, only the registry knows about the wait. Display only:
 * it never creates, answers or closes a decision. On a conflict the hook wins, see `#clearedAt`.
 */
export class SessionStore {
  #sessions = new Map<string, LiveSession>()
  #activities = new Map<string, SessionActivity>()
  /** The active subagents per session from the latest snapshot: shown, and counted for the status (`subagentWorking`). */
  #subagents: ReadonlyMap<string, readonly SubagentReading[]> = new Map()
  /**
   * The running background tasks per session from the latest snapshot. Shown only: they count for
   * neither the status nor the "just finished" mark (`#statusOf`, `applySnapshot`).
   */
  #tasks: ReadonlyMap<string, readonly BackgroundTaskView[]> = new Map()
  readonly #waiting = new Map<string, WaitState>()
  /** Per session, the start of the oldest pending (or released but still open) decision. */
  #pending: ReadonlyMap<string, number> = new Map()
  /** When the app last decided one of the session's requests, for the late Notification. */
  readonly #resolvedAt = new Map<string, number>()
  /** The time of the last Stop, until the session moves again, for the "just finished" mark. */
  readonly #stoppedAt = new Map<string, number>()
  /**
   * When a hook (PostToolUse, Stop, SessionEnd, a non-waiting Notification) or the app's decision
   * last ended the session's wait. A registry `waiting` that is NOT newer than this is stale.
   *
   * Why not the 10 s window of `#resolvedAt`: the registry's lag is not a measured, fixed delay (as
   * the Notification's is) but the poll rate plus Claude Code's write. A window would either swallow
   * a really new wait or, once expired, bring back the old one if the registry has not written a new
   * one by then. `statusUpdatedAt` tells exactly whether the wait started before or after the end:
   * same machine, same clock, and the hook always reaches us AFTER the event, so the old wait's
   * stamp is always smaller.
   */
  readonly #clearedAt = new Map<string, number>()
  /**
   * When the app last allowed one of the session's requests (the panel, a rule, an answer, the
   * auto-accept mode), while that still says the session works. After an allow the session surely
   * goes on (the tool runs, then the model), but until the next scan the snapshot knows nothing
   * newer than the prompt: the registry's `waiting`, stale since the decision (`#clearedAt`), and
   * maybe no tool in the transcript. Without this the session showed idle until then.
   *
   * It ends with the first snapshot whose registry status is newer than the allow (the registry
   * knows the real state then), after `ALLOW_WORKING_MS`, at a Stop or SessionEnd, and at a deny or
   * a native No of a later request. A wait shows over it, as over any work.
   */
  readonly #allowedAt = new Map<string, number>()
  /**
   * The decisions of the app Claude Code did not take (`applyUntaken`): the request's tool, and the
   * `statusUpdatedAt` of the registry's `waiting` that stayed. It holds while that very wait does.
   */
  readonly #untaken = new Map<string, { toolName: string; waitingSince: number }>()
  /**
   * The kept finishes still waiting for their session (`keep`), session id to the kept `stoppedAt`.
   * A candidate is settled (removed) when a snapshot lists its session, when a hook ends the
   * session's finish first (`#endFinish`), or after the wait (`KEPT_FINISH_WAIT_MS`).
   */
  readonly #kept = new Map<string, number>()
  /** The sessions running at the last quit still waiting for their listing (`keep`), settled like `#kept`. */
  readonly #running = new Set<string>()
  /** The `now` of the first snapshot that listed any session: the wait for the candidates starts there. */
  #firstListedAt: number | undefined
  /** Called once, when no candidate of either kind waits any more (`keep`). */
  #onSettled: (() => void) | undefined
  readonly #listeners: Array<() => void> = []

  onChange(listener: () => void): void {
    this.#listeners.push(listener)
  }

  #emit(): void {
    for (const listener of this.#listeners) {
      try {
        listener()
      } catch (error) {
        console.error('[store] listener failed', error)
      }
    }
    // After the listeners: the state that carries a restored finish goes out before the report that
    // nothing waits any more.
    this.#reportIfSettled()
  }

  /**
   * Hands the store the finishes of an earlier run and the sessions that were running then, as
   * candidates that wait for their session's listing. Call it once, before the first snapshot.
   *
   * At the snapshot that lists its session, before the snapshot's own clearing rules run:
   * - a kept finish whose session has no `stoppedAt` yet is restored as its very number when the
   *   transcript's last turn record (`SessionActivity.lastTurnAt`) is at most
   *   `KEPT_FINISH_TOLERANCE_MS` after it: the session ran no turn since;
   * - a running session that still has no `stoppedAt` then, and is idle (`#statusOf`) with a last
   *   turn record that ends a turn (`lastTurnEnded`), gets a new finish stamped `lastTurnAt`.
   *
   * A hook that ends the session's finish first drops its candidates (`#endFinish`), and an unlisted
   * candidate is dropped after `KEPT_FINISH_WAIT_MS`. The seen and cleared marks of a finish are not
   * the store's: the restored `stoppedAt` is the number they were recorded with.
   *
   * @param onSettled Called once, when no candidate of either kind waits any more: at once when there
   * is none, else after the state that settled the last one. A throw is logged.
   */
  keep(finishes: readonly KeptFinish[], running: readonly string[], onSettled: () => void): void {
    for (const { sessionId, stoppedAt } of finishes) this.#kept.set(sessionId, stoppedAt)
    for (const sessionId of running) this.#running.add(sessionId)
    this.#onSettled = onSettled
    this.#reportIfSettled()
  }

  #reportIfSettled(): void {
    const onSettled = this.#onSettled
    if (onSettled === undefined || this.#kept.size > 0 || this.#running.size > 0) return
    // Once: a store that has reported forgets the callback.
    this.#onSettled = undefined
    try {
      onSettled()
    } catch (error) {
      console.error('[store] the settled listener failed', error)
    }
  }

  /**
   * The session moved after its finish (or ended): the "just finished" mark goes, and so do its
   * candidates (`keep`), so a hook that arrives before the session's first listing wins over the
   * kept state.
   */
  #endFinish(sessionId: string): void {
    this.#stoppedAt.delete(sessionId)
    this.#kept.delete(sessionId)
    this.#running.delete(sessionId)
  }

  /**
   * Settles the candidates of the listed sessions (`keep`), restoring what still holds, and drops
   * the unlisted ones once the wait is over. Runs inside `applySnapshot`, after the new snapshot is
   * in place and before its clearing rules, which then apply to a restored value as to a live one.
   */
  #settleCandidates(ids: ReadonlySet<string>, now: number): void {
    if (ids.size > 0) this.#firstListedAt ??= now
    const waited = ids.size > 0 && this.#firstListedAt !== undefined && now - this.#firstListedAt >= KEPT_FINISH_WAIT_MS

    for (const [id, stoppedAt] of [...this.#kept]) {
      if (!ids.has(id)) {
        if (waited) this.#kept.delete(id)
        continue
      }
      this.#kept.delete(id)
      // A Stop since the daemon started: the live finish wins.
      if (this.#stoppedAt.has(id)) continue
      const lastTurnAt = this.#activities.get(id)?.lastTurnAt
      if (lastTurnAt !== undefined && lastTurnAt <= stoppedAt + KEPT_FINISH_TOLERANCE_MS) this.#stoppedAt.set(id, stoppedAt)
    }

    for (const id of [...this.#running]) {
      if (!ids.has(id)) {
        if (waited) this.#running.delete(id)
        continue
      }
      this.#running.delete(id)
      // A live finish, or the kept finish restored just above: the session ran no turn since, so its
      // kept mark stays.
      if (this.#stoppedAt.has(id)) continue
      const activity = this.#activities.get(id)
      if (activity?.lastTurnEnded === true && activity.lastTurnAt !== undefined && this.#statusOf(id) === 'idle') {
        this.#stoppedAt.set(id, activity.lastTurnAt)
      }
    }
  }

  /**
   * The start of the wait according to the registry, if the session is waiting now. Without
   * `statusUpdatedAt` it cannot be compared with the hooks, so it is ignored, as before the registry
   * carried a status (design doc, section 3.1).
   */
  #registryWaitSince(sessionId: string): number | undefined {
    const record = this.#sessions.get(sessionId)?.record
    if (record?.status !== 'waiting' || record.statusUpdatedAt === undefined) return undefined
    const cleared = this.#clearedAt.get(sessionId)
    if (cleared !== undefined && record.statusUpdatedAt <= cleared) return undefined
    return record.statusUpdatedAt
  }

  /**
   * Whether the session is working according to the registry, even when no tool is running
   * (thinking, writing text). A `busy` from before the Stop is a leftover of a lagging snapshot:
   * the session has just finished.
   */
  #registryBusy(sessionId: string): boolean {
    const record = this.#sessions.get(sessionId)?.record
    if (record?.status !== 'busy' || record.statusUpdatedAt === undefined) return false
    const stopped = this.#stoppedAt.get(sessionId)
    return stopped === undefined || record.statusUpdatedAt > stopped
  }

  /** A hook ended the wait: the Notification wait goes, and the registry's old `waiting` becomes stale. */
  #clearWait(sessionId: string, now: number): void {
    this.#waiting.delete(sessionId)
    this.#untaken.delete(sessionId)
    this.#clearedAt.set(sessionId, now)
  }

  /**
   * @param subagents The active subagents per session, the most recently written first (from the
   * scanner). A missing entry means the session has no active subagent.
   * @param tasks The running background tasks per session (from the scanner), in any order. A
   * missing entry or an empty list means the session has none. They change neither the status nor
   * the "just finished" mark: a session whose dev server runs is idle, and its finish stays.
   */
  applySnapshot(
    sessions: LiveSession[],
    activities: Map<string, SessionActivity>,
    now: number = Date.now(),
    subagents: ReadonlyMap<string, readonly SubagentReading[]> = new Map(),
    tasks: ReadonlyMap<string, readonly BackgroundTaskView[]> = new Map(),
  ): void {
    const ids = new Set(sessions.map((s) => s.record.sessionId))
    this.#sessions = new Map(sessions.map((s) => [s.record.sessionId, s]))
    this.#activities = activities
    this.#subagents = subagents
    this.#tasks = tasks

    // The kept finishes and the sessions running at quit first, so the clearing rules below apply to
    // what they restore, and the one emit of this snapshot already carries it.
    this.#settleCandidates(ids, now)

    // A running tool in the snapshot: the session works again after the Stop.
    for (const [id, activity] of activities) {
      if (activity.runningTool !== undefined) this.#stoppedAt.delete(id)
    }
    // Likewise a working subagent (a running tool or an open turn, core `subagentWorking`): a
    // background subagent keeps working after the main turn's Stop.
    for (const [id, list] of subagents) {
      if (list.some(subagentWorking)) this.#stoppedAt.delete(id)
    }
    // Likewise a registry `busy` or `waiting` that started AFTER the Stop: a new turn has begun. One
    // from before the Stop is a leftover of a lagging snapshot and does not clear "just finished".
    for (const { record } of sessions) {
      const stopped = this.#stoppedAt.get(record.sessionId)
      const changedAt = record.statusUpdatedAt
      if (stopped === undefined || changedAt === undefined || changedAt <= stopped) continue
      if (record.status === 'busy' || record.status === 'waiting') this.#stoppedAt.delete(record.sessionId)
    }

    for (const [id, wait] of [...this.#waiting]) {
      if (ids.has(id)) continue
      // A FRESH wait is not dropped just because the session is not in the registry yet: the hook
      // arrives at once, while the registry is read only every few seconds. After the grace period
      // it is cleaned up, though, or the wait of a session that never shows up would stay in memory
      // forever.
      if (now - wait.since < UNMATCHED_WAIT_GRACE_MS) continue
      this.#waiting.delete(id)
    }
    // The same clean-up for the timestamps, so a vanished session does not leak.
    for (const stamps of [this.#stoppedAt, this.#clearedAt]) {
      for (const [id, at] of [...stamps]) {
        if (!ids.has(id) && now - at >= UNMATCHED_WAIT_GRACE_MS) stamps.delete(id)
      }
    }
    for (const [id, at] of [...this.#resolvedAt]) {
      if (now - at >= LATE_PROMPT_WINDOW_MS) this.#resolvedAt.delete(id)
    }
    for (const [id, { waitingSince }] of [...this.#untaken]) {
      const record = this.#sessions.get(id)?.record
      if (record?.status !== 'waiting' || record.statusUpdatedAt !== waitingSince) this.#untaken.delete(id)
    }
    // An allow's mark gives way to a registry status written after it, and ends after its bound
    // (which also drops a vanished session's).
    for (const [id, at] of [...this.#allowedAt]) {
      const changedAt = this.#sessions.get(id)?.record.statusUpdatedAt
      if (now - at >= ALLOW_WORKING_MS || (changedAt !== undefined && changedAt > at)) this.#allowedAt.delete(id)
    }
    this.#emit()
  }

  /**
   * Stores the wait even when the session is still unknown.
   *
   * `views()` iterates over the sessions, so an entry without a match is invisible, but as soon as
   * the next snapshot picks up the session, it shows as `waiting` at once. Such a notification used
   * to be lost FOR GOOD, and the user saw a session that was waiting for them as idle.
   */
  applyNotification(event: NotificationEvent, now: number = Date.now()): void {
    const resolvedAt = this.#resolvedAt.get(event.sessionId)
    const late =
      event.type === 'permission_prompt' && resolvedAt !== undefined && now - resolvedAt < LATE_PROMPT_WINDOW_MS
    // The late prompt of a request already decided, see LATE_PROMPT_WINDOW_MS.
    if (!late) {
      if (WAITING_TYPES.has(event.type)) {
        this.#waiting.set(event.sessionId, { since: now, text: event.text })
        this.#endFinish(event.sessionId)
      } else {
        this.#clearWait(event.sessionId, now)
      }
    }
    this.#emit()
  }

  applyLifecycle(event: LifecycleEvent, now: number = Date.now()): void {
    if (event.kind === 'end') this.#sessions.delete(event.sessionId)
    this.#clearWait(event.sessionId, now)
    // The turn or the session is over: whatever the allow started has ended.
    this.#allowedAt.delete(event.sessionId)
    // Either way the kept state of the session is over: a new finish, or no session.
    this.#endFinish(event.sessionId)
    if (event.kind === 'stop') this.#stoppedAt.set(event.sessionId, now)
    // An ended session is not "just finished" (`#endFinish` above): if the registry still shows it for
    // one more round, it must not come back so.
    this.#emit()
  }

  /**
   * The session started a tool call (PreToolUse). The "just finished" mark after the Stop is stale
   * from now: the session works again. The snapshot would see this only later, from the transcript.
   */
  applyToolStarted(sessionId: string): void {
    this.#endFinish(sessionId)
    this.#emit()
  }

  /**
   * A tool of the session has run (PostToolUse). So the prompt was answered (in the app, in VS Code
   * or on the phone), and the Notification wait is stale. ANOTHER decision, still pending or
   * released, keeps the session waiting through `#pending`.
   */
  applyToolFinished(sessionId: string, now: number = Date.now()): void {
    this.#clearWait(sessionId, now)
    this.#emit()
  }

  /**
   * The current state of the pending decisions from the broker, on every change.
   *
   * @param pendingSince Per session, the start of the oldest pending decision. Such a session is
   * waiting even when the Notification has not come yet: it arrives only after about 6 s of waiting
   * (measured), while the PermissionRequest arrives at once. A released decision
   * (`PERMISSION_RELEASE_AFTER_MS`) is included too: the native prompt is still open then.
   * @param resolvedByApp The session whose decision this change closed in the app. Its Notification
   * wait is cleared in ONE step with the pending decision: between two separate updates the renderer
   * would briefly see a session already decided but still "waiting".
   * @param abortedByClient The session whose last held request was closed by the hook client
   * disconnecting. After a native No or Esc Claude Code sends no hook at all, it only closes the
   * connection (measured, 2026-10-25), so only this can clear the Notification wait. In the same step
   * as for the app's decision, but the late prompt window (`#resolvedAt`) does NOT open: it is for
   * the race with the app's decision, and after a native answer a new prompt is a real wait.
   * @param allowedByApp Equal to `resolvedByApp` when the app's decision allowed the call: the
   * session works on from here (`#allowedAt`). A deny from the app, or a native No, ends an earlier
   * allow's mark: the code does not know that the session goes on after a deny.
   */
  applyPending(
    pendingSince: ReadonlyMap<string, number>,
    now: number = Date.now(),
    resolvedByApp?: string,
    abortedByClient?: string,
    allowedByApp?: string,
  ): void {
    // A newly pending decision is a new PermissionRequest: the session moved again after the Stop.
    for (const id of pendingSince.keys()) {
      if (!this.#pending.has(id)) this.#endFinish(id)
    }
    this.#pending = new Map(pendingSince)
    if (resolvedByApp !== undefined) {
      this.#clearWait(resolvedByApp, now)
      this.#resolvedAt.set(resolvedByApp, now)
      if (allowedByApp === resolvedByApp) this.#allowedAt.set(resolvedByApp, now)
      else this.#allowedAt.delete(resolvedByApp)
    }
    if (abortedByClient !== undefined) {
      this.#clearWait(abortedByClient, now)
      this.#allowedAt.delete(abortedByClient)
    }
    this.#emit()
  }

  /**
   * Nothing showed that Claude Code took the app's decision (`ack-watch.ts`). While the registry
   * still shows the very wait the decision should have ended, the session's own prompt is open: the
   * wait counts again (`#clearedAt`), with the tool the decision was for. Else nothing changes: a
   * session that is not waiting may only be slow, and with another request held or released the
   * registry does not say whose prompt it means.
   *
   * @returns Whether the session waits again.
   */
  applyUntaken(sessionId: string, toolName: string): boolean {
    const record = this.#sessions.get(sessionId)?.record
    if (record?.status !== 'waiting' || record.statusUpdatedAt === undefined || this.#pending.has(sessionId)) return false
    this.#clearedAt.delete(sessionId)
    this.#allowedAt.delete(sessionId)
    this.#untaken.set(sessionId, { toolName, waitingSince: record.statusUpdatedAt })
    this.#emit()
    return true
  }

  /**
   * When the registry last saw the session's `status` change (`SessionRecord.statusUpdatedAt`, from
   * the latest snapshot); `undefined` for a session it does not list or a record without it.
   */
  statusUpdatedAt(sessionId: string): number | undefined {
    return this.#sessions.get(sessionId)?.record.statusUpdatedAt
  }

  /**
   * The registry facts of a session (`SessionFacts`, from the latest snapshot); `undefined` for a
   * session it does not list, so a decision that needs them fails closed.
   */
  sessionFacts(sessionId: string): SessionFacts | undefined {
    const record = this.#sessions.get(sessionId)?.record
    return record === undefined ? undefined : { cwd: record.cwd, entrypoint: record.entrypoint }
  }

  /**
   * The session's status from what the store holds now: the one rule of `views`, which the restore
   * of a session running at quit (`#settleCandidates`) asks too.
   */
  #statusOf(sessionId: string): SessionStatus {
    // A wait (hook, decision, registry) wins over a subagent's work too.
    if (this.#waiting.has(sessionId) || this.#pending.has(sessionId) || this.#registryWaitSince(sessionId) !== undefined) {
      return 'waiting'
    }
    const working =
      this.#activities.get(sessionId)?.runningTool !== undefined ||
      (this.#subagents.get(sessionId) ?? []).some(subagentWorking) ||
      this.#registryBusy(sessionId) ||
      this.#allowedAt.has(sessionId)
    return working ? 'working' : 'idle'
  }

  views(): SessionView[] {
    const views: SessionView[] = []

    for (const [sessionId, session] of this.#sessions) {
      const activity = this.#activities.get(sessionId) ?? {}
      const wait = this.#waiting.get(sessionId)
      const pending = this.#pending.get(sessionId)
      const registryWait = this.#registryWaitSince(sessionId)
      const subagents = this.#subagents.get(sessionId) ?? []
      const tasks = this.#tasks.get(sessionId) ?? []

      views.push({
        sessionId,
        name: displayName(session.record),
        cwd: session.record.cwd,
        status: this.#statusOf(sessionId),
        activity,
        pid: session.record.pid,
        windowPid: session.window?.pid,
        workspaceFolder: session.window?.workspaceFolders[0],
        bridgeSessionId: session.record.bridgeSessionId,
        entrypoint: session.record.entrypoint,
        messagingSocketPath: session.record.messagingSocketPath,
        // The hook sources are more precise; the registry only when none of them knows of the wait.
        waitingSince: wait?.since ?? pending ?? registryWait,
        waitingFor: registryWait === undefined ? undefined : (session.record.waitingFor ?? undefined),
        notificationText: wait?.text,
        untakenTool: this.#untaken.get(sessionId)?.toolName,
        // No "just finished" beside an active subagent: the background work goes on after the main
        // turn's Stop. Only masked, not cleared: a subagent thinking between two tools is no new
        // activity, and when it disappears the old Stop shows again.
        stoppedAt: subagents.length > 0 ? undefined : this.#stoppedAt.get(sessionId),
        ...(subagents.length > 0 ? { subagents: subagents.map(subagentView) } : {}),
        ...(tasks.length > 0 ? { backgroundTasks: [...tasks].sort(byTaskStart) } : {}),
      })
    }

    // By id only, so an unchanged state serialises identically (the daemon's identical-snapshot
    // filter) whatever order the registry lists the sessions in.
    return views.sort((a, b) => (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0))
  }
}
