import { open, readdir, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { agentSettingsOf } from './agent-settings.js'
import {
  conversationFromLines,
  countTurnStarts,
  CONVERSATION_TURNS,
  isCommandRecord,
  isOwnPrompt,
  mayBeConversation,
  type ConversationEntry,
} from './conversation.js'
import { createPromptTracker, isTurnEnd, mayConcernPrompts } from './cross-session.js'
import { isRecord, parseRecordLine } from './guards.js'
import { createProcessTracker, mayConcernProcess, type ProcessTracker } from './process-records.js'
import { projectsDir } from './paths.js'
import { toolDetail } from './tool-detail.js'
import { shownTabTitle, titleRecordOf, type TitlesSeen } from './tab-title.js'
import type { SessionActivity } from './types.js'
import { isApiErrorRecord, usageLimitOf } from './usage-limit.js'

interface ContentBlock {
  type?: unknown
  text?: unknown
  name?: unknown
  input?: unknown
}

function blocks(rec: Record<string, unknown>): ContentBlock[] {
  const message = rec['message']
  if (!isRecord(message)) return []
  const content = message['content']
  if (!Array.isArray(content)) return []
  // Items that are not records are dropped here, not in the caller. A `null` block is valid JSON, and
  // reading `.type` on it would throw a TypeError: exactly the kind of crash this module must prevent.
  return content.filter(isRecord)
}

/** Whether a raw line ends a turn (`cross-session.ts` `isTurnEnd`), parsing only a line that may (`mayConcernPrompts`). */
function isTurnEndLine(line: string): boolean {
  if (!mayConcernPrompts(line)) return false
  const rec = parseRecordLine(line)
  return rec !== undefined && isTurnEnd(rec)
}

/**
 * Reads from the transcript's last lines what the session is doing now. An unknown record type is
 * skipped silently: the format grows, and a new type must not break the monitor.
 *
 * @param earlierLines lines from before `lines`, in file order, that only the senders the session
 * works for (`promptedBy`) are read from: a turn can outgrow the tail (`readTranscriptActivity`).
 */
export function readActivityFromLines(lines: readonly string[], earlierLines: readonly string[] = []): SessionActivity {
  const activity: SessionActivity = {}
  const titles: TitlesSeen = {}
  const prompts = createPromptTracker()

  for (const line of earlierLines) {
    const rec = parseRecordLine(line)
    if (rec !== undefined) prompts.see(rec)
  }

  for (const line of lines) {
    const rec = parseRecordLine(line)
    if (rec === undefined) continue
    prompts.see(rec)

    const at = typeof rec['timestamp'] === 'string' ? Date.parse(rec['timestamp']) : NaN
    if (!Number.isNaN(at)) {
      activity.lastEventAt = at
      if (isOwnPrompt(rec)) activity.lastOwnPromptAt = at
      if (rec['type'] === 'user' || rec['type'] === 'assistant') {
        activity.lastTurnAt = at
        activity.lastTurnEnded = isTurnEnd(rec) ? true : undefined
      }
    }

    const titled = titleRecordOf(rec)
    if (titled !== undefined) {
      titles[titled.source] = titled.title
      continue
    }

    if (rec['type'] === 'assistant') {
      // The main agent's latest model and effort, both from the same record; a synthetic record
      // (the usage limit among them) and a subagent's record leave them as they were.
      const settings = agentSettingsOf(rec)
      if (settings !== undefined) {
        activity.model = settings.model
        activity.effort = settings.effort
      }
      const limit = usageLimitOf(rec)
      if (limit !== undefined) {
        // Claude Code's synthetic limit record. Its English text ("You've hit your 5-hour limit …")
        // must not become the row's text: the renderer shows the limit in its own words.
        activity.usageLimit = limit
        activity.apiError = undefined
        continue
      }
      // Any other error record (a server or an authentication error) keeps its text, as before: it
      // says what went wrong. A real answer means the session got through again.
      if (isApiErrorRecord(rec)) activity.apiError = true
      else {
        activity.usageLimit = undefined
        activity.apiError = undefined
      }
      for (const block of blocks(rec)) {
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
          activity.lastAssistantText = block.text.trim()
        }
        if (block.type === 'tool_use' && typeof block.name === 'string') {
          activity.runningTool = block.name
          // The detail belongs to the same block: a new tool without a detail must not inherit the previous one's.
          activity.toolDetail = toolDetail(block.input)
        }
      }
    } else if (rec['type'] === 'user') {
      // A user record after the limit is a new prompt (or a tool result): the session goes on.
      activity.usageLimit = undefined
      // A slash command (`/login` after a failed login) does not make the failed turn a done one.
      if (!isCommandRecord(rec)) activity.apiError = undefined
      // A tool_result ends the running tool.
      if (blocks(rec).some((b) => b.type === 'tool_result')) {
        activity.runningTool = undefined
        activity.toolDetail = undefined
      }
    }
  }

  const tabTitle = shownTabTitle(titles)
  if (tabTitle !== undefined) activity.tabTitle = tabTitle
  const promptedBy = prompts.senders()
  if (promptedBy.length > 0) activity.promptedBy = promptedBy
  return activity
}

/**
 * Finds the session's transcript. It searches every project directory on purpose instead of
 * deriving the directory name from the cwd: that encoding is undocumented and may change.
 *
 * A session resumed from another folder has a transcript in each (measured 2026-12-28: one moved on
 * 12-24 left the old file as it was, and the app read only that one). The most recently written one
 * is the session's.
 */
export async function findTranscriptPath(
  claudeDir: string,
  sessionId: string,
): Promise<string | undefined> {
  const projects = projectsDir(claudeDir)
  let entries: string[]
  try {
    entries = await readdir(projects)
  } catch {
    return undefined
  }

  let newest: { file: string; mtimeMs: number } | undefined
  for (const entry of entries) {
    const candidate = path.join(projects, entry, `${sessionId}.jsonl`)
    try {
      const handle = await open(candidate, 'r')
      try {
        // Opening is not enough: a *directory* named `<sessionId>.jsonl` opens too, and tailLines
        // then returns nothing or fails with EISDIR. The type has to be checked as well.
        const info = await handle.stat()
        if (info.isFile() && (newest === undefined || info.mtimeMs > newest.mtimeMs)) newest = { file: candidate, mtimeMs: info.mtimeMs }
      } finally {
        await handle.close()
      }
    } catch {
      // Missing or unreadable. The two are not told apart: the return contract is
      // `string | undefined`, and a permission error also means this transcript cannot be read.
      continue
    }
  }
  return newest?.file
}

/** The tail a session's activity is read from (`tailLines`' default, `readTranscriptActivity`). */
const TAIL_BYTES = 256 * 1024

/**
 * How far before the tail `readTranscriptActivity` looks for the start of a turn that outgrew it.
 * Measured (2026-11-19, 611 deliveries, design doc "Cross-session messages"): between the delivery
 * of a cross-session message and the end of the turn that handles it, a transcript grew by 53 KB at
 * the median, 748 KB at p90, 4.7 MB at p99 and 9.0 MB at most; 138 of them outgrew the 256 KB tail.
 * A lookback of the whole 16 MB took 19 ms (a synthetic 17 MB transcript without a turn end).
 */
const PROMPT_LOOKBACK_BYTES = 16 * 1024 * 1024

/** The piece `readTranscriptActivity` reads at a time when it looks back. */
const LOOKBACK_CHUNK_BYTES = 1024 * 1024

const NEWLINE = 0x0a

interface Tail {
  /** The complete lines of the tail. */
  lines: string[]
  /** Where the tail starts in the file. */
  start: number
  /** The bytes before the tail's first newline: the end of a line that starts before `start` (empty at the file's start). */
  head: Buffer
}

/** Reads the last `maxBytes` bytes and splits off the first, partial line. Throws on an I/O error. */
async function readTail(handle: FileHandle, maxBytes: number): Promise<Tail> {
  const { size } = await handle.stat()
  const start = Math.max(0, size - maxBytes)
  const length = size - start
  if (length === 0) return { lines: [], start, head: Buffer.alloc(0) }

  const buffer = Buffer.alloc(length)
  await handle.read(buffer, 0, length, start)
  if (start === 0) return { lines: buffer.toString('utf8').split('\n'), start, head: Buffer.alloc(0) }
  // A newline byte never occurs inside a multi-byte UTF-8 character, so the split is safe on bytes.
  const newline = buffer.indexOf(NEWLINE)
  if (newline === -1) return { lines: [], start, head: buffer }
  return { lines: buffer.subarray(newline + 1).toString('utf8').split('\n'), start, head: buffer.subarray(0, newline) }
}

/**
 * The lines before `end` that `keep` accepts, in file order, read back until `done` says so for a
 * piece or at most `limit` bytes. `done` gets the piece's kept lines and all its complete lines
 * (`all`, unfiltered, in file order). `head` is the end of the line that runs across `end`. Reads
 * `LOOKBACK_CHUNK_BYTES` at a time, from the end backwards; the partial line at the limit is dropped.
 */
async function linesBefore(
  handle: FileHandle,
  end: number,
  head: Buffer,
  limit: number,
  keep: (line: string) => boolean,
  done: (lines: readonly string[], all: readonly string[]) => boolean,
): Promise<string[]> {
  const floor = Math.max(0, end - limit)
  const chunks: string[][] = []
  let carry = head
  let pos = end
  while (pos > floor) {
    const start = Math.max(floor, pos - LOOKBACK_CHUNK_BYTES)
    const buffer = Buffer.alloc(pos - start)
    await handle.read(buffer, 0, buffer.length, start)
    const joined = Buffer.concat([buffer, carry])
    pos = start
    let from = 0
    if (start > 0) {
      // The bytes up to the first newline belong to a line that starts in the next piece back.
      const newline = joined.indexOf(NEWLINE)
      if (newline === -1) {
        carry = joined
        continue
      }
      carry = joined.subarray(0, newline)
      from = newline + 1
    }
    const all = joined.subarray(from).toString('utf8').split('\n')
    const lines = all.filter(keep)
    chunks.unshift(lines)
    if (done(lines, all)) break
  }
  return chunks.flat()
}

/**
 * The lines before `end` that may concern a cross-session message (`mayConcernPrompts`), in file
 * order, back to the last turn end (`isTurnEndLine`) or at most `limit` bytes (`linesBefore`).
 */
function promptLinesBefore(handle: FileHandle, end: number, head: Buffer, limit: number): Promise<string[]> {
  return linesBefore(handle, end, head, limit, mayConcernPrompts, (lines) => lines.some(isTurnEndLine))
}

/**
 * The session's activity from its transcript (`readActivityFromLines`): the last 256 KB
 * (`TAIL_BYTES`), and, when they hold no turn end, the lines before them back to the last one
 * (`promptLinesBefore`, at most `lookbackBytes`), for the senders the running turn works for. Only
 * the lines that may concern a cross-session message are kept from there. Never throws.
 */
export async function readTranscriptActivity(
  filePath: string,
  lookbackBytes: number = PROMPT_LOOKBACK_BYTES,
): Promise<SessionActivity> {
  let handle
  try {
    handle = await open(filePath, 'r')
  } catch {
    return {}
  }
  try {
    const tail = await readTail(handle, TAIL_BYTES)
    const earlier =
      tail.start > 0 && !tail.lines.some(isTurnEndLine)
        ? await promptLinesBefore(handle, tail.start, tail.head, lookbackBytes)
        : []
    return readActivityFromLines(tail.lines, earlier)
  } catch (error) {
    // Best-effort like `tailLines`: the scan goes on with what the other sessions give.
    console.error(`[transcript] readTranscriptActivity failed for ${filePath}`, error)
    return {}
  } finally {
    await handle.close()
  }
}

/**
 * How far back from a transcript's last complete line `readProcessRecords` reads at most. Measured
 * 2026-12-09 (spec `docs/superpowers/specs/2026-12-09-background-tasks-design.md` §2.4, §3.2): since
 * their process started, the live transcripts had grown by 9.3 MB at most (6.7 hours), and a
 * pre-filtered scan cost about 1.3 ms per MB. A process older than the window loses its oldest
 * tasks: the list then shows fewer, never a wrong one.
 */
const TASK_LOOKBACK_BYTES = 64 * 1024 * 1024

/** The byte just after the last newline before `end`, searched back no further than `floor`; `floor` when there is none. */
async function lastLineEnd(handle: FileHandle, end: number, floor: number): Promise<number> {
  let pos = end
  while (pos > floor) {
    const start = Math.max(floor, pos - LOOKBACK_CHUNK_BYTES)
    const buffer = Buffer.alloc(pos - start)
    await handle.read(buffer, 0, buffer.length, start)
    const newline = buffer.lastIndexOf(NEWLINE)
    if (newline !== -1) return start + newline + 1
    pos = start
  }
  return floor
}

/** The `timestamp` (epoch ms) of the first line in `lines` that has a valid one, else `undefined`. */
function firstTimestamp(lines: readonly string[]): number | undefined {
  for (const line of lines) {
    const timestamp = parseRecordLine(line)?.['timestamp']
    const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN
    if (!Number.isNaN(at)) return at
  }
  return undefined
}

/** What `readProcessRecords` read: the tracker to go on with, and where it stopped. */
interface ProcessRead {
  /** The tracker that folded the lines read; feed it the lines `readAppendedLines` gives from `offset`. */
  tracker: ProcessTracker
  /** The byte just after the last complete line read: where the next read of appended lines starts. */
  offset: number
}

/**
 * What the transcript tells of the session's current process: its running background tasks and its
 * buried answer (`process-records.ts` `createProcessTracker(since)`, `since` the registry's
 * `startedAt`). Reads back from the last complete line in `LOOKBACK_CHUNK_BYTES` pieces, keeping only
 * the lines that may concern them (`mayConcernProcess`), and stops after the first piece whose first line with a
 * `timestamp` is older than `since` (no earlier line can start a task of this process), or at
 * `lookbackBytes`. That stop assumes the timestamps never go back, and they do: re-appended copies
 * of older records (final review, 2026-12-09, 174 transcripts: 6 872 records in 59 files more than
 * 60 s older than an earlier record of the same file, runs of 1.3 KB at the median, 16 MB at most).
 * Such a run older than `since`, inside this process's part and across a piece boundary, hides every
 * task started before it until the daemon restarts: fewer tasks, never a wrong one, and a buried answer
 * before the run is missed. In the data it
 * did no harm (the reader equalled a whole-file fold for all 13 registry records); see
 * `docs/design.md` "Background tasks". A partial last line is left for the next read. `undefined` when the file cannot
 * be read (an I/O error is logged, as `readTranscriptActivity` does); a caller takes that as
 * neither and nothing to go on from. Never throws.
 */
export async function readProcessRecords(
  filePath: string,
  since: number,
  lookbackBytes: number = TASK_LOOKBACK_BYTES,
): Promise<ProcessRead | undefined> {
  let handle
  try {
    handle = await open(filePath, 'r')
  } catch {
    return undefined
  }
  try {
    const { size } = await handle.stat()
    const offset = await lastLineEnd(handle, size, Math.max(0, size - lookbackBytes))
    const lines = await linesBefore(handle, offset, Buffer.alloc(0), lookbackBytes - (size - offset), mayConcernProcess, (_, all) => {
      const first = firstTimestamp(all)
      return first !== undefined && first < since
    })
    const tracker = createProcessTracker(since)
    for (const line of lines) tracker.seeLine(line)
    return { tracker, offset }
  } catch (error) {
    console.error(`[transcript] readProcessRecords failed for ${filePath}`, error)
    return undefined
  } finally {
    await handle.close()
  }
}

/**
 * The complete lines from byte `from` to the file's last newline that may concern a background
 * task or the buried answer (`mayConcernProcess`), in file order, and `offset`, the byte just after the last of them (or
 * `from` when none is complete yet). For a tracker `readProcessRecords` started: folding these
 * lines into it gives what one read of the whole file gives. `undefined` when the file cannot be
 * read or is shorter than `from` (it was replaced: read it anew); an I/O error is logged. Never
 * throws.
 */
export async function readAppendedLines(
  filePath: string,
  from: number,
): Promise<{ lines: string[]; offset: number } | undefined> {
  let handle
  try {
    handle = await open(filePath, 'r')
  } catch {
    return undefined
  }
  try {
    const { size } = await handle.stat()
    if (size < from) return undefined
    const lines: string[] = []
    let carry = Buffer.alloc(0)
    let offset = from
    let pos = from
    while (pos < size) {
      const buffer = Buffer.alloc(Math.min(LOOKBACK_CHUNK_BYTES, size - pos))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, pos)
      if (bytesRead === 0) break
      pos += bytesRead
      const joined = Buffer.concat([carry, buffer.subarray(0, bytesRead)])
      const newline = joined.lastIndexOf(NEWLINE)
      if (newline === -1) {
        carry = joined
        continue
      }
      // A newline byte never occurs inside a multi-byte UTF-8 character, so the split is safe on bytes.
      lines.push(...joined.subarray(0, newline).toString('utf8').split('\n').filter(mayConcernProcess))
      carry = joined.subarray(newline + 1)
      offset = pos - carry.length
    }
    return { lines, offset }
  } catch (error) {
    console.error(`[transcript] readAppendedLines failed for ${filePath}`, error)
    return undefined
  } finally {
    await handle.close()
  }
}

/** Reads the file's last `maxBytes` bytes and drops the first, partial line. */
export async function tailLines(filePath: string, maxBytes = TAIL_BYTES): Promise<string[]> {
  let handle
  try {
    handle = await open(filePath, 'r')
  } catch {
    return []
  }
  try {
    return (await readTail(handle, maxBytes)).lines
  } catch (error) {
    // An I/O error or an allocation failure must not propagate: the caller (e.g. scanSessions)
    // works best-effort. The allocation failure can only be triggered by a synthetic test.
    console.error(`[transcript] tailLines failed for ${filePath}`, error)
    return []
  } finally {
    await handle.close()
  }
}

/**
 * How far back from a transcript's end `readTranscriptConversation` reads at most. Measured
 * 2026-11-19 on the owner's transcripts of 7 days (design doc "The conversation"): of the 16 with at
 * least 20 turns, the last 20 took 6.6 MB at the median, 10.7 MB at p90 and 24.9 MB at most (tool
 * results and API request records are most of it). The same 16 MB as `PROMPT_LOOKBACK_BYTES`.
 */
const CONVERSATION_LOOKBACK_BYTES = 16 * 1024 * 1024

/**
 * The session's recent conversation from its transcript (`conversation.ts` `conversationFromLines`):
 * read back from the end until the last `CONVERSATION_TURNS` turns start, or at most `lookbackBytes`;
 * only the lines that may hold an entry (`mayBeConversation`) are kept. `undefined` when the file
 * cannot be read. Never throws.
 */
export async function readTranscriptConversation(
  filePath: string,
  lookbackBytes: number = CONVERSATION_LOOKBACK_BYTES,
): Promise<ConversationEntry[] | undefined> {
  let handle
  try {
    handle = await open(filePath, 'r')
  } catch {
    return undefined
  }
  try {
    const { size } = await handle.stat()
    let turns = 0
    const lines = await linesBefore(handle, size, Buffer.alloc(0), lookbackBytes, mayBeConversation, (chunk) => {
      turns += countTurnStarts(chunk)
      return turns >= CONVERSATION_TURNS
    })
    return conversationFromLines(lines)
  } catch (error) {
    console.error(`[transcript] readTranscriptConversation failed for ${filePath}`, error)
    return undefined
  } finally {
    await handle.close()
  }
}
