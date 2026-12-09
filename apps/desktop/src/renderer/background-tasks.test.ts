import type { BackgroundTaskView } from '@claudeswitcher/core'
import { describe, expect, it } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import {
  agentNote,
  isTasksBackKey,
  isTasksKey,
  keptOutput,
  outputNotice,
  readTaskOutputReply,
  TASKS_TEXT,
  taskKindLabel,
  taskTag,
  taskTime,
  viewTasks,
} from './background-tasks.js'
import type { MarkerTone } from './session-marker.js'

const TASK: BackgroundTaskView = { taskId: 'k3v9q2xw7', kind: 'bash', command: 'node server.js --port 4321', startedAt: 1_000, outputFile: 'x' }
const AGENT: BackgroundTaskView = { taskId: 'a1b2c3d4e5f607182', kind: 'agent', command: 'Átnézi a kódot', startedAt: 2_000 }

const key = (overrides: Partial<{ key: string; repeat: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
  key: 'ArrowRight',
  repeat: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...overrides,
})

const rowOf = (tone: MarkerTone, tasks: BackgroundTaskView[] | undefined) => ({
  marker: { tone },
  session: tasks === undefined ? {} : { backgroundTasks: tasks },
})

describe('taskTag', () => {
  it('shows on the rows whose turn is over: ✓ green or blue, ○ and ◷', () => {
    for (const tone of ['done', 'seen', 'idle', 'limit'] as const) {
      expect(taskTag(rowOf(tone, [TASK, AGENT]))).toEqual({ text: 'háttér 2', title: '2 háttérfeladat fut még. Részletek: →' })
    }
  })

  it('does not show on a row that waits or works, nor without a running task', () => {
    for (const tone of ['waiting', 'choice', 'released', 'working', 'waits-on'] as const) {
      expect(taskTag(rowOf(tone, [TASK]))).toBeUndefined()
    }
    expect(taskTag(rowOf('done', undefined))).toBeUndefined()
    expect(taskTag(rowOf('done', []))).toBeUndefined()
    expect(taskTag({ marker: { tone: 'done' } })).toBeUndefined()
  })

  it('has its texts in English too', () => {
    useBuiltInLanguage('en')
    expect(taskTag(rowOf('idle', [TASK]))).toEqual({ text: 'background 1', title: '1 background task is still running. Details: →' })
  })
})

describe('the keys', () => {
  it('opens on a plain →, not held, without a modifier', () => {
    expect(isTasksKey(key())).toBe(true)
    expect(isTasksKey(key({ repeat: true }))).toBe(false)
    expect(isTasksKey(key({ shiftKey: true }))).toBe(false)
    expect(isTasksKey(key({ ctrlKey: true }))).toBe(false)
    expect(isTasksKey(key({ altKey: true }))).toBe(false)
    expect(isTasksKey(key({ metaKey: true }))).toBe(false)
    expect(isTasksKey(key({ key: 'ArrowLeft' }))).toBe(false)
  })

  it('goes back on a plain ← or on Esc', () => {
    expect(isTasksBackKey(key({ key: 'ArrowLeft' }))).toBe(true)
    expect(isTasksBackKey(key({ key: 'Escape' }))).toBe(true)
    expect(isTasksBackKey(key({ key: 'ArrowLeft', ctrlKey: true }))).toBe(false)
    expect(isTasksBackKey(key({ key: 'ArrowRight' }))).toBe(false)
    expect(isTasksBackKey(key({ key: ' ' }))).toBe(false)
  })
})

describe('viewTasks', () => {
  it('lists the running tasks oldest first, then by id', () => {
    const twin = { ...TASK, taskId: 'b2b2b2b2b' }
    expect(viewTasks([], [AGENT, twin, TASK]).map((entry) => entry.task.taskId)).toEqual(['b2b2b2b2b', 'k3v9q2xw7', AGENT.taskId])
  })

  it('keeps a task shown before that ended, marked, and adds a new one', () => {
    const later = { ...TASK, taskId: 'n3wt4sk00', startedAt: 3_000 }
    expect(viewTasks([TASK, AGENT], [AGENT, later])).toEqual([
      { task: TASK, ended: true },
      { task: AGENT, ended: false },
      { task: later, ended: false },
    ])
  })
})

describe('the texts', () => {
  it('names the kinds', () => {
    expect(taskKindLabel('bash')).toBe('Bash')
    expect(taskKindLabel('powershell')).toBe('PowerShell')
    expect(taskKindLabel('agent')).toBe('Subagent')
  })

  it('gives the run time, or the end', () => {
    expect(taskTime({ task: TASK, ended: false }, 1_000 + 75_000)).toBe('fut: 1:15')
    expect(taskTime({ task: TASK, ended: true }, 1_000 + 75_000)).toBe('véget ért')
  })

  it('has the view texts the spec gives', () => {
    expect(TASKS_TEXT.title('alpha')).toBe('alpha háttérfeladatai')
    expect(TASKS_TEXT.keys).toBe('Vissza: ← vagy Esc · Feladat: ↑ ↓ · Ugrás: Enter')
    expect(TASKS_TEXT.peekBar(1)).toBe('Háttérben fut: 1 · Részletek: →')
    expect(TASKS_TEXT.commandCut).toBe('… a parancs itt le van vágva.')
    expect(TASKS_TEXT.none).toBe('Már nem fut háttérfeladat.')
    expect(TASKS_TEXT.agentNoOutput).toBe('A subagentnek nincs olvasható kimenete.')
    expect(TASKS_TEXT.cut(20)).toBe('Az utolsó 20 sor.')
  })

  it("names a subagent's type and running tool as the row's tooltip does, when the session lists it", () => {
    const subagents = [{ agentId: AGENT.taskId, updatedAt: 1, agentType: 'reviewer', runningTool: 'Read' }]
    expect(agentNote(AGENT, subagents)).toBe('↳ reviewer · Read fut')
    expect(agentNote(AGENT, [])).toBeUndefined()
    expect(agentNote(AGENT, undefined)).toBeUndefined()
  })
})

describe('readTaskOutputReply', () => {
  it('reads a reply with lines', () => {
    expect(readTaskOutputReply({ ok: true, version: 'v1', lines: ['tick 1'], cut: false, extra: 1 })).toEqual({
      ok: true,
      version: 'v1',
      lines: ['tick 1'],
      cut: false,
    })
  })

  it('reads every refusal', () => {
    for (const reason of ['unknown-session', 'unknown-task', 'no-output', 'missing', 'empty', 'unreadable'] as const) {
      expect(readTaskOutputReply({ ok: false, reason })).toEqual({ ok: false, reason })
    }
  })

  it('takes anything malformed as unreadable', () => {
    const unreadable = { ok: false, reason: 'unreadable' }
    expect(readTaskOutputReply(undefined)).toEqual(unreadable)
    expect(readTaskOutputReply({ ok: false, reason: 'other' })).toEqual(unreadable)
    expect(readTaskOutputReply({ ok: true, version: 1, lines: [], cut: false })).toEqual(unreadable)
    expect(readTaskOutputReply({ ok: true, version: 'v1', lines: ['a', 2], cut: false })).toEqual(unreadable)
    expect(readTaskOutputReply({ ok: true, version: 'v1', lines: [], cut: 'yes' })).toEqual(unreadable)
  })
})

describe('the output shown', () => {
  const lines = { ok: true as const, version: 'v1', lines: ['tick 1'], cut: false }

  it('keeps the last lines when the task or its session is no longer known', () => {
    expect(keptOutput(lines, { ok: false, reason: 'unknown-task' })).toBe(lines)
    expect(keptOutput(lines, { ok: false, reason: 'unknown-session' })).toBe(lines)
    expect(keptOutput(undefined, { ok: false, reason: 'unknown-task' })).toEqual({ ok: false, reason: 'unknown-task' })
    expect(keptOutput(lines, { ok: false, reason: 'ended-unread' })).toBe(lines)
    expect(keptOutput(lines, { ok: false, reason: 'empty' })).toEqual({ ok: false, reason: 'empty' })
  })

  it('says why there are no lines', () => {
    expect(outputNotice(undefined)).toBe('Betöltés…')
    expect(outputNotice(lines)).toBeUndefined()
    expect(outputNotice({ ok: false, reason: 'missing' })).toBe('A kimenet fájlja nincs meg.')
    expect(outputNotice({ ok: false, reason: 'no-output' })).toBe('A kimenet fájlja nincs meg.')
    expect(outputNotice({ ok: false, reason: 'unknown-task' })).toBe('A kimenet fájlja nincs meg.')
    expect(outputNotice({ ok: false, reason: 'ended-unread' })).toBe('A feladat véget ért, mielőtt a kimenetét megnyitottad volna.')
    expect(outputNotice({ ok: false, reason: 'empty' })).toBe('A kimenet még üres.')
    expect(outputNotice({ ok: false, reason: 'unreadable' })).toBe('Nem sikerült beolvasni a kimenetet.')
  })
})
