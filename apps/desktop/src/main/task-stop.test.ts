import type { BackgroundTaskView, SessionView } from '@claudeswitcher/core'
import { describe, expect, it, vi } from 'vitest'
import type { TreeStop } from './process-probe.js'
import {
  CIM_CREATION_SLACK,
  childQueryScript,
  commandWord,
  findRoot,
  queryChildProcesses,
  readChildProcesses,
  stopBackgroundTask,
  stopLogLine,
  TASK_ROOT_WINDOW_MS,
  TASK_STOP_QUERY_TIMEOUT_MS,
  windowsArgs,
  wrapperCommandOf,
  type ChildProcess,
  type TaskStopDeps,
} from './task-stop.js'

/**
 * The stop of a background task (design docs/superpowers/specs/2026-12-09-background-tasks-design.md
 * §7.3). Invented data only, in the measured shapes. No real process is queried or touched: the
 * PowerShell query and the tree stop are injected fakes.
 */

const BASH = String.raw`C:\Program Files\Git\bin\bash.exe`

/**
 * An invented wrapper command line in the measured shape (spec §7.1): the `-c` text with the
 * command inside `{ eval '…' < /dev/null; }`, a single quote written `'"'"'`, and the whole `-c`
 * argument quoted by the Windows rules (a quote as `\"`, the backslashes before a quote doubled).
 */
function wrapperLine(command: string): string {
  const evalText = command.split("'").join(`'"'"'`)
  const text =
    `source /c/Users/alex/.claude/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && shopt -u extglob 2>/dev/null || true && ` +
    `{ eval '${evalText}' < /dev/null; } && { pwd -P >| /tmp/claude-a1b2-cwd; }`
  return `"${BASH}" -c ${windowsQuote(text)}`
}

/** One argument quoted by the Windows rules (what Node's libuv does). */
function windowsQuote(arg: string): string {
  let out = '"'
  let backslashes = 0
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes++
      continue
    }
    if (ch === '"') {
      out += '\\'.repeat(backslashes * 2 + 1) + '"'
    } else {
      out += '\\'.repeat(backslashes) + ch
    }
    backslashes = 0
  }
  return out + '\\'.repeat(backslashes * 2) + '"'
}

describe('windowsArgs', () => {
  it('splits by the Windows rules: quotes, backslashes before a quote, other backslashes literal', () => {
    expect(windowsArgs(String.raw`"C:\Program Files\x.exe" -c "a b" plain`)).toEqual([String.raw`C:\Program Files\x.exe`, '-c', 'a b', 'plain'])
    expect(windowsArgs(String.raw`x.exe "say \"hi\"" C:\dir\ "end\\"`)).toEqual(['x.exe', 'say "hi"', 'C:\\dir\\', 'end\\'])
    expect(windowsArgs(String.raw`x.exe a\\\"b`)).toEqual(['x.exe', 'a\\"b'])
    expect(windowsArgs('x.exe ""')).toEqual(['x.exe', ''])
  })

  it('takes the program name up to the next quote, without backslash rules', () => {
    expect(windowsArgs(String.raw`"C:\dir\\" -c x`)).toEqual([String.raw`C:\dir\\`, '-c', 'x'])
  })

  it('refuses a doubled quote inside a quoted part, whose meaning differs between parsers', () => {
    expect(windowsArgs('x.exe "a""b"')).toBeUndefined()
  })
})

describe('wrapperCommandOf', () => {
  it('gives the eval text of a measured-shape wrapper', () => {
    expect(wrapperCommandOf(wrapperLine('node server.js --port 4321'))).toBe('node server.js --port 4321')
  })

  it("turns '\"'\"' back into a single quote", () => {
    const command = `node -e "setInterval(() => console.log('tick'), 2000)"`
    expect(wrapperCommandOf(wrapperLine(command))).toBe(command)
  })

  it('decodes quotes and backslashes of the Windows command line', () => {
    const command = String.raw`printf "%s\n" "a \"b\"" C:\proj\alpha\ && echo '\\'`
    expect(wrapperCommandOf(wrapperLine(command))).toBe(command)
  })

  it('keeps a multi-line command whole', () => {
    const command = 'cd p:/proj/alpha\npnpm dev\necho done'
    expect(wrapperCommandOf(wrapperLine(command))).toBe(command)
  })

  it('is not fooled by eval text inside the command', () => {
    const command = `echo "{ eval 'x' < /dev/null; }"`
    expect(wrapperCommandOf(wrapperLine(command))).toBe(command)
  })

  it('refuses any other shape', () => {
    const text = `{ eval 'node server.js' < /dev/null; }`
    expect(wrapperCommandOf(`"${BASH}" ${windowsQuote(text)}`)).toBeUndefined()
    expect(wrapperCommandOf(`"${BASH}" -l -c ${windowsQuote(text)}`)).toBeUndefined()
    expect(wrapperCommandOf(`"${BASH}" -c ${windowsQuote(text)} extra`)).toBeUndefined()
    expect(wrapperCommandOf(`"${BASH}" -c ${windowsQuote(`${text} && ${text}`)}`)).toBeUndefined()
    expect(wrapperCommandOf(`"${BASH}" -c ${windowsQuote('node server.js')}`)).toBeUndefined()
    expect(wrapperCommandOf(`"${BASH}" -c ${windowsQuote(`{ eval 'node server.js'; }`)}`)).toBeUndefined()
    expect(wrapperCommandOf('')).toBeUndefined()
    expect(wrapperCommandOf(`"${BASH}" -c "a""b"`)).toBeUndefined()
  })
})

describe('readChildProcesses', () => {
  const row = { ProcessId: 5000, ParentProcessId: 4000, Name: 'bash.exe', CommandLine: 'x', Created: '134000000000000000' }

  it('reads the query output field by field', () => {
    expect(readChildProcesses(`${JSON.stringify([row, { ...row, ProcessId: 5001, CommandLine: null, Created: null }])}\r\n`)).toEqual([
      { pid: 5000, parentPid: 4000, name: 'bash.exe', commandLine: 'x', created: '134000000000000000' },
      { pid: 5001, parentPid: 4000, name: 'bash.exe' },
    ])
    expect(readChildProcesses('[]\r\n')).toEqual([])
    expect(readChildProcesses(`\uFEFF${JSON.stringify([row])}`)).toHaveLength(1)
  })

  it('refuses the whole output when anything in it is malformed', () => {
    for (const bad of [
      '',
      'not json',
      JSON.stringify(row),
      JSON.stringify([row, null]),
      JSON.stringify([{ ...row, ProcessId: 0 }]),
      JSON.stringify([{ ...row, ProcessId: 1.5 }]),
      JSON.stringify([{ ...row, ProcessId: '5000' }]),
      JSON.stringify([{ ...row, ParentProcessId: -1 }]),
      JSON.stringify([{ ...row, Name: 7 }]),
      JSON.stringify([{ ...row, CommandLine: 7 }]),
      JSON.stringify([{ ...row, Created: 134000000000000000 }]),
      JSON.stringify([{ ...row, Created: '2026-12-09T00:00:00Z' }]),
      JSON.stringify([{ ProcessId: 5000, ParentProcessId: 4000, Name: 'bash.exe' }]),
    ]) {
      expect(readChildProcesses(bad), bad).toBeUndefined()
    }
  })
})

describe('the process query', () => {
  it('asks Win32_Process for the children of one pid, with every field the match needs', () => {
    const script = childQueryScript(4000)
    expect(script).toContain(`Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId=4000"`)
    for (const field of ['ProcessId', 'ParentProcessId', 'Name', 'CommandLine', 'CreationDate.ToFileTime()', 'ConvertTo-Json -InputObject']) {
      expect(script).toContain(field)
    }
  })

  it('refuses a pid that is not a positive integer', () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) expect(() => childQueryScript(bad)).toThrow(RangeError)
  })

  it('runs powershell.exe with the script encoded and the timeout', async () => {
    const run = vi.fn<(file: string, args: readonly string[], timeoutMs: number) => Promise<string>>(() => Promise.resolve('[]'))
    await expect(queryChildProcesses(4000, run)).resolves.toBe('[]')
    const [file, args, timeoutMs] = run.mock.calls[0] ?? []
    expect(file).toBe('powershell.exe')
    expect(args?.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    expect(Buffer.from(args?.[3] ?? '', 'base64').toString('utf16le')).toBe(childQueryScript(4000))
    expect(timeoutMs).toBe(TASK_STOP_QUERY_TIMEOUT_MS)
  })
})

/** FILETIME of an epoch ms time (100 ns units since 1601). */
function fileTime(ms: number): string {
  return String((BigInt(ms) + 11_644_473_600_000n) * 10_000n)
}

const STARTED_AT = Date.parse('2026-12-09T10:00:00.000Z')
const COMMAND = 'node server.js --port 4321'

function child(overrides: Partial<ChildProcess> = {}): ChildProcess {
  // Created 20 ms before the start record, as measured (10 ms to 33 ms).
  return { pid: 5000, parentPid: 4000, name: 'bash.exe', commandLine: wrapperLine(COMMAND), created: fileTime(STARTED_AT - 20), ...overrides }
}

describe('findRoot', () => {
  const task = { command: COMMAND, startedAt: STARTED_AT }

  it('finds the one direct bash.exe child carrying the exact command near the start', () => {
    expect(findRoot([child(), child({ pid: 5001, commandLine: wrapperLine('pnpm dev') })], task, 4000)).toEqual({
      kind: 'found',
      pid: 5000,
      created: BigInt(fileTime(STARTED_AT - 20)),
    })
  })

  it('finds none without a candidate', () => {
    expect(findRoot([], task, 4000)).toEqual({ kind: 'not-found' })
  })

  it('refuses two candidates', () => {
    expect(findRoot([child(), child({ pid: 5001, created: fileTime(STARTED_AT + 500) })], task, 4000)).toEqual({ kind: 'ambiguous' })
  })

  it('takes only a creation within the window of the start, on both sides', () => {
    expect(findRoot([child({ created: fileTime(STARTED_AT - TASK_ROOT_WINDOW_MS) })], task, 4000).kind).toBe('found')
    expect(findRoot([child({ created: fileTime(STARTED_AT + TASK_ROOT_WINDOW_MS) })], task, 4000).kind).toBe('found')
    expect(findRoot([child({ created: fileTime(STARTED_AT - TASK_ROOT_WINDOW_MS - 1) })], task, 4000).kind).toBe('not-found')
    expect(findRoot([child({ created: fileTime(STARTED_AT + TASK_ROOT_WINDOW_MS + 1) })], task, 4000).kind).toBe('not-found')
  })

  it('takes no other name, parent, command, or a child without a command line or creation time', () => {
    for (const other of [
      child({ name: 'node.exe' }),
      child({ name: 'BASH.EXE' }),
      child({ parentPid: 4001 }),
      child({ commandLine: wrapperLine(`${COMMAND} `) }),
      child({ commandLine: wrapperLine('node server.js --port 4322') }),
      child({ commandLine: undefined }),
      child({ created: undefined }),
    ]) {
      expect(findRoot([other], task, 4000)).toEqual({ kind: 'not-found' })
    }
  })
})

describe('commandWord', () => {
  it('gives only the first word of the command', () => {
    expect(commandWord('node server.js --port 4321')).toBe('node')
    expect(commandWord('  pnpm   dev\nnext line')).toBe('pnpm')
  })

  it('skips leading variable assignments, whose value may be a secret', () => {
    expect(commandWord('API_TOKEN=s3cr3t-invented PORT=4321 node server.js')).toBe('node')
    expect(commandWord('API_TOKEN=s3cr3t-invented')).toBe('(none)')
    expect(commandWord('')).toBe('(none)')
  })

  it('skips quoted assignments whole, a blank inside the quotes included', () => {
    expect(commandWord('AUTH="Bearer tok3n-invented-0123456789" curl https://example.invalid/x')).toBe('curl')
    expect(commandWord("PGPASSWORD='two words' psql -h db.invalid")).toBe('psql')
    expect(commandWord('A=1 B="x y" C=\'p q\' D=pre"mid dle"post ./build.sh --all')).toBe('./build.sh')
  })

  it('hides a first word that could hold a secret: a URL, an @, a quote, an assignment it could not skip', () => {
    expect(commandWord('https://alex:s3cr3t-invented@example.invalid/hook')).toBe('(hidden)')
    expect(commandWord('http://example.invalid/x')).toBe('(hidden)')
    expect(commandWord('deploy@s3cr3t-invented.example.invalid')).toBe('(hidden)')
    expect(commandWord(String.raw`"C:\Program Files\tool.exe" run`)).toBe('(hidden)')
    expect(commandWord('API_TOKEN="unterminated s3cr3t node server.js')).toBe('(hidden)')
  })

  it('keeps a plain program name or path', () => {
    expect(commandWord(String.raw`C:\tools\node-v26.exe server.js`)).toBe(String.raw`C:\tools\node-v26.exe`)
    expect(commandWord('PORT=4321 pnpm dev')).toBe('pnpm')
  })

  it('cuts a very long first word', () => {
    expect(commandWord(`${'x'.repeat(100)} y`)).toHaveLength(64)
  })
})

describe('stopLogLine', () => {
  it('names the task, the session, the root, the count and only the first word of the command', () => {
    expect(
      stopLogLine({
        taskId: 'k3v9q2xw7',
        sessionId: '0f8e7d6c-1a2b-4c3d-8e9f-a0b1c2d3e4f5',
        rootPid: 5000,
        rootCreated: BigInt(fileTime(STARTED_AT - 20)),
        processes: 3,
        command: 'API_TOKEN=s3cr3t-invented node server.js --port 4321',
      }),
    ).toBe(
      '[tasks] stopped task k3v9q2xw7 of session 0f8e7d6c-1a2b-4c3d-8e9f-a0b1c2d3e4f5: root pid 5000 created 2026-12-09T09:59:59.980Z, 3 processes, command node',
    )
  })
})

describe('stopBackgroundTask', () => {
  const SESSION_ID = '0f8e7d6c-1a2b-4c3d-8e9f-a0b1c2d3e4f5'
  const TASK: BackgroundTaskView = {
    taskId: 'k3v9q2xw7',
    kind: 'bash',
    command: COMMAND,
    startedAt: STARTED_AT,
    outputFile: String.raw`C:\Users\alex\AppData\Local\Temp\claude\p--proj-alpha\x\tasks\k3v9q2xw7.output`,
  }

  function sessionWith(overrides: Partial<SessionView> = {}): SessionView {
    return {
      sessionId: SESSION_ID,
      name: 'alpha',
      cwd: String.raw`p:\proj\alpha`,
      status: 'idle',
      activity: {},
      pid: 4000,
      backgroundTasks: [TASK],
      ...overrides,
    }
  }

  function deps(overrides: Partial<TaskStopDeps> = {}, session: SessionView = sessionWith()) {
    const query = vi.fn<(pid: number) => Promise<string>>(() => Promise.resolve(JSON.stringify([toRow(child())])))
    const stopTree = vi.fn<(pid: number, matches: (created: bigint) => boolean, spare: ReadonlySet<number>) => TreeStop>(() => ({
      kind: 'stopped',
      processes: 3,
      rootStopped: true,
      rootCreated: BigInt(fileTime(STARTED_AT - 20)) + 4n,
    }))
    const log = vi.fn<(line: string) => void>()
    const all: TaskStopDeps = { state: () => ({ sessions: [session] }), queryChildren: query, stopTree, ownPid: 9999, log, ...overrides }
    return { all, query, stopTree, log }
  }

  function toRow(process: ChildProcess) {
    return {
      ProcessId: process.pid,
      ParentProcessId: process.parentPid,
      Name: process.name,
      CommandLine: process.commandLine ?? null,
      Created: process.created ?? null,
    }
  }

  it('stops the matched root and its tree, and logs it', async () => {
    const { all, query, stopTree, log } = deps()
    await expect(stopBackgroundTask(all, SESSION_ID, TASK.taskId)).resolves.toEqual({ ok: true, processes: 3 })
    expect(query).toHaveBeenCalledWith(4000)
    const [rootPid, matches, spare] = stopTree.mock.calls[0] ?? []
    expect(rootPid).toBe(5000)
    expect(spare).toEqual(new Set([9999]))
    // The native creation time is the query's, cut to microseconds by WMI: 0 to 9 units later.
    const recorded = BigInt(fileTime(STARTED_AT - 20))
    expect(matches?.(recorded)).toBe(true)
    expect(matches?.(recorded + CIM_CREATION_SLACK - 1n)).toBe(true)
    expect(matches?.(recorded + CIM_CREATION_SLACK)).toBe(false)
    expect(matches?.(recorded - 1n)).toBe(false)
    expect(log.mock.calls).toEqual([
      [`[tasks] stopped task k3v9q2xw7 of session ${SESSION_ID}: root pid 5000 created 2026-12-09T09:59:59.980Z, 3 processes, command node`],
    ])
  })

  it('refuses unknown-session for a malformed id, an unknown session, or one without a usable pid, before any query', async () => {
    for (const [session, id] of [
      [sessionWith(), 42],
      [sessionWith(), ''],
      [sessionWith(), 'another-session'],
      [sessionWith({ pid: undefined }), SESSION_ID],
      [sessionWith({ pid: 0 }), SESSION_ID],
      [sessionWith({ pid: 1.5 }), SESSION_ID],
    ] as const) {
      const { all, query, stopTree } = deps({}, session)
      await expect(stopBackgroundTask(all, id, TASK.taskId)).resolves.toEqual({ ok: false, reason: 'unknown-session' })
      expect(query).not.toHaveBeenCalled()
      expect(stopTree).not.toHaveBeenCalled()
    }
  })

  it('refuses unknown-task for a malformed or unknown task id', async () => {
    for (const id of [undefined, 'x'.repeat(201), 'z9z9z9z9z']) {
      const { all, query } = deps()
      await expect(stopBackgroundTask(all, SESSION_ID, id)).resolves.toEqual({ ok: false, reason: 'unknown-task' })
      expect(query).not.toHaveBeenCalled()
    }
  })

  it('refuses not-stoppable for a PowerShell task and a subagent', async () => {
    for (const kind of ['powershell', 'agent'] as const) {
      const { all, query } = deps({}, sessionWith({ backgroundTasks: [{ ...TASK, kind }] }))
      await expect(stopBackgroundTask(all, SESSION_ID, TASK.taskId)).resolves.toEqual({ ok: false, reason: 'not-stoppable' })
      expect(query).not.toHaveBeenCalled()
    }
  })

  it('refuses not-stoppable for a task Claude Code moved to the background, before any query', async () => {
    const { all, query, stopTree } = deps({}, sessionWith({ backgroundTasks: [{ ...TASK, moved: true }] }))
    await expect(stopBackgroundTask(all, SESSION_ID, TASK.taskId)).resolves.toEqual({ ok: false, reason: 'not-stoppable' })
    expect(query).not.toHaveBeenCalled()
    expect(stopTree).not.toHaveBeenCalled()
  })

  it('refuses command-cut for a cut command', async () => {
    const { all, query } = deps({}, sessionWith({ backgroundTasks: [{ ...TASK, commandCut: true }] }))
    await expect(stopBackgroundTask(all, SESSION_ID, TASK.taskId)).resolves.toEqual({ ok: false, reason: 'command-cut' })
    expect(query).not.toHaveBeenCalled()
  })

  it('refuses not-found for a blank command, before any query', async () => {
    const { all, query } = deps({}, sessionWith({ backgroundTasks: [{ ...TASK, command: '  ' }] }))
    await expect(stopBackgroundTask(all, SESSION_ID, TASK.taskId)).resolves.toEqual({ ok: false, reason: 'not-found' })
    expect(query).not.toHaveBeenCalled()
  })

  it('refuses query-failed when the query fails or its output is malformed', async () => {
    const failing = deps({ queryChildren: () => Promise.reject(new Error('timed out')) })
    await expect(stopBackgroundTask(failing.all, SESSION_ID, TASK.taskId)).resolves.toEqual({ ok: false, reason: 'query-failed' })
    expect(failing.stopTree).not.toHaveBeenCalled()
    const malformed = deps({ queryChildren: () => Promise.resolve('[{"ProcessId":"x"}]') })
    await expect(stopBackgroundTask(malformed.all, SESSION_ID, TASK.taskId)).resolves.toEqual({ ok: false, reason: 'query-failed' })
    expect(malformed.stopTree).not.toHaveBeenCalled()
  })

  it('refuses not-found and ambiguous by the candidates, stopping nothing', async () => {
    const none = deps({ queryChildren: () => Promise.resolve(JSON.stringify([toRow(child({ commandLine: wrapperLine('pnpm dev') }))])) })
    await expect(stopBackgroundTask(none.all, SESSION_ID, TASK.taskId)).resolves.toEqual({ ok: false, reason: 'not-found' })
    expect(none.stopTree).not.toHaveBeenCalled()
    const two = deps({ queryChildren: () => Promise.resolve(JSON.stringify([toRow(child()), toRow(child({ pid: 5001 }))])) })
    await expect(stopBackgroundTask(two.all, SESSION_ID, TASK.taskId)).resolves.toEqual({ ok: false, reason: 'ambiguous' })
    expect(two.stopTree).not.toHaveBeenCalled()
  })

  it('maps what the tree stop gave: changed, spared, unavailable, a root not stopped', async () => {
    for (const [result, reason] of [
      [{ kind: 'changed' }, 'changed'],
      [{ kind: 'spared' }, 'not-stoppable'],
      [{ kind: 'unavailable' }, 'query-failed'],
      [{ kind: 'stopped', processes: 2, rootStopped: false, rootCreated: 1n }, 'stop-failed'],
    ] as const) {
      const { all, log } = deps({ stopTree: () => result })
      await expect(stopBackgroundTask(all, SESSION_ID, TASK.taskId)).resolves.toEqual({ ok: false, reason })
      expect(log.mock.calls.some(([line]) => line.startsWith('[tasks] stopped'))).toBe(false)
    }
  })

  it('logs a refusal after the query without the command', async () => {
    const { all, log } = deps({ stopTree: () => ({ kind: 'changed' }) })
    await stopBackgroundTask(all, SESSION_ID, TASK.taskId)
    expect(log.mock.calls).toEqual([[`[tasks] did not stop task k3v9q2xw7 of session ${SESSION_ID}: changed`]])
  })
})
