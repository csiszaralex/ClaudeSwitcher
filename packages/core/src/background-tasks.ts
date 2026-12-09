import { deliveryOf } from './cross-session.js'
import { isRecord, nonEmptyString, parseRecordLine } from './guards.js'
import type { BackgroundTaskKind, BackgroundTaskView } from './types.js'

/**
 * The transcript records of a session's background tasks: the one home of their types, field names
 * and markers. Measured 2026-12-09 on 171 main transcripts, Claude Code 2.1.215 to 2.4.0 (spec
 * `docs/superpowers/specs/2026-12-09-background-tasks-design.md` §2):
 *
 * - A Bash or PowerShell start: the `tool_result` of a `Bash` or `PowerShell` `tool_use` (its
 *   `input.command`), in a `user` record whose top-level `toolUseResult` has `backgroundTaskId`.
 *   The result's text names the output file (`Output is being written to: <path>.`), some versions
 *   also `toolUseResult.backgroundOutputPath`. The `tool_use` need not carry `run_in_background`:
 *   Claude Code moves a foreground call to the background after its timeout (`timedOutAfterMs`),
 *   when the user moves it (`backgroundedByUser: true`) or to deliver a message
 *   (`backgroundedToDeliverMessage: true`). Measured 2026-12-09 on 174 transcripts: 836 starts, 669
 *   with `run_in_background: true` and none of these fields, the other 167 without it and with one
 *   of them (163, 2, 2). Such a moved task's result is written at the move, not at the command's
 *   start (`moved` on the task).
 * - An async subagent start: a `user` record whose `toolUseResult` has `isAsync: true`, `agentId`
 *   and `description`. The agent id is its task id in the notices.
 * - The end notice: `<task-notification><task-id>…</task-id>…<status>…</status>…</task-notification>`,
 *   in a `queue-operation` `enqueue` (`content`), and on a `user` record (`message.content`) or a
 *   `queued_command` attachment (`prompt`) whose `origin.kind` is `task-notification`
 *   (`cross-session.ts` `deliveryOf` finds the holder). The same origin also marks a Stop hook's
 *   wake and Monitor events, so a notice ends a task only with a known `<task-id>` and a `<status>`.
 * - A stop from inside Claude Code: the `TaskStop` result, `toolUseResult.task_id` and a `message`
 *   that starts with `Successfully stopped task`. It writes no notice.
 */
const RECORD = {
  user: 'user',
  assistant: 'assistant',
  toolUse: 'tool_use',
  toolResult: 'tool_result',
  toolUseResult: 'toolUseResult',
  backgroundTaskId: 'backgroundTaskId',
  backgroundOutputPath: 'backgroundOutputPath',
  runInBackground: 'run_in_background',
  timedOutAfterMs: 'timedOutAfterMs',
  backgroundedByUser: 'backgroundedByUser',
  backgroundedToDeliverMessage: 'backgroundedToDeliverMessage',
  isAsync: 'isAsync',
  agentId: 'agentId',
  description: 'description',
  queue: 'queue-operation',
  enqueue: 'enqueue',
  queuedPrompt: 'prompt',
  notificationOrigin: 'task-notification',
  notificationTag: '<task-notification>',
  stoppedMessage: 'Successfully stopped task',
  outputMarker: 'Output is being written to: ',
} as const

/** The tool names whose `tool_use` can become a background task, and the kind each gives. */
const SHELL_TOOLS: ReadonlyMap<string, BackgroundTaskKind> = new Map([
  ['Bash', 'bash'],
  ['PowerShell', 'powershell'],
])

/**
 * The most characters a task's `command` keeps. The longest background command measured was 3 519
 * characters (828 commands, p99 1 679). A longer one is cut and flagged (`commandCut`): the stop
 * must match the whole command, so it refuses a cut one.
 */
export const TASK_COMMAND_MAX = 4_000

/**
 * How many `Bash` and `PowerShell` `tool_use` blocks the tracker remembers (the latest, by id) to
 * find a start's command. A start's result answers its own `tool_use` call (a foreground call moved
 * to the background: once its timeout passed), so only the latest calls are needed. The number is
 * a margin, not measured.
 */
export const TASK_TOOL_USES_KEPT = 256

/**
 * Raw substrings one of which every line the tracker reads has (`mayConcernTasks`): the two tool
 * names (every `tool_use` of them, and more), the start markers, the notice's tag, and the
 * `TaskStop` result's `task_type`. Claude Code writes its JSON without spaces (measured: the raw
 * counts of `"isAsync":true` and `"backgroundTaskId":"` equal the parsed ones).
 */
const LINE_MARKERS = [
  '"name":"Bash"',
  '"name":"PowerShell"',
  `"${RECORD.backgroundTaskId}":"`,
  `"${RECORD.isAsync}":true`,
  RECORD.notificationTag,
  '"task_type":"',
] as const

/** Whether a raw transcript line may be one of the records above (`LINE_MARKERS`); a cheap pre-filter. */
export function mayConcernTasks(line: string): boolean {
  return LINE_MARKERS.some((marker) => line.includes(marker))
}

/** A running background task, as the tracker finds it; the same fields the UI gets (`BackgroundTaskView`). */
export type BackgroundTask = BackgroundTaskView

/** Follows a transcript's records in file order and tells which background tasks still run. */
export interface TaskTracker {
  /** Folds one record. Anything it does not know is skipped, never thrown on. */
  see(rec: Record<string, unknown>): void
  /** Folds one raw line (`guards.ts` `parseRecordLine`); a broken line is skipped. */
  seeLine(line: string): void
  /** The tasks started and not ended, in the order of their start records. */
  running(): BackgroundTask[]
}

function contentBlocks(rec: Record<string, unknown>): Record<string, unknown>[] {
  const message = rec['message']
  if (!isRecord(message)) return []
  const content = message['content']
  return Array.isArray(content) ? content.filter(isRecord) : []
}

/** A content value as text: a string, or the `text` of its text blocks joined. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(isRecord)
    .map((block) => (typeof block['text'] === 'string' ? block['text'] : ''))
    .join('')
}

/**
 * The path after the last `Output is being written to: `, up to `.output` followed by a full stop, a
 * space or the end. The last, since the text of a moved call can hold the command's own output
 * before Claude Code's sentence.
 */
function outputPathIn(text: string): string | undefined {
  const at = text.lastIndexOf(RECORD.outputMarker)
  if (at === -1) return undefined
  const match = /^(.+?\.output)(?=[.\s]|$)/.exec(text.slice(at + RECORD.outputMarker.length))
  return match?.[1]
}

/** The text between `<tag>` and `</tag>`, trimmed; `undefined` when missing or empty. */
function tagged(text: string, tag: string): string | undefined {
  const start = text.indexOf(`<${tag}>`)
  if (start === -1) return undefined
  const from = start + tag.length + 2
  const end = text.indexOf(`</${tag}>`, from)
  if (end === -1) return undefined
  return nonEmptyString(text.slice(from, end).trim())
}

/** The task id a notice text ends: its `<task-id>`, when the text is a notice with a `<status>`. */
function endedByNotice(text: string): string | undefined {
  if (!text.includes(RECORD.notificationTag)) return undefined
  return tagged(text, 'status') === undefined ? undefined : tagged(text, 'task-id')
}

/** The task id a successful `TaskStop` result stops (see `RECORD`), else `undefined`. */
function stoppedBy(rec: Record<string, unknown>): string | undefined {
  const result = rec[RECORD.toolUseResult]
  if (rec['type'] !== RECORD.user || !isRecord(result)) return undefined
  const message = result['message']
  return typeof message === 'string' && message.startsWith(RECORD.stoppedMessage) ? nonEmptyString(result['task_id']) : undefined
}

/**
 * The task id a record ends (a notice or a successful `TaskStop`, see `RECORD`), else `undefined`.
 * An `enqueue` counts only when its text is a notice (starts with the tag, after any leading
 * whitespace), not when it merely quotes one, as a prompt the user queued may: measured 2026-12-09,
 * all 2 440 `enqueue` records holding the tag in 174 transcripts started with it.
 */
function endedBy(rec: Record<string, unknown>): string | undefined {
  if (rec['type'] === RECORD.queue) {
    const content = rec['content']
    if (rec['operation'] !== RECORD.enqueue || typeof content !== 'string') return undefined
    return content.trimStart().startsWith(RECORD.notificationTag) ? endedByNotice(content) : undefined
  }
  const stopped = stoppedBy(rec)
  if (stopped !== undefined) return stopped
  const delivery = deliveryOf(rec)
  if (delivery === undefined) return undefined
  const { holder, queued } = delivery
  const origin = holder['origin']
  if (!isRecord(origin) || origin['kind'] !== RECORD.notificationOrigin) return undefined
  const message = holder['message']
  const content = queued ? holder[RECORD.queuedPrompt] : isRecord(message) ? message['content'] : undefined
  return endedByNotice(textOf(content))
}

/**
 * Whether Claude Code moved a running foreground call to the background (see `RECORD`): its
 * `tool_use` had no `run_in_background: true`, or its result names a move.
 */
function wasMoved(background: boolean, result: Record<string, unknown>): boolean {
  return (
    !background ||
    typeof result[RECORD.timedOutAfterMs] === 'number' ||
    result[RECORD.backgroundedByUser] === true ||
    result[RECORD.backgroundedToDeliverMessage] === true
  )
}

/**
 * The one order of a session's tasks (`SessionView.backgroundTasks`): oldest first, by `startedAt`,
 * then by `taskId`, so tasks started in the same millisecond keep one order.
 */
export function byTaskStart(a: BackgroundTaskView, b: BackgroundTaskView): number {
  if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt
  return a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0
}

/** The command cut at `TASK_COMMAND_MAX`, with `commandCut` when it was. */
function commandFields(command: string): Pick<BackgroundTask, 'command' | 'commandCut'> {
  return command.length > TASK_COMMAND_MAX ? { command: command.slice(0, TASK_COMMAND_MAX), commandCut: true } : { command }
}

/**
 * Follows a transcript's records in file order (`see`) and tells which background tasks still run
 * (`running`). A task starts at its start record (see `RECORD`) when that record's `timestamp` is
 * at or after `since` (epoch ms: the registry's `startedAt`, the start of the session's current
 * process; a task of an earlier process is not running), and ends at its first end record. A start
 * whose `tool_use` it does not know starts nothing, and a task id that started or ended once is not
 * started again (a subagent continued after its notice shows as a working subagent instead).
 */
export function createTaskTracker(since: number): TaskTracker {
  const uses = new Map<string, { kind: BackgroundTaskKind; command: string; background: boolean }>()
  const tasks = new Map<string, BackgroundTask>()
  const seen = new Set<string>()

  const rememberUses = (rec: Record<string, unknown>): void => {
    for (const block of contentBlocks(rec)) {
      const kind = typeof block['name'] === 'string' ? SHELL_TOOLS.get(block['name']) : undefined
      const id = nonEmptyString(block['id'])
      const input = block['input']
      if (block['type'] !== RECORD.toolUse || kind === undefined || id === undefined || !isRecord(input)) continue
      const command = input['command']
      if (typeof command !== 'string') continue
      uses.delete(id)
      uses.set(id, { kind, command, background: input[RECORD.runInBackground] === true })
      if (uses.size > TASK_TOOL_USES_KEPT) {
        const oldest = uses.keys().next().value
        if (oldest !== undefined) uses.delete(oldest)
      }
    }
  }

  const startOf = (rec: Record<string, unknown>, result: Record<string, unknown>, startedAt: number): BackgroundTask | undefined => {
    const taskId = nonEmptyString(result[RECORD.backgroundTaskId])
    if (taskId !== undefined) {
      const block = contentBlocks(rec).find((b) => b['type'] === RECORD.toolResult)
      const toolUseId = block === undefined ? undefined : nonEmptyString(block['tool_use_id'])
      const use = toolUseId === undefined ? undefined : uses.get(toolUseId)
      if (block === undefined || use === undefined) return undefined
      const outputFile = nonEmptyString(result[RECORD.backgroundOutputPath]) ?? outputPathIn(textOf(block['content']))
      return {
        taskId,
        kind: use.kind,
        ...commandFields(use.command),
        startedAt,
        ...(outputFile === undefined ? {} : { outputFile }),
        ...(wasMoved(use.background, result) ? { moved: true as const } : {}),
      }
    }
    const agentId = nonEmptyString(result[RECORD.agentId])
    if (result[RECORD.isAsync] !== true || agentId === undefined) return undefined
    const description = result[RECORD.description]
    return { taskId: agentId, kind: 'agent', ...commandFields(typeof description === 'string' ? description : ''), startedAt }
  }

  const tracker: TaskTracker = {
    see(rec) {
      if (rec['type'] === RECORD.assistant) {
        rememberUses(rec)
        return
      }
      const ended = endedBy(rec)
      if (ended !== undefined) {
        tasks.delete(ended)
        seen.add(ended)
        return
      }
      const result = rec[RECORD.toolUseResult]
      if (rec['type'] !== RECORD.user || !isRecord(result)) return
      const timestamp = rec['timestamp']
      const startedAt = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN
      if (Number.isNaN(startedAt) || startedAt < since) return
      const task = startOf(rec, result, startedAt)
      if (task === undefined || seen.has(task.taskId)) return
      seen.add(task.taskId)
      tasks.set(task.taskId, task)
    },
    seeLine(line) {
      const rec = parseRecordLine(line)
      if (rec !== undefined) tracker.see(rec)
    },
    running() {
      return [...tasks.values()]
    },
  }
  return tracker
}
