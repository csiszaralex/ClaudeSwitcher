import { describe, expect, it } from 'vitest'
import { readAutoAccept } from './useAutoAccept.js'

const SESSION_A = '6f1c2a3e-0000-4000-8000-000000000081'
const SESSION_B = '6f1c2a3e-0000-4000-8000-000000000082'
// An invented app rule.
const RULE = 'Bash(pnpm lint *)'

describe('readAutoAccept', () => {
  it('reads the sessions and their counts', () => {
    expect([...readAutoAccept([{ sessionId: SESSION_A, allowed: 0 }, { sessionId: SESSION_B, allowed: 3 }]).modes]).toEqual([
      [SESSION_A, 0],
      [SESSION_B, 3],
    ])
  })

  it('drops an entry without a session id or a whole, non-negative count, and keeps the rest', () => {
    const raw = [
      { sessionId: '', allowed: 1 },
      { sessionId: SESSION_A, allowed: -1 },
      { sessionId: SESSION_A, allowed: 1.5 },
      { sessionId: SESSION_A, allowed: '2' },
      { allowed: 2 },
      null,
      SESSION_A,
      { sessionId: SESSION_B, allowed: 2 },
    ]
    expect([...readAutoAccept(raw).modes]).toEqual([[SESSION_B, 2]])
  })

  it('gives no allows for anything that is not an array', () => {
    for (const raw of [undefined, null, {}, SESSION_A, 7]) {
      const allows = readAutoAccept(raw)
      expect(allows.modes.size).toBe(0)
      expect(allows.rules.size).toBe(0)
    }
  })

  it('reads an app rule count with its last rule, and a session with app rule allows only is not in the mode', () => {
    const allows = readAutoAccept([
      { sessionId: SESSION_A, ruleAllowed: 2, lastRule: RULE },
      { sessionId: SESSION_B, allowed: 1, ruleAllowed: 0, lastRule: RULE },
    ])
    expect([...allows.modes]).toEqual([[SESSION_B, 1]])
    expect([...allows.rules]).toEqual([
      [SESSION_A, { allowed: 2, lastRule: RULE }],
      [SESSION_B, { allowed: 0, lastRule: RULE }],
    ])
  })

  it('checks each part on its own: a bad app rule part drops only it, a bad mode part never puts the session in the mode', () => {
    const allows = readAutoAccept([
      { sessionId: SESSION_A, allowed: 1, ruleAllowed: 2 },
      { sessionId: SESSION_A, allowed: 1, ruleAllowed: -1, lastRule: RULE },
      { sessionId: SESSION_A, allowed: 1, ruleAllowed: 2, lastRule: '' },
      { sessionId: SESSION_B, allowed: 'yes', ruleAllowed: 1, lastRule: RULE },
      { sessionId: SESSION_B, allowed: null, ruleAllowed: 1, lastRule: RULE },
    ])
    expect([...allows.modes]).toEqual([[SESSION_A, 1]])
    expect([...allows.rules]).toEqual([[SESSION_B, { allowed: 1, lastRule: RULE }]])
  })
})
