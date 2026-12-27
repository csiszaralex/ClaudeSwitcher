import { stat } from 'node:fs/promises'
import {
  findTranscriptPath,
  readAppendedLines,
  readProcessRecords,
  readTranscriptActivity,
  type BackgroundTask,
  type SessionActivity,
  type ProcessTracker,
} from '@claudeswitcher/core'

/**
 * A session's main transcript, the activity read from it, and the background tasks of the session's
 * current process that still run, in the order of their start records (core `TaskTracker.running`).
 */
interface TranscriptReading {
  transcript: string
  activity: SessionActivity
  tasks: BackgroundTask[]
}

/**
 * How `scanSessions` gets a session's transcript, activity and running background tasks. `since` is
 * the registry record's `startedAt`, the start of the session's current process: only a task
 * started at or after it counts (core `createTaskTracker`). `retain` gets the ids of the sessions the
 * scan listed, after their reads, so a reader that remembers something can forget the others.
 */
export interface TranscriptReader {
  read(claudeDir: string, sessionId: string, since: number): Promise<TranscriptReading | undefined>
  retain(sessionIds: ReadonlySet<string>): void
}

/** The tail's activity with what the process's records add; without a tracker (a failed read) neither tasks nor an answer. */
function readingOf(activity: SessionActivity, tracker: ProcessTracker | undefined): Omit<TranscriptReading, 'transcript'> {
  const buriedAnswerAt = tracker?.buriedAnswerAt()
  return {
    activity: buriedAnswerAt === undefined ? activity : { ...activity, buriedAnswerAt },
    tasks: tracker?.running() ?? [],
  }
}

/**
 * Searches and reads on every call (core `findTranscriptPath`, `readTranscriptActivity`,
 * `readProcessRecords`); remembers nothing.
 */
export const uncachedTranscripts: TranscriptReader = {
  async read(claudeDir, sessionId, since) {
    const transcript = await findTranscriptPath(claudeDir, sessionId)
    if (transcript === undefined) return undefined
    const [activity, records] = await Promise.all([readTranscriptActivity(transcript), readProcessRecords(transcript, since)])
    return { transcript, ...readingOf(activity, records?.tracker) }
  },
  retain() {
    // Nothing is remembered.
  },
}

/** A file's size and last write (`mtimeMs`). */
interface FileVersion {
  size: number
  mtimeMs: number
}

interface Entry extends FileVersion {
  transcript: string
  activity: SessionActivity
}

/**
 * Where the reading of a session's process records stands: the tracker that folded the transcript's
 * lines up to `offset` (the byte just after the last complete line read), for the process started at
 * `since`, and the file's version at that read (`undefined` when its `stat` failed).
 */
interface ProcessCursor {
  transcript: string
  since: number
  offset: number
  tracker: ProcessTracker
  version: FileVersion | undefined
}

/** The file's size and last write, or `undefined` when it is not a readable file. Never throws. */
async function fileVersion(filePath: string): Promise<FileVersion | undefined> {
  try {
    const info = await stat(filePath)
    return info.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : undefined
  } catch {
    return undefined
  }
}

const sameVersion = (a: FileVersion | undefined, b: FileVersion | undefined): boolean =>
  a !== undefined && b !== undefined && a.size === b.size && a.mtimeMs === b.mtimeMs

/**
 * A `TranscriptReader` that remembers, per session, the transcript's path, its size and last write
 * (`mtimeMs`), and the activity read from it. The next read costs one `stat` of the remembered path:
 * the same size and last write give back the remembered activity, without searching every project
 * folder (`findTranscriptPath`) or reading the tail again (`readTranscriptActivity`); a change reads
 * again; a failed `stat` (the file moved or was deleted) searches again.
 *
 * This is exact because `readActivityFromLines` depends only on the lines it gets: no clock, no
 * other session. The `stat` comes before the read, so a write in between leaves an older size or
 * time in the entry, and the next scan reads again. An empty activity is never remembered:
 * `readTranscriptActivity` returns `{}` on a read error too, and a remembered failure would stay
 * until the next write, while a read that is not remembered is tried again on the next scan.
 *
 * The background tasks and the buried answer have a cursor of their own per session (`ProcessCursor`), kept apart from the
 * entry because it must be kept where an empty activity is not. With the same path and the same
 * `since`, an unchanged file (the version of the cursor's read) reads nothing, and a changed one
 * reads only the lines appended after the cursor (core `readAppendedLines`) into its tracker.
 * Another path, another `since` (the session's process restarted), a file shorter than the cursor
 * (replaced) or a failed read start anew (core `readProcessRecords`, a read back to `since`). This
 * is exact for an append-only file: the tracker sees every line once, in file order, whether the
 * lines came in one read or in many. The version is taken before the read, as for the entry.
 *
 * One known difference to searching every time: when a second file of the same session appears in
 * another project folder while the remembered one still exists, the remembered one is kept, where
 * `findTranscriptPath` would return the first folder in `readdir` order.
 */
export function createTranscriptCache(): TranscriptReader {
  const entries = new Map<string, Entry>()
  const cursors = new Map<string, ProcessCursor>()

  /** The tracker of the session's process, from its cursor where that still holds, else from a new read; `undefined` when it failed. */
  async function trackerOf(
    sessionId: string,
    transcript: string,
    since: number,
    version: FileVersion | undefined,
  ): Promise<ProcessTracker | undefined> {
    const cursor = cursors.get(sessionId)
    if (cursor?.transcript === transcript && cursor.since === since) {
      if (sameVersion(version, cursor.version)) return cursor.tracker
      // `undefined` when the file is shorter than the cursor (replaced) or cannot be read: start anew.
      const appended = await readAppendedLines(transcript, cursor.offset)
      if (appended !== undefined) {
        for (const line of appended.lines) cursor.tracker.seeLine(line)
        cursor.offset = appended.offset
        cursor.version = version
        return cursor.tracker
      }
    }
    const read = await readProcessRecords(transcript, since)
    if (read === undefined) {
      cursors.delete(sessionId)
      return undefined
    }
    cursors.set(sessionId, { transcript, since, offset: read.offset, tracker: read.tracker, version })
    return read.tracker
  }

  return {
    async read(claudeDir, sessionId, since) {
      const known = entries.get(sessionId)
      let transcript: string | undefined
      let version: FileVersion | undefined
      if (known !== undefined) {
        version = await fileVersion(known.transcript)
        // Changed: read the same file again. Gone or not a file: search again.
        if (version !== undefined) transcript = known.transcript
      }
      transcript ??= await findTranscriptPath(claudeDir, sessionId)
      if (transcript === undefined) {
        entries.delete(sessionId)
        cursors.delete(sessionId)
        return undefined
      }
      let activity: SessionActivity
      if (known !== undefined && known.transcript === transcript && sameVersion(version, known)) {
        activity = known.activity
      } else {
        version = await fileVersion(transcript)
        activity = await readTranscriptActivity(transcript)
        if (version !== undefined && Object.keys(activity).length > 0) entries.set(sessionId, { transcript, ...version, activity })
        else entries.delete(sessionId)
      }
      return { transcript, ...readingOf(activity, await trackerOf(sessionId, transcript, since, version)) }
    },
    retain(sessionIds) {
      for (const map of [entries, cursors]) {
        for (const id of map.keys()) if (!sessionIds.has(id)) map.delete(id)
      }
    },
  }
}
