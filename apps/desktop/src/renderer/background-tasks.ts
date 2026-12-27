import type { BackgroundTaskKind, BackgroundTaskView, SubagentView } from '@claudeswitcher/core'
import { byTaskStart, isRecord } from '@claudeswitcher/core/browser'
import { t } from '../shared/i18n.js'
import {
  TASK_OUTPUT_REFUSALS,
  TASK_STOP_REFUSALS,
  type TaskOutputRefusal,
  type TaskOutputReply,
  type TaskStopRefusal,
  type TaskStopReply,
} from '../shared/overlay-channels.js'
import { formatDuration, subagentTooltip } from './format.js'
import { PEEK_TEXT } from './peek.js'
import type { MarkerTone } from './session-marker.js'

/**
 * A session's background tasks in the overlay (design
 * docs/superpowers/specs/2026-12-09-background-tasks-design.md §5, §6): the row's tag, the keys of
 * the details view, its texts and the reader of the output's reply. Pure; App owns the view's state
 * (`TasksView`) and routes its keys (`onTasksKey`), `TasksPanel.tsx` draws it. The tasks come from
 * the state the overlay already gets (`SessionView.backgroundTasks`, checked by `state-message.ts`
 * `sanitizeState`); the output from the main process (`OVERLAY_CHANNELS.taskOutput`).
 */

/**
 * The marker tones whose rows show the tag: the rows whose own turn is over (✓ green or blue, ⚠, ○,
 * ◷). The others already say the session is not done, and a ● row's tags compete with its request.
 */
const TAG_TONES: ReadonlySet<MarkerTone> = new Set<MarkerTone>(['done', 'seen', 'failed', 'failed-seen', 'idle', 'limit'])

/** The view's and the tag's texts, each read in the active language when it is used. */
export const TASKS_TEXT = {
  /** The view's header: `<name> háttérfeladatai`. */
  title: (name: string): string => t('tasks.title', { name }),
  /** The status bar's hint while the view shows. */
  get keys(): string {
    return t('tasks.keys')
  },
  /** The status bar's hint, naming Delete when the selected task can be stopped (`isStoppable`). */
  keysFor: (stoppable: boolean): string => (stoppable ? t('tasks.keysStop', { keys: t('tasks.keys') }) : t('tasks.keys')),
  /** The bar at the bottom of the peek while the session has running tasks. */
  peekBar: (count: number): string => t('tasks.peekBar', { count }),
  /** After a command cut at core `TASK_COMMAND_MAX`. */
  get commandCut(): string {
    return t('tasks.commandCut')
  },
  /** When the view lists no task at all. */
  get none(): string {
    return t('tasks.none')
  },
  /** In place of a subagent's output: its `.output` file is no log (§2.5). */
  get agentNoOutput(): string {
    return t('tasks.agentNoOutput')
  },
  /** Under the lines when the file holds more than they. */
  cut: (count: number): string => t('tasks.output.cut', { count }),
}

/** The tag of a row: its text and its tooltip. */
interface TaskTag {
  text: string
  title: string
}

/** A session's running background tasks, as the daemon sends them; empty when none runs. */
export function runningTasks(session: { backgroundTasks?: readonly BackgroundTaskView[] | undefined } | undefined): readonly BackgroundTaskView[] {
  return session?.backgroundTasks ?? []
}

/**
 * The grey `háttér N` tag of a row whose session has running tasks and whose turn is over
 * (`TAG_TONES`); `undefined` for any other row.
 */
export function taskTag(row: {
  marker: { tone: MarkerTone }
  session?: { backgroundTasks?: readonly BackgroundTaskView[] | undefined } | undefined
}): TaskTag | undefined {
  const count = runningTasks(row.session).length
  if (count === 0 || !TAG_TONES.has(row.marker.tone)) return undefined
  return { text: t('tasks.tag', { count }), title: t('tasks.tagTitle', { count }) }
}

interface KeyLike {
  key: string
  repeat: boolean
  ctrlKey: boolean
  altKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

/**
 * The key that opens the view, on a row with running tasks or in the peek: a plain →, not held
 * down, so a held key's auto-repeat opens nothing.
 */
export function isTasksKey(event: KeyLike): boolean {
  return event.key === 'ArrowRight' && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
}

/** The keys that leave the view, back to where it was opened: Esc, or a plain ←. */
export function isTasksBackKey(event: KeyLike): boolean {
  if (event.key === 'Escape') return true
  return event.key === 'ArrowLeft' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
}

/**
 * The open view, App's state: the session, where it was opened (`list`: back to the list with the
 * row selected; `peek`: back to the peek), the selected task, and every task it has shown, so a
 * task that ends meanwhile stays in it (`viewTasks`).
 */
export interface TasksView {
  sessionId: string
  from: 'list' | 'peek'
  taskId: string
  shown: readonly BackgroundTaskView[]
  /** The stop of a task (Delete), while it asks, runs or tells its result; it ends with the view. */
  stop?: TaskStop | undefined
}

/**
 * A stop in the view (design §7.5): `confirm` while it asks, `sending` while the main process
 * works, `done` with its reply. It names the task it is about, so a bar never shows on another.
 */
export type TaskStop =
  | { taskId: string; phase: 'confirm' }
  | { taskId: string; phase: 'sending' }
  | { taskId: string; phase: 'done'; reply: TaskStopReply }

/** One task of the view, and whether it ended while the view was open. */
export interface ViewTask {
  task: BackgroundTaskView
  ended: boolean
}

/**
 * The view's tasks: the running ones and those it showed before that no longer run (marked
 * `ended`), oldest first.
 */
export function viewTasks(shown: readonly BackgroundTaskView[], running: readonly BackgroundTaskView[]): ViewTask[] {
  const runningIds = new Set(running.map((task) => task.taskId))
  const gone = shown.filter((task) => !runningIds.has(task.taskId))
  return [...gone, ...running]
    .sort(byTaskStart)
    .map((task) => ({ task, ended: !runningIds.has(task.taskId) }))
}

/** A task's kind as the view names it. */
export function taskKindLabel(kind: BackgroundTaskKind): string {
  return t(`tasks.kind.${kind}`)
}

/** A task's time in its line: `fut: <run time>` (`formatDuration`), or `véget ért` once it ended. */
export function taskTime(entry: ViewTask, now: number): string {
  return entry.ended ? t('tasks.ended') : t('tasks.runningFor', { time: formatDuration(now - entry.task.startedAt) })
}

/**
 * What the view says of a subagent task besides its description: its type and running tool, as
 * the row's tooltip does (`subagentTooltip`), when the session lists it (`SessionView.subagents`,
 * by `agentId`); else `undefined`.
 */
export function agentNote(task: BackgroundTaskView, subagents: readonly SubagentView[] | undefined): string | undefined {
  const match = subagents?.find((subagent) => subagent.agentId === task.taskId)
  return match === undefined ? undefined : subagentTooltip([match])
}

const REFUSALS: ReadonlySet<unknown> = new Set<TaskOutputRefusal>(TASK_OUTPUT_REFUSALS)

function isRefusal(value: unknown): value is TaskOutputRefusal {
  return REFUSALS.has(value)
}

/**
 * The main process's `TaskOutputReply`, checked field by field, because anything can come over
 * the IPC; anything malformed counts as unreadable.
 */
export function readTaskOutputReply(raw: unknown): TaskOutputReply {
  if (isRecord(raw)) {
    const reason = raw['reason']
    if (raw['ok'] === false && isRefusal(reason)) return { ok: false, reason }
    const { version, lines, cut } = raw
    if (
      raw['ok'] === true &&
      typeof version === 'string' &&
      typeof cut === 'boolean' &&
      Array.isArray(lines) &&
      lines.every((line: unknown): line is string => typeof line === 'string')
    ) {
      return { ok: true, version, lines, cut }
    }
  }
  return { ok: false, reason: 'unreadable' }
}

/** The refusals of a task or session main no longer knows: the view keeps the lines it showed. */
const GONE: ReadonlySet<TaskOutputRefusal> = new Set<TaskOutputRefusal>(['unknown-task', 'ended-unread', 'unknown-session'])

/**
 * The output to show after a new reply: a task that ended (or whose session went) is no longer
 * known to main, and keeps the last lines it showed; any other reply replaces them.
 */
export function keptOutput(previous: TaskOutputReply | undefined, next: TaskOutputReply): TaskOutputReply {
  if (!next.ok && GONE.has(next.reason) && previous?.ok === true) return previous
  return next
}

/** The line the view shows instead of the output: while it loads, or why there is none; `undefined` with lines. */
export function outputNotice(reply: TaskOutputReply | undefined): string | undefined {
  if (reply === undefined) return PEEK_TEXT.loading
  if (reply.ok) return undefined
  switch (reply.reason) {
    case 'empty':
      return t('tasks.output.empty')
    case 'unreadable':
      return t('tasks.output.unreadable')
    case 'ended-unread':
      return t('tasks.output.ended-unread')
    case 'missing':
    case 'no-output':
    case 'unknown-task':
    case 'unknown-session':
      return t('tasks.output.missing')
  }
}

/**
 * Whether the app offers to stop the task (design §7.4): a running Bash task whose command is
 * whole and that Claude Code started in the background. A PowerShell task's wrapper was not
 * measured, a subagent runs inside `claude` itself, a cut command cannot be matched exactly, and a
 * `moved` task's process was created long before its `startedAt`, so it cannot be matched either;
 * main refuses them too (`task-stop.ts`).
 */
export function isStoppable(entry: ViewTask | undefined): boolean {
  return entry !== undefined && !entry.ended && entry.task.kind === 'bash' && entry.task.commandCut !== true && entry.task.moved !== true
}

/** The key that asks to stop the selected task: a plain Delete, not held down. */
export function isTaskStopKey(event: KeyLike): boolean {
  return event.key === 'Delete' && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
}

const STOP_REFUSALS: ReadonlySet<unknown> = new Set<TaskStopRefusal>(TASK_STOP_REFUSALS)

function isStopRefusal(value: unknown): value is TaskStopRefusal {
  return STOP_REFUSALS.has(value)
}

/**
 * The main process's `TaskStopReply`, checked field by field, because anything can come over the
 * IPC; anything malformed counts as a failed stop (`stop-failed`), never as stopped.
 */
export function readTaskStopReply(raw: unknown): TaskStopReply {
  if (isRecord(raw)) {
    const { reason, processes } = raw
    if (raw['ok'] === false && isStopRefusal(reason)) return { ok: false, reason }
    if (raw['ok'] === true && typeof processes === 'number' && Number.isSafeInteger(processes) && processes >= 0) return { ok: true, processes }
  }
  return { ok: false, reason: 'stop-failed' }
}

/** The text of a stop's reply: `Leállítva.`, or why nothing was stopped. */
export function stopReplyText(reply: TaskStopReply): string {
  return reply.ok ? t('tasks.stopped') : t(`tasks.stop.${reply.reason}`)
}

/** The stop bar at the bottom of the view: its text, and its look (`confirm` asks, in the accent colour). */
export interface StopBar {
  text: string
  tone: 'confirm' | 'busy' | 'ok' | 'error'
}

/** The bar of the view's stop, when it is about the selected task; else `undefined`. */
export function stopBar(stop: TaskStop | undefined, selectedTaskId: string | undefined): StopBar | undefined {
  if (stop === undefined || stop.taskId !== selectedTaskId) return undefined
  switch (stop.phase) {
    case 'confirm':
      return { text: t('tasks.stopConfirm'), tone: 'confirm' }
    case 'sending':
      return { text: t('tasks.stopping'), tone: 'busy' }
    case 'done':
      return { text: stopReplyText(stop.reply), tone: stop.reply.ok ? 'ok' : 'error' }
  }
}
