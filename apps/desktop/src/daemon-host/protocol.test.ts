import { describe, expect, it } from 'vitest'
import { CLOSE_REASON_ORDER, describeMessage, readDecideResult, readHostToMain, readMainToHost } from './protocol.js'

// Invented values only: a token of the daemon's format is not needed, any string is carried.
const TOKEN = 'invented-token-0000'
const SESSION = '6f1c2a3e-0000-4000-8000-0000000000a1'
/** An invented language with one message. */
const LANGUAGE = { code: 'en', name: 'English', messages: { 'statusLine.sevenDay': 'wk {percent}%' } }
/** Invented app rules. */
const RULES = [{ folder: 'P:\\proj\\alpha', rules: ['Bash(git commit *)'] }]
/** An invented kept finish and running id. */
const FINISHES = [{ sessionId: SESSION, stoppedAt: 1_796_625_600_000 }]
const RUNNING = ['6f1c2a3e-0000-4000-8000-0000000000a2']

describe('readMainToHost', () => {
  it('reads every valid message', () => {
    const start = {
      kind: 'start',
      claudeDir: 'p:\\home\\.claude',
      port: 47821,
      token: TOKEN,
      autoAccept: [SESSION],
      appRules: RULES,
      language: LANGUAGE,
      usagePollMs: 300_000,
      finishes: FINISHES,
      running: RUNNING,
    }
    expect(readMainToHost(start)).toEqual(start)
    expect(readMainToHost({ kind: 'refresh', id: 1 })).toEqual({ kind: 'refresh', id: 1 })
    expect(readMainToHost({ kind: 'decide', id: 2, requestId: 'r1', decision: { type: 'allow' } })).toEqual({
      kind: 'decide',
      id: 2,
      requestId: 'r1',
      decision: { type: 'allow' },
    })
    expect(readMainToHost({ kind: 'auto-accept', sessions: [] })).toEqual({ kind: 'auto-accept', sessions: [] })
    expect(readMainToHost({ kind: 'app-rules', projects: RULES })).toEqual({ kind: 'app-rules', projects: RULES })
    expect(readMainToHost({ kind: 'language', language: LANGUAGE })).toEqual({ kind: 'language', language: LANGUAGE })
    expect(readMainToHost({ kind: 'usage-poll', ms: 0 })).toEqual({ kind: 'usage-poll', ms: 0 })
    expect(readMainToHost({ kind: 'stop' })).toEqual({ kind: 'stop' })
  })

  it('copies the arrays, so a later change of the sent value cannot reach the reader', () => {
    const sessions = [SESSION]
    const read = readMainToHost({ kind: 'auto-accept', sessions })
    sessions.push('another')
    expect(read).toEqual({ kind: 'auto-accept', sessions: [SESSION] })
  })

  it('refuses malformed messages', () => {
    const valid = { kind: 'start', claudeDir: 'p:\\home\\.claude', port: 47821, token: TOKEN, autoAccept: [], appRules: [], language: LANGUAGE, usagePollMs: 300_000, finishes: [], running: [] }
    for (const raw of [
      undefined,
      null,
      'start',
      [],
      {},
      { kind: 'unknown' },
      { ...valid, port: -1 },
      { ...valid, port: 70_000 },
      { ...valid, port: 1.5 },
      { ...valid, token: 5 },
      { ...valid, claudeDir: undefined },
      { ...valid, autoAccept: [1] },
      { ...valid, autoAccept: 'x' },
      { ...valid, appRules: undefined },
      { ...valid, appRules: RULES[0] },
      { kind: 'app-rules' },
      { kind: 'app-rules', projects: 'P:\\proj\\alpha' },
      { kind: 'refresh' },
      { kind: 'refresh', id: '1' },
      { kind: 'refresh', id: 1.5 },
      { kind: 'decide', id: 2, requestId: 'r1', decision: { type: 'maybe' } },
      { kind: 'decide', id: 2, requestId: 7, decision: { type: 'allow' } },
      { kind: 'decide', requestId: 'r1', decision: { type: 'allow' } },
      { kind: 'auto-accept', sessions: [null] },
      { ...valid, language: undefined },
      { ...valid, language: { ...LANGUAGE, messages: { key: 5 } } },
      { kind: 'language' },
      { ...valid, usagePollMs: undefined },
      { ...valid, usagePollMs: -1 },
      { kind: 'usage-poll' },
      { kind: 'usage-poll', ms: '5' },
      { kind: 'language', language: { code: 'en', messages: {} } },
    ]) {
      expect(readMainToHost(raw)).toBeUndefined()
    }
  })
})

describe('readMainToHost: the app rules', () => {
  it('drops a bad item of the app rules with a log line, in `start` and in `app-rules`, and keeps the rest', () => {
    const projects = [
      ...RULES,
      { folder: 'proj\\relative', rules: ['Bash(git commit *)'] },
      { folder: 'p:\\proj\\beta', rules: ['Bash(*)', 'Bash(git push *)', 'Bash(curl -u demo:hunter2 "https://example.test" *)'] },
      'P:\\proj\\gamma',
    ]
    const kept = [...RULES, { folder: 'P:\\proj\\beta', rules: ['Bash(git push *)'] }]
    for (const message of [
      { kind: 'start', claudeDir: 'p:\\home\\.claude', port: 47821, token: TOKEN, autoAccept: [], appRules: projects, language: LANGUAGE, usagePollMs: 300_000, finishes: [], running: [] },
      { kind: 'app-rules', projects },
    ]) {
      const lines: string[] = []
      const read = readMainToHost(message, (line) => lines.push(line))
      expect(read?.kind === 'start' ? read.appRules : read?.kind === 'app-rules' ? read.projects : undefined).toEqual(kept)
      expect(lines).toHaveLength(4)
      // The lines name the dropped item only, a rule by its tool name: never the token or a rule's text.
      expect(lines.join('\n')).not.toContain(TOKEN)
      expect(lines.join('\n')).not.toContain('hunter2')
      expect(lines.join('\n')).not.toContain('Bash(')
    }
  })
})

describe('readMainToHost: the kept finishes and running ids', () => {
  const start = { kind: 'start', claudeDir: 'p:\\home\\.claude', port: 47821, token: TOKEN, autoAccept: [], appRules: [], language: LANGUAGE, usagePollMs: 0 }
  const dropped = (index: number): string =>
    `dropped kept finish ${String(index)} of the start: not an object with a non-empty sessionId and a finite stoppedAt`

  it('drops a bad item with a line naming its position, and keeps the start and the rest', () => {
    const lines: string[] = []
    const read = readMainToHost(
      {
        ...start,
        finishes: [...FINISHES, { sessionId: '', stoppedAt: 1 }, { sessionId: SESSION, stoppedAt: Number.NaN }, { sessionId: 5, stoppedAt: 1 }, SESSION, null],
        running: [...RUNNING, '', 7],
      },
      (line) => lines.push(line),
    )
    expect(read).toEqual({ ...start, finishes: FINISHES, running: RUNNING })
    expect(lines).toEqual([
      dropped(1),
      dropped(2),
      dropped(3),
      dropped(4),
      dropped(5),
      'dropped running id 1 of the start: not a non-empty string',
      'dropped running id 2 of the start: not a non-empty string',
    ])
    expect(lines.join('\n')).not.toContain(TOKEN)
  })

  it('keeps a start whose lists are missing or not lists, without them, with a line each', () => {
    for (const lists of [{}, { finishes: 'x', running: { id: SESSION } }]) {
      const lines: string[] = []
      expect(readMainToHost({ ...start, ...lists }, (line) => lines.push(line))).toEqual({ ...start, finishes: [], running: [] })
      expect(lines).toEqual([
        "the start's finishes are not a list; starting without kept finishes",
        "the start's running ids are not a list; starting without them",
      ])
    }
  })

  it('copies each finish with its two fields only', () => {
    const read = readMainToHost({ ...start, finishes: [{ ...FINISHES[0], mark: 'seen' }], running: RUNNING })
    expect(read?.kind === 'start' ? read.finishes : undefined).toEqual(FINISHES)
  })
})

describe('readHostToMain', () => {
  const state = {
    sessions: [{ sessionId: SESSION, name: 'alpha', cwd: 'p:\\proj\\alpha', status: 'idle', activity: {} }],
    decisions: [{ id: 'r1', sessionId: SESSION, toolName: 'Bash' }],
  }

  it('reads every valid message', () => {
    for (const message of [
      { kind: 'started', port: 47821, probe: 'native' },
      { kind: 'started', port: 0, probe: 'powershell' },
      { kind: 'start-failed', reason: 'listen EADDRINUSE' },
      { kind: 'update', update: { kind: 'state', state } },
      { kind: 'update', update: { kind: 'tick', at: 1_700_000_000_000 } },
      { kind: 'refreshed', id: 3 },
      { kind: 'decided', id: 4, result: { ok: true } },
      { kind: 'decided', id: 5, result: { ok: false, code: 'request-closed', reason: 'This request is already closed.' } },
      { kind: 'auto-decided', sessionId: SESSION, toolName: 'Bash', result: { ok: true }, source: 'auto-accept' },
      { kind: 'auto-decided', sessionId: SESSION, toolName: 'Bash', result: { ok: true }, source: 'app-rule', rule: 'Bash(git commit *)' },
      { kind: 'timed', job: 'scan', ms: 12.5 },
      { kind: 'timed', job: 'broadcast', ms: 0.4, chars: 251 },
      { kind: 'log', level: 'warn', text: '[daemon] refresh failed' },
      { kind: 'diagnostic', event: { kind: 'dropped-record' } },
      { kind: 'diagnostic', event: { kind: 'unknown-notification', type: 'brand_new_prompt' } },
      { kind: 'diagnostic', event: { kind: 'version', version: '2.1.330' } },
      { kind: 'diagnostic', event: { kind: 'unacknowledged', sessionId: SESSION, toolName: 'Bash' } },
      ...CLOSE_REASON_ORDER.map((reason) => ({ kind: 'diagnostic', event: { kind: 'closed', reason } })),
      { kind: 'last-hook', at: 1_700_000_000_000 },
      { kind: 'finishes-settled' },
      { kind: 'stopped' },
    ]) {
      expect(readHostToMain(message)).toEqual(message)
    }
  })

  it("keeps only the fields of a diagnostic event's kind", () => {
    expect(readHostToMain({ kind: 'diagnostic', event: { kind: 'dropped-record', file: '100.json' } })).toEqual({
      kind: 'diagnostic',
      event: { kind: 'dropped-record' },
    })
  })

  it('refuses malformed messages', () => {
    for (const raw of [
      undefined,
      42,
      { kind: 'started', port: 47821, probe: 'magic' },
      { kind: 'started', probe: 'native' },
      { kind: 'start-failed' },
      { kind: 'update', update: { kind: 'state', state: { sessions: [] } } },
      { kind: 'update', update: { kind: 'state', state: { sessions: [{}], decisions: [] } } },
      { kind: 'update', update: { kind: 'state', state: { sessions: [], decisions: [{ id: 'r1' }] } } },
      { kind: 'update', update: { kind: 'tick', at: Number.NaN } },
      { kind: 'update', update: { kind: 'other' } },
      { kind: 'refreshed', id: 'x' },
      { kind: 'decided', id: 4 },
      { kind: 'decided', id: 4, result: { ok: false } },
      { kind: 'decided', id: 4, result: { ok: 'yes' } },
      { kind: 'auto-decided', sessionId: SESSION, result: { ok: true }, source: 'auto-accept' },
      { kind: 'auto-decided', sessionId: SESSION, toolName: 'Bash', result: { ok: true } },
      { kind: 'auto-decided', sessionId: SESSION, toolName: 'Bash', result: { ok: true }, source: 'mode' },
      { kind: 'auto-decided', sessionId: SESSION, toolName: 'Bash', result: { ok: true }, source: 'app-rule' },
      { kind: 'auto-decided', sessionId: SESSION, toolName: 'Bash', result: { ok: true }, source: 'app-rule', rule: 3 },
      { kind: 'timed', job: 'tray', ms: 1 },
      { kind: 'timed', job: 'toString', ms: 1 },
      { kind: 'timed', job: 'scan', ms: Number.POSITIVE_INFINITY },
      { kind: 'timed', job: 'scan', ms: 1, chars: 'many' },
      { kind: 'log', level: 'debug', text: 'x' },
      { kind: 'log', level: 'log' },
      { kind: 'diagnostic' },
      { kind: 'diagnostic', event: { kind: 'other' } },
      { kind: 'diagnostic', event: { kind: 'unknown-notification' } },
      { kind: 'diagnostic', event: { kind: 'version', version: 2 } },
      { kind: 'diagnostic', event: { kind: 'unacknowledged', sessionId: SESSION } },
      { kind: 'diagnostic', event: { kind: 'closed', reason: 'host-lost' } },
      { kind: 'diagnostic', event: { kind: 'closed', reason: 'toString' } },
      { kind: 'last-hook' },
      { kind: 'last-hook', at: Number.NaN },
    ]) {
      expect(readHostToMain(raw)).toBeUndefined()
    }
  })
})

describe('readDecideResult', () => {
  it('keeps only the two shapes, without extra fields', () => {
    expect(readDecideResult({ ok: true, extra: 1 })).toEqual({ ok: true })
    expect(readDecideResult({ ok: false, code: 'rules-empty', reason: 'no', extra: 1 })).toEqual({ ok: false, code: 'rules-empty', reason: 'no' })
    expect(readDecideResult({ ok: false, code: 'missing-answer', reason: 'no', subject: 'Q?' })).toEqual({
      ok: false,
      code: 'missing-answer',
      reason: 'no',
      subject: 'Q?',
    })
    expect(readDecideResult({ ok: false, code: 'rules-empty', reason: 3 })).toBeUndefined()
  })

  it('refuses a refusal without a known code, or with a subject that is not a text', () => {
    expect(readDecideResult({ ok: false, reason: 'no' })).toBeUndefined()
    expect(readDecideResult({ ok: false, code: 'no-such-code', reason: 'no' })).toBeUndefined()
    expect(readDecideResult({ ok: false, code: 'constructor', reason: 'no' })).toBeUndefined()
    expect(readDecideResult({ ok: false, code: 'missing-answer', reason: 'no', subject: 3 })).toBeUndefined()
  })
})

describe('describeMessage', () => {
  it('names only the kind, never the rest of the message', () => {
    const text = describeMessage({ kind: 'start', token: TOKEN })
    expect(text).toBe("a malformed 'start'")
    expect(text).not.toContain(TOKEN)
    expect(describeMessage({ token: TOKEN })).toBe('a message without a kind')
    expect(describeMessage(TOKEN)).toBe('a message without a kind')
  })
})
