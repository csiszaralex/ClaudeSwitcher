import { describe, expect, it } from 'vitest'
import { byTaskStart, createTaskTracker, mayConcernTasks, TASK_COMMAND_MAX, TASK_TOOL_USES_KEPT } from './background-tasks.js'
import { parseRecordLine } from './guards.js'

// Invented values throughout, in the measured shapes (spec 2026-12-09-background-tasks §2.1).
const SESSION = '3f6c2a91-7b4e-4d8a-9c1f-5e2d0b7a6c43'
const TASK = 'k3v9q2xw7'
const OTHER_TASK = 'p8m2d6rz4'
const AGENT = 'a1b2c3d4e5f607182'
const COMMAND = 'node server.js --port 4321'
// Built by joining: in `String.raw` a backslash before `${` would escape the substitution.
const BACKSLASH = '\\'
const tasksDir = (user: string, project: string): string =>
  ['C:', 'Users', user, 'AppData', 'Local', 'Temp', 'claude', project, SESSION, 'tasks'].join(BACKSLASH)
const outputOf = (taskId: string): string => [tasksDir('alex', 'p--proj-alpha'), `${taskId}.output`].join(BACKSLASH)

const SINCE = Date.parse('2026-12-09T10:00:00.000Z')
const at = (seconds: number): string => new Date(SINCE + seconds * 1000).toISOString()
const base = (seconds: number): Record<string, unknown> => ({ sessionId: SESSION, cwd: String.raw`p:\proj\alpha`, timestamp: at(seconds) })

function toolUse(
  id: string,
  name: string,
  input: Record<string, unknown>,
  seconds: number,
): string {
  return JSON.stringify({
    ...base(seconds),
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  })
}

const bashUse = (id: string, command = COMMAND, seconds = 1, name = 'Bash', background = true): string =>
  toolUse(id, name, background ? { command, description: 'Start the server', run_in_background: true } : { command, timeout: 120000 }, seconds)

function bashResult(
  toolUseId: string,
  taskId: string,
  seconds = 2,
  extra: Record<string, unknown> = {},
  text = `Command running in background with ID: ${taskId}. Output is being written to: ${outputOf(taskId)}. Read it when you need it.`,
): string {
  return JSON.stringify({
    ...base(seconds),
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text }] },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: taskId, ...extra },
  })
}

function agentResult(toolUseId: string, agentId: string, seconds = 2, description = 'Review the parser'): string {
  return JSON.stringify({
    ...base(seconds),
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text: 'Async agent launched.' }] }] },
    toolUseResult: {
      isAsync: true,
      status: 'async_launched',
      agentId,
      description,
      prompt: 'Read the parser and list its bugs.',
      outputFile: outputOf(agentId),
      canReadOutputFile: true,
      resolvedModel: 'claude-opus-5-5',
    },
  })
}

function notice(taskId: string, status: string | undefined): string {
  return [
    '<task-notification>',
    `<task-id>${taskId}</task-id>`,
    '<tool-use-id>toolu_01AbCdEfGhIjKlMnOpQrStUv</tool-use-id>',
    `<output-file>${outputOf(taskId)}</output-file>`,
    ...(status === undefined ? [] : [`<status>${status}</status>`]),
    `<summary>Background command "Start the server" ${status ?? 'reported'}</summary>`,
    '</task-notification>',
  ].join('\n')
}

const enqueued = (text: string, seconds = 10): string =>
  JSON.stringify({ ...base(seconds), type: 'queue-operation', operation: 'enqueue', content: text })
const userNotice = (text: string, seconds = 11): string =>
  JSON.stringify({ ...base(seconds), type: 'user', message: { role: 'user', content: text }, origin: { kind: 'task-notification' } })
const queuedNotice = (text: string, seconds = 11): string =>
  JSON.stringify({ ...base(seconds), type: 'attachment', attachment: { type: 'queued_command', prompt: text, origin: { kind: 'task-notification' } } })

function taskStopResult(taskId: string, seconds = 12): string {
  return JSON.stringify({
    ...base(seconds),
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_stop', content: `{"message":"Successfully stopped task: ${taskId} (${COMMAND})"}` }] },
    toolUseResult: { message: `Successfully stopped task: ${taskId} (${COMMAND})`, task_id: taskId, task_type: 'local_bash', command: COMMAND },
  })
}

function failedTaskStop(taskId: string, seconds = 12): string {
  return JSON.stringify({
    ...base(seconds),
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_stop', content: `No task found with ID: ${taskId}`, is_error: true }] },
    toolUseResult: `Error: No task found with ID: ${taskId}`,
  })
}

/** The tracker after the lines, in order. */
function trackerOf(lines: readonly string[], since = SINCE): ReturnType<typeof createTaskTracker> {
  const tracker = createTaskTracker(since)
  for (const line of lines) tracker.seeLine(line)
  return tracker
}

const started = [bashUse('toolu_a'), bashResult('toolu_a', TASK)]

describe('createTaskTracker: the starts', () => {
  it('starts a Bash task at its result, with the command, the time and the output file', () => {
    expect(trackerOf(started).running()).toEqual([
      { taskId: TASK, kind: 'bash', command: COMMAND, startedAt: SINCE + 2000, outputFile: outputOf(TASK) },
    ])
  })

  it('starts a PowerShell task', () => {
    const lines = [bashUse('toolu_p', 'Start-Sleep 600', 1, 'PowerShell'), bashResult('toolu_p', TASK)]
    expect(trackerOf(lines).running()).toEqual([
      { taskId: TASK, kind: 'powershell', command: 'Start-Sleep 600', startedAt: SINCE + 2000, outputFile: outputOf(TASK) },
    ])
  })

  it('starts a foreground call that Claude Code moved to the background after its timeout', () => {
    const lines = [
      bashUse('toolu_f', 'pnpm build', 1, 'Bash', false),
      bashResult('toolu_f', TASK, 121, { timedOutAfterMs: 120000 }, `Command did not complete within its 120s timeout and was moved to the background with ID: ${TASK}. Output is being written to: ${outputOf(TASK)}.`),
    ]
    expect(trackerOf(lines).running()).toEqual([
      { taskId: TASK, kind: 'bash', command: 'pnpm build', startedAt: SINCE + 121_000, outputFile: outputOf(TASK), moved: true },
    ])
  })

  it.each([
    ['the user moved it', { backgroundedByUser: true }],
    ['it was moved to deliver a message', { backgroundedToDeliverMessage: true }],
    ['the result names no move', {}],
  ])('marks a foreground call as moved when %s', (_, extra) => {
    const lines = [bashUse('toolu_f', 'pnpm build', 1, 'Bash', false), bashResult('toolu_f', TASK, 30, extra)]
    expect(trackerOf(lines).running()[0]?.moved).toBe(true)
  })

  it('marks a run_in_background call as moved only when its result names a move', () => {
    expect(trackerOf(started).running()[0]).not.toHaveProperty('moved')
    const timedOut = [bashUse('toolu_a'), bashResult('toolu_a', TASK, 2, { timedOutAfterMs: 120000 })]
    expect(trackerOf(timedOut).running()[0]?.moved).toBe(true)
  })

  it('starts an async subagent with its description and no output file', () => {
    const lines = [toolUse('toolu_g', 'Agent', { description: 'Review the parser', prompt: 'x', run_in_background: true }, 1), agentResult('toolu_g', AGENT)]
    expect(trackerOf(lines).running()).toEqual([{ taskId: AGENT, kind: 'agent', command: 'Review the parser', startedAt: SINCE + 2000 }])
  })

  it('takes the output file from backgroundOutputPath when the text names none', () => {
    const lines = [bashUse('toolu_a'), bashResult('toolu_a', TASK, 2, { backgroundOutputPath: outputOf(TASK) }, `Command running in background with ID: ${TASK}.`)]
    expect(trackerOf(lines).running()[0]?.outputFile).toBe(outputOf(TASK))
  })

  it('prefers backgroundOutputPath to the path in the text', () => {
    const elsewhere = [tasksDir('alex', 'p--proj-beta'), `${TASK}.output`].join(BACKSLASH)
    const lines = [bashUse('toolu_a'), bashResult('toolu_a', TASK, 2, { backgroundOutputPath: outputOf(TASK) }, `Output is being written to: ${elsewhere}.`)]
    expect(trackerOf(lines).running()[0]?.outputFile).toBe(outputOf(TASK))
  })

  it("takes the text's last path when the command's own output names one before it", () => {
    const quoted = [tasksDir('alex', 'p--proj-beta'), `${OTHER_TASK}.output`].join(BACKSLASH)
    const text = `tail: Output is being written to: ${quoted}. done\nCommand did not complete within its 120s timeout and was moved to the background with ID: ${TASK}. Output is being written to: ${outputOf(TASK)}.`
    const lines = [bashUse('toolu_f', 'pnpm build', 1, 'Bash', false), bashResult('toolu_f', TASK, 121, { timedOutAfterMs: 120000 }, text)]
    expect(trackerOf(lines).running()[0]?.outputFile).toBe(outputOf(TASK))
  })

  it('reads an output path that holds a space', () => {
    const spaced = [tasksDir('Alex Teszt', '0a1b2c3d4e5f6071'), `${TASK}.output`].join(BACKSLASH)
    const lines = [bashUse('toolu_a'), bashResult('toolu_a', TASK, 2, {}, `Command running in background with ID: ${TASK}. Output is being written to: ${spaced}. Read it later.`)]
    expect(trackerOf(lines).running()[0]?.outputFile).toBe(spaced)
  })

  it('starts no task for a result whose tool_use it does not know', () => {
    expect(trackerOf([bashResult('toolu_unknown', TASK)]).running()).toEqual([])
  })

  it('starts no task before since, and one at since exactly', () => {
    expect(trackerOf([bashUse('toolu_a', COMMAND, -2), bashResult('toolu_a', TASK, -1)]).running()).toEqual([])
    expect(trackerOf([bashUse('toolu_a', COMMAND, -1), bashResult('toolu_a', TASK, 0)]).running()).toHaveLength(1)
  })

  it('cuts a command longer than TASK_COMMAND_MAX and flags it', () => {
    const long = `echo ${'x'.repeat(TASK_COMMAND_MAX)}`
    const [task] = trackerOf([bashUse('toolu_a', long), bashResult('toolu_a', TASK)]).running()
    expect(task?.command).toBe(long.slice(0, TASK_COMMAND_MAX))
    expect(task?.commandCut).toBe(true)
    const [exact] = trackerOf([bashUse('toolu_a', 'y'.repeat(TASK_COMMAND_MAX)), bashResult('toolu_a', TASK)]).running()
    expect(exact).not.toHaveProperty('commandCut')
  })

  it('forgets the oldest tool uses beyond TASK_TOOL_USES_KEPT', () => {
    const uses = Array.from({ length: TASK_TOOL_USES_KEPT }, (_, i) => bashUse(`toolu_${String(i)}`, `echo ${String(i)}`))
    const tracker = trackerOf([bashUse('toolu_old'), ...uses, bashResult('toolu_old', TASK), bashResult('toolu_0', OTHER_TASK)])
    expect(tracker.running().map((task) => [task.taskId, task.command])).toEqual([[OTHER_TASK, 'echo 0']])
  })

  it('lists the running tasks in start order', () => {
    const lines = [
      bashUse('toolu_a'),
      bashResult('toolu_a', TASK, 2),
      toolUse('toolu_g', 'Agent', { description: 'Review the parser', run_in_background: true }, 3),
      agentResult('toolu_g', AGENT, 4),
      bashUse('toolu_b', 'pnpm dev', 5),
      bashResult('toolu_b', OTHER_TASK, 6),
    ]
    expect(trackerOf(lines).running().map((task) => task.taskId)).toEqual([TASK, AGENT, OTHER_TASK])
  })

  it('keeps the first start of a task id, and does not start an ended one again', () => {
    const again = [toolUse('toolu_g', 'Agent', { description: 'Review the parser' }, 1), agentResult('toolu_g', AGENT, 2)]
    expect(trackerOf([...again, agentResult('toolu_g', AGENT, 5, 'Continued')]).running()).toEqual([
      { taskId: AGENT, kind: 'agent', command: 'Review the parser', startedAt: SINCE + 2000 },
    ])
    expect(trackerOf([...again, userNotice(notice(AGENT, 'completed')), agentResult('toolu_g', AGENT, 20)]).running()).toEqual([])
  })
})

describe('createTaskTracker: the ends', () => {
  it.each([
    ['a queue-operation enqueue', enqueued(notice(TASK, 'completed'))],
    ['a user record', userNotice(notice(TASK, 'failed'))],
    ['a queued_command attachment', queuedNotice(notice(TASK, 'stopped'))],
    ['a successful TaskStop', taskStopResult(TASK)],
  ])('ends a task at %s', (_, end) => {
    expect(trackerOf([...started, end]).running()).toEqual([])
  })

  it('ends a task at a user notice whose content is a list of text blocks', () => {
    const blocks = JSON.stringify({ ...base(11), type: 'user', message: { role: 'user', content: [{ type: 'text', text: notice(TASK, 'killed') }] }, origin: { kind: 'task-notification' } })
    expect(trackerOf([...started, blocks]).running()).toEqual([])
  })

  it('ends a task at an enqueued notice after leading whitespace', () => {
    expect(trackerOf([...started, enqueued(`\n  ${notice(TASK, 'completed')}`)]).running()).toEqual([])
  })

  it('ends only the task the notice names', () => {
    const lines = [...started, bashUse('toolu_b', 'pnpm dev', 3), bashResult('toolu_b', OTHER_TASK, 4), enqueued(notice(TASK, 'completed'))]
    expect(trackerOf(lines).running().map((task) => task.taskId)).toEqual([OTHER_TASK])
  })

  it.each([
    ['a failed TaskStop', failedTaskStop(TASK)],
    ['a notice without <status>', userNotice(notice(TASK, undefined))],
    ['a notice of another id', enqueued(notice(OTHER_TASK, 'completed'))],
    ['a Stop hook that wakes the session', userNotice('Stop hook feedback:\nThe tests are not run yet.')],
    ['a task-notification text in a prompt of the user', JSON.stringify({ ...base(11), type: 'user', message: { role: 'user', content: notice(TASK, 'completed') }, origin: { kind: 'human' } })],
    ['a dequeue', JSON.stringify({ ...base(11), type: 'queue-operation', operation: 'dequeue', content: notice(TASK, 'completed') })],
    ['an enqueued prompt that quotes a notice', enqueued(`Miért jött ez?\n${notice(TASK, 'completed')}`)],
  ])('does not end a task at %s', (_, line) => {
    expect(trackerOf([...started, line]).running()).toHaveLength(1)
  })

  it('skips malformed records without throwing', () => {
    const noise = [
      '{"type":"user","message":{"content":[{"type":"tool_res',
      '',
      'null',
      JSON.stringify({ type: 'user', message: { content: [null, 7] }, toolUseResult: { backgroundTaskId: 7 } }),
      JSON.stringify({ type: 'user', timestamp: 'not a time', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_a' }] }, toolUseResult: { backgroundTaskId: TASK } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_x', name: 'Bash', input: null }] } }),
      JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: 7, origin: { kind: 'task-notification' } } }),
      JSON.stringify({ type: 'user', toolUseResult: { task_id: TASK, message: 7 } }),
      JSON.stringify({ type: 'user', toolUseResult: { isAsync: true } }),
    ]
    const tracker = createTaskTracker(SINCE)
    expect(() => {
      for (const line of noise) tracker.seeLine(line)
      for (const line of noise) {
        const rec = parseRecordLine(line)
        if (rec !== undefined) tracker.see(rec)
      }
    }).not.toThrow()
    expect(tracker.running()).toEqual([])
    expect(trackerOf([bashUse('toolu_a'), ...noise, bashResult('toolu_a', TASK)]).running()).toHaveLength(1)
  })
})

describe('mayConcernTasks', () => {
  const lines = [
    JSON.stringify({ ...base(0), type: 'user', message: { role: 'user', content: 'Indítsd el a szervert.' }, origin: { kind: 'human' } }),
    toolUse('toolu_r', 'Read', { file_path: String.raw`p:\proj\alpha\server.js` }, 0),
    bashUse('toolu_a'),
    bashResult('toolu_a', TASK),
    bashUse('toolu_p', 'Start-Sleep 600', 3, 'PowerShell'),
    bashResult('toolu_p', OTHER_TASK, 4),
    toolUse('toolu_g', 'Agent', { description: 'Review the parser', run_in_background: true }, 5),
    agentResult('toolu_g', AGENT, 6),
    JSON.stringify({ ...base(7), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Elindítottam.' }], stop_reason: 'end_turn' } }),
    enqueued(notice(TASK, 'completed'), 8),
    userNotice(notice(TASK, 'completed'), 9),
    queuedNotice(notice(AGENT, 'completed'), 10),
    failedTaskStop(OTHER_TASK, 11),
    taskStopResult(OTHER_TASK, 12),
    userNotice('Stop hook feedback:\nThe tests are not run yet.', 13),
  ]

  it('keeps the lines the tracker needs: its fold over them equals its fold over all lines', () => {
    for (let end = 0; end <= lines.length; end++) {
      const prefix = lines.slice(0, end)
      expect(trackerOf(prefix.filter(mayConcernTasks)).running()).toEqual(trackerOf(prefix).running())
    }
  })

  it('drops the lines no task record can be', () => {
    expect(mayConcernTasks(lines[0] ?? '')).toBe(false)
    expect(mayConcernTasks(lines[1] ?? '')).toBe(false)
    expect(mayConcernTasks(lines[8] ?? '')).toBe(false)
  })
})

describe('byTaskStart', () => {
  const task = (taskId: string, startedAt: number) => ({ taskId, kind: 'bash' as const, command: COMMAND, startedAt })

  it('orders by startedAt, then by taskId', () => {
    const tasks = [task(TASK, 5), task(OTHER_TASK, 3), task(AGENT, 5)]
    expect([...tasks].sort(byTaskStart).map((t) => t.taskId)).toEqual([OTHER_TASK, AGENT, TASK])
    expect(byTaskStart(task(TASK, 1), task(TASK, 1))).toBe(0)
  })
})
