import type { DaemonOptions, DaemonUpdate, PendingDecisionView } from '@claudeswitcher/daemon'
import { fakeProbe } from '@claudeswitcher/core/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import { activeLanguage, setLanguage } from '../shared/i18n.js'
import { wallClock } from '../shared/wall-clock.js'
import { forwardConsole, runDaemonHost, type HostDaemon } from './host.js'
import type { HostToMain } from './protocol.js'

// Invented values.
const TOKEN = 'invented-token-0000'
const ALPHA = '6f1c2a3e-0000-4000-8000-0000000000a1'
const BETA = '6f1c2a3e-0000-4000-8000-0000000000a2'
/** Invented languages with the one message the tests read. */
const ENGLISH = { code: 'en', name: 'English', messages: { 'statusLine.sevenDay': 'wk {percent}%' } }
const HUNGARIAN = { code: 'hu', name: 'Magyar', messages: { 'statusLine.sevenDay': 'hét {percent}%' } }
const START = { kind: 'start', claudeDir: 'p:\\home\\.claude', port: 47821, token: TOKEN, autoAccept: [ALPHA], appRules: [], language: ENGLISH, usagePollMs: 300_000, finishes: [], running: [] }
/** The language the test file started with (`i18n-test-setup.ts`); the host's `setLanguage` changes this process's. */
const TEST_LANGUAGE = activeLanguage()

/** A held, readable command request of the session, as the broker hands it to the decider. */
function request(id: string, sessionId: string): PendingDecisionView {
  return {
    id,
    sessionId,
    toolName: 'Bash',
    kind: 'tool',
    readable: true,
    released: false,
    toolInput: { command: 'pnpm test' },
    createdAt: 0,
  } as unknown as PendingDecisionView
}

/** Lets the host's promise chains run. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve))
}

/**
 * The host against a fake parent port and a fake daemon. `send` is a message from main, `posted`
 * every message the host sent; `options` the options the host started the daemon with.
 */
function harness(opts: { startFails?: string; startGate?: Promise<void>; settleInStart?: boolean } = {}) {
  const posted: HostToMain[] = []
  let listener: (raw: unknown) => void = () => undefined
  const listeners = new Set<(update: DaemonUpdate) => void>()
  const exits: number[] = []
  let options: DaemonOptions | undefined
  let lastHookAt: number | undefined
  const daemon = {
    port: 47821,
    subscribe: vi.fn((l: (update: DaemonUpdate) => void) => {
      listeners.add(l)
      return () => listeners.delete(l)
    }),
    refresh: vi.fn(() => Promise.resolve()),
    decide: vi.fn(() => ({ ok: true as const })),
    lastHookAt: () => lastHookAt,
    setUsagePoll: vi.fn(),
    stop: vi.fn(() => Promise.resolve()),
  } satisfies HostDaemon
  const startDaemon = vi.fn(async (given: DaemonOptions): Promise<HostDaemon> => {
    options = given
    // As the daemon does for a start without candidates: the report comes inside `startDaemon`.
    if (opts.settleInStart === true) given.onFinishesSettled?.()
    await opts.startGate
    if (opts.startFails !== undefined) throw new Error(opts.startFails)
    return daemon
  })
  runDaemonHost({
    port: {
      onMessage: (l) => {
        listener = l
      },
      post: (message) => posted.push(message),
    },
    startDaemon,
    createProbe: () => ({ probe: fakeProbe(), kind: 'native' }),
    exit: (code) => exits.push(code),
  })
  return {
    posted,
    daemon,
    startDaemon,
    exits,
    options: () => options!,
    send: (raw: unknown) => {
      listener(raw)
    },
    emit: (update: DaemonUpdate) => {
      for (const l of listeners) l(update)
    },
    /** A hook reached the daemon at `at` (`Daemon.lastHookAt`). */
    hookAt: (at: number) => {
      lastHookAt = at
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  setLanguage(TEST_LANGUAGE)
})

describe('runDaemonHost: the start', () => {
  it('starts the daemon with the given directory, port, token and the probe, and reports the port and the probe', async () => {
    const h = harness()
    h.send(START)
    await settle()
    expect(h.startDaemon).toHaveBeenCalledTimes(1)
    expect(h.options()).toMatchObject({ claudeDir: 'p:\\home\\.claude', port: 47821, token: TOKEN })
    expect(h.options().probe).toBeDefined()
    expect(h.posted).toEqual([{ kind: 'started', port: 47821, probe: 'native' }])
  })

  it('reports a failed start with its reason', async () => {
    const h = harness({ startFails: 'listen EADDRINUSE: address already in use 127.0.0.1:47821' })
    h.send(START)
    await settle()
    expect(h.posted).toEqual([{ kind: 'start-failed', reason: 'listen EADDRINUSE: address already in use 127.0.0.1:47821' }])
  })

  it('ignores a second start', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const h = harness()
    h.send(START)
    h.send(START)
    await settle()
    expect(h.startDaemon).toHaveBeenCalledTimes(1)
    expect(warned).toHaveBeenCalledWith('[daemon-host] a second start was ignored')
  })

  it('logs a malformed message by its kind only, never the token', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const h = harness()
    h.send({ kind: 'start', token: TOKEN })
    await settle()
    expect(h.startDaemon).not.toHaveBeenCalled()
    expect(errors).toHaveBeenCalledWith("[daemon-host] ignored a malformed 'start'")
    for (const call of errors.mock.calls) expect(JSON.stringify(call)).not.toContain(TOKEN)
  })
})

describe('runDaemonHost: the kept finishes', () => {
  const FINISHES = [{ sessionId: ALPHA, stoppedAt: 1_796_625_600_000 }]

  it("passes the start's kept finishes and running ids to the daemon", async () => {
    const h = harness()
    h.send({ ...START, finishes: FINISHES, running: [BETA] })
    await settle()
    expect(h.options().keptFinishes).toEqual(FINISHES)
    expect(h.options().runningAtQuit).toEqual([BETA])
  })

  it("posts finishes-settled when the daemon reports it, also from inside startDaemon, before 'started'", async () => {
    const h = harness({ settleInStart: true })
    h.send(START)
    await settle()
    expect(h.posted).toEqual([{ kind: 'finishes-settled' }, { kind: 'started', port: 47821, probe: 'native' }])
  })

  it('posts finishes-settled when the daemon reports it later', async () => {
    const h = harness()
    h.send({ ...START, finishes: FINISHES })
    await settle()
    h.posted.length = 0
    h.options().onFinishesSettled?.()
    expect(h.posted).toEqual([{ kind: 'finishes-settled' }])
  })
})

describe('runDaemonHost: forwarding', () => {
  it('forwards every update and every timing of the daemon', async () => {
    const h = harness()
    h.send(START)
    await settle()
    h.posted.length = 0
    const state = { sessions: [], decisions: [] }
    h.emit({ kind: 'state', state })
    h.emit({ kind: 'tick', at: 1_700_000_000_000 })
    h.options().onTimed?.('scan', 12.5)
    h.options().onTimed?.('broadcast', 0.4, 251)
    expect(h.posted).toEqual([
      { kind: 'update', update: { kind: 'state', state } },
      { kind: 'update', update: { kind: 'tick', at: 1_700_000_000_000 } },
      { kind: 'timed', job: 'scan', ms: 12.5 },
      { kind: 'timed', job: 'broadcast', ms: 0.4, chars: 251 },
    ])
  })

  it('forwards every diagnostic event of the daemon', async () => {
    const h = harness()
    h.send(START)
    await settle()
    h.posted.length = 0
    h.options().onDiagnostic?.({ kind: 'closed', reason: 'tool-ran' })
    h.options().onDiagnostic?.({ kind: 'unknown-notification', type: 'brand_new_prompt' })
    expect(h.posted).toEqual([
      { kind: 'diagnostic', event: { kind: 'closed', reason: 'tool-ran' } },
      { kind: 'diagnostic', event: { kind: 'unknown-notification', type: 'brand_new_prompt' } },
    ])
  })

  it("sends the last hook's time after a scan, only when it changed", async () => {
    const h = harness()
    h.send(START)
    await settle()
    h.posted.length = 0
    const lastHooks = (): HostToMain[] => h.posted.filter((message) => message.kind === 'last-hook')
    h.emit({ kind: 'tick', at: 1_700_000_000_000 })
    expect(lastHooks()).toEqual([])

    h.hookAt(1_700_000_001_000)
    h.emit({ kind: 'state', state: { sessions: [], decisions: [] } })
    expect(lastHooks()).toEqual([])
    h.emit({ kind: 'tick', at: 1_700_000_003_000 })
    h.emit({ kind: 'tick', at: 1_700_000_006_000 })
    expect(lastHooks()).toEqual([{ kind: 'last-hook', at: 1_700_000_001_000 }])
    expect(h.posted.at(-1)).toEqual({ kind: 'update', update: { kind: 'tick', at: 1_700_000_006_000 } })
  })

  it('answers a refresh after the scan, with its id', async () => {
    const h = harness()
    h.send(START)
    await settle()
    h.send({ kind: 'refresh', id: 7 })
    await settle()
    expect(h.daemon.refresh).toHaveBeenCalledTimes(1)
    expect(h.posted.at(-1)).toEqual({ kind: 'refreshed', id: 7 })
  })

  it('answers a decision with the daemon\'s result and the id, and refuses one before the start', async () => {
    const h = harness()
    h.send({ kind: 'decide', id: 1, requestId: 'r1', decision: { type: 'allow' } })
    expect(h.posted).toEqual([{ kind: 'decided', id: 1, result: { ok: false, code: 'host-not-running', reason: 'The daemon is not running now.' } }])
    h.send(START)
    await settle()
    h.send({ kind: 'decide', id: 2, requestId: 'r1', decision: { type: 'deny' } })
    expect(h.daemon.decide).toHaveBeenCalledWith('r1', { type: 'deny' })
    expect(h.posted.at(-1)).toEqual({ kind: 'decided', id: 2, result: { ok: true } })
  })
})

describe('runDaemonHost: the statusLine line', () => {
  /** A report with a live weekly window at 1.5 %. */
  const report = { model: 'Opus 5.5', usage: { sevenDay: { usedPercentage: 1.5, resetsAt: 2_000 }, reportedAt: 0 }, now: 1_000 }

  it('builds the line in the language of the start, then in every language main sends', async () => {
    const h = harness()
    h.send(START)
    await settle()
    const text = h.options().statusLineText!
    expect(text(report)).toBe('Opus 5.5 · wk 1%')
    h.send({ kind: 'language', language: HUNGARIAN })
    expect(text(report)).toBe('Opus 5.5 · hét 1%')
  })

  it('builds the line with the built-in languages', async () => {
    const both = {
      model: 'Opus 5.5',
      usage: {
        fiveHour: { usedPercentage: 7, resetsAt: Date.parse('2026-12-01T23:40:00.000Z') },
        sevenDay: { usedPercentage: 1, resetsAt: Date.parse('2026-12-03T06:00:00.000Z') },
        reportedAt: 0,
      },
      now: Date.parse('2026-12-01T19:00:00.000Z'),
    }
    // The 5-hour reset on the machine's own wall clock, as the host shows it (`shared/wall-clock.ts`).
    const time = wallClock(both.usage.fiveHour.resetsAt).time
    const h = harness()
    h.send({ ...START, language: activeLanguage() })
    await settle()
    const text = h.options().statusLineText!
    expect(text(both)).toBe(`Opus 5.5 · 5ó 7% (${time}) · hét 1%`)
    useBuiltInLanguage('en')
    h.send({ kind: 'language', language: activeLanguage() })
    expect(text(both)).toBe(`Opus 5.5 · 5h 7% (${time}) · wk 1%`)
  })
})

describe('runDaemonHost: how often the plan usage is asked for', () => {
  it('starts the daemon with the period of the start and passes on every new one', async () => {
    const h = harness()
    h.send(START)
    await settle()
    expect(h.options().usagePollMs).toBe(300_000)
    expect(h.daemon.setUsagePoll).not.toHaveBeenCalled()
    h.send({ kind: 'usage-poll', ms: 0 })
    expect(h.daemon.setUsagePoll.mock.calls).toEqual([[0]])
  })

  it('does not lose a period that comes while the daemon starts', async () => {
    let open: () => void = () => undefined
    const startGate = new Promise<void>((resolve) => {
      open = resolve
    })
    const h = harness({ startGate })
    h.send(START)
    h.send({ kind: 'usage-poll', ms: 600_000 })
    open()
    await settle()
    expect(h.daemon.setUsagePoll.mock.calls).toEqual([[600_000]])
  })
})

describe('runDaemonHost: the auto-accept set', () => {
  it('decides with the set of the start, then with every set main sends, and reports each outcome', async () => {
    const h = harness()
    h.send(START)
    await settle()
    const decider = h.options().autoDecider!
    expect(decider.decisionFor(request('r1', ALPHA), undefined)).toEqual({ type: 'allow' })
    expect(decider.decisionFor(request('r2', BETA), undefined)).toBeUndefined()

    h.send({ kind: 'auto-accept', sessions: [BETA] })
    expect(decider.decisionFor(request('r3', ALPHA), undefined)).toBeUndefined()
    expect(decider.decisionFor(request('r4', BETA), undefined)).toEqual({ type: 'allow' })

    h.posted.length = 0
    decider.decided(request('r4', BETA), { ok: true })
    const closed = { ok: false, code: 'request-closed', reason: 'closed' } as const
    expect(decider.decisionFor(request('r5', BETA), undefined)).toEqual({ type: 'allow' })
    decider.decided(request('r5', BETA), closed)
    expect(h.posted).toEqual([
      { kind: 'auto-decided', sessionId: BETA, toolName: 'Bash', result: { ok: true }, source: 'auto-accept' },
      { kind: 'auto-decided', sessionId: BETA, toolName: 'Bash', result: closed, source: 'auto-accept' },
    ])
  })

  it('reports nothing for an outcome no decision of its own came before', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const h = harness()
    h.send(START)
    await settle()
    h.posted.length = 0
    h.options().autoDecider!.decided(request('r1', ALPHA), { ok: true })
    expect(h.posted).toEqual([])
    expect(errors).toHaveBeenCalledTimes(1)
  })

  it('takes only what the mode takes (`autoAcceptTakes`): never a request that turns off the sandbox', async () => {
    const h = harness()
    h.send(START)
    await settle()
    const sandboxOff = { ...request('r1', ALPHA), toolInput: { command: 'ls', dangerouslyDisableSandbox: true } }
    expect(h.options().autoDecider!.decisionFor(sandboxOff, undefined)).toBeUndefined()
  })
})

describe('runDaemonHost: the app rules', () => {
  const RULE = 'Bash(git commit *)'
  /** An invented command, which must never travel to main with an outcome. */
  const COMMAND = 'git commit -m "invented-message-7d1f"'
  const RULES = [{ folder: 'P:\\proj\\alpha', rules: [RULE] }]
  const FACTS = { cwd: 'p:\\proj\\alpha', entrypoint: 'cli' }
  /** A readable command request of the session in `p:\proj\alpha`. */
  const commit = (id: string, sessionId: string): PendingDecisionView =>
    ({ ...request(id, sessionId), cwd: 'P:\\proj\\alpha', toolInput: { command: COMMAND } })

  it('allows a request an app rule of its project matches, and reports the source and the rule but not the command', async () => {
    const h = harness()
    h.send({ ...START, autoAccept: [], appRules: RULES })
    await settle()
    const decider = h.options().autoDecider!
    expect(decider.decisionFor(commit('r1', BETA), FACTS)).toEqual({ type: 'allow' })
    h.posted.length = 0
    decider.decided(commit('r1', BETA), { ok: true })
    expect(h.posted).toEqual([
      { kind: 'auto-decided', sessionId: BETA, toolName: 'Bash', result: { ok: true }, source: 'app-rule', rule: RULE },
    ])
    expect(JSON.stringify(h.posted)).not.toContain('invented-message-7d1f')
  })

  it('lets the auto-accept mode win when both would allow', async () => {
    const h = harness()
    h.send({ ...START, autoAccept: [ALPHA], appRules: RULES })
    await settle()
    const decider = h.options().autoDecider!
    expect(decider.decisionFor(commit('r1', ALPHA), FACTS)).toEqual({ type: 'allow' })
    h.posted.length = 0
    decider.decided(commit('r1', ALPHA), { ok: true })
    expect(h.posted).toEqual([{ kind: 'auto-decided', sessionId: ALPHA, toolName: 'Bash', result: { ok: true }, source: 'auto-accept' }])
  })

  it('decides with every new set main sends', async () => {
    const h = harness()
    h.send({ ...START, autoAccept: [] })
    await settle()
    const decider = h.options().autoDecider!
    expect(decider.decisionFor(commit('r1', BETA), FACTS)).toBeUndefined()
    h.send({ kind: 'app-rules', projects: RULES })
    expect(decider.decisionFor(commit('r2', BETA), FACTS)).toEqual({ type: 'allow' })
    h.send({ kind: 'app-rules', projects: [] })
    expect(decider.decisionFor(commit('r3', BETA), FACTS)).toBeUndefined()
  })

  it('allows nothing by a rule for a session without registry facts', async () => {
    const h = harness()
    h.send({ ...START, autoAccept: [], appRules: RULES })
    await settle()
    expect(h.options().autoDecider!.decisionFor(commit('r1', BETA), undefined)).toBeUndefined()
  })
})

describe('runDaemonHost: the stop', () => {
  it('stops the daemon, answers stopped and exits with 0', async () => {
    const h = harness()
    h.send(START)
    await settle()
    h.send({ kind: 'stop' })
    await settle()
    expect(h.daemon.stop).toHaveBeenCalledTimes(1)
    expect(h.posted.at(-1)).toEqual({ kind: 'stopped' })
    expect(h.exits).toEqual([0])
  })

  it('waits for a start still running, then stops that daemon; decisions are refused meanwhile', async () => {
    let open: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const h = harness({ startGate: gate })
    h.send(START)
    h.send({ kind: 'stop' })
    await settle()
    expect(h.exits).toEqual([])
    h.send({ kind: 'decide', id: 1, requestId: 'r1', decision: { type: 'allow' } })
    expect(h.posted.at(-1)).toEqual({ kind: 'decided', id: 1, result: { ok: false, code: 'host-not-running', reason: 'The daemon is not running now.' } })
    open()
    await settle()
    expect(h.daemon.stop).toHaveBeenCalledTimes(1)
    expect(h.exits).toEqual([0])
  })

  it('still answers stopped and exits when the daemon stop fails', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const h = harness()
    h.daemon.stop.mockImplementation(() => Promise.reject(new Error('close failed')))
    h.send(START)
    await settle()
    h.send({ kind: 'stop' })
    await settle()
    expect(h.posted.at(-1)).toEqual({ kind: 'stopped' })
    expect(h.exits).toEqual([0])
    expect(errors).toHaveBeenCalledWith('[daemon-host] the daemon stop failed', expect.any(Error))
  })
})

describe('forwardConsole', () => {
  it('posts every console line formatted, an Error with its stack, instead of printing it', () => {
    const posted: HostToMain[] = []
    const printed = vi.fn()
    const target = { log: printed, warn: printed, error: printed }
    forwardConsole(target, (message) => posted.push(message))
    target.log('[daemon] scan', 3, { a: 1 })
    target.warn('careful')
    target.error('[daemon] refresh failed', new Error('invented failure'))
    expect(printed).not.toHaveBeenCalled()
    expect(posted[0]).toEqual({ kind: 'log', level: 'log', text: '[daemon] scan 3 { a: 1 }' })
    expect(posted[1]).toEqual({ kind: 'log', level: 'warn', text: 'careful' })
    const error = posted[2]
    expect(error?.kind === 'log' && error.level).toBe('error')
    expect(error?.kind === 'log' && error.text).toContain('Error: invented failure')
    expect(error?.kind === 'log' && error.text).toContain('host.test.ts')
  })
})
