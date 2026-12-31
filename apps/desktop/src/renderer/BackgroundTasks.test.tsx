// @vitest-environment happy-dom
import type { BackgroundTaskView, SessionView } from '@claudeswitcher/core'
import { describe, expect, it } from 'vitest'
import { renderOverlay, row, rows, selectedName, session, sessionId, START, type OverlaySetup } from './test-helpers.js'

/**
 * The background tasks end to end (design docs/superpowers/specs/2026-12-09-background-tasks-design.md
 * §5, §6): the row's tag, the details view opened with → from a row or from the peek, its keys, and
 * the output it asks the main process for.
 */

const SERVER: BackgroundTaskView = {
  taskId: 'k3v9q2xw7',
  kind: 'bash',
  command: 'node server.js --port 4321',
  startedAt: START - 75_000,
  outputFile: String.raw`C:\Users\alex\AppData\Local\Temp\claude\p--proj-alpha\x\tasks\k3v9q2xw7.output`,
}
const WATCH: BackgroundTaskView = {
  taskId: 'w4tch3r01',
  kind: 'bash',
  command: 'pnpm exec vitest --watch',
  startedAt: START - 30_000,
  outputFile: String.raw`C:\Users\alex\AppData\Local\Temp\claude\p--proj-alpha\x\tasks\w4tch3r01.output`,
}

const FINISHED_AT = Date.parse('2026-11-21T09:59:00.000Z')

/** A session whose turn is over (✓) and that runs `tasks` in the background. */
function finished(n: number, name: string, tasks: BackgroundTaskView[], overrides: Partial<SessionView> = {}): SessionView {
  return session(n, name, { stoppedAt: FINISHED_AT, backgroundTasks: tasks, ...overrides })
}

function setup(): OverlaySetup {
  return {
    sessions: [finished(1, 'alpha', [SERVER, WATCH]), session(2, 'beta')],
    taskOutput: {
      [SERVER.taskId]: { ok: true, version: 'v1', lines: ['listening on 4321', 'GET /'], cut: false },
      [WATCH.taskId]: { ok: true, version: 'v1', lines: ['3 passed'], cut: true },
    },
  }
}

/** The details view, while it shows. */
function view(): HTMLElement | null {
  return document.querySelector('section.tasks')
}

function peek(): HTMLElement | null {
  return document.querySelector('section.peek')
}

/** The view's task lines' commands, in order. */
function taskCommands(): string[] {
  return [...document.querySelectorAll('.tasks-item-command')].map((item) => item.textContent)
}

/** The view's selected task line's command. */
function selectedTask(): string | undefined {
  return document.querySelector('.tasks-item.selected .tasks-item-command')?.textContent ?? undefined
}

function tagOf(name: string): string | undefined {
  return row(name).querySelector('.task-tag')?.textContent ?? undefined
}

function statusBar(): string {
  return document.querySelector('.status-checks')?.textContent ?? ''
}

describe('the tag', () => {
  it('shows on ✓, ○ and ◷ rows with running tasks, and not on a ◐ row or a row without tasks', async () => {
    await renderOverlay({
      sessions: [
        finished(1, 'alpha', [SERVER, WATCH]),
        session(2, 'beta', { backgroundTasks: [SERVER] }),
        session(3, 'gamma', { backgroundTasks: [SERVER], activity: { usageLimit: { kind: 'five_hour', resetsAt: START + 60_000 } } }),
        session(4, 'delta', { status: 'working', backgroundTasks: [SERVER] }),
        finished(5, 'epsilon', []),
      ],
    })
    expect(row('alpha').querySelector('.marker')?.textContent).toBe('✓')
    expect(tagOf('alpha')).toBe('még fut: 2')
    expect(row('alpha').querySelector('.task-tag')?.getAttribute('title')).toBe('2 háttérfeladat fut még. Részletek: →')
    expect(row('beta').querySelector('.marker')?.textContent).toBe('○')
    expect(tagOf('beta')).toBe('még fut: 1')
    expect(row('gamma').querySelector('.marker')?.textContent).toBe('◷')
    expect(tagOf('gamma')).toBe('még fut: 1')
    expect(row('delta').querySelector('.marker')?.textContent).toBe('◐')
    expect(tagOf('delta')).toBeUndefined()
    expect(tagOf('epsilon')).toBeUndefined()
  })
})

describe('the details view', () => {
  it('opens on → on a row with running tasks, the oldest first and selected, with its output', async () => {
    const { api, user, settle } = await renderOverlay(setup())
    expect(selectedName()).toBe('alpha')
    await user.keyboard('{ArrowRight}')
    await settle()
    expect(view()).not.toBeNull()
    expect(rows()).toEqual([])
    expect(document.querySelector('.tasks-name')?.textContent).toBe('alpha háttérfeladatai')
    expect(taskCommands()).toEqual([SERVER.command, WATCH.command])
    expect(selectedTask()).toBe(SERVER.command)
    expect(document.querySelector('.tasks-item.selected .tasks-item-kind')?.textContent).toBe('Bash')
    expect(document.querySelector('.tasks-item.selected .tasks-item-time')?.textContent).toBe('fut: 1:15')
    expect(document.querySelector('.tasks-command')?.textContent).toBe(SERVER.command)
    expect(api.taskOutput.mock.calls).toEqual([[sessionId(1), SERVER.taskId]])
    expect(document.querySelector('.tasks-output')?.textContent).toBe('listening on 4321\nGET /')
    expect(statusBar()).toContain('Vissza: ← vagy Esc · Feladat: ↑ ↓ · Ugrás: Enter')
    // Opening the view does not count the finish as seen.
    expect(api.seeFinish).not.toHaveBeenCalled()
  })

  it('does nothing on → on a row without running tasks', async () => {
    const { user, settle } = await renderOverlay(setup())
    await user.keyboard('{ArrowDown}{ArrowRight}')
    await settle()
    expect(view()).toBeNull()
    expect(selectedName()).toBe('beta')
  })

  it('opens on a ◐ row too', async () => {
    const { user, settle } = await renderOverlay({ sessions: [session(1, 'alpha', { status: 'working', backgroundTasks: [SERVER] })] })
    await user.keyboard('{ArrowRight}')
    await settle()
    expect(view()).not.toBeNull()
  })

  it('moves between the tasks on ↑ ↓, and asks for the selected task\'s output', async () => {
    const { api, user, settle } = await renderOverlay(setup())
    await user.keyboard('{ArrowRight}')
    await settle()
    await user.keyboard('{ArrowDown}')
    await settle()
    expect(selectedTask()).toBe(WATCH.command)
    expect(api.taskOutput.mock.calls.at(-1)).toEqual([sessionId(1), WATCH.taskId])
    expect(document.querySelector('.tasks-output')?.textContent).toBe('3 passed')
    expect(document.querySelector('.tasks-cut')?.textContent).toBe('Az utolsó 1 sor.')
    await user.keyboard('{ArrowDown}')
    expect(selectedTask()).toBe(WATCH.command)
    await user.keyboard('{ArrowUp}')
    expect(selectedTask()).toBe(SERVER.command)
  })

  it('goes back to the list on ← or Esc, with the row selected and the list still open', async () => {
    const { api, user, settle } = await renderOverlay({ ...setup(), sessions: [session(2, 'beta'), finished(1, 'alpha', [SERVER])] })
    await user.click(row('alpha'))
    await user.keyboard('{ArrowRight}')
    await settle()
    expect(view()).not.toBeNull()
    await user.keyboard('{ArrowLeft}')
    expect(view()).toBeNull()
    expect(selectedName()).toBe('alpha')

    await user.keyboard('{ArrowRight}')
    await settle()
    expect(view()).not.toBeNull()
    await user.keyboard('{Escape}')
    expect(view()).toBeNull()
    expect(selectedName()).toBe('alpha')
    expect(rows().length).toBe(2)
    expect(api.hide).not.toHaveBeenCalled()
  })

  it('opens from the peek on →, with the peek\'s bar, and goes back to the peek on ←', async () => {
    const { user, settle } = await renderOverlay(setup())
    await user.keyboard(' ')
    await settle()
    expect(peek()).not.toBeNull()
    expect(document.querySelector('.peek-tasks')?.textContent).toBe('Háttérben fut: 2 · Részletek: →')
    await user.keyboard('{ArrowRight}')
    await settle()
    expect(view()).not.toBeNull()
    expect(peek()).toBeNull()
    await user.keyboard('{ArrowLeft}')
    expect(view()).toBeNull()
    expect(peek()).not.toBeNull()
    await user.keyboard('{Escape}')
    expect(peek()).toBeNull()
    expect(selectedName()).toBe('alpha')
  })

  it('shows no bar in the peek of a session without running tasks, and → there opens nothing', async () => {
    const { user, settle } = await renderOverlay(setup())
    await user.keyboard('{ArrowDown} ')
    await settle()
    expect(peek()).not.toBeNull()
    expect(document.querySelector('.peek-tasks')).toBeNull()
    await user.keyboard('{ArrowRight}')
    expect(view()).toBeNull()
    expect(peek()).not.toBeNull()
  })

  it('jumps to the session on the release of Enter', async () => {
    const { api, user, settle } = await renderOverlay(setup())
    await user.keyboard('{ArrowRight}')
    await settle()
    await user.keyboard('{Enter>}')
    expect(api.focusSession).not.toHaveBeenCalled()
    await user.keyboard('{/Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)]])
  })

  it('closes when the overlay is shown again', async () => {
    const { user, settle, show } = await renderOverlay(setup())
    await user.keyboard('{ArrowRight}')
    await settle()
    expect(view()).not.toBeNull()
    await show()
    expect(view()).toBeNull()
    expect(rows().length).toBe(2)
  })

  it('keeps a task that ended while it was open, marked, with its last output, and adds a new one', async () => {
    const { user, settle, sendState } = await renderOverlay(setup())
    await user.keyboard('{ArrowRight}')
    await settle()
    const later: BackgroundTaskView = { ...WATCH, taskId: 'l4t3rt4sk', command: 'node worker.js', startedAt: START - 1_000 }
    sendState({ sessions: [finished(1, 'alpha', [WATCH, later]), session(2, 'beta')], decisions: [] })
    await settle()
    expect(taskCommands()).toEqual([SERVER.command, WATCH.command, later.command])
    expect(selectedTask()).toBe(SERVER.command)
    expect(document.querySelector('.tasks-item.selected .tasks-item-time')?.textContent).toBe('véget ért')
    expect(document.querySelector('.tasks-output')?.textContent).toBe('listening on 4321\nGET /')
  })

  it('shows a subagent without output lines, with its type and running tool when the session lists it', async () => {
    const agent: BackgroundTaskView = { taskId: 'a1b2c3d4e5f607182', kind: 'agent', command: 'Átnézi a kódot', startedAt: START - 10_000 }
    const subagents = [{ agentId: agent.taskId, updatedAt: START - 1_000, agentType: 'reviewer', runningTool: 'Read' }]
    const { api, user, settle } = await renderOverlay({ sessions: [finished(1, 'alpha', [agent], { subagents })] })
    await user.keyboard('{ArrowRight}')
    await settle()
    expect(document.querySelector('.tasks-item.selected .tasks-item-kind')?.textContent).toBe('Subagent')
    expect(document.querySelector('.tasks-detail')?.textContent).toContain('A subagentnek nincs olvasható kimenete.')
    expect(document.querySelector('.tasks-detail')?.textContent).toContain('↳ reviewer · Read fut')
    expect(api.taskOutput).not.toHaveBeenCalled()
  })

  it('notes a cut command', async () => {
    const cut: BackgroundTaskView = { ...SERVER, commandCut: true }
    const { user, settle } = await renderOverlay({ sessions: [finished(1, 'alpha', [cut])] })
    await user.keyboard('{ArrowRight}')
    await settle()
    expect(document.querySelector('.tasks-detail')?.textContent).toContain('… a parancs itt le van vágva.')
  })

  it('goes back to the list when the session goes away', async () => {
    const { user, settle, sendState } = await renderOverlay(setup())
    await user.keyboard('{ArrowRight}')
    await settle()
    sendState({ sessions: [session(2, 'beta')], decisions: [] })
    await settle()
    expect(view()).toBeNull()
    expect(rows().length).toBe(1)
  })
})

describe('the stop', () => {
  /** The stop bar of the view, while it shows. */
  function bar(): string | undefined {
    return document.querySelector('.tasks-stop')?.textContent ?? undefined
  }

  const CONFIRM = 'Leállítod ezt a feladatot? A Claude Code értesítést kaphat róla, és a session folytathatja. Enter: leállítás, Esc: mégse'

  it('names Delete in the status bar for a stoppable task only', async () => {
    const agent: BackgroundTaskView = { taskId: 'a1b2c3d4e5f607182', kind: 'agent', command: 'Átnézi a kódot', startedAt: START - 1_000 }
    const { user, settle } = await renderOverlay({ ...setup(), sessions: [finished(1, 'alpha', [SERVER, agent])] })
    await user.keyboard('{ArrowRight}')
    await settle()
    expect(statusBar()).toContain('Ugrás: Enter · Leállítás: Delete')
    await user.keyboard('{ArrowDown}')
    expect(statusBar()).toContain('Ugrás: Enter')
    expect(statusBar()).not.toContain('Leállítás')
  })

  it('asks on Delete, stops on Enter with both ids, and says it stopped', async () => {
    const { api, user, settle } = await renderOverlay(setup())
    await user.keyboard('{ArrowRight}')
    await settle()
    await user.keyboard('{Delete}')
    expect(bar()).toBe(CONFIRM)
    expect(api.stopTask).not.toHaveBeenCalled()
    // Nothing but Enter and Esc acts while it asks: the selection stays on the task asked about.
    await user.keyboard('{ArrowDown}')
    expect(selectedTask()).toBe(SERVER.command)
    await user.keyboard('{Enter}')
    await settle()
    expect(api.stopTask.mock.calls).toEqual([[sessionId(1), SERVER.taskId]])
    expect(bar()).toBe('Leállítva.')
    // The Enter that confirmed jumps nowhere on its release.
    expect(api.focusSession).not.toHaveBeenCalled()
    expect(view()).not.toBeNull()
  })

  it('closes the question on Esc without leaving the view or stopping anything', async () => {
    const { api, user, settle } = await renderOverlay(setup())
    await user.keyboard('{ArrowRight}')
    await settle()
    await user.keyboard('{Delete}')
    await user.keyboard('{Escape}')
    expect(bar()).toBeUndefined()
    expect(view()).not.toBeNull()
    await user.keyboard('{Enter}')
    expect(api.stopTask).not.toHaveBeenCalled()
    expect(api.hide).not.toHaveBeenCalled()
  })

  it('shows the refusal', async () => {
    const { user, settle } = await renderOverlay({ ...setup(), taskStop: { ok: false, reason: 'ambiguous' } })
    await user.keyboard('{ArrowRight}')
    await settle()
    await user.keyboard('{Delete}{Enter}')
    await settle()
    expect(bar()).toBe('Több folyamat is illik rá, ezért nem állítom le.')
  })

  it('does nothing on Delete for a task it cannot stop: a subagent, a cut command, an ended task', async () => {
    const agent: BackgroundTaskView = { taskId: 'a1b2c3d4e5f607182', kind: 'agent', command: 'Átnézi a kódot', startedAt: START - 1_000 }
    const cut: BackgroundTaskView = { ...WATCH, commandCut: true }
    const { api, user, settle, sendState } = await renderOverlay({ ...setup(), sessions: [finished(1, 'alpha', [SERVER, cut, agent])] })
    await user.keyboard('{ArrowRight}{ArrowDown}')
    await settle()
    await user.keyboard('{Delete}')
    expect(bar()).toBeUndefined()
    await user.keyboard('{ArrowDown}{Delete}')
    expect(bar()).toBeUndefined()
    // The first task ends while the view is open.
    sendState({ sessions: [finished(1, 'alpha', [cut, agent])], decisions: [] })
    await settle()
    await user.keyboard('{ArrowUp}{ArrowUp}{Delete}')
    expect(document.querySelector('.tasks-item.selected .tasks-item-time')?.textContent).toBe('véget ért')
    expect(bar()).toBeUndefined()
    expect(api.stopTask).not.toHaveBeenCalled()
  })

  it('is gone when the view closes', async () => {
    const { user, settle } = await renderOverlay(setup())
    await user.keyboard('{ArrowRight}')
    await settle()
    await user.keyboard('{Delete}')
    await user.keyboard('{Escape}{Escape}')
    expect(view()).toBeNull()
    await user.keyboard('{ArrowRight}')
    await settle()
    expect(bar()).toBeUndefined()
  })
})
