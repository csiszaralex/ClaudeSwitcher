import { describe, expect, it } from 'vitest'
import { readTickAt, sanitizeState } from './state-message.js'
import { parsedForm, parsedLink, parsedPayload } from '@claudeswitcher/core/testing'

/** A pending decision as the daemon sends it: the real payload parsed, with the broker's fields. */
function decisionFrom(name: string): Record<string, unknown> {
  return { ...parsedPayload(name), id: `id-${name}`, createdAt: 1, released: false }
}

/** The sessions the sanitizer keeps of a state payload, or `undefined` when it rejects the payload. */
function sessionsOf(payload: unknown): unknown[] | undefined {
  return sanitizeState(payload)?.sessions
}

describe('sanitizeState sessions', () => {
  it('drops a malformed session instead of handing it to the renderer', () => {
    // Without this App would throw on `view.sessionId`, and the ErrorBoundary would show an error
    // text instead of the list until a state without the bad element arrives.
    const payload = { sessions: [null, { sessionId: 'a' }, 'nope', {}] }
    expect(sessionsOf(payload)).toEqual([{ sessionId: 'a' }])
  })

  it('keeps a session carrying stoppedAt, and drops one whose stoppedAt is not a number', () => {
    // The status marker shows "just finished" from it (session-marker.ts `statusMarker`); the field
    // must keep the number type `SessionView` declares.
    const payload = {
      sessions: [{ sessionId: 'a', stoppedAt: 5_000 }, { sessionId: 'b', stoppedAt: 'tegnap' }, { sessionId: 'c' }],
    }
    expect(sessionsOf(payload)).toEqual([{ sessionId: 'a', stoppedAt: 5_000 }, { sessionId: 'c' }])
  })

  it('keeps a session with a string pipe and well-formed senders, and drops one whose pipe or senders are malformed', () => {
    // An invented pipe in the measured shape (design doc "Cross-session messages").
    const pipe = String.raw`\\.\pipe\LOCAL\cc-msg-0a1b2c3d4e5f60718293a4b5c6d7e8f9`
    const good = { sessionId: 'a', messagingSocketPath: pipe, activity: { promptedBy: [{ pipe, name: 'Orchestrator' }, { pipe }] } }
    const payload = {
      sessions: [
        good,
        { sessionId: 'b', messagingSocketPath: 42 },
        { sessionId: 'c', activity: { promptedBy: 'Orchestrator' } },
        { sessionId: 'd', activity: { promptedBy: [{ name: 'no pipe' }] } },
        { sessionId: 'e', activity: { promptedBy: [{ pipe, name: 7 }] } },
        { sessionId: 'f', activity: {} },
      ],
    }
    expect(sessionsOf(payload)).toEqual([good, { sessionId: 'f', activity: {} }])
  })

  it('keeps a session with a finite time of its buried answer, and drops one with anything else', () => {
    const good = { sessionId: 'a', activity: { buriedAnswerAt: 5 } }
    const bad = ['5', null, Number.NaN].map((buriedAnswerAt, index) => ({ sessionId: `b${String(index)}`, activity: { buriedAnswerAt } }))
    expect(sessionsOf({ sessions: [good, ...bad] })).toEqual([good])
  })

  it('keeps a session with a string model and effort, and drops one whose model or effort is not a string', () => {
    const good = { sessionId: 'a', activity: { model: 'claude-opus-5-5', effort: 'medium' } }
    const onlyModel = { sessionId: 'b', activity: { model: 'claude-opus-5-5' } }
    const payload = {
      sessions: [
        good,
        onlyModel,
        { sessionId: 'c', activity: { model: 5 } },
        { sessionId: 'd', activity: { model: 'claude-opus-5-5', effort: { level: 'high' } } },
        { sessionId: 'e', activity: { effort: null } },
      ],
    }
    expect(sessionsOf(payload)).toEqual([good, onlyModel])
  })

  it('keeps a session carrying an entrypoint string, and drops one whose entrypoint is not a string', () => {
    // Optional in `SessionView` (it comes from the registry record when there is one). If present it must be a string.
    const payload = {
      sessions: [
        { sessionId: 'a', entrypoint: 'claude-vscode' },
        { sessionId: 'b', entrypoint: 42 },
        { sessionId: 'c', entrypoint: null },
        { sessionId: 'd' },
      ],
    }
    expect(sessionsOf(payload)).toEqual([
      { sessionId: 'a', entrypoint: 'claude-vscode' },
      { sessionId: 'd' },
    ])
  })

  it('keeps a session carrying well-formed subagents, and drops one whose subagents are malformed', () => {
    // Optional in `SessionView` (present only with an active subagent). If present, every element
    // must have the shape the row reads.
    const good = { agentId: 'a1', agentType: 'general-purpose', description: 'd', runningTool: 'Grep', toolDetail: 'x', updatedAt: 5 }
    const bare = { agentId: 'a2', updatedAt: 6 }
    const payload = {
      sessions: [
        { sessionId: 'a', subagents: [good, bare] },
        { sessionId: 'b', subagents: 'sok' },
        { sessionId: 'c', subagents: [null] },
        { sessionId: 'd', subagents: [{ ...good, agentId: 7 }] },
        { sessionId: 'e', subagents: [{ ...good, updatedAt: 'most' }] },
        { sessionId: 'f', subagents: [{ ...good, runningTool: 3 }] },
        { sessionId: 'g', subagents: [{ ...good, toolDetail: {} }] },
        { sessionId: 'h', subagents: [{ ...good, description: null }] },
        { sessionId: 'i', subagents: [{ ...good, agentType: false }] },
        { sessionId: 'j', subagents: [] },
        { sessionId: 'k' },
      ],
    }
    expect(sessionsOf(payload)).toEqual([
      { sessionId: 'a', subagents: [good, bare] },
      { sessionId: 'j', subagents: [] },
      { sessionId: 'k' },
    ])
  })

  it('keeps a session carrying well-formed background tasks, and drops one whose task list is malformed', () => {
    // Optional in `SessionView` (present only while one runs). If present, every element must have
    // the shape the tag and the details view read.
    const bash = { taskId: 'k3v9q2xw7', kind: 'bash', command: 'node server.js --port 4321', startedAt: 5, outputFile: String.raw`C:\t\tasks\k3v9q2xw7.output` }
    const cut = { taskId: 'p0w3rsh3l', kind: 'powershell', command: 'Get-Date', commandCut: true, startedAt: 6 }
    const agent = { taskId: 'a1b2c3d4e5f607182', kind: 'agent', command: 'Átnézi a kódot', startedAt: 7 }
    const moved = { taskId: 'm0v3d8b2q', kind: 'bash', command: 'pnpm build', startedAt: 8, moved: true }
    const payload = {
      sessions: [
        { sessionId: 'a', backgroundTasks: [bash, cut, agent, moved] },
        { sessionId: 'b', backgroundTasks: 'sok' },
        { sessionId: 'c', backgroundTasks: [null] },
        { sessionId: 'd', backgroundTasks: [{ ...bash, taskId: 7 }] },
        { sessionId: 'e', backgroundTasks: [{ ...bash, kind: 'monitor' }] },
        { sessionId: 'f', backgroundTasks: [{ ...bash, command: undefined }] },
        { sessionId: 'g', backgroundTasks: [{ ...bash, startedAt: 'most' }] },
        { sessionId: 'h', backgroundTasks: [{ ...bash, startedAt: Number.NaN }] },
        { sessionId: 'i', backgroundTasks: [{ ...bash, commandCut: false }] },
        { sessionId: 'j', backgroundTasks: [{ ...bash, outputFile: 3 }] },
        { sessionId: 'k', backgroundTasks: [] },
        { sessionId: 'l' },
        { sessionId: 'm', backgroundTasks: [{ ...moved, moved: false }] },
      ],
    }
    expect(sessionsOf(payload)).toEqual([
      { sessionId: 'a', backgroundTasks: [bash, cut, agent, moved] },
      { sessionId: 'k', backgroundTasks: [] },
      { sessionId: 'l' },
    ])
  })
})

describe('sanitizeState', () => {
  it('rejects a payload whose containers are the wrong type', () => {
    expect(sanitizeState({ sessions: 'no' })).toBeUndefined()
    expect(sanitizeState(undefined)).toBeUndefined()
  })

  it('never throws, whatever it is handed', () => {
    for (const garbage of [null, 42, 'text', [], { sessions: [undefined] }]) {
      expect(() => sanitizeState(garbage)).not.toThrow()
    }
  })

  it('keeps a well-formed decision and drops the malformed ones', () => {
    // A bad element would throw a render error in the panel, and an ErrorBoundary would replace it
    // with an error text: here it silently drops out.
    const good = decisionFrom('permissionRequest_askMulti')
    const clean = sanitizeState({
      sessions: [],
      decisions: [
        good,
        null,
        { ...good, id: 7 },
        { ...good, kind: 'other' },
        { ...good, questions: [{ question: 'q' }] },
        { ...good, suggestedRules: [{}] },
      ],
    })
    expect(clean?.decisions).toEqual([good])
  })

  it('keeps a decision carrying a description, and drops one whose description is not a string', () => {
    // The panel renders the description as text; an object would throw there.
    const good = decisionFrom('permissionRequest_bash')
    expect(good['description']).toBe('Write spike-a to a.txt')
    const clean = sanitizeState({
      sessions: [],
      decisions: [good, { ...good, id: 'x', description: { text: 'nope' } }],
    })
    expect(clean?.decisions).toEqual([good])
  })

  it('keeps a decision with a permission mode, and drops one whose mode or cwd is not a string', () => {
    // The panel renders both as text; an object would throw there.
    const good = decisionFrom('permissionRequest_askMulti')
    expect(good['permissionMode']).toBe('acceptEdits')
    const clean = sanitizeState({
      sessions: [],
      decisions: [good, { ...good, id: 'm', permissionMode: { mode: 'x' } }, { ...good, id: 'c', cwd: 7 }],
    })
    expect(clean?.decisions).toEqual([good])
  })

  it('keeps a link request with its address and host, and drops one without them', () => {
    // The panel renders the host; a link request without one would have nothing to say where it leads.
    const good = { ...parsedLink(), id: 'l', createdAt: 1, released: false }
    const clean = sanitizeState({
      sessions: [],
      decisions: [good, { ...good, id: 'a', link: undefined }, { ...good, id: 'b', link: { url: good.link?.url } }, { ...good, id: 'c', link: { host: 'x' } }],
    })
    expect(clean?.decisions).toEqual([good])
  })

  it('keeps a form request with its fields, and drops one whose fields the form could not render', () => {
    const good = { ...parsedForm(), id: 'f', createdAt: 1, released: false }
    const clean = sanitizeState({
      sessions: [],
      decisions: [good, { ...good, id: 'a', fields: undefined }, { ...good, id: 'b', fields: [{ key: 'x' }] }],
    })
    expect(clean?.decisions).toEqual([good])
  })

  it('keeps an unreadable decision, and drops one whose readable flag is missing or not a boolean', () => {
    // From it the panel decides whether to offer allowing; a missing flag must not count as readable.
    const good = decisionFrom('permissionRequest_bash')
    expect(good['readable']).toBe(true)
    const blind = { ...good, id: 'blind', readable: false }
    const missing: Record<string, unknown> = { ...good, id: 'missing' }
    delete missing['readable']
    const clean = sanitizeState({
      sessions: [],
      decisions: [good, blind, missing, { ...good, id: 'text', readable: 'yes' }],
    })
    expect(clean?.decisions).toEqual([good, blind])
  })

  it('drops a field it does not know, such as the retired rateLimits', () => {
    expect(sanitizeState({ sessions: [], rateLimits: { five_hour: null }, decisions: [] })).toEqual({
      sessions: [],
      decisions: [],
    })
  })

  it('rejects an array where an object is expected, even one carrying the right named fields', () => {
    // A deliberate change: the renderer's former `isObject` accepted an array too, the other guards
    // did not. Such an array cannot come from JSON, but the IPC path gives `unknown`, and the guard
    // should be the same everywhere.
    const arraySession = Object.assign([], { sessionId: 'array' })
    const arrayDecision = Object.assign([], decisionFrom('permissionRequest_bash'))
    const clean = sanitizeState({ sessions: [arraySession, { sessionId: 'a' }], decisions: [arrayDecision] })
    expect(clean?.sessions).toEqual([{ sessionId: 'a' }])
    expect(clean?.decisions).toEqual([])
    expect(sanitizeState(Object.assign([], { sessions: [] }))).toBeUndefined()
  })

  it('defaults decisions to an empty list when the payload omits them', () => {
    expect(sanitizeState({ sessions: [] })?.decisions).toEqual([])
  })
})

describe('readTickAt', () => {
  it('reads the time of a heartbeat', () => {
    expect(readTickAt(1_700_000_000_000)).toBe(1_700_000_000_000)
  })

  it('gives undefined for anything that is not a finite number', () => {
    for (const raw of [undefined, null, '1700000000000', Number.NaN, Number.POSITIVE_INFINITY, {}, [1]]) {
      expect(readTickAt(raw)).toBeUndefined()
    }
  })
})

describe('sanitizeState usage', () => {
  /** Invented reset times (epoch ms) and the report's arrival. */
  const FIVE = { usedPercentage: 7, resetsAt: 1_893_456_000_000 }
  const WEEK = { usedPercentage: 1.5, resetsAt: 1_894_060_800_000 }
  const REPORTED_AT = 1_893_450_000_000

  it('keeps a well-formed usage with both windows or with one', () => {
    const both = { fiveHour: FIVE, sevenDay: WEEK, reportedAt: REPORTED_AT, staleAfterMs: 600_000 }
    expect(sanitizeState({ sessions: [], decisions: [], usage: both })?.usage).toEqual(both)
    expect(sanitizeState({ sessions: [], decisions: [], usage: { sevenDay: WEEK, reportedAt: REPORTED_AT, staleAfterMs: 600_000 } })?.usage).toEqual({
      sevenDay: WEEK,
      reportedAt: REPORTED_AT, staleAfterMs: 600_000,
    })
  })

  it('has no usage key when the daemon sent none', () => {
    expect('usage' in sanitizeState({ sessions: [], decisions: [] })!).toBe(false)
  })

  it('drops a malformed window, and the usage without a window or a valid time, but never the sessions', () => {
    const sessions = [{ sessionId: 'a' }]
    expect(sanitizeState({ sessions, usage: { fiveHour: { usedPercentage: '7', resetsAt: 1 }, sevenDay: WEEK, reportedAt: REPORTED_AT, staleAfterMs: 600_000 } })?.usage).toEqual({
      sevenDay: WEEK,
      reportedAt: REPORTED_AT, staleAfterMs: 600_000,
    })
    for (const usage of [
      { fiveHour: { usedPercentage: 7 }, reportedAt: REPORTED_AT, staleAfterMs: 600_000 },
      { fiveHour: FIVE },
      { fiveHour: FIVE, reportedAt: Number.NaN },
      { reportedAt: REPORTED_AT, staleAfterMs: 600_000 },
      'usage',
      null,
    ]) {
      const clean = sanitizeState({ sessions, usage })
      expect(clean?.usage).toBeUndefined()
      expect(clean?.sessions).toEqual(sessions)
    }
  })
})
