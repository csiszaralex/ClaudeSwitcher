import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isNotFoundError, isRecord } from '@claudeswitcher/core'
import type { KeptFinish } from '@claudeswitcher/daemon'
import type { StartMessage } from '../daemon-host/protocol.js'
import type { LinkedSession } from '../shared/prompt-links.js'
import { inProgress, unreadAnswerAt, type AnswerView, type SeenFinish, type SeenFinishes } from '../shared/session-finished.js'

/**
 * The finish marks kept across a restart of the app: `finishes.json` in `userData`, beside
 * `config.json`. Main is its only reader and writer. At startup `main/index.ts` reads it
 * (`loadKeptFinishes`), seeds `finishesSeen` with its seen and cleared marks (`seedSeenFinishes`)
 * and hands its finishes and running ids to the daemon host's `start` (`startListsOf`), whose
 * daemon restores the finishes that still hold (daemon `session-store.ts` `SessionStore.keep`).
 * While the app runs, the tray tick builds the content (`keptFinishesOf`) and the store writes it
 * when it changed (`createKeptFinishes`); the quit writes it once more (`quit-sequence.ts`
 * `setPersist`).
 */

const KEPT_FINISHES_FILE = 'finishes.json'
/** The file's `version`. The reader takes no other. */
export const KEPT_FINISHES_VERSION = 1
/** How long after the first change the file is written: at most one write per this while the content keeps changing. */
export const KEPT_FINISHES_WRITE_DELAY_MS = 5_000

/**
 * What `finishesSeen` holds for a finish's `stoppedAt`: no entry or one of another `stoppedAt`
 * (`unseen`), an entry not cleared (`seen`), a cleared one (`cleared`).
 */
type KeptFinishMark = 'unseen' | 'seen' | 'cleared'

/** One kept finish: the daemon's `stoppedAt` of the session, and its mark. */
interface KeptFinishEntry extends KeptFinish {
  mark: KeptFinishMark
}

/**
 * The file's content without its version: the finishes, and the running set (the sessions that
 * were working or waiting, or waited on a session they prompted, when it was written).
 */
export interface KeptFinishes {
  finishes: KeptFinishEntry[]
  running: string[]
}

/** What one start of the daemon host gets (`StartMessage`): the kept finishes without their marks, and the running ids. */
export type KeptStartLists = Pick<StartMessage, 'finishes' | 'running'>

/** The part of a session the content reads; the daemon's `SessionView` fits it. */
export type KeptSession = AnswerView & LinkedSession

/** Why a file was not used; the log line names it, never the content. */
type KeptFinishesProblem = 'unreadable' | 'not-json' | 'not-an-object' | 'keys' | 'version' | 'entries' | 'running'

const MARKS: Record<KeptFinishMark, true> = { unseen: true, seen: true, cleared: true }
const FILE_KEYS = ['finishes', 'running', 'version']
const ENTRY_KEYS = ['mark', 'sessionId', 'stoppedAt']

const EMPTY: KeptFinishes = { finishes: [], running: [] }

/** The path of `finishes.json` in the `userData` directory `dir`. */
export function keptFinishesPath(dir: string): string {
  return path.join(dir, KEPT_FINISHES_FILE)
}

const isId = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** Whether `value` has exactly the keys `keys` (sorted). */
function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value).sort()
  return own.length === keys.length && own.every((key, index) => key === keys[index])
}

function readEntry(raw: unknown): KeptFinishEntry | undefined {
  if (!isRecord(raw) || !hasExactKeys(raw, ENTRY_KEYS)) return undefined
  const { sessionId, stoppedAt, mark } = raw
  if (!isId(sessionId) || typeof stoppedAt !== 'number' || !Number.isFinite(stoppedAt)) return undefined
  if (typeof mark !== 'string' || !Object.hasOwn(MARKS, mark)) return undefined
  return { sessionId, stoppedAt, mark: mark as KeptFinishMark }
}

/**
 * The file's text as its content, or the reason it is not one. Strict: the app is the file's only
 * writer, so anything but exactly the written shape is a bug or a hand edit, and a wrong mark would
 * show a wrong ✓. The object has exactly `version` (`KEPT_FINISHES_VERSION`), `finishes` and
 * `running`; every entry exactly a non-empty `sessionId`, a finite `stoppedAt` and a known `mark`,
 * one per session; `running` non-empty ids, each once.
 */
export function readKeptFinishes(text: string): { ok: true; kept: KeptFinishes } | { ok: false; reason: Exclude<KeptFinishesProblem, 'unreadable'> } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'not-json' }
  }
  if (!isRecord(raw)) return { ok: false, reason: 'not-an-object' }
  if (!hasExactKeys(raw, FILE_KEYS)) return { ok: false, reason: 'keys' }
  if (raw['version'] !== KEPT_FINISHES_VERSION) return { ok: false, reason: 'version' }
  const rawFinishes = raw['finishes']
  if (!Array.isArray(rawFinishes)) return { ok: false, reason: 'entries' }
  const finishes: KeptFinishEntry[] = []
  const ids = new Set<string>()
  for (const item of rawFinishes) {
    const entry = readEntry(item)
    if (entry === undefined || ids.has(entry.sessionId)) return { ok: false, reason: 'entries' }
    ids.add(entry.sessionId)
    finishes.push(entry)
  }
  const rawRunning = raw['running']
  if (!Array.isArray(rawRunning) || !rawRunning.every(isId) || new Set(rawRunning).size !== rawRunning.length) {
    return { ok: false, reason: 'running' }
  }
  return { ok: true, kept: { finishes, running: [...rawRunning] } }
}

/**
 * Reads `finishes.json` once, at startup. Never throws. A missing file gives no finishes and no
 * log line; any other failure (`unreadable`, or a reason of `readKeptFinishes`) gives no finishes
 * and one line to `log` that names the reason, never the content. A bad file is replaced by the
 * next write.
 */
export async function loadKeptFinishes(
  dir: string,
  log: (line: string) => void,
  read: (file: string) => Promise<string> = (file) => readFile(file, 'utf8'),
): Promise<KeptFinishes> {
  let text: string
  try {
    text = await read(keptFinishesPath(dir))
  } catch (error) {
    if (isNotFoundError(error)) return EMPTY
    return notUsed('unreadable', log)
  }
  const result = readKeptFinishes(text)
  return result.ok ? result.kept : notUsed(result.reason, log)
}

function notUsed(reason: KeptFinishesProblem, log: (line: string) => void): KeptFinishes {
  log(`[claudeswitcher] ${KEPT_FINISHES_FILE} not used (${reason}); starting without kept finishes`)
  return EMPTY
}

/** Puts the kept seen and cleared marks into `seen` (`finishesSeen`); an unseen finish has no entry there. */
export function seedSeenFinishes(seen: Map<string, SeenFinish>, kept: KeptFinishes): void {
  for (const { sessionId, stoppedAt, mark } of kept.finishes) {
    if (mark !== 'unseen') seen.set(sessionId, { stoppedAt, cleared: mark === 'cleared' })
  }
}

/** The lists a start of the daemon host gets: every finish without its mark, and the running ids. */
export function startListsOf(kept: KeptFinishes): KeptStartLists {
  return {
    finishes: kept.finishes.map(({ sessionId, stoppedAt }) => ({ sessionId, stoppedAt })),
    running: [...kept.running],
  }
}

function markOf(seen: SeenFinishes, sessionId: string, stoppedAt: number): KeptFinishMark {
  const mark = seen.get(sessionId)
  if (mark === undefined || mark.stoppedAt !== stoppedAt) return 'unseen'
  return mark.cleared ? 'cleared' : 'seen'
}

const bySessionId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The content to keep now, from the daemon's state as main mirrors it (`sessions`) and
 * `finishesSeen` (`seen`):
 *
 * - every session with a `stoppedAt`, with the mark `seen` gives for that `stoppedAt`; a session
 *   listed without one is left out, kept or not (the daemon dropped its candidate, or it works again),
 *   except one whose buried answer (core `SessionActivity.buriedAnswerAt`) the user has read: its mark
 *   goes in as it is, or the answer would be unread again after the restart. The daemon restores no
 *   finish from it: the message that buried the answer is a later turn record;
 * - the running set: every session whose `status` is not `idle`, or that waits on the sessions it
 *   prompted (`waitsOn`);
 * - plus, until the daemon reported `finishes-settled`, the finishes and running ids handed to the
 *   current host's start (`carried`, `undefined` once settled) whose session `sessions` does not
 *   list: a kept finish still waiting for its session survives a write.
 *
 * Sorted by session id, one entry per session, so the same content gives the same text.
 */
export function keptFinishesOf(
  sessions: readonly KeptSession[],
  seen: SeenFinishes,
  carried: KeptStartLists | undefined,
): KeptFinishes {
  const finishes = new Map<string, KeptFinishEntry>()
  const running = new Set<string>()
  for (const session of sessions) {
    const { sessionId, stoppedAt } = session
    if (stoppedAt !== undefined && !finishes.has(sessionId)) finishes.set(sessionId, { sessionId, stoppedAt, mark: markOf(seen, sessionId, stoppedAt) })
    const mark = seen.get(sessionId)
    const answerRead = session.activity?.buriedAnswerAt !== undefined && unreadAnswerAt(session, seen) === undefined
    if (stoppedAt === undefined && answerRead && mark !== undefined) {
      finishes.set(sessionId, { sessionId, stoppedAt: mark.stoppedAt, mark: mark.cleared ? 'cleared' : 'seen' })
    }
    if (inProgress(session, sessions)) running.add(sessionId)
  }
  if (carried !== undefined) {
    const listed = new Set(sessions.map((session) => session.sessionId))
    for (const { sessionId, stoppedAt } of carried.finishes) {
      if (!listed.has(sessionId) && !finishes.has(sessionId)) finishes.set(sessionId, { sessionId, stoppedAt, mark: markOf(seen, sessionId, stoppedAt) })
    }
    for (const sessionId of carried.running) if (!listed.has(sessionId)) running.add(sessionId)
  }
  return {
    finishes: [...finishes.values()].sort((a, b) => bySessionId(a.sessionId, b.sessionId)),
    running: [...running].sort(bySessionId),
  }
}

/** The file's text: indented JSON with a final newline, the lists sorted by session id. */
export function keptFinishesText(kept: KeptFinishes): string {
  const finishes = [...kept.finishes]
    .sort((a, b) => bySessionId(a.sessionId, b.sessionId))
    .map(({ sessionId, stoppedAt, mark }) => ({ sessionId, stoppedAt, mark }))
  const running = [...kept.running].sort(bySessionId)
  return `${JSON.stringify({ version: KEPT_FINISHES_VERSION, finishes, running }, null, 2)}\n`
}

export interface KeptFinishesStore {
  /**
   * The content now (`keptFinishesOf`). When its text differs from the last one written or waiting
   * to be written, a write follows `KEPT_FINISHES_WRITE_DELAY_MS` after the first such change (a
   * later change does not move the timer), with the newest text.
   */
  observe(kept: KeptFinishes): void
  /** Cancels the timer and writes the newest text now; resolves once it is on disk or failed. Never rejects. */
  flush(): Promise<void>
}

/**
 * The store that writes `finishes.json` (`file`) whole, through `write` (core `writeFileAtomic`:
 * a temp file and a rename). Coalesced: at most one write per `KEPT_FINISHES_WRITE_DELAY_MS` while
 * the content keeps changing, none without a change; `initial` is the content read at startup, so
 * a start that changes nothing writes nothing. One write at a time: each waits for the one before
 * and writes the newest text when its turn comes, or nothing when that text is on disk already.
 * A failed write is logged once per run of failures (`error`) and once more when a write succeeds
 * again (`log`); the next change tries again.
 */
export function createKeptFinishes(options: {
  file: string
  initial: KeptFinishes
  write: (file: string, text: string) => Promise<unknown>
  log: (line: string) => void
  error: (line: string, error: unknown) => void
}): KeptFinishesStore {
  /** The text last written or waiting to be written. */
  let latest = keptFinishesText(options.initial)
  /** The text on disk, as far as this store knows. */
  let written = latest
  let timer: ReturnType<typeof setTimeout> | undefined
  let chain: Promise<void> = Promise.resolve()
  let failing = false

  async function writeLatest(): Promise<void> {
    const text = latest
    if (text === written) return
    try {
      await options.write(options.file, text)
      written = text
      if (failing) options.log(`[claudeswitcher] ${KEPT_FINISHES_FILE} written again`)
      failing = false
    } catch (error) {
      if (!failing) options.error(`[claudeswitcher] could not write ${KEPT_FINISHES_FILE}; the marks live in memory until a write succeeds`, error)
      failing = true
    }
  }

  function enqueue(): Promise<void> {
    // `writeLatest` never rejects, so the chain never breaks.
    chain = chain.then(writeLatest)
    return chain
  }

  return {
    observe: (kept) => {
      const text = keptFinishesText(kept)
      if (text === latest) return
      latest = text
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        void enqueue()
      }, KEPT_FINISHES_WRITE_DELAY_MS)
      timer.unref()
    },
    flush: () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      return enqueue()
    },
  }
}
