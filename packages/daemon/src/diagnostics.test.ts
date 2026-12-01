import { describe, expect, it } from 'vitest'
import { createRegistryWatch, diagnosticText, type DiagnosticEvent } from './diagnostics.js'
import { WAITING_TYPES, isKnownNotificationType } from './notification-types.js'

function watch(): { events: DiagnosticEvent[]; observe: (dropped: string[], versions: (string | undefined)[]) => void } {
  const events: DiagnosticEvent[] = []
  const registry = createRegistryWatch((event) => events.push(event))
  return { events, observe: registry.observe }
}

describe('createRegistryWatch', () => {
  it('reports a dropped file once while it stays dropped, and again when it drops again later', () => {
    const { events, observe } = watch()
    observe(['100.json', '200.json'], [])
    observe(['100.json', '200.json'], [])
    expect(events).toEqual([{ kind: 'dropped-record' }, { kind: 'dropped-record' }])

    observe(['200.json'], [])
    observe(['100.json', '200.json'], [])
    expect(events).toHaveLength(3)
  })

  it('reports every version the first time a scan shows it, and never one that is absent', () => {
    const { events, observe } = watch()
    observe([], ['2.1.330', undefined, '2.1.330'])
    observe([], ['2.1.330', '2.1.331'])
    expect(events).toEqual([
      { kind: 'version', version: '2.1.330' },
      { kind: 'version', version: '2.1.331' },
    ])
  })

  it('cuts a version that is far too long', () => {
    const { events, observe } = watch()
    observe([], ['9'.repeat(500)])
    const [event] = events
    expect(event?.kind === 'version' ? event.version.length : 0).toBe(64)
  })
})

describe('diagnosticText', () => {
  it('keeps a short text and cuts a long one to 64 characters', () => {
    expect(diagnosticText('idle_prompt')).toBe('idle_prompt')
    expect(diagnosticText('x'.repeat(100))).toBe(`${'x'.repeat(63)}…`)
  })
})

describe('isKnownNotificationType', () => {
  it('knows every waiting type and the measured others, and not a new one', () => {
    for (const type of WAITING_TYPES) expect(isKnownNotificationType(type)).toBe(true)
    expect(isKnownNotificationType('idle_prompt')).toBe(true)
    expect(isKnownNotificationType('elicitation_complete')).toBe(true)
    expect(isKnownNotificationType('some_new_prompt')).toBe(false)
    expect(isKnownNotificationType('')).toBe(false)
  })
})
