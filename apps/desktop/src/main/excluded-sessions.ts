import { isTodoState, type DueEntry, type ExcludedEntry, type ExcludedReply, type TodoEntry, type WeeklyReset } from '../shared/excluded-sessions.js'
import type { LinkedSession } from '../shared/prompt-links.js'
import { waitsOn } from '../shared/session-finished.js'

/**
 * How long an excluded session must be missing from the daemon's live sessions, without a break,
 * before its id is dropped from the excluded list, or its returned, due or to-do mark ends
 * (`createExcludedSessions` `observe`). A bound, not a measurement: far longer than any gap the
 * daemon's own picture can have while the session lives (a scan, every `POLL_INTERVAL_MS`, that
 * could not read the session's registry file), and long enough that a session whose process comes
 * back under the same id (a VS Code window reloaded) keeps its place. A session excluded until a
 * time is not dropped by it before that time.
 */
export const EXCLUDED_GONE_AFTER_MS = 10 * 60_000

/**
 * The part of a session the excluded list reads; the daemon's `SessionView` fits it. The links
 * (`LinkedSession`) tell whether it waits on the sessions it prompted (`inProgress`).
 */
interface LiveSession extends LinkedSession {
  /** The end of its last turn (epoch ms), for `quietFinishes`. */
  stoppedAt?: number | undefined
  /**
   * When the user last sent it a prompt of his own (core `SessionActivity.lastOwnPromptAt`), for a
   * one-shot to-do mark (`observe`).
   */
  activity?: (LinkedSession['activity'] & { lastOwnPromptAt?: number | undefined }) | undefined
}

/**
 * What `config.json` keeps of the excluded list and the marks: its `excludedSessions`, `dueSessions`,
 * `todoSessions` and `mutedSessions` keys.
 */
export interface StoredExclusions {
  excluded: readonly ExcludedEntry[]
  due: readonly DueEntry[]
  todo: readonly TodoEntry[]
  muted: readonly string[]
}

export interface ExcludedSessionsOptions {
  /** The entries stored in `config.json` (`main/config.ts` `StoredConfig.excludedSessions`). */
  initial: readonly ExcludedEntry[]
  /** The due marks stored in `config.json` (`main/config.ts` `StoredConfig.dueSessions`). */
  initialDue: readonly DueEntry[]
  /** The to-do marks stored in `config.json` (`main/config.ts` `StoredConfig.todoSessions`). */
  initialTodo: readonly TodoEntry[]
  /** The muted sessions stored in `config.json` (`main/config.ts` `StoredConfig.mutedSessions`). */
  initialMuted: readonly string[]
  /** The weekly reset from `config.json` (`main/config.ts` `StoredConfig.weeklyReset`), passed on to the overlay. */
  weeklyReset: WeeklyReset | undefined
  /**
   * Stores the whole list, the due marks and the to-do marks after every change of any, in one
   * write (`main/config.ts` `saveExcludedSessions`).
   */
  persist: (stored: StoredExclusions) => void
  /**
   * Writes one line to the log: a session that came back because it started running, or because its
   * time passed, and a one-shot to-do mark a new prompt ended.
   */
  log: (line: string) => void
}

export interface ExcludedSessions {
  /** The excluded, the returned, the due and the to-do sessions, and the weekly reset: the IPC reply and the push. */
  reply(): ExcludedReply
  /**
   * The sessions whose finish stays quiet in the tray and the toasts (`main/tray-state.ts`,
   * `main/notifier.ts`): every excluded and every muted session, and a due one whose last finish (`stoppedAt`) is
   * not later than its time, so the return itself colours nothing. A finish after the time counts
   * as any session's.
   */
  quietFinishes(sessions: readonly LiveSession[]): ReadonlySet<string>
  /**
   * Excludes a session, but only one of the live `sessions` the caller read from the daemon now, so
   * a row without a session, or a session that ended since the key was pressed, is not excluded. It
   * remembers how: excluded while its turn is in progress (`status` not `idle`, so `working` or
   * `waiting`, or its turn ended but it waits on the sessions it prompted, `inProgress`), it stays
   * out when it runs again (`whileRunning`); excluded while at rest, it comes back once it starts
   * running (`observe`). Ends the session's returned and due marks; its to-do
   * mark stays. True when the list or a mark changed; excluding an excluded session again changes
   * nothing.
   */
  exclude(sessionId: string, sessions: readonly LiveSession[]): boolean
  /**
   * Excludes a session until `until` (epoch ms, Shift+Delete or Shift+Backspace), or sets a new
   * time for one excluded already (its `whileRunning` stays). Refuses (false, nothing changes) an `until` that is not a
   * finite number or not after `now`, so a misread time never hides a session; it is IPC input,
   * hence `unknown`. A session not excluded yet must be one of the live `sessions`, as for
   * `exclude`, and loses its returned and due marks. True when anything changed.
   */
  excludeUntil(sessionId: string, until: unknown, sessions: readonly LiveSession[], now: number): boolean
  /** Brings a session back, its time dropped; true when the list changed, so a second press changes nothing. */
  include(sessionId: string): boolean
  /**
   * Ends the session's returned and due marks and its one-shot to-do mark (a sticky one stays): the
   * user jumped to it from the overlay. True when it had one.
   */
  acknowledgeReturn(sessionId: string): boolean
  /** Ends the session's due mark only: Delete or Backspace on its row. True when it had one. */
  clearDue(sessionId: string): boolean
  /**
   * Sets the session's to-do mark (T on its row): `once` (one-shot) or `sticky`, marked at `now`,
   * but only on one of the live `sessions`, as `exclude`; `none` takes it off, live or not. The
   * state is explicit, so a key pressed twice before the reply sets the same again, which changes
   * nothing. `state` is IPC input, hence `unknown`: anything but a `TodoState` changes nothing. True
   * when the mark changed.
   */
  setTodo(sessionId: string, state: unknown, sessions: readonly LiveSession[], now: number): boolean
  /**
   * Mutes a session (N on its row) or takes the mute off: only one of the live `sessions` can be
   * muted, any mute can be taken off. No rule ends it but the key, as a sticky to-do mark: the
   * session's window may stay closed for days. `muted` is IPC input, hence `unknown`: anything but a
   * boolean changes nothing. True when the mute changed.
   */
  setMuted(sessionId: string, muted: unknown, sessions: readonly LiveSession[]): boolean
  /** The muted sessions, for the tray (`main/tray-state.ts`). */
  muted(): ReadonlySet<string>
  /**
   * From the live `sessions` at `now`, called with every tray tick: turns each exclusion whose time
   * has passed into a due mark, live or not, whatever the list says (an empty or partial list is no
   * proof the session is gone, so the time alone decides); brings back each session excluded while
   * idle that is running now (not `idle`), with the returned mark and without its time; ends each
   * one-shot to-do mark whose session shows an own prompt later than the mark (`lastOwnPromptAt`);
   * and drops the excluded ids without a time and the returned, due and to-do marks whose session
   * is gone (see the module's `EXCLUDED_GONE_AFTER_MS`; a to-do mark of an excluded session goes
   * with its exclusion's id, by the excluded ids' rule). True when the list or a mark changed.
   */
  observe(sessions: readonly LiveSession[], now: number): boolean
}

/** One excluded session's fields besides its id. */
interface Exclusion {
  whileRunning: boolean
  until: number | undefined
}

/** The entry of the wire and the file, with `until` only when there is one. */
function entryOf(sessionId: string, { whileRunning, until }: Exclusion): ExcludedEntry {
  return until === undefined ? { sessionId, whileRunning } : { sessionId, whileRunning, until }
}

/**
 * Whether the session's work goes on, for `whileRunning`: it runs or waits, or it waits on the
 * sessions it prompted (`waitsOn`, the list's ◌). An orchestrator's own turns are short, so its row
 * is mostly ◌: excluded then, it must not come back at the next message (the owner, 2026-12-27).
 */
function inProgress(session: LiveSession, sessions: readonly LiveSession[]): boolean {
  return session.status !== 'idle' || waitsOn(session, sessions).length > 0
}

/** Whether `until` is a time a session can be excluded until: a finite number after `now`. */
function isFutureTime(until: unknown, now: number): until is number {
  return typeof until === 'number' && Number.isFinite(until) && until > now
}

/**
 * The sessions the user moved out of the list (Delete or Backspace on a row, Shift with a time), kept
 * across restarts in `config.json`; the ones that came back by themselves because they started
 * running (the returned marks, in memory only: after a restart no row carries one); and the ones
 * whose time passed (the due marks, kept in `config.json` too: the time may pass while the app is
 * off, and the mark must still show after the next start); and the to-do marks the user set by hand
 * (T on a row, `setTodo`, kept in `config.json` too), which no exclusion and no done key touches.
 * Every change is checked against the
 * state the caller passes, not the state the renderer saw, and is idempotent, so a key pressed
 * twice within a moment does no harm.
 *
 * When an id counts as gone: the daemon lists only live sessions (`running.state().sessions`), and
 * nothing in its state says whether that picture is complete. Before its first successful scan the
 * list is empty, and so it is after a scan whose process probe has no snapshot yet (every session
 * counts as dead then) or whose registry folder could not be read; and a scan drops a session whose
 * registry file it cannot read or parse at that moment (daemon `scanner.ts` `readRecords`). So an id
 * (excluded, returned, due or to-do) is dropped only after its session has been missing for
 * `EXCLUDED_GONE_AFTER_MS` without a break, and only while the daemon lists at least one session: an
 * empty list is no picture, and it restarts every count. A session that comes back within that time
 * keeps its place. Dropping an id too early only brings a session back into the list; keeping a
 * stale id could hide a later session that resumes the same id. A session excluded until a time is
 * never dropped before that time: its window may stay closed until then (VS Code closed over the
 * weekend). At the time it turns into a due mark, which the same rule drops if it is really gone.
 * Its to-do mark stays with it, as with any excluded session.
 */
export function createExcludedSessions(options: ExcludedSessionsOptions): ExcludedSessions {
  // Session id to its exclusion, in the order they were excluded.
  const excluded = new Map<string, Exclusion>(
    options.initial.map((entry) => [entry.sessionId, { whileRunning: entry.whileRunning, until: entry.until }]),
  )
  const returned = new Set<string>()
  // Session id to the time it was excluded until.
  const due = new Map<string, number>(options.initialDue.map((entry) => [entry.sessionId, entry.until]))
  // Session id to its to-do mark, in the order they were marked.
  const todo = new Map<string, TodoEntry>(options.initialTodo.map((entry) => [entry.sessionId, { ...entry }]))
  const muted = new Set<string>(options.initialMuted)
  // Since when each excluded, returned, due or to-do session has been missing from a non-empty live list.
  const missingSince = new Map<string, number>()

  const entries = (): ExcludedEntry[] => [...excluded].map(([sessionId, exclusion]) => entryOf(sessionId, exclusion))
  const dueEntries = (): DueEntry[] => [...due].map(([sessionId, until]) => ({ sessionId, until }))
  /**
   * Whether the session's to-do mark is sticky: the gone rule leaves it alone (the owner, 2026-12-03),
   * so a session closed for longer than the gone time (a VS Code window shut overnight) keeps it. Only
   * the key takes it off.
   */
  const keepsTodo = (id: string): boolean => todo.get(id)?.sticky === true
  const todoEntries = (): TodoEntry[] => [...todo.values()].map((entry) => ({ ...entry }))
  const persist = (): void => {
    options.persist({ excluded: entries(), due: dueEntries(), todo: todoEntries(), muted: [...muted] })
  }
  /** Whether the id, missing from the live list now, has been missing long enough to be dropped. */
  const goneFor = (id: string, now: number): boolean => {
    const since = missingSince.get(id)
    if (since === undefined) {
      missingSince.set(id, now)
      return false
    }
    if (now - since < EXCLUDED_GONE_AFTER_MS) return false
    missingSince.delete(id)
    return true
  }

  return {
    reply: () => ({
      excluded: entries(),
      returned: [...returned],
      due: dueEntries(),
      todo: todoEntries(),
      muted: [...muted],
      ...(options.weeklyReset === undefined ? {} : { weeklyReset: { ...options.weeklyReset } }),
    }),
    quietFinishes(sessions) {
      const quiet = new Set([...excluded.keys(), ...muted])
      for (const session of sessions) {
        const until = due.get(session.sessionId)
        if (until !== undefined && (session.stoppedAt === undefined || session.stoppedAt <= until)) quiet.add(session.sessionId)
      }
      return quiet
    },
    exclude(sessionId, sessions) {
      const session = sessions.find((s) => s.sessionId === sessionId)
      if (excluded.has(sessionId) || session === undefined) return false
      excluded.set(sessionId, { whileRunning: inProgress(session, sessions), until: undefined })
      // Its absence counts from here on, not from a mark's.
      returned.delete(sessionId)
      due.delete(sessionId)
      missingSince.delete(sessionId)
      persist()
      return true
    },
    excludeUntil(sessionId, until, sessions, now) {
      if (!isFutureTime(until, now)) return false
      const current = excluded.get(sessionId)
      if (current !== undefined) {
        if (current.until === until) return false
        excluded.set(sessionId, { whileRunning: current.whileRunning, until })
      } else {
        const session = sessions.find((s) => s.sessionId === sessionId)
        if (session === undefined) return false
        excluded.set(sessionId, { whileRunning: inProgress(session, sessions), until })
        returned.delete(sessionId)
        due.delete(sessionId)
      }
      missingSince.delete(sessionId)
      persist()
      return true
    },
    include(sessionId) {
      if (!excluded.delete(sessionId)) return false
      missingSince.delete(sessionId)
      persist()
      return true
    },
    acknowledgeReturn(sessionId) {
      const hadReturned = returned.delete(sessionId)
      const hadDue = due.delete(sessionId)
      const hadOnce = todo.get(sessionId)?.sticky === false && todo.delete(sessionId)
      if (!hadReturned && !hadDue && !hadOnce) return false
      missingSince.delete(sessionId)
      if (hadDue || hadOnce) persist()
      return true
    },
    clearDue(sessionId) {
      if (!due.delete(sessionId)) return false
      missingSince.delete(sessionId)
      persist()
      return true
    },
    setTodo(sessionId, state, sessions, now) {
      if (!isTodoState(state)) return false
      const current = todo.get(sessionId)
      if (state === 'none') {
        if (current === undefined) return false
        todo.delete(sessionId)
      } else {
        const sticky = state === 'sticky'
        if (current?.sticky === sticky) return false
        if (current === undefined && !sessions.some((s) => s.sessionId === sessionId)) return false
        // A new time with every change: a one-shot mark counts the prompts after the latest press.
        todo.set(sessionId, { sessionId, sticky, markedAt: now })
      }
      persist()
      return true
    },
    setMuted(sessionId, next, sessions) {
      if (typeof next !== 'boolean' || muted.has(sessionId) === next) return false
      if (next && !sessions.some((s) => s.sessionId === sessionId)) return false
      if (next) muted.add(sessionId)
      else muted.delete(sessionId)
      persist()
      return true
    },
    muted: () => muted,
    observe(sessions, now) {
      let stored = false
      let marksChanged = false
      // The time first, whatever the list says: an empty list is no picture, and a scan can drop a
      // live session for a moment, so neither may keep a session out past its time or lose its mark.
      for (const [id, { until }] of excluded) {
        if (until === undefined || until > now) continue
        excluded.delete(id)
        due.set(id, until)
        missingSince.delete(id)
        stored = true
        options.log(`[claudeswitcher] the exclusion time of session ${id} passed: back in the list, marked`)
      }
      if (sessions.length === 0) {
        missingSince.clear()
        if (stored) persist()
        return stored
      }
      const live = new Map(sessions.map((s) => [s.sessionId, s]))
      for (const [id, { whileRunning, until }] of excluded) {
        const session = live.get(id)
        if (session === undefined) {
          // Not gone before its time (see the module's comment); without a time, by the gone rule.
          // Its one-shot to-do mark goes with its id; a sticky one stays (`keepsTodo`).
          if (until !== undefined) missingSince.delete(id)
          else if (goneFor(id, now)) {
            excluded.delete(id)
            if (!keepsTodo(id)) todo.delete(id)
            stored = true
          }
          continue
        }
        missingSince.delete(id)
        if (!whileRunning && session.status !== 'idle') {
          // Its time, if any, goes with it: it is back for another reason.
          excluded.delete(id)
          returned.add(id)
          stored = true
          marksChanged = true
          options.log(`[claudeswitcher] excluded session ${id} started running: back in the list`)
        }
      }
      // A one-shot to-do mark ends with an own prompt after it: transcript time against the time of
      // the key press, both of this machine's clock.
      for (const [id, entry] of todo) {
        const promptAt = live.get(id)?.activity?.lastOwnPromptAt
        if (entry.sticky || promptAt === undefined || promptAt <= entry.markedAt) continue
        todo.delete(id)
        stored = true
        options.log(`[claudeswitcher] session ${id} got a new prompt: its one-shot to-do mark ends`)
      }
      // The marks by the gone rule, each id counted once whatever marks it carries; a to-do mark of
      // an excluded session went with the excluded ids above. A sticky to-do mark never goes by it
      // (`keepsTodo`).
      const marked = new Set([...returned, ...due.keys(), ...[...todo.keys()].filter((id) => !excluded.has(id) && !keepsTodo(id))])
      for (const id of marked) {
        if (live.has(id)) missingSince.delete(id)
        else if (goneFor(id, now)) {
          if (returned.delete(id)) marksChanged = true
          if (due.delete(id)) stored = true
          if (!keepsTodo(id) && todo.delete(id)) stored = true
        }
      }
      if (stored) persist()
      return stored || marksChanged
    },
  }
}
