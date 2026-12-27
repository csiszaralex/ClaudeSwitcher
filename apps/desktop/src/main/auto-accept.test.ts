import { hookPath, type UserDecision } from '@claudeswitcher/core'
import { fakeProbe, hookPayload, tempDir, writeSessionRecord } from '@claudeswitcher/core/testing'
import { startDaemon, type Daemon, type PendingDecisionView } from '@claudeswitcher/daemon'
import { afterEach, describe, expect, it } from 'vitest'
import { createHostAutoDecider } from '../daemon-host/host.js'
import { ALLOW_COUNT_GONE_AFTER_MS, createAllowCount } from './allow-count.js'
import { createAutoAccept, type ModeDaemon, type ModeState } from './auto-accept.js'
import { createNotifier } from './notifier.js'
import { trayState } from './tray-state.js'

// Invented session ids in the registry's UUID shape.
const ALPHA = '6f1c2a3e-0000-4000-8000-0000000000a1'
const BETA = '6f1c2a3e-0000-4000-8000-0000000000a2'

type Request = ModeState['decisions'][number]

/** A held, readable command request of the session with an invented command. */
function command(id: string, sessionId: string, overrides: Partial<Request> = {}): Request {
  return { id, sessionId, toolName: 'Bash', kind: 'tool', readable: true, released: false, toolInput: { command: 'pnpm test' }, ...overrides }
}

/** A fake daemon: its state, and a `decide` that closes a held request as the broker does, answered as the host client answers. */
function fakeDaemon(sessions: string[], decisions: Request[]): ModeDaemon & { decided: [string, UserDecision][] } {
  const state = { sessions: sessions.map((sessionId) => ({ sessionId })), decisions: [...decisions] }
  const decided: [string, UserDecision][] = []
  return {
    decided,
    state: () => ({ sessions: [...state.sessions], decisions: [...state.decisions] }),
    decide: (id, decision) => {
      const index = state.decisions.findIndex((request) => request.id === id)
      const request = state.decisions[index]
      if (request === undefined) return Promise.resolve({ ok: false, code: 'request-closed', reason: 'closed' })
      if (request.released) return Promise.resolve({ ok: false, code: 'request-released', reason: 'released' })
      state.decisions.splice(index, 1)
      decided.push([id, decision])
      return Promise.resolve({ ok: true })
    },
  }
}

/**
 * The main side (`createAutoAccept`) wired to the host side (`createHostAutoDecider`) as the app
 * wires them: the set goes to the host through `onSessions` (in the app over the host's port), and
 * every outcome back to `decided`. The mode's sessions and counts are read from the shared counter
 * it is given (`counts.entries()`), as the overlay's push reads them.
 */
function setup() {
  const lines: string[] = []
  const sets: string[][] = []
  let changes = 0
  // As `main/index.ts` routes them: only the mode's own outcomes reach it.
  const host = createHostAutoDecider((outcome) => {
    if (outcome.source === 'auto-accept') mode.decided(outcome)
  })
  const counts = createAllowCount()
  const mode = createAutoAccept({
    counts,
    log: (line) => lines.push(line),
    onChange: () => {
      changes += 1
    },
    onSessions: (sessionIds) => {
      sets.push(sessionIds)
      host.setSessions(sessionIds)
    },
  })
  return { mode, counts, host, lines, sets, changes: () => changes }
}

type Setup = ReturnType<typeof setup>

/** Asks the host's decider about a new request as the broker does, and tells it the outcome it gets. */
function arrive({ host }: Setup, request: Request): UserDecision | undefined {
  const view = request as unknown as PendingDecisionView
  const decision = host.decider.decisionFor(view, undefined)
  if (decision !== undefined) host.decider.decided(view, { ok: true })
  return decision
}

describe('createAutoAccept: switching on and off', () => {
  it('turns on for a listed session, allows its waiting request, and counts it', async () => {
    const { mode, counts, changes } = setup()
    const daemon = fakeDaemon([ALPHA], [command('r1', ALPHA), command('r2', BETA)])
    expect(await mode.set(ALPHA, true, daemon)).toBe(true)
    expect(daemon.decided).toEqual([['r1', { type: 'allow' }]])
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 1 }])
    expect(changes()).toBe(1)
  })

  it('hands the host the new set before it allows the waiting requests', async () => {
    const t = setup()
    const order: string[] = []
    const daemon = fakeDaemon([ALPHA], [command('r1', ALPHA)])
    const decide = daemon.decide
    const tracked: ModeDaemon = {
      state: daemon.state,
      decide: (id, decision) => {
        order.push(`decide ${id}`)
        return decide(id, decision)
      },
    }
    const host = t.host.setSessions
    t.host.setSessions = (sessionIds) => {
      order.push(`set ${sessionIds.join(',')}`)
      host(sessionIds)
    }
    // The wiring of `setup` calls the host through the property, so the spy above sees it.
    await t.mode.set(ALPHA, true, tracked)
    expect(order).toEqual([`set ${ALPHA}`, 'decide r1'])
  })

  it('leaves the waiting requests it never takes: sandbox off, a question, a plan, unreadable, released', async () => {
    const { mode, counts } = setup()
    const waiting = [
      command('sandbox', ALPHA, { toolInput: { command: 'pnpm test', dangerouslyDisableSandbox: true } }),
      command('question', ALPHA, { kind: 'question' }),
      command('plan', ALPHA, { kind: 'plan' }),
      command('unreadable', ALPHA, { readable: false }),
      command('released', ALPHA, { released: true }),
    ]
    const daemon = fakeDaemon([ALPHA], waiting)
    await mode.set(ALPHA, true, daemon)
    expect(daemon.decided).toEqual([])
    expect(daemon.state().decisions).toHaveLength(waiting.length)
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0 }])
  })

  it('does not count a waiting request whose allow the daemon refused', async () => {
    const { mode, counts } = setup()
    const refusing: ModeDaemon = {
      state: () => ({ sessions: [{ sessionId: ALPHA }], decisions: [command('r1', ALPHA)] }),
      decide: () => Promise.resolve({ ok: false, code: 'host-not-running', reason: 'The daemon is not running now.' }),
    }
    await mode.set(ALPHA, true, refusing)
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0 }])
  })

  it('turns on for a session the daemon knows only by a pending request, but not for an unknown one', async () => {
    const { mode, counts, sets } = setup()
    expect(await mode.set(BETA, true, fakeDaemon([ALPHA], []))).toBe(false)
    expect(counts.entries()).toEqual([])
    expect(sets).toEqual([])
    expect(await mode.set(BETA, true, fakeDaemon([ALPHA], [command('r1', BETA)]))).toBe(true)
    expect(counts.entries()).toEqual([{ sessionId: BETA, allowed: 1 }])
  })

  it('is idempotent both ways, off forgets the count, and the host gets every change of the set', async () => {
    const t = setup()
    const { mode, counts, changes, sets } = t
    const daemon = fakeDaemon([ALPHA, BETA], [])
    expect(await mode.set(ALPHA, true, daemon)).toBe(true)
    expect(await mode.set(ALPHA, true, daemon)).toBe(false)
    expect(await mode.set(BETA, true, daemon)).toBe(true)
    arrive(t, command('r1', ALPHA))
    expect(await mode.set(ALPHA, false, daemon)).toBe(true)
    expect(await mode.set(ALPHA, false, daemon)).toBe(false)
    expect(counts.entries()).toEqual([{ sessionId: BETA, allowed: 0 }])
    expect(await mode.set(ALPHA, true, daemon)).toBe(true)
    expect(counts.entries()).toEqual([
      { sessionId: BETA, allowed: 0 },
      { sessionId: ALPHA, allowed: 0 },
    ])
    expect(sets).toEqual([[ALPHA], [ALPHA, BETA], [BETA], [BETA, ALPHA]])
    expect(changes()).toBe(5)
  })
})

describe('createAutoAccept with the host decider', () => {
  it('allows a new request of a session in the mode, with the plain allow, and counts and logs it', async () => {
    const t = setup()
    await t.mode.set(ALPHA, true, fakeDaemon([ALPHA], []))
    expect(arrive(t, command('r1', ALPHA))).toEqual({ type: 'allow' })
    expect(arrive(t, command('r2', ALPHA, { kind: 'edit', toolName: 'Write' }))).toEqual({ type: 'allow' })
    expect(t.counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 2 }])
    expect(t.lines.at(-1)).toBe(`[claudeswitcher] auto-accept: allowed Write of session ${ALPHA} (2 since the last own prompt)`)
  })

  it('never logs the command', async () => {
    const t = setup()
    await t.mode.set(ALPHA, true, fakeDaemon([ALPHA], []))
    arrive(t, command('r1', ALPHA, { toolInput: { command: 'echo invented-secret' } }))
    for (const line of t.lines) expect(line).not.toContain('invented-secret')
  })

  it('takes nothing of a session not in the mode', async () => {
    const t = setup()
    await t.mode.set(ALPHA, true, fakeDaemon([ALPHA, BETA], []))
    expect(arrive(t, command('r1', BETA))).toBeUndefined()
    expect(t.counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0 }])
  })

  it('takes nothing once the session is off again', async () => {
    const t = setup()
    const daemon = fakeDaemon([ALPHA], [])
    await t.mode.set(ALPHA, true, daemon)
    await t.mode.set(ALPHA, false, daemon)
    expect(arrive(t, command('r1', ALPHA))).toBeUndefined()
  })

  it('takes no released request and no command that turns off the sandbox', async () => {
    const t = setup()
    await t.mode.set(ALPHA, true, fakeDaemon([ALPHA], []))
    expect(arrive(t, command('r1', ALPHA, { released: true }))).toBeUndefined()
    expect(arrive(t, command('r2', ALPHA, { toolInput: { command: 'ls', dangerouslyDisableSandbox: true } }))).toBeUndefined()
    expect(t.counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0 }])
  })

  it('does not count a refused allow, and logs its reason', async () => {
    const t = setup()
    await t.mode.set(ALPHA, true, fakeDaemon([ALPHA], []))
    const closed = { ok: false, code: 'request-closed', reason: 'closed' } as const
    const view = command('r1', ALPHA) as unknown as PendingDecisionView
    expect(t.host.decider.decisionFor(view, undefined)).toEqual({ type: 'allow' })
    t.host.decider.decided(view, closed)
    expect(t.counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0 }])
    expect(t.changes()).toBe(1)
    expect(t.lines.at(-1)).toBe(`[claudeswitcher] auto-accept: the allow of Bash of session ${ALPHA} was refused: closed`)
  })

  it('logs, but does not count, an allow for a session that left the mode while the set was on its way', async () => {
    const t = setup()
    await t.mode.set(ALPHA, true, fakeDaemon([ALPHA], []))
    await t.mode.set(ALPHA, false, fakeDaemon([ALPHA], []))
    t.mode.decided({ sessionId: ALPHA, toolName: 'Bash', result: { ok: true }, source: 'auto-accept' })
    expect(t.counts.entries()).toEqual([])
    expect(t.lines.at(-1)).toBe(`[claudeswitcher] auto-accept: allowed Bash of session ${ALPHA}, which had left the mode meanwhile`)
  })
})

describe('createAutoAccept: the count since the last own prompt', () => {
  /** The state with ALPHA listed and its last own prompt at `promptAt` (invented times). */
  const prompted = (promptAt: number | undefined): ModeState => ({
    sessions: [{ sessionId: ALPHA, activity: promptAt === undefined ? {} : { lastOwnPromptAt: promptAt } }],
    decisions: [],
  })
  /** A fake daemon whose ALPHA shows its last own prompt at `promptAt`. */
  const daemonAt = (promptAt: number | undefined): ModeDaemon => ({
    state: () => prompted(promptAt),
    decide: () => Promise.resolve({ ok: true }),
  })

  it('starts again at 0 on a new own prompt, and pushes it', async () => {
    const t = setup()
    const { mode, counts, changes, lines } = t
    await mode.set(ALPHA, true, daemonAt(1_000))
    arrive(t, command('r1', ALPHA))
    arrive(t, command('r2', ALPHA))
    const before = changes()
    expect(mode.observe(prompted(2_000), 5_000)).toBe(false)
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0 }])
    expect(changes()).toBe(before + 1)
    expect(lines.at(-1)).toBe(`[claudeswitcher] auto-accept: a new own prompt of session ${ALPHA}; the count starts again`)
    // The same prompt again resets nothing; the count goes on from 0.
    arrive(t, command('r3', ALPHA))
    mode.observe(prompted(2_000), 6_000)
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 1 }])
  })

  it('keeps the count for the prompt it started at, an older one or none', async () => {
    const t = setup()
    const { mode, counts, changes } = t
    await mode.set(ALPHA, true, daemonAt(1_000))
    arrive(t, command('r1', ALPHA))
    const before = changes()
    mode.observe(prompted(1_000), 5_000)
    mode.observe(prompted(500), 6_000)
    mode.observe(prompted(undefined), 7_000)
    mode.observe({ sessions: [{ sessionId: ALPHA }], decisions: [] }, 8_000)
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 1 }])
    expect(changes()).toBe(before)
  })

  it('resets on the first own prompt it sees when the session showed none at switch-on', async () => {
    const t = setup()
    await t.mode.set(ALPHA, true, daemonAt(undefined))
    arrive(t, command('r1', ALPHA))
    t.mode.observe(prompted(3_000), 5_000)
    expect(t.counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0 }])
  })

  it('pushes nothing for a new prompt while the count is 0, and a session not in the mode has none', async () => {
    const t = setup()
    const { mode, counts, changes } = t
    await mode.set(ALPHA, true, daemonAt(1_000))
    const before = changes()
    mode.observe(prompted(2_000), 5_000)
    expect(changes()).toBe(before)
    // The new prompt is the count's start now: allowing after it, then seeing it again, keeps the count.
    arrive(t, command('r1', ALPHA))
    mode.observe(prompted(2_000), 6_000)
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 1 }])
    await mode.set(ALPHA, false, daemonAt(2_000))
    mode.observe(prompted(9_000), 7_000)
    expect(counts.entries()).toEqual([])
  })
})

describe('createAutoAccept: a session that leaves the state', () => {
  it('drops it after ALLOW_COUNT_GONE_AFTER_MS without a break, and not before, and tells the host', async () => {
    const { mode, counts, changes, sets } = setup()
    await mode.set(ALPHA, true, fakeDaemon([ALPHA], []))
    const without: ModeState = { sessions: [{ sessionId: BETA }], decisions: [] }
    expect(mode.observe(without, 0)).toBe(false)
    expect(mode.observe(without, ALLOW_COUNT_GONE_AFTER_MS - 1)).toBe(false)
    expect(counts.entries()).toHaveLength(1)
    expect(mode.observe(without, ALLOW_COUNT_GONE_AFTER_MS)).toBe(true)
    expect(counts.entries()).toEqual([])
    expect(changes()).toBe(2)
    expect(sets).toEqual([[ALPHA], []])
  })

  it('keeps a session that comes back, or that has a pending request, and restarts on an empty list', async () => {
    const { mode, counts } = setup()
    await mode.set(ALPHA, true, fakeDaemon([ALPHA], []))
    const without: ModeState = { sessions: [{ sessionId: BETA }], decisions: [] }
    mode.observe(without, 0)
    mode.observe({ sessions: [{ sessionId: BETA }], decisions: [command('r1', ALPHA)] }, 1)
    expect(mode.observe(without, ALLOW_COUNT_GONE_AFTER_MS)).toBe(false)
    mode.observe({ sessions: [], decisions: [] }, ALLOW_COUNT_GONE_AFTER_MS + 1)
    expect(mode.observe(without, 2 * ALLOW_COUNT_GONE_AFTER_MS)).toBe(false)
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0 }])
  })
})

describe('createAutoAccept with the real daemon: an allowed request never notifies or colours the tray', () => {
  let running: Daemon | undefined
  afterEach(async () => {
    await running?.stop()
    running = undefined
  })

  /**
   * Posts a permission request of the fixture's session (`sid-100`) and returns the hook's answer:
   * its JSON, or `undefined` for the empty 200 of "no decision" (the release on the daemon's stop).
   */
  async function request(daemon: Daemon, body: Record<string, unknown>): Promise<unknown> {
    const res = await fetch(`http://127.0.0.1:${String(daemon.port)}${hookPath('permission-request')}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.token}` },
      body: JSON.stringify({ ...body, session_id: 'sid-100' }),
    })
    const text = await res.text()
    return text === '' ? undefined : (JSON.parse(text) as unknown)
  }

  it('answers it before the state, the notifier or the tray can see it; a request it does not take notifies as before', async () => {
    const claudeDir = await tempDir('cs-auto-accept-')
    await writeSessionRecord(claudeDir)
    const t = setup()
    const { mode, counts } = t
    // The host's decider in the daemon, as `daemon-host/host.ts` passes it; main's side reads the
    // daemon's state and decides through it, as through the host client.
    running = await startDaemon({ claudeDir, probe: fakeProbe(), pollMs: 0, autoDecider: t.host.decider })
    const daemon = running
    await daemon.refresh()
    const client: ModeDaemon = { state: () => daemon.state(), decide: (id, decision) => Promise.resolve(daemon.decide(id, decision)) }
    expect(await mode.set('sid-100', true, client)).toBe(true)

    const notifier = createNotifier(0)
    const tick = () => {
      const state = daemon.state()
      const notices = notifier.observe({
        state,
        settings: { notifyOnRequest: true, notifyOnFinish: true },
        overlayVisible: false,
        excluded: new Set(),
        now: Date.now(),
      })
      const tray = trayState({ ...state, acknowledged: new Map(), excluded: new Set(), muted: new Set(), now: Date.now() })
      return { notices, tray }
    }
    tick()

    expect(await request(daemon, hookPayload('permissionRequest_bash'))).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    })
    const after = tick()
    expect(after.notices).toEqual([])
    expect(after.tray.wait).toBe('none')
    expect(after.tray.waitingCount).toBe(0)
    expect(counts.entries()).toEqual([{ sessionId: 'sid-100', allowed: 1 }])

    // A command without the sandbox is not taken: it is held, and notifies and colours as without the mode.
    const bash = hookPayload('permissionRequest_bash')
    const toolInput = { ...(bash['tool_input'] as Record<string, unknown>), dangerouslyDisableSandbox: true }
    const answer = request(daemon, { ...bash, tool_input: toolInput })
    await expect.poll(() => daemon.state().decisions.length).toBe(1)
    const held = tick()
    expect(held.notices.map((notice) => notice.kind)).toEqual(['request'])
    expect(held.tray.wait).toBe('yes-no')
    expect(counts.entries()).toEqual([{ sessionId: 'sid-100', allowed: 1 }])

    // The stop releases it with "no decision".
    await daemon.stop()
    running = undefined
    expect(await answer).toBeUndefined()
  })
})
