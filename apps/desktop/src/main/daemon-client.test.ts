import type { DaemonState, DaemonUpdate } from '@claudeswitcher/daemon'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MainToHost } from '../daemon-host/protocol.js'
import type { DaemonConnection } from '../shared/daemon-connection.js'
import {
  DECIDE_TIMEOUT_MS,
  HOST_RESTART_DELAY_MS,
  HOST_RESTART_LIMIT,
  HOST_RESTART_WINDOW_MS,
  startDaemonClient,
  type DaemonClient,
  type DaemonClientOptions,
  type HostProcess,
} from './daemon-client.js'

// Invented values.
const TOKEN = 'invented-token-0000'
const ALPHA = '6f1c2a3e-0000-4000-8000-0000000000a1'
const BETA = '6f1c2a3e-0000-4000-8000-0000000000a2'
const START = { claudeDir: 'p:\\home\\.claude', port: 47821, token: TOKEN }
/** Invented languages: what the host gets for the statusLine's line. */
const ENGLISH = { code: 'en', name: 'English', messages: {} }
const HUNGARIAN = { code: 'hu', name: 'Magyar', messages: {} }
/** Invented app rules. */
const ALPHA_RULES = [{ folder: 'P:\\proj\\alpha', rules: ['Bash(git commit *)'] }]

/** An invented state with one session and one held request of it. */
const HELD: DaemonState = {
  sessions: [{ sessionId: ALPHA, name: 'alpha', cwd: 'p:\\proj\\alpha', status: 'waiting', activity: {} }],
  decisions: [
    {
      id: 'r1',
      sessionId: ALPHA,
      toolName: 'Bash',
      kind: 'tool',
      readable: true,
      released: false,
      toolInput: { command: 'pnpm test' },
      createdAt: 0,
    },
  ],
} as unknown as DaemonState

/** One fake host process: what main posted to it, and the hooks a test drives it with. */
interface FakeHost {
  process: HostProcess
  posted: MainToHost[]
  killed: number
  /** A message from the host. */
  send: (raw: unknown) => void
  /** The host process ends. */
  exit: (code: number) => void
}

function fakeHost(pid: number): FakeHost {
  const messageListeners: Array<(raw: unknown) => void> = []
  const exitListeners: Array<(code: number) => void> = []
  const host: FakeHost = {
    posted: [],
    killed: 0,
    process: {
      pid: () => pid,
      post: (message) => {
        // As `postMessage`: the host gets a structured clone.
        host.posted.push(structuredClone(message))
      },
      onMessage: (listener) => messageListeners.push(listener),
      onExit: (listener) => exitListeners.push(listener),
      kill: () => {
        host.killed += 1
      },
    },
    send: (raw) => {
      for (const listener of messageListeners) listener(raw)
    },
    exit: (code) => {
      for (const listener of exitListeners) listener(code)
    },
  }
  return host
}

/** The client against fake hosts: `hosts` holds every host it forked, in order. */
function harness(overrides: Partial<DaemonClientOptions> = {}) {
  const hosts: FakeHost[] = []
  let quitting = false
  const options: DaemonClientOptions = {
    fork: () => {
      const host = fakeHost(1000 + hosts.length)
      hosts.push(host)
      return host.process
    },
    start: START,
    language: ENGLISH,
    usagePollMs: 300_000,
    appRules: [],
    kept: () => ({ finishes: [], running: [] }),
    onFinishesSettled: vi.fn(),
    isQuitting: () => quitting,
    onTimed: vi.fn(),
    onAutoDecided: vi.fn(),
    onDiagnostic: vi.fn(),
    ...overrides,
  }
  return {
    hosts,
    options,
    quit: () => {
      quitting = true
    },
    start: () => startDaemonClient(options),
  }
}

/** Lets the client's promise chains run. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn++) await Promise.resolve()
}

/** Starts the client and lets its first host answer `started`. */
async function started(h: ReturnType<typeof harness>): Promise<DaemonClient> {
  const client = h.start()
  h.hosts[0]!.send({ kind: 'started', port: 47821, probe: 'native' })
  return client
}

/** The last message main posted to the host, which must be of `kind`. */
function lastPosted<K extends MainToHost['kind']>(host: FakeHost, kind: K): Extract<MainToHost, { kind: K }> {
  const message = host.posted.at(-1)
  expect(message?.kind).toBe(kind)
  return message as Extract<MainToHost, { kind: K }>
}

/** Answers the restarted host's `start` and its first `refresh`, as a healthy host does. */
async function answerRestart(host: FakeHost): Promise<void> {
  host.send({ kind: 'started', port: 47821, probe: 'native' })
  await settle()
  host.send({ kind: 'refreshed', id: lastPosted(host, 'refresh').id })
  await settle()
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('startDaemonClient: the start', () => {
  it('sends the start options and the empty auto-accept set, and resolves with the port and the probe', async () => {
    const h = harness()
    const client = await started(h)
    expect(h.hosts[0]!.posted[0]).toEqual({ kind: 'start', ...START, autoAccept: [], appRules: [], language: ENGLISH, usagePollMs: 300_000, finishes: [], running: [] })
    expect(client.port).toBe(47821)
    expect(client.probe).toBe('native')
    expect(client.pid()).toBe(1000)
    expect(client.isUp()).toBe(true)
    expect(client.connection()).toBe('up')
  })

  it('rejects with the reason of a failed start, and ends that host', async () => {
    const h = harness()
    const client = h.start()
    h.hosts[0]!.send({ kind: 'start-failed', reason: 'listen EADDRINUSE: address already in use 127.0.0.1:47821' })
    await expect(client).rejects.toThrow('listen EADDRINUSE: address already in use 127.0.0.1:47821')
    expect(h.hosts[0]!.killed).toBe(1)
    // Its end afterwards starts nothing.
    h.hosts[0]!.exit(1)
    expect(h.hosts).toHaveLength(1)
  })

  it('rejects when the host ends before its daemon started', async () => {
    const h = harness()
    const client = h.start()
    h.hosts[0]!.exit(3)
    await expect(client).rejects.toThrow('the daemon host ended with code 3 before its daemon started')
  })
})

describe('startDaemonClient: the state mirror', () => {
  it('keeps the last state as state(), and hands every update to its subscribers until they unsubscribe', async () => {
    const h = harness()
    const client = await started(h)
    expect(client.state()).toEqual({ sessions: [], decisions: [] })
    const updates: DaemonUpdate[] = []
    const stop = client.subscribe((update) => updates.push(update))

    h.hosts[0]!.send({ kind: 'update', update: { kind: 'state', state: HELD } })
    h.hosts[0]!.send({ kind: 'update', update: { kind: 'tick', at: 1_700_000_000_000 } })
    expect(client.state()).toEqual(HELD)
    expect(updates).toEqual([
      { kind: 'state', state: HELD },
      { kind: 'tick', at: 1_700_000_000_000 },
    ])
    stop()
    h.hosts[0]!.send({ kind: 'update', update: { kind: 'tick', at: 1_700_000_003_000 } })
    expect(updates).toHaveLength(2)
  })

  it('keeps one failing subscriber from the others', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const h = harness()
    const client = await started(h)
    const got: DaemonUpdate[] = []
    client.subscribe(() => {
      throw new Error('listener bug')
    })
    client.subscribe((update) => got.push(update))
    h.hosts[0]!.send({ kind: 'update', update: { kind: 'tick', at: 1 } })
    expect(got).toHaveLength(1)
    expect(errors).toHaveBeenCalledWith('[claudeswitcher] a daemon state listener failed', expect.any(Error))
  })

  it('drops a malformed message and logs it by its kind only', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const h = harness()
    const client = await started(h)
    h.hosts[0]!.send({ kind: 'update', update: { kind: 'state', state: { sessions: 'all' } }, token: TOKEN })
    expect(client.state()).toEqual({ sessions: [], decisions: [] })
    expect(errors).toHaveBeenCalledWith("[claudeswitcher] ignored a malformed 'update' from the daemon host")
    for (const call of errors.mock.calls) expect(JSON.stringify(call)).not.toContain(TOKEN)
  })
})

describe('startDaemonClient: the requests', () => {
  it('correlates every decision with its reply by id', async () => {
    const h = harness()
    const client = await started(h)
    const first = client.decide('r1', { type: 'allow' })
    const second = client.decide('r2', { type: 'deny' })
    const [a, b] = h.hosts[0]!.posted.flatMap((m) => (m.kind === 'decide' ? [m] : []))
    expect(a).toMatchObject({ requestId: 'r1', decision: { type: 'allow' } })
    expect(b).toMatchObject({ requestId: 'r2', decision: { type: 'deny' } })
    expect(a!.id).not.toBe(b!.id)
    // The replies in the other order.
    h.hosts[0]!.send({ kind: 'decided', id: b!.id, result: { ok: false, code: 'request-closed', reason: 'This request is already closed.' } })
    h.hosts[0]!.send({ kind: 'decided', id: a!.id, result: { ok: true } })
    expect(await first).toEqual({ ok: true })
    expect(await second).toEqual({ ok: false, code: 'request-closed', reason: 'This request is already closed.' })
  })

  it('refuses a decision whose reply does not come within DECIDE_TIMEOUT_MS, and drops the late reply', async () => {
    vi.useFakeTimers()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const h = harness()
    const client = await started(h)
    let result: unknown
    void client.decide('r1', { type: 'allow' }).then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(DECIDE_TIMEOUT_MS - 1)
    expect(result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toEqual({ ok: false, code: 'host-no-reply', reason: 'The daemon did not answer in time.' })
    expect(errors).toHaveBeenCalledWith(`[claudeswitcher] the daemon host did not answer a decision within ${String(DECIDE_TIMEOUT_MS)} ms`)
    h.hosts[0]!.send({ kind: 'decided', id: lastPosted(h.hosts[0]!, 'decide').id, result: { ok: true } })
    expect(result).toEqual({ ok: false, code: 'host-no-reply', reason: 'The daemon did not answer in time.' })
  })

  it('resolves a refresh on its reply', async () => {
    const h = harness()
    const client = await started(h)
    let done = false
    void client.refresh().then(() => (done = true))
    await settle()
    expect(done).toBe(false)
    h.hosts[0]!.send({ kind: 'refreshed', id: lastPosted(h.hosts[0]!, 'refresh').id })
    await settle()
    expect(done).toBe(true)
  })

  it('hands on the timings, the automatic outcomes with their source and the log lines with their prefix', async () => {
    const lines = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const h = harness()
    await started(h)
    h.hosts[0]!.send({ kind: 'timed', job: 'broadcast', ms: 0.4, chars: 251 })
    h.hosts[0]!.send({ kind: 'auto-decided', sessionId: ALPHA, toolName: 'Bash', result: { ok: true }, source: 'auto-accept' })
    h.hosts[0]!.send({
      kind: 'auto-decided',
      sessionId: BETA,
      toolName: 'Bash',
      result: { ok: true },
      source: 'app-rule',
      rule: 'Bash(git commit *)',
    })
    h.hosts[0]!.send({ kind: 'log', level: 'warn', text: '[daemon] refresh failed' })
    expect(h.options.onTimed).toHaveBeenCalledWith('broadcast', 0.4, 251)
    expect(h.options.onAutoDecided).toHaveBeenNthCalledWith(1, { sessionId: ALPHA, toolName: 'Bash', result: { ok: true }, source: 'auto-accept' })
    expect(h.options.onAutoDecided).toHaveBeenNthCalledWith(2, {
      sessionId: BETA,
      toolName: 'Bash',
      result: { ok: true },
      source: 'app-rule',
      rule: 'Bash(git commit *)',
    })
    expect(lines).toHaveBeenCalledWith('[host] [daemon] refresh failed')
  })
})

describe('startDaemonClient: the auto-accept set', () => {
  it('sends the set only when it changed', async () => {
    const h = harness()
    const client = await started(h)
    client.setAutoAccept([ALPHA])
    client.setAutoAccept([ALPHA])
    client.setAutoAccept([ALPHA, BETA])
    client.setAutoAccept([])
    expect(h.hosts[0]!.posted.filter((m) => m.kind === 'auto-accept')).toEqual([
      { kind: 'auto-accept', sessions: [ALPHA] },
      { kind: 'auto-accept', sessions: [ALPHA, BETA] },
      { kind: 'auto-accept', sessions: [] },
    ])
  })
})

describe('startDaemonClient: the app rules', () => {
  it('starts the host with the given rules, and sends every change to the running host', async () => {
    const h = harness({ appRules: ALPHA_RULES })
    const client = await started(h)
    expect(h.hosts[0]!.posted[0]).toEqual({ kind: 'start', ...START, autoAccept: [], appRules: ALPHA_RULES, language: ENGLISH, usagePollMs: 300_000, finishes: [], running: [] })
    client.setAppRules([])
    expect(lastPosted(h.hosts[0]!, 'app-rules')).toEqual({ kind: 'app-rules', projects: [] })
  })

  it('copies the rules, so a later change of the given value reaches no message', async () => {
    const given = [{ folder: 'P:\\proj\\alpha', rules: ['Bash(git commit *)'] }]
    const h = harness()
    const client = await started(h)
    client.setAppRules(given)
    given[0]!.rules.push('Bash(git push *)')
    expect(lastPosted(h.hosts[0]!, 'app-rules')).toEqual({ kind: 'app-rules', projects: ALPHA_RULES })
  })
})

describe('startDaemonClient: the language', () => {
  it('sends every new language to the running host', async () => {
    const h = harness()
    const client = await started(h)
    client.setLanguage(HUNGARIAN)
    expect(lastPosted(h.hosts[0]!, 'language')).toEqual({ kind: 'language', language: HUNGARIAN })
  })
})

describe('startDaemonClient: how often the plan usage is asked for', () => {
  it('sends a changed period to the running host, and nothing for the same one', async () => {
    const h = harness()
    const client = await started(h)
    client.setUsagePoll(300_000)
    expect(h.hosts[0]!.posted.map((message) => message.kind)).not.toContain('usage-poll')
    client.setUsagePoll(0)
    expect(lastPosted(h.hosts[0]!, 'usage-poll')).toEqual({ kind: 'usage-poll', ms: 0 })
  })
})

describe('startDaemonClient: the kept finishes', () => {
  const FINISHES = [{ sessionId: ALPHA, stoppedAt: 1_796_625_600_000 }]

  it('asks kept() for the first start and again for a restart, and sends both lists with each start', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const kept = vi
      .fn<DaemonClientOptions['kept']>()
      .mockReturnValueOnce({ finishes: FINISHES, running: [BETA] })
      .mockReturnValueOnce({ finishes: [], running: [ALPHA] })
    const h = harness({ kept })
    await started(h)
    expect(kept).toHaveBeenCalledTimes(1)
    expect(lastPosted(h.hosts[0]!, 'start')).toMatchObject({ finishes: FINISHES, running: [BETA] })
    h.hosts[0]!.exit(1)
    await vi.advanceTimersByTimeAsync(HOST_RESTART_DELAY_MS)
    expect(kept).toHaveBeenCalledTimes(2)
    expect(h.hosts[1]!.posted[0]).toMatchObject({ kind: 'start', finishes: [], running: [ALPHA] })
  })

  it("hands finishes-settled on, also when it comes before the host's 'started'", async () => {
    const h = harness()
    const client = h.start()
    h.hosts[0]!.send({ kind: 'finishes-settled' })
    expect(h.options.onFinishesSettled).toHaveBeenCalledTimes(1)
    h.hosts[0]!.send({ kind: 'started', port: 47821, probe: 'native' })
    await client
    h.hosts[0]!.send({ kind: 'finishes-settled' })
    expect(h.options.onFinishesSettled).toHaveBeenCalledTimes(2)
  })

  it('ignores the report of a host that is no longer the current one', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const h = harness()
    await started(h)
    h.hosts[0]!.exit(1)
    await vi.advanceTimersByTimeAsync(HOST_RESTART_DELAY_MS)
    h.hosts[0]!.send({ kind: 'finishes-settled' })
    expect(h.options.onFinishesSettled).not.toHaveBeenCalled()
  })
})

describe('startDaemonClient: a lost host', () => {
  it('marks the daemon down, drops the lost requests, refuses what waited, and restarts with the same token, port and set', async () => {
    vi.useFakeTimers()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const h = harness()
    const client = await started(h)
    client.setAutoAccept([ALPHA])
    client.setAppRules(ALPHA_RULES)
    client.setLanguage(HUNGARIAN)
    h.hosts[0]!.send({ kind: 'update', update: { kind: 'state', state: HELD } })
    const connection: DaemonConnection[] = []
    client.onConnection((next) => connection.push(next))
    const updates: DaemonUpdate[] = []
    client.subscribe((update) => updates.push(update))
    const waiting = client.decide('r1', { type: 'allow' })

    h.hosts[0]!.exit(1)
    expect(client.isUp()).toBe(false)
    expect(client.connection()).toBe('down')
    expect(connection).toEqual(['down'])
    expect(client.state()).toEqual({ sessions: HELD.sessions, decisions: [] })
    expect(updates).toEqual([{ kind: 'state', state: { sessions: HELD.sessions, decisions: [] } }])
    expect(await waiting).toEqual({ ok: false, code: 'host-exited', reason: 'The daemon stopped before it answered.' })
    expect(await client.decide('r1', { type: 'allow' })).toEqual({ ok: false, code: 'host-not-running', reason: 'The daemon is not running now.' })
    expect(errors).toHaveBeenCalledWith('[claudeswitcher] the daemon host ended unexpectedly with code 1; the daemon is down')

    await vi.advanceTimersByTimeAsync(HOST_RESTART_DELAY_MS - 1)
    expect(h.hosts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.hosts).toHaveLength(2)
    const restarted = h.hosts[1]!
    expect(restarted.posted[0]).toEqual({ kind: 'start', ...START, autoAccept: [ALPHA], appRules: ALPHA_RULES, language: HUNGARIAN, usagePollMs: 300_000, finishes: [], running: [] })

    // Up only after the restarted host scanned once.
    restarted.send({ kind: 'started', port: 47821, probe: 'native' })
    await vi.advanceTimersByTimeAsync(0)
    expect(client.isUp()).toBe(false)
    restarted.send({ kind: 'refreshed', id: lastPosted(restarted, 'refresh').id })
    await vi.advanceTimersByTimeAsync(0)
    expect(client.isUp()).toBe(true)
    expect(client.connection()).toBe('up')
    expect(connection).toEqual(['down', 'up'])
    expect(client.pid()).toBe(1001)

    // The old host's messages no longer count.
    h.hosts[0]!.send({ kind: 'update', update: { kind: 'state', state: HELD } })
    expect(client.state().decisions).toEqual([])
  })

  it('restarts at most HOST_RESTART_LIMIT times within HOST_RESTART_WINDOW_MS, then stays down', async () => {
    vi.useFakeTimers()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const h = harness()
    const client = await started(h)
    const connection: DaemonConnection[] = []
    client.onConnection((next) => connection.push(next))
    for (let restart = 1; restart <= HOST_RESTART_LIMIT; restart++) {
      h.hosts.at(-1)!.exit(1)
      await vi.advanceTimersByTimeAsync(HOST_RESTART_DELAY_MS)
      expect(h.hosts).toHaveLength(restart + 1)
      await answerRestart(h.hosts.at(-1)!)
      expect(client.isUp()).toBe(true)
    }
    h.hosts.at(-1)!.exit(1)
    await vi.advanceTimersByTimeAsync(HOST_RESTART_WINDOW_MS)
    expect(h.hosts).toHaveLength(HOST_RESTART_LIMIT + 1)
    expect(client.isUp()).toBe(false)
    // Down, then stopped for good: no restart follows, and the overlay and the tray say so.
    expect(client.connection()).toBe('stopped')
    expect(connection.slice(-2)).toEqual(['down', 'stopped'])
    expect(errors).toHaveBeenCalledWith(
      `[claudeswitcher] the daemon host was restarted ${String(HOST_RESTART_LIMIT)} times within ${String(HOST_RESTART_WINDOW_MS / 1000)} s; it stays down until the app restarts`,
    )
  })

  it('counts only the restarts within the window', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const h = harness()
    await started(h)
    for (let restart = 1; restart <= HOST_RESTART_LIMIT + 2; restart++) {
      h.hosts.at(-1)!.exit(1)
      await vi.advanceTimersByTimeAsync(HOST_RESTART_DELAY_MS)
      await answerRestart(h.hosts.at(-1)!)
      // Each loss well apart: the window never holds HOST_RESTART_LIMIT of them.
      await vi.advanceTimersByTimeAsync(HOST_RESTART_WINDOW_MS / 2)
    }
    expect(h.hosts).toHaveLength(HOST_RESTART_LIMIT + 3)
  })

  it('tries again when a restarted host fails its start, within the same limit', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const h = harness()
    const client = await started(h)
    h.hosts[0]!.exit(1)
    for (let restart = 1; restart <= HOST_RESTART_LIMIT; restart++) {
      await vi.advanceTimersByTimeAsync(HOST_RESTART_DELAY_MS)
      expect(h.hosts).toHaveLength(restart + 1)
      h.hosts.at(-1)!.send({ kind: 'start-failed', reason: 'listen EADDRINUSE' })
      await vi.advanceTimersByTimeAsync(0)
      expect(h.hosts.at(-1)!.killed).toBe(1)
      h.hosts.at(-1)!.exit(1)
    }
    await vi.advanceTimersByTimeAsync(HOST_RESTART_WINDOW_MS)
    expect(h.hosts).toHaveLength(HOST_RESTART_LIMIT + 1)
    expect(client.isUp()).toBe(false)
    expect(client.connection()).toBe('stopped')
  })

  it('is down, not stopped, while a restart may still follow', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const h = harness()
    const client = await started(h)
    h.hosts[0]!.exit(1)
    for (let restart = 1; restart < HOST_RESTART_LIMIT; restart++) {
      await vi.advanceTimersByTimeAsync(HOST_RESTART_DELAY_MS)
      h.hosts.at(-1)!.exit(1)
      expect(client.connection()).toBe('down')
    }
  })

  it('does not restart while the app quits, and is not stopped for good then', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const h = harness()
    const client = await started(h)
    h.quit()
    h.hosts[0]!.exit(1)
    await vi.advanceTimersByTimeAsync(HOST_RESTART_WINDOW_MS)
    expect(h.hosts).toHaveLength(1)
    expect(client.connection()).toBe('down')
  })

  it('cancels a pending restart when the quit begins during the delay', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const h = harness()
    const client = await started(h)
    h.hosts[0]!.exit(1)
    await client.stop()
    await vi.advanceTimersByTimeAsync(HOST_RESTART_WINDOW_MS)
    expect(h.hosts).toHaveLength(1)
  })
})

describe('startDaemonClient: the diagnostics', () => {
  it('hands on every diagnostic event of the host, and keeps the last hook and the last scan', async () => {
    const onDiagnostic = vi.fn()
    const h = harness({ onDiagnostic })
    const client = await started(h)
    expect(client.lastHookAt()).toBeUndefined()
    expect(client.lastScanAt()).toBeUndefined()

    h.hosts[0]!.send({ kind: 'diagnostic', event: { kind: 'closed', reason: 'tool-ran' } })
    h.hosts[0]!.send({ kind: 'last-hook', at: 1_700_000_001_000 })
    h.hosts[0]!.send({ kind: 'update', update: { kind: 'tick', at: 1_700_000_003_000 } })
    expect(onDiagnostic.mock.calls).toEqual([[{ kind: 'closed', reason: 'tool-ran' }]])
    expect(client.lastHookAt()).toBe(1_700_000_001_000)
    expect(client.lastScanAt()).toBe(1_700_000_003_000)
  })

  it('counts every request a lost host held as closed by the loss, and every restart', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const onDiagnostic = vi.fn()
    const h = harness({ onDiagnostic })
    const client = await started(h)
    const held = HELD.decisions[0]!
    h.hosts[0]!.send({ kind: 'update', update: { kind: 'state', state: { ...HELD, decisions: [held, { ...held, id: 'r2' }] } } })
    expect(client.restarts()).toBe(0)

    h.hosts[0]!.exit(1)
    expect(onDiagnostic.mock.calls).toEqual([
      [{ kind: 'closed', reason: 'host-lost' }],
      [{ kind: 'closed', reason: 'host-lost' }],
    ])
    await vi.advanceTimersByTimeAsync(HOST_RESTART_DELAY_MS)
    expect(client.restarts()).toBe(1)
  })
})

describe('startDaemonClient: the stop', () => {
  it('sends stop and resolves on stopped; the end that follows restarts nothing', async () => {
    vi.useFakeTimers()
    const h = harness()
    const client = await started(h)
    const connection: DaemonConnection[] = []
    client.onConnection((next) => connection.push(next))
    let done = false
    void client.stop().then(() => (done = true))
    expect(lastPosted(h.hosts[0]!, 'stop')).toEqual({ kind: 'stop' })
    expect(client.isUp()).toBe(false)
    expect(connection).toEqual(['down'])
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(false)
    h.hosts[0]!.send({ kind: 'stopped' })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(true)
    h.hosts[0]!.exit(0)
    await vi.advanceTimersByTimeAsync(HOST_RESTART_WINDOW_MS)
    expect(h.hosts).toHaveLength(1)
  })

  it('resolves the stop when the host ends without answering, and kill ends the host', async () => {
    const h = harness()
    const client = await started(h)
    const stopping = client.stop()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    client.kill()
    expect(h.hosts[0]!.killed).toBe(1)
    h.hosts[0]!.exit(1)
    await expect(stopping).resolves.toBeUndefined()
  })
})
