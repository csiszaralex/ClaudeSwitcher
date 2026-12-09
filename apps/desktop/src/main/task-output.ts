import { open } from 'node:fs/promises'
import path from 'node:path'
import type { SessionView } from '@claudeswitcher/core'
import { truncate } from '@claudeswitcher/core'
import type { TaskOutputReply } from '../shared/overlay-channels.js'
import { readSessionId } from './overlay-open.js'

/**
 * The details view's output reader (`OVERLAY_CHANNELS.taskOutput`; design
 * docs/superpowers/specs/2026-12-09-background-tasks-design.md §6.3): the last lines of a running
 * background task's output file. The renderer never reads files and never sends a path: the file
 * is the task's `outputFile` in the daemon's mirror, behind the path guard (`guardedOutputPath`).
 */

/** How much of the file's end is read: the largest output file measured was 1.8 MB, p99 4.6 KB. */
export const TASK_OUTPUT_TAIL_BYTES = 64 * 1024

/** How many lines the view shows, the last ones. */
export const TASK_OUTPUT_LINES = 20

/** The longest a shown line may be (characters); a longer one is cut with `…`. */
export const TASK_OUTPUT_LINE_MAX = 500

/** CSI (`ESC [ … final`) and OSC (`ESC ] … BEL` or `ESC ] … ESC \`) sequences: 32 of 164 measured files had them. */
const ANSI_SEQUENCE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g

/**
 * The shown lines of an output's tail. `partial`: the read started mid-file, so its first line is
 * a piece and is dropped; when the tail holds no `\n` at all (a progress bar that only redraws with
 * `\r`), the text after its last `\r` is kept instead, and with no `\r` either nothing is. Decoded
 * as UTF-8 (all 164 measured files were; `TextDecoder` drops a leading byte order mark, though none
 * was seen), the ANSI sequences removed, split on `\n` with a trailing `\r` dropped, and of a line
 * redrawn in place (a progress bar) only the text after its last `\r` kept. A trailing empty line
 * (after the last line end) is dropped. `cut`: the file holds more than the lines kept.
 */
export function outputLines(bytes: Uint8Array, partial: boolean): { lines: string[]; cut: boolean } {
  let text = new TextDecoder('utf-8').decode(bytes)
  if (partial) {
    const firstEnd = text.indexOf('\n')
    const lastRedraw = text.lastIndexOf('\r')
    text = firstEnd !== -1 ? text.slice(firstEnd + 1) : lastRedraw === -1 ? '' : text.slice(lastRedraw + 1)
  }
  if (text === '') return { lines: [], cut: partial }
  const all = text
    .replace(ANSI_SEQUENCE, '')
    .split('\n')
    .map((line) => {
      const bare = line.endsWith('\r') ? line.slice(0, -1) : line
      return bare.slice(bare.lastIndexOf('\r') + 1)
    })
  if (all.length > 1 && all[all.length - 1] === '') all.pop()
  const lines = all.slice(-TASK_OUTPUT_LINES).map((line) => truncate(line, TASK_OUTPUT_LINE_MAX))
  return { lines, cut: partial || all.length > TASK_OUTPUT_LINES }
}

/**
 * The output file's path in its normal form, if it has the measured layout (§2.5, all 1 811
 * measured paths): absolute, its name exactly `<taskId>.output`, its folder named `tasks`. The
 * folders above are not checked: the project folder's form was seen to differ. `undefined` for
 * anything else, which is then not read. Windows paths: Claude Code's on this platform.
 */
export function guardedOutputPath(file: string, taskId: string): string | undefined {
  const normal = path.win32.normalize(file)
  if (!path.win32.isAbsolute(normal)) return undefined
  if (path.win32.basename(normal) !== `${taskId}.output`) return undefined
  return path.win32.basename(path.win32.dirname(normal)) === 'tasks' ? normal : undefined
}

/**
 * One read of a file's tail. `same`: its version is `known`, nothing was read; `read`: the last
 * `maxBytes` (`partial` when the file is longer); `missing`: there is no such file; `unreadable`:
 * opening or reading it failed otherwise.
 */
export type TailRead =
  | { kind: 'same' }
  | { kind: 'read'; version: string; bytes: Uint8Array; partial: boolean }
  | { kind: 'missing' }
  | { kind: 'unreadable' }

/**
 * Reads a file's tail with one `open`, `stat` and `read`. The version is its size and last write,
 * as the peek's (`conversation-reader.ts`); while it equals `known`, nothing is read. Never throws.
 */
export async function readTail(file: string, known: string | undefined, maxBytes = TASK_OUTPUT_TAIL_BYTES): Promise<TailRead> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(file, 'r')
    const info = await handle.stat()
    const version = `${String(info.size)}:${String(info.mtimeMs)}`
    if (version === known) return { kind: 'same' }
    const length = Math.min(info.size, maxBytes)
    const bytes = new Uint8Array(length)
    const { bytesRead } = await handle.read(bytes, 0, length, info.size - length)
    return { kind: 'read', version, bytes: bytes.subarray(0, bytesRead), partial: info.size > length }
  } catch (error: unknown) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT') return { kind: 'missing' }
    console.error(`[tasks] could not read the output file ${file}`, error)
    return { kind: 'unreadable' }
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export interface TaskOutputDeps {
  /** The daemon's state mirror (`DaemonClient.state`), read synchronously. */
  state: () => { sessions: readonly SessionView[] }
  /** `readTail`, injected so the reader's rules can be tested without files. */
  readTail?: (file: string, known: string | undefined) => Promise<TailRead>
}

/** What the reader keeps of one task: the guarded path it read, and its last reply with lines, if any. */
interface Kept {
  file: string
  reply?: TaskOutputReply & { ok: true }
}

/**
 * The handler of `taskOutput`: the session and the task are taken from the daemon's mirror by
 * their ids (each read strictly, `readSessionId`), never a path from the renderer. Refuses
 * `unknown-session`, `unknown-task`, `ended-unread` and `no-output` (a subagent, a task without
 * `outputFile`, a path the guard refuses) before any file is touched.
 *
 * The renderer asks every second while the view shows a task, so the last reply per session and
 * task is kept while the file's version stays the same. A task that ended meanwhile leaves the
 * mirror; while its session is still listed, the path read before is kept and checked at every
 * poll (read again whenever its version changed), so the view gets the task's last lines
 * (the file stays after the end, §2.5). A task that left the mirror before its output was read has
 * no kept path: `ended-unread`. What was kept for a session no longer listed is forgotten.
 */
export function createTaskOutputReader(deps: TaskOutputDeps): (rawSessionId: unknown, rawTaskId: unknown) => Promise<TaskOutputReply> {
  const tail = deps.readTail ?? readTail
  const kept = new Map<string, Kept>()

  return async (rawSessionId, rawTaskId) => {
    const sessions = deps.state().sessions
    for (const key of kept.keys()) {
      if (!sessions.some((session) => key.startsWith(`${session.sessionId}\n`))) kept.delete(key)
    }
    const sessionId = readSessionId(rawSessionId)
    const session = sessionId === undefined ? undefined : sessions.find((candidate) => candidate.sessionId === sessionId)
    if (session === undefined) return { ok: false, reason: 'unknown-session' }
    // The same bound as a session id: a task id is 9 characters, an agent id 17.
    const taskId = readSessionId(rawTaskId)
    if (taskId === undefined) return { ok: false, reason: 'unknown-task' }
    const key = `${session.sessionId}\n${taskId}`
    const before = kept.get(key)

    const task = session.backgroundTasks?.find((candidate) => candidate.taskId === taskId)
    let file: string | undefined
    if (task !== undefined) {
      file = task.outputFile === undefined ? undefined : guardedOutputPath(task.outputFile, task.taskId)
      if (file === undefined) return { ok: false, reason: 'no-output' }
    } else if (before !== undefined) file = before.file
    else return { ok: false, reason: 'ended-unread' }

    const last = before?.file === file ? before.reply : undefined
    const read = await tail(file, last?.version)
    if (read.kind === 'same' && last !== undefined) return last
    kept.set(key, { file })
    if (read.kind !== 'read') return { ok: false, reason: read.kind === 'same' ? 'unreadable' : read.kind }
    const { lines, cut } = outputLines(read.bytes, read.partial)
    if (lines.length === 0) return { ok: false, reason: 'empty' }
    const reply = { ok: true as const, version: read.version, lines, cut }
    kept.set(key, { file, reply })
    return reply
  }
}
