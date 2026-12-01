import { describe, expect, it } from 'vitest'
import { CLOSE_REASON_ORDER } from '../daemon-host/protocol.js'
import { closedTotal, createDiagnostics, formatDiagLine, type DiagCounts } from './diagnostics.js'

// Invented values.
const SESSION = '6f1c2a3e-0000-4000-8000-0000000000a1'

function setup(): { diagnostics: ReturnType<typeof createDiagnostics>; logged: string[] } {
  const logged: string[] = []
  return { diagnostics: createDiagnostics((line) => logged.push(line)), logged }
}

describe('createDiagnostics', () => {
  it('counts every event kind the daemon and main report', () => {
    const { diagnostics } = setup()
    diagnostics.record({ kind: 'dropped-record' })
    diagnostics.record({ kind: 'unknown-notification', type: 'brand_new_prompt' })
    diagnostics.record({ kind: 'version', version: '2.1.330' })
    diagnostics.record({ kind: 'unacknowledged', sessionId: SESSION, toolName: 'Bash' })
    diagnostics.record({ kind: 'closed', reason: 'decided' })
    diagnostics.record({ kind: 'closed', reason: 'host-lost' })
    const totals = diagnostics.totals()
    expect(totals).toMatchObject({ dropped: 1, unknownTypes: 1, newVersions: 1, unacknowledged: 1 })
    expect(totals.closed.decided).toBe(1)
    expect(totals.closed['host-lost']).toBe(1)
  })

  it('logs an unknown type and a version by name the first time only, and counts a known version no more', () => {
    const { diagnostics, logged } = setup()
    for (let round = 0; round < 2; round++) {
      diagnostics.record({ kind: 'unknown-notification', type: 'brand_new_prompt' })
      diagnostics.record({ kind: 'version', version: '2.1.330' })
    }
    expect(logged).toEqual(['[diag] unknown notification type: brand_new_prompt', '[diag] Claude Code version seen first: 2.1.330'])
    expect(diagnostics.totals()).toMatchObject({ unknownTypes: 2, newVersions: 1 })
    expect(diagnostics.versions()).toEqual(['2.1.330'])
  })

  it('logs every unacknowledged decision with its session and tool, nothing more', () => {
    const { diagnostics, logged } = setup()
    diagnostics.record({ kind: 'unacknowledged', sessionId: SESSION, toolName: 'Bash' })
    expect(logged).toEqual([`[diag] decision not acknowledged: session ${SESSION}, tool Bash`])
  })

  it('flushes the counts since the last line, and keeps the totals since the start', () => {
    const { diagnostics } = setup()
    diagnostics.record({ kind: 'closed', reason: 'tool-ran' })
    expect(diagnostics.flush()).toBe('[diag] dropped=0 unknownTypes=0 newVersions=0 unacked=0 closed=tool-ran:1')
    expect(diagnostics.flush()).toBeUndefined()
    diagnostics.record({ kind: 'dropped-record' })
    expect(diagnostics.flush()).toBe('[diag] dropped=1 unknownTypes=0 newVersions=0 unacked=0 closed=0')
    expect(diagnostics.totals()).toMatchObject({ dropped: 1 })
    expect(diagnostics.totals().closed['tool-ran']).toBe(1)
  })
})

function counts(over: Partial<DiagCounts> = {}): DiagCounts {
  const closed = Object.fromEntries([...CLOSE_REASON_ORDER, 'host-lost'].map((reason) => [reason, 0])) as DiagCounts['closed']
  return { dropped: 0, unknownTypes: 0, newVersions: 0, unacknowledged: 0, closed, ...over }
}

describe('formatDiagLine', () => {
  it('writes no line when every count is zero', () => {
    expect(formatDiagLine(counts())).toBeUndefined()
  })

  it("writes every field, and the closed reasons with a count in the daemon's order, then host-lost", () => {
    const line = formatDiagLine(
      counts({
        dropped: 2,
        unknownTypes: 1,
        newVersions: 1,
        unacknowledged: 3,
        closed: { ...counts().closed, 'host-lost': 1, released: 2, decided: 4, 'tool-ran': 5 },
      }),
    )
    expect(line).toBe('[diag] dropped=2 unknownTypes=1 newVersions=1 unacked=3 closed=decided:4,tool-ran:5,released:2,host-lost:1')
  })
})

describe('closedTotal', () => {
  it('sums the closed requests without the releases, which close again later', () => {
    expect(closedTotal(counts({ closed: { ...counts().closed, decided: 2, released: 3, 'session-gone': 1, 'host-lost': 1 } }))).toBe(4)
  })
})
