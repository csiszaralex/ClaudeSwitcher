import type { SubagentView } from '@claudeswitcher/core'
import { useEffect, useLayoutEffect, useRef, useState, type JSX, type RefObject } from 'react'
import type { TaskOutputReply } from '../shared/overlay-channels.js'
import { clip } from '../shared/row-text.js'
import {
  agentNote,
  keptOutput,
  outputNotice,
  readTaskOutputReply,
  type StopBar,
  TASKS_TEXT,
  taskKindLabel,
  taskTime,
  type ViewTask,
} from './background-tasks.js'
import { shortenPath } from './format.js'
import { isAtBottom, PEEK_REFRESH_MS } from './peek.js'
import type { StatusMarker } from './session-marker.js'

interface Props {
  sessionId: string
  /** The row's shown name (`rows.ts` `Row.name`, by `shared/session-name.ts` `sessionName`). */
  name: string
  /** The row's marker (`statusMarker`), as the peek's header shows it. */
  marker: StatusMarker
  /** The row's folder (`rows.ts` `rowFolder`). */
  folder: string | undefined
  /** The view's tasks, oldest first (`background-tasks.ts` `viewTasks`). */
  tasks: readonly ViewTask[]
  /** The selected task, one of `tasks`; `undefined` only when there is none. */
  selected: ViewTask | undefined
  /** App's one-second clock, for the run times. */
  now: number
  /** The session's active subagents, for a subagent task's type and running tool (`agentNote`). */
  subagents: readonly SubagentView[] | undefined
  /** The selected task's scroll box: App's key handler scrolls it (`peek.ts` `peekScrollTop`). */
  scrollRef: RefObject<HTMLDivElement | null>
  /** The stop bar of the selected task (`background-tasks.ts` `stopBar`), else `undefined`. */
  stop: StopBar | undefined
}

/**
 * The details view of a session's background tasks (→ on a row or in the peek; design
 * docs/superpowers/specs/2026-12-09-background-tasks-design.md §6.2), in place of the list: one
 * line per task, then the selected task's whole command and the last lines of its output. Read
 * only. For a command task it asks the main process every `PEEK_REFRESH_MS` and redraws only when
 * the file changed (the reply's `version`); it stays at the bottom only if the user was there. The
 * last lines of every task it showed are kept, so a task that ended keeps them (`keptOutput`).
 * The output is plain text: React escapes every string. A stop's question or result shows in a bar
 * at the bottom (`stop`); App owns it and its keys.
 */
export function TasksPanel({ sessionId, name, marker, folder, tasks, selected, now, subagents, scrollRef, stop }: Props): JSX.Element {
  const [outputs, setOutputs] = useState<ReadonlyMap<string, TaskOutputReply>>(new Map())
  // Whether the next drawing scrolls to the bottom: when the user was there. Another task selected
  // scrolls to its bottom anyway (`drawnTask`).
  const stick = useRef(false)
  const drawnTask = useRef<string | undefined>(undefined)
  const taskId = selected?.task.taskId
  const reads = selected !== undefined && selected.task.kind !== 'agent'

  useEffect(() => {
    if (taskId === undefined || !reads) return
    const id = taskId
    let closed = false
    let busy = false
    async function load(): Promise<void> {
      if (busy) return
      busy = true
      try {
        const next = readTaskOutputReply(await window.claudeswitcher.taskOutput(sessionId, id))
        if (closed) return
        const box = scrollRef.current
        const atBottom = box === null || isAtBottom(box)
        setOutputs((current) => {
          const before = current.get(id)
          const shown = keptOutput(before, next)
          if (shown === before || (shown.ok && before?.ok === true && shown.version === before.version)) return current
          stick.current = atBottom
          return new Map(current).set(id, shown)
        })
      } catch (error: unknown) {
        console.error('[overlay] could not read the task output', error)
        if (!closed) setOutputs((current) => new Map(current).set(id, { ok: false, reason: 'unreadable' }))
      } finally {
        busy = false
      }
    }
    void load()
    const timer = setInterval(() => {
      void load()
    }, PEEK_REFRESH_MS)
    return () => {
      closed = true
      clearInterval(timer)
    }
  }, [sessionId, taskId, reads])

  const output = taskId === undefined ? undefined : outputs.get(taskId)
  useLayoutEffect(() => {
    const box = scrollRef.current
    const switched = drawnTask.current !== taskId
    drawnTask.current = taskId
    if (box !== null && (switched || stick.current)) box.scrollTop = box.scrollHeight
    stick.current = false
  }, [output, taskId])

  const title = TASKS_TEXT.title(name)
  const notice = outputNotice(output)
  const note = selected?.task.kind === 'agent' ? agentNote(selected.task, subagents) : undefined

  return (
    <section className="tasks" aria-label={title}>
      <header className="peek-head">
        <span className={`marker tone-${marker.tone}`} title={marker.title}>
          {marker.glyph}
        </span>
        <span className="peek-name tasks-name" title={title}>
          {title}
        </span>
        <span className="peek-state">{marker.title}</span>
        {folder !== undefined && (
          <span className="peek-folder" title={folder}>
            {shortenPath(folder)}
          </span>
        )}
      </header>
      {tasks.length === 0 || selected === undefined ? (
        <p className="empty">{TASKS_TEXT.none}</p>
      ) : (
        <>
          <ul className="tasks-list">
            {tasks.map((entry) => (
              <li
                key={entry.task.taskId}
                className={`tasks-item ${entry === selected ? 'selected' : ''} ${entry.ended ? 'ended' : ''}`}
              >
                <span className="tasks-item-kind">{taskKindLabel(entry.task.kind)}</span>
                <span className="tasks-item-command" title={clip(entry.task.command)}>
                  {clip(entry.task.command)}
                </span>
                <span className="tasks-item-time">{taskTime(entry, now)}</span>
              </li>
            ))}
          </ul>
          <div className="tasks-detail" ref={scrollRef}>
            <pre className="tasks-command">{selected.task.command}</pre>
            {selected.task.commandCut === true && <p className="peek-note">{TASKS_TEXT.commandCut}</p>}
            {!reads ? (
              <>
                <p className="empty">{TASKS_TEXT.agentNoOutput}</p>
                {note !== undefined && <p className="peek-note">{note}</p>}
              </>
            ) : notice !== undefined || output?.ok !== true ? (
              <p className="empty">{notice}</p>
            ) : (
              <>
                {output.cut && <p className="peek-note tasks-cut">{TASKS_TEXT.cut(output.lines.length)}</p>}
                <pre className="tasks-output">{output.lines.join('\n')}</pre>
              </>
            )}
          </div>
          {stop !== undefined && (
            <footer className={`tasks-stop ${stop.tone}`} role="status">
              {stop.text}
            </footer>
          )}
        </>
      )}
    </section>
  )
}
