import { execFile } from 'node:child_process'
import type { BackgroundTaskView, SessionView } from '@claudeswitcher/core'
import { fileTimeToEpochMs, isRecord } from '@claudeswitcher/core'
import type { TaskStopRefusal, TaskStopReply } from '../shared/overlay-channels.js'
import { readSessionId } from './overlay-open.js'
import { stopProcessTree, type TreeStop } from './process-probe.js'

/**
 * The stop of a background Bash task from the details view (`OVERLAY_CHANNELS.stopTask`; design
 * docs/superpowers/specs/2026-12-09-background-tasks-design.md §7). It terminates processes on
 * the user's machine, so every step may only refuse: a changed wrapper, a second identical command,
 * an unreadable command line or a reused pid makes it stop nothing. It runs only on the request the
 * user confirmed in the view; nothing else calls it.
 *
 * The measured shape (spec §7.1): Claude Code runs every Bash call as a direct `bash.exe` child of
 * the session's `claude` process (the registry `pid`), whose `-c` text holds the command as
 * `{ eval '<command>' < /dev/null; }`, a single quote written `'"'"'`. That child was created 10 ms
 * to 33 ms before the task's start record, and no other process carried the command.
 */

/** How long the process query may take: `execFile` is asynchronous, so this only decides when to give up. */
export const TASK_STOP_QUERY_TIMEOUT_MS = 15_000

/** How far the root's creation may lie from the task's `startedAt`, either way (measured 10 ms to 33 ms before it). */
export const TASK_ROOT_WINDOW_MS = 2_000

/**
 * How much later (in 100 ns units) the root's creation time from `GetProcessTimes` may be than the
 * one the query gave: `Win32_Process.CreationDate` holds whole microseconds, so its FILETIME is the
 * creation cut to the microsecond. Measured 2026-12-09 on 12 processes: 0 to 9 units.
 */
export const CIM_CREATION_SLACK = 10n

/** The `Win32_Process` image name of the wrapper (spec §7.1). */
const WRAPPER_NAME = 'bash.exe'

/** The query's output limit: generous for the direct children of one process, each command line at most 32 767 characters. */
const QUERY_MAX_BUFFER = 4 * 1024 * 1024

/**
 * The arguments of a Windows command line by the `CommandLineToArgvW` rules: the program name up to
 * the next quote (when quoted) or blank, without backslash rules; then 2n backslashes before a quote
 * give n backslashes and the quote opens or closes a quoted part, 2n+1 give n backslashes and a
 * literal quote, other backslashes are literal, and a blank outside a quoted part ends an argument.
 * `undefined` for a doubled quote inside a quoted part, which parsers read differently: such a
 * line is refused rather than guessed.
 */
export function windowsArgs(commandLine: string): string[] | undefined {
  const args: string[] = []
  let i = 0
  const blank = (ch: string | undefined): boolean => ch === ' ' || ch === '\t'
  if (commandLine.startsWith('"')) {
    const end = commandLine.indexOf('"', 1)
    args.push(end === -1 ? commandLine.slice(1) : commandLine.slice(1, end))
    i = end === -1 ? commandLine.length : end + 1
  } else {
    while (i < commandLine.length && !blank(commandLine[i])) i++
    args.push(commandLine.slice(0, i))
  }
  let current = ''
  let quoted = false
  let started = false
  while (i < commandLine.length) {
    const ch = commandLine.charAt(i)
    if (ch === '\\') {
      let count = 0
      while (commandLine[i] === '\\') {
        count++
        i++
      }
      if (commandLine[i] === '"') {
        current += '\\'.repeat(count >> 1)
        if (count % 2 === 1) {
          current += '"'
          i++
        }
      } else {
        current += '\\'.repeat(count)
      }
      started = true
      continue
    }
    if (ch === '"') {
      if (quoted && commandLine[i + 1] === '"') return undefined
      quoted = !quoted
      started = true
      i++
      continue
    }
    if (blank(ch) && !quoted) {
      if (started) args.push(current)
      current = ''
      started = false
      i++
      continue
    }
    current += ch
    started = true
    i++
  }
  if (started) args.push(current)
  return args
}

/** The command inside the wrapper's `-c` text: only quotes written `'"'"'` inside it (spec §7.1). */
const EVAL_PART = /\{ eval '((?:[^']|'"'"')*)' < \/dev\/null; \}/g

/**
 * The command a wrapper `bash.exe` runs, from its command line: exactly the program, `-c` and one
 * text, holding exactly one `{ eval '…' < /dev/null; }` part, whose `'"'"'` are turned back into
 * single quotes. Measured so, the result equalled the task's `tool_use` `input.command` exactly
 * (spec §7.1). `undefined` for any other shape.
 */
export function wrapperCommandOf(commandLine: string): string | undefined {
  const args = windowsArgs(commandLine)
  if (args?.length !== 3 || args[1] !== '-c') return undefined
  const parts = [...(args[2] ?? '').matchAll(EVAL_PART)]
  if (parts.length !== 1) return undefined
  return parts[0]?.[1]?.split(`'"'"'`).join("'")
}

/** A direct child of the session's process, as the query reports it. */
export interface ChildProcess {
  pid: number
  parentPid: number
  /** The image name, for example `bash.exe`. */
  name: string
  /** Absent when Windows does not give it (another user's or a protected process). */
  commandLine?: string | undefined
  /** The creation FILETIME in decimal, cut to microseconds (`CIM_CREATION_SLACK`); absent when not given. */
  created?: string | undefined
}

/**
 * The query's output (`childQueryScript`), read field by field. `undefined` when anything in it is
 * malformed: a stop must not rest on a guess about one row.
 */
export function readChildProcesses(output: string): ChildProcess[] | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(output.replace(/^\uFEFF/, '').trim())
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed)) return undefined
  const children: ChildProcess[] = []
  for (const raw of parsed as unknown[]) {
    if (!isRecord(raw)) return undefined
    const { ProcessId: pid, ParentProcessId: parentPid, Name: name, CommandLine: commandLine, Created: created } = raw
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return undefined
    if (typeof parentPid !== 'number' || !Number.isSafeInteger(parentPid) || parentPid < 0) return undefined
    if (typeof name !== 'string') return undefined
    if (commandLine !== null && typeof commandLine !== 'string') return undefined
    if (created !== null && (typeof created !== 'string' || !/^\d+$/.test(created))) return undefined
    const child: ChildProcess = { pid, parentPid, name }
    if (commandLine !== null) child.commandLine = commandLine
    if (created !== null) child.created = created
    children.push(child)
  }
  return children
}

/**
 * The PowerShell script that lists the direct children of `parentPid`: one
 * `Get-CimInstance Win32_Process -Filter "ParentProcessId=<pid>"`, the fields the match needs, the
 * creation time as a decimal FILETIME string (a JSON number would lose digits), always a JSON
 * array, written as UTF-8 so a command with non-ASCII text decodes exactly. The pid must be a
 * positive integer (`RangeError` otherwise): it is the only value put into the script.
 */
export function childQueryScript(parentPid: number): string {
  if (!Number.isSafeInteger(parentPid) || parentPid <= 0) throw new RangeError(`not a pid: ${String(parentPid)}`)
  return [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
    `$list = @(Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId=${String(parentPid)}" | ForEach-Object {`,
    '  [pscustomobject]@{ ProcessId = $_.ProcessId; ParentProcessId = $_.ParentProcessId; Name = $_.Name; CommandLine = $_.CommandLine; Created = if ($null -eq $_.CreationDate) { $null } else { [string]$_.CreationDate.ToFileTime() } }',
    '})',
    'ConvertTo-Json -InputObject $list -Compress -Depth 2',
  ].join('\n')
}

/** Runs a program and gives its standard output; injected so the query can be tested without starting one. */
type RunProgram = (file: string, args: readonly string[], timeoutMs: number) => Promise<string>

/** `RunProgram` with an asynchronous `execFile` (never a synchronous child process: CONTRIBUTING.md "Code"). */
const runProgram: RunProgram = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: QUERY_MAX_BUFFER }, (error, stdout) => {
      if (error !== null) reject(new Error(`process query failed: ${error.message}`, { cause: error }))
      else resolve(stdout)
    })
  })

/**
 * The output of the child query for `parentPid` (`childQueryScript`), through `powershell.exe`. The
 * script goes as `-EncodedCommand` (UTF-16LE in base64), so no quoting of the command line can
 * change it. Read only: it lists processes, it signals none.
 */
export function queryChildProcesses(parentPid: number, run: RunProgram = runProgram): Promise<string> {
  const encoded = Buffer.from(childQueryScript(parentPid), 'utf16le').toString('base64')
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], TASK_STOP_QUERY_TIMEOUT_MS)
}

/** The result of the root search: the one candidate with its creation FILETIME, or why there is none. */
export type RootSearch = { kind: 'found'; pid: number; created: bigint } | { kind: 'not-found' } | { kind: 'ambiguous' }

/**
 * The task's root among the session's direct children: a `bash.exe` whose parent is the session's
 * process, whose wrapper command (`wrapperCommandOf`) equals the task's command exactly, and whose
 * creation lies within `TASK_ROOT_WINDOW_MS` of the task's `startedAt`. Exactly one, else none.
 */
export function findRoot(children: readonly ChildProcess[], task: Pick<BackgroundTaskView, 'command' | 'startedAt'>, parentPid: number): RootSearch {
  const candidates = children.filter((child) => {
    if (child.parentPid !== parentPid || child.name !== WRAPPER_NAME) return false
    if (child.commandLine === undefined || child.created === undefined) return false
    const createdMs = fileTimeToEpochMs(child.created)
    if (createdMs === undefined || Math.abs(createdMs - task.startedAt) > TASK_ROOT_WINDOW_MS) return false
    return wrapperCommandOf(child.commandLine) === task.command
  })
  const [first, ...rest] = candidates
  if (first?.created === undefined) return { kind: 'not-found' }
  if (rest.length > 0) return { kind: 'ambiguous' }
  return { kind: 'found', pid: first.pid, created: BigInt(first.created) }
}

/** The longest first word the log line keeps. */
const COMMAND_WORD_MAX = 64

/**
 * The leading `NAME=value` assignments, whose values may be secrets: a value is any run of
 * double-quoted parts, single-quoted parts and other characters but blanks and quotes, so a quoted
 * value with a blank in it is skipped whole. A shape it does not know (an unclosed quote, an escaped
 * quote) is not skipped, and its first word is then hidden (`LOGGABLE_WORD` has no `=` and no quote).
 */
const LEADING_ASSIGNMENTS = /^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'])*(?:\s+|$))*/

/** A first word that may be logged: a program name or path, no quote, no `=`, no `@`. */
const LOGGABLE_WORD = /^[A-Za-z0-9._\\/:-]+$/

/**
 * The command's first word for the log line (the owner's decision, spec §12 question 2: never the
 * whole command, which may hold a secret). Leading variable assignments are skipped for the same
 * reason (`LEADING_ASSIGNMENTS`); a word that is not plainly a program name or path
 * (`LOGGABLE_WORD`), or that holds `://` (a URL may carry a password), is `(hidden)`; `(none)` when
 * nothing is left.
 */
export function commandWord(command: string): string {
  const [word = ''] = command.trim().replace(LEADING_ASSIGNMENTS, '').split(/\s+/)
  if (word === '') return '(none)'
  if (!LOGGABLE_WORD.test(word) || word.includes('://')) return '(hidden)'
  return word.slice(0, COMMAND_WORD_MAX)
}

/** The log line of a stop (spec §7.3). The creation time is the root's, from `GetProcessTimes`. */
export function stopLogLine(stop: {
  taskId: string
  sessionId: string
  rootPid: number
  rootCreated: bigint
  processes: number
  command: string
}): string {
  const created = fileTimeToEpochMs(stop.rootCreated.toString())
  const createdText = created === undefined ? 'unknown' : new Date(created).toISOString()
  return (
    `[tasks] stopped task ${stop.taskId} of session ${stop.sessionId}: root pid ${String(stop.rootPid)} ` +
    `created ${createdText}, ${String(stop.processes)} processes, command ${commandWord(stop.command)}`
  )
}

export interface TaskStopDeps {
  /** The daemon's state mirror (`DaemonClient.state`), read synchronously. */
  state: () => { sessions: readonly SessionView[] }
  /** The child query's output (`queryChildProcesses`), injected so no test starts a process. */
  queryChildren?: (parentPid: number) => Promise<string>
  /** The tree stop (`process-probe.ts` `stopProcessTree`), injected so no test touches a process. */
  stopTree?: (rootPid: number, rootMatches: (created: bigint) => boolean, spare: ReadonlySet<number>) => TreeStop
  /** This app's own pid (`process.pid`): a tree that holds it is never stopped. */
  ownPid?: number
  /** Where the log lines go (`console.log`, which `log-file.ts` writes to the log). */
  log?: (line: string) => void
}

/**
 * The handler of `stopTask`, for main's `handleFrom` (which checks the sender first), after the
 * user confirmed the stop in the details view. Each step refuses on its own (spec §7.3):
 *
 * 1. The session in the daemon's mirror with a positive integer `pid` (`unknown-session`); the task
 *    in its `backgroundTasks` (`unknown-task`); a Bash task that Claude Code started in the
 *    background, not one it moved there (`not-stoppable`: a moved task's wrapper was created long
 *    before its `startedAt`, so `findRoot` could never match it); its command whole
 *    (`command-cut`) and not blank (`not-found`). Both ids are read strictly (`readSessionId`).
 * 2. The session process's direct children (`queryChildProcesses`), read field by field
 *    (`query-failed`).
 * 3. Exactly one root (`findRoot`: `not-found`, `ambiguous`).
 * 4. The tree stop (`stopProcessTree`): the root's creation time must still be the queried one
 *    (`changed`), the tree must not hold this app (`not-stoppable`), the process list must be
 *    available (`query-failed`), and the root must end stopped (`stop-failed`).
 *
 * A stop is logged with `stopLogLine`; a refusal for a known task with its reason, never the
 * command.
 */
export async function stopBackgroundTask(deps: TaskStopDeps, rawSessionId: unknown, rawTaskId: unknown): Promise<TaskStopReply> {
  const sessionId = readSessionId(rawSessionId)
  const session = sessionId === undefined ? undefined : deps.state().sessions.find((candidate) => candidate.sessionId === sessionId)
  const pid = session?.pid
  if (session === undefined || pid === undefined || !Number.isSafeInteger(pid) || pid <= 0) return { ok: false, reason: 'unknown-session' }
  const taskId = readSessionId(rawTaskId)
  const task = taskId === undefined ? undefined : session.backgroundTasks?.find((candidate) => candidate.taskId === taskId)
  if (task === undefined) return { ok: false, reason: 'unknown-task' }

  const log =
    deps.log ??
    ((line: string) => {
      console.log(line)
    })
  const refuse = (reason: TaskStopRefusal): TaskStopReply => {
    log(`[tasks] did not stop task ${task.taskId} of session ${session.sessionId}: ${reason}`)
    return { ok: false, reason }
  }
  if (task.kind !== 'bash' || task.moved === true) return refuse('not-stoppable')
  if (task.commandCut === true) return refuse('command-cut')
  if (task.command.trim() === '') return refuse('not-found')

  let children: ChildProcess[] | undefined
  try {
    children = readChildProcesses(await (deps.queryChildren ?? queryChildProcesses)(pid))
  } catch (error) {
    console.error(`[tasks] the process query for task ${task.taskId} failed`, error)
    return refuse('query-failed')
  }
  if (children === undefined) return refuse('query-failed')

  const root = findRoot(children, task, pid)
  if (root.kind !== 'found') return refuse(root.kind)
  const rootMatches = (created: bigint): boolean => created >= root.created && created - root.created < CIM_CREATION_SLACK
  const stop = (deps.stopTree ?? stopProcessTree)(root.pid, rootMatches, new Set([deps.ownPid ?? process.pid]))
  switch (stop.kind) {
    case 'changed':
      return refuse('changed')
    case 'spared':
      return refuse('not-stoppable')
    case 'unavailable':
      return refuse('query-failed')
    case 'stopped':
      if (!stop.rootStopped) return refuse('stop-failed')
      log(
        stopLogLine({
          taskId: task.taskId,
          sessionId: session.sessionId,
          rootPid: root.pid,
          rootCreated: stop.rootCreated,
          processes: stop.processes,
          command: task.command,
        }),
      )
      return { ok: true, processes: stop.processes }
  }
}
