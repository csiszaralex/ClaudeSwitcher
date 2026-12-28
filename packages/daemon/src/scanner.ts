import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  type BackgroundTask,
  type LiveSession,
  type ProcessProbe,
  type SessionActivity,
  type SessionRecord,
  type SubagentMeta,
  type SubagentView,
  type IdeLock,
  VSCODE_ENTRYPOINT,
  SUBAGENT_META_LIMIT,
  SUBAGENT_SCAN_LIMIT,
  SUBAGENT_TAIL_BYTES,
  ideDir,
  isMissingPathError,
  parseIdeLock,
  parseSessionRecord,
  parseSubagentMeta,
  pickRecentSubagentFiles,
  readActivityFromLines,
  resolveLiveSessions,
  sessionsDir,
  subagentFinished,
  subagentIdFromFile,
  subagentMetaFile,
  subagentsDirOf,
  subagentTurnOpen,
  tailLines,
} from '@claudeswitcher/core'
import { type TranscriptReader, uncachedTranscripts } from './transcript-cache.js'

async function readJson(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'))
  } catch {
    return undefined
  }
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch {
    return []
  }
}

/**
 * The session records of the registry, and the names of the files that were there but gave no
 * record (not JSON, or a field core requires is missing: `parseSessionRecord`). A file deleted
 * between the listing and the read (a session that just ended) is neither, and so is one of a pid
 * `isOwnPid` claims.
 */
async function readRecords(claudeDir: string, isOwnPid: (pid: number) => boolean): Promise<{ records: SessionRecord[]; dropped: string[] }> {
  const dir = sessionsDir(claudeDir)
  const names = (await listDir(dir)).filter((n) => n.endsWith('.json') && !isOwnPid(Number(path.basename(n, '.json'))))
  const read = await Promise.all(
    names.map(async (name): Promise<{ name: string; record: SessionRecord | null } | undefined> => {
      let text: string
      try {
        text = await readFile(path.join(dir, name), 'utf8')
      } catch {
        return undefined
      }
      let raw: unknown
      try {
        raw = JSON.parse(text)
      } catch {
        return { name, record: null }
      }
      return { name, record: parseSessionRecord(raw) }
    }),
  )
  const records: SessionRecord[] = []
  const dropped: string[] = []
  for (const entry of read) {
    if (entry === undefined) continue
    if (entry.record === null) dropped.push(entry.name)
    else records.push(entry.record)
  }
  return { records, dropped }
}

/** The file's last write (ms), or `undefined` when it cannot be read. Never throws. */
async function mtimeOf(filePath: string): Promise<number | undefined> {
  try {
    return (await stat(filePath)).mtimeMs
  } catch {
    return undefined
  }
}

/**
 * The IDE lock files, each with the time of its last write (`mtimeMs`). The time is needed to detect
 * pid reuse (see core `lockPredatesProcess`). Read only: `~/.claude` is not ours, so a stale lock is
 * not deleted either, only not paired.
 */
async function readLocks(claudeDir: string): Promise<IdeLock[]> {
  const dir = ideDir(claudeDir)
  const names = (await listDir(dir)).filter((n) => n.endsWith('.lock'))
  const locks = await Promise.all(
    names.map(async (name): Promise<IdeLock | null> => {
      const port = Number.parseInt(path.basename(name, '.lock'), 10)
      if (Number.isNaN(port)) return null
      const file = path.join(dir, name)
      const [raw, mtimeMs] = await Promise.all([readJson(file), mtimeOf(file)])
      const lock = parseIdeLock(raw, port)
      return lock === null ? null : { ...lock, mtimeMs }
    }),
  )
  return locks.filter((l): l is IdeLock => l !== null)
}

/**
 * The paths whose error was already reported. The poll runs every 3 seconds: a file that stays
 * unreadable would otherwise fill the log with the same line twenty times a minute.
 */
const reported = new Set<string>()

function reportOnce(filePath: string, what: string, error: unknown): void {
  if (reported.has(filePath)) return
  reported.add(filePath)
  console.error(`[scan] ${what} failed for ${filePath}`, error)
}

/**
 * The subagent's meta and its last write (ms; `undefined` when it cannot be read), which tells a
 * resumed subagent apart from a finished one (core `subagentFinished`).
 */
async function readSubagentMeta(metaPath: string): Promise<{ meta: SubagentMeta; metaMtimeMs: number | undefined }> {
  let raw: string
  try {
    raw = await readFile(metaPath, 'utf8')
  } catch (error) {
    // A missing meta file: no label, but the subagent may still run; the stale window bounds it.
    if (!isMissingPathError(error)) reportOnce(metaPath, 'subagent meta read', error)
    return { meta: { finished: false }, metaMtimeMs: undefined }
  }
  // Stat after the read, never before: a meta rewritten in between then has a write time at least as
  // new as the content read, so a just-finished subagent is never mistaken for a resumed one.
  const metaMtimeMs = await mtimeOf(metaPath)
  try {
    return { meta: parseSubagentMeta(JSON.parse(raw)), metaMtimeMs }
  } catch (error) {
    reportOnce(metaPath, 'subagent meta parse', error)
    return { meta: { finished: false }, metaMtimeMs }
  }
}

/**
 * An active subagent as the scan reads it: what the UI gets (`SubagentView`), and whether its turn
 * is open (core `subagentTurnOpen`), which only the daemon reads: `session-store.ts` counts the
 * session working by it (core `subagentWorking`: the status in `views`, the ✓ in `applySnapshot`)
 * and leaves it out of the view.
 */
export interface SubagentReading extends SubagentView {
  turnOpen?: boolean | undefined
}

/**
 * The session's active subagents, the most recently written first. Cost per poll: one readdir, one
 * stat for every `agent-*.jsonl` (needed to pick the most recent ones), at most
 * `SUBAGENT_META_LIMIT` meta reads and stats within the stale window, and the transcript tail only for the
 * `SUBAGENT_SCAN_LIMIT` most recent UNFINISHED subagents. Never throws: a faulty file takes only its
 * own subagent with it.
 *
 * @param heldAgents the subagents with a pending decision. They are included regardless of their age
 * and of the limit: a subagent waiting for a permission writes nothing, so after the stale window its
 * label would disappear from the decision panel. The extra cost is at most one meta file and one
 * transcript tail per pending decision.
 */
async function readSubagents(
  transcript: string,
  now: number,
  heldAgents: ReadonlySet<string>,
): Promise<SubagentReading[]> {
  const dir = subagentsDirOf(transcript)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error) {
    // A missing subagents directory is the normal case, not an error.
    if (!isMissingPathError(error)) reportOnce(dir, 'subagent listing', error)
    return []
  }

  const files = await Promise.all(
    names.map(async (name) => {
      const agentId = subagentIdFromFile(name)
      if (agentId === undefined) return undefined
      const file = path.join(dir, name)
      try {
        const info = await stat(file)
        return info.isFile() ? { agentId, mtimeMs: info.mtimeMs, file } : undefined
      } catch (error) {
        // A file deleted between the readdir and the stat is normal; anything else goes to the log once.
        if (!isMissingPathError(error)) reportOnce(file, 'subagent stat', error)
        return undefined
      }
    }),
  )
  const listed = files.filter((file) => file !== undefined)
  // First filter out the finished subagents, and ONLY then apply the count limit: otherwise a few
  // just-finished subagents would hide one still running (see SUBAGENT_META_LIMIT).
  const recent = pickRecentSubagentFiles(listed, now, SUBAGENT_META_LIMIT)
  const held = listed.filter((file) => heldAgents.has(file.agentId) && !recent.includes(file))
  const withMeta = await Promise.all(
    [...recent, ...held].map(async (candidate) => ({
      ...candidate,
      ...(await readSubagentMeta(path.join(dir, subagentMetaFile(candidate.agentId)))),
    })),
  )
  // A meta that says finished but is older than the transcript belongs to a resumed subagent.
  const unfinished = withMeta.filter(({ meta, metaMtimeMs, mtimeMs }) => !subagentFinished(meta, metaMtimeMs, mtimeMs))
  const limited = unfinished.filter(({ agentId }) => !heldAgents.has(agentId)).slice(0, SUBAGENT_SCAN_LIMIT)
  // A subagent with a pending decision stays even beyond the limit; the order is most recently written first.
  const active = unfinished
    .filter((candidate) => heldAgents.has(candidate.agentId) || limited.includes(candidate))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

  return Promise.all(
    active.map(async ({ agentId, mtimeMs, file, meta }): Promise<SubagentReading> => {
      const lines = await tailLines(file, SUBAGENT_TAIL_BYTES)
      const activity = readActivityFromLines(lines)
      return {
        agentId,
        agentType: meta.agentType,
        description: meta.description,
        runningTool: activity.runningTool,
        toolDetail: activity.toolDetail,
        turnOpen: subagentTurnOpen(lines),
        updatedAt: mtimeMs,
      }
    }),
  )
}

/**
 * The state read for one session: the main transcript's activity, its active subagents, and the
 * background tasks of its current process that still run.
 */
interface SessionReading {
  activity: SessionActivity
  subagents: SubagentReading[]
  tasks: BackgroundTask[]
}

/**
 * Whether the session is a VS Code one the user never prompted: idle, with no transcript. The
 * extension starts such a process on its own, and cannot open it by its id, so its row would lead to
 * a new tab with an error (docs/design.md 3.3). A terminal session is shown without a prompt too:
 * the jump finds its window.
 */
function neverPrompted(record: SessionRecord, reading: SessionReading | undefined): boolean {
  return reading === undefined && record.entrypoint === VSCODE_ENTRYPOINT && record.status === 'idle'
}

/** What a session whose transcript gave nothing gets: fresh objects, so no two sessions share one. */
const nothingRead = (): SessionReading => ({ activity: {}, subagents: [], tasks: [] })

/**
 * A full state snapshot: live sessions (without the ones `neverPrompted` names), paired windows, activity, active subagents, running
 * background tasks.
 *
 * @param heldAgents the `agentId` of the subagents that have a pending decision now (the daemon takes
 * them from the broker). They are included even when they wrote long ago; see `readSubagents`.
 * @param transcripts where each session's transcript, activity and running background tasks come
 * from: the daemon passes its `createTranscriptCache`, which skips the search and the read while the
 * transcript is unchanged, and reads only the appended lines for the tasks when it changed. The
 * tasks count from the registry record's `startedAt`, the start of the session's current process.
 * The subagent listing is read on every scan either way: a subagent writes its own file, so the main
 * transcript's size and time say nothing about it.
 * @param isOwnPid whether a pid is a Claude Code the daemon itself started (`usage-poll.ts`): its
 * registry file (`<pid>.json`) is left out, since it is not a session of the user.
 */
export async function scanSessions(
  claudeDir: string,
  probe: ProcessProbe,
  now: number = Date.now(),
  heldAgents: ReadonlySet<string> = new Set(),
  transcripts: TranscriptReader = uncachedTranscripts,
  isOwnPid: (pid: number) => boolean = () => false,
): Promise<{
  sessions: LiveSession[]
  /** The registry files that gave no record (`readRecords`), by name (`<pid>.json`). */
  droppedRecords: string[]
  activities: Map<string, SessionActivity>
  /** Holds only the sessions with at least one active subagent. */
  subagents: Map<string, SubagentReading[]>
  /** Holds only the sessions with at least one running background task, in the order of their start records. */
  tasks: Map<string, BackgroundTask[]>
}> {
  // The probe's synchronous answers come from its latest snapshot, so it is refreshed first, in
  // parallel with the file reads. The refresh does not block and never rejects.
  const [{ records, dropped }, locks] = await Promise.all([readRecords(claudeDir, isOwnPid), readLocks(claudeDir), probe.refresh()])
  const live = resolveLiveSessions(records, locks, probe)

  const read = await Promise.all(
    live.map(async (session): Promise<{ session: LiveSession; reading: SessionReading | undefined }> => {
      const { record } = session
      try {
        // The tail, and for the senders of a turn that outgrew it, the lines back to its start
        // (core `readTranscriptActivity`), or the remembered reading of an unchanged transcript.
        const reading = await transcripts.read(claudeDir, record.sessionId, record.startedAt)
        if (reading === undefined) return { session, reading: undefined }
        const subagents = await readSubagents(reading.transcript, now, heldAgents)
        return { session, reading: { activity: reading.activity, subagents, tasks: reading.tasks } }
      } catch (error) {
        // Defence in depth. `Promise.all` would drop the whole scan on a single rejection, so EVERY
        // session would vanish from the list because of one unreadable transcript. The callees are
        // best-effort already; this guards against a later change bringing in something that throws.
        console.error(`[scan] activity read failed for ${record.sessionId}`, error)
        return { session, reading: nothingRead() }
      }
    }),
  )
  const listed = read.filter(({ session, reading }) => !neverPrompted(session.record, reading))
  const sessions = listed.map(({ session }) => session)
  const entries = listed.map(({ session, reading }): [string, SessionReading] => [session.record.sessionId, reading ?? nothingRead()])

  transcripts.retain(new Set(sessions.map(({ record }) => record.sessionId)))

  return {
    sessions,
    droppedRecords: dropped,
    activities: new Map(entries.map(([id, reading]) => [id, reading.activity])),
    subagents: new Map(
      entries.filter(([, reading]) => reading.subagents.length > 0).map(([id, reading]) => [id, reading.subagents]),
    ),
    tasks: new Map(entries.filter(([, reading]) => reading.tasks.length > 0).map(([id, reading]) => [id, reading.tasks])),
  }
}
