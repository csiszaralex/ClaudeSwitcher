import { describe, expect, it } from 'vitest'
import { ALLOW_COUNT_GONE_AFTER_MS, createAllowCount, type CountState } from './allow-count.js'

// Invented session ids in the registry's UUID shape, and invented app rules.
const ALPHA = '6f1c2a3e-0000-4000-8000-0000000000c1'
const BETA = '6f1c2a3e-0000-4000-8000-0000000000c2'
const LINT = 'Bash(pnpm lint *)'
const STATUS = 'Bash(git status *)'

/** The state with the sessions listed, each with its last own prompt at the given time (invented), or none. */
function listed(prompts: Record<string, number | undefined>): CountState {
  return {
    sessions: Object.entries(prompts).map(([sessionId, promptAt]) => ({
      sessionId,
      activity: promptAt === undefined ? {} : { lastOwnPromptAt: promptAt },
    })),
    decisions: [],
  }
}

describe('createAllowCount: counting', () => {
  it('counts per session and per source', () => {
    const counts = createAllowCount()
    expect(counts.start('auto-accept', ALPHA, 1_000)).toBe(true)
    expect(counts.start('auto-accept', ALPHA, 1_000)).toBe(false)
    expect(counts.add('auto-accept', ALPHA)).toBe(1)
    expect(counts.add('auto-accept', BETA)).toBeUndefined()
    expect(counts.addRule(ALPHA, LINT, 1_000, 1_100)).toBe(1)
    expect(counts.addRule(ALPHA, LINT, 1_000, 1_200)).toBe(2)
    expect(counts.addRule(BETA, STATUS, undefined, 1_300)).toBe(1)
    expect(counts.has('auto-accept', BETA)).toBe(false)
    expect(counts.has('app-rule', BETA)).toBe(true)
    expect(counts.sessions('auto-accept')).toEqual([ALPHA])
    expect(counts.sessions('app-rule')).toEqual([ALPHA, BETA])
    expect(counts.entries()).toEqual([
      { sessionId: ALPHA, allowed: 1, ruleAllowed: 2, lastRule: LINT },
      { sessionId: BETA, ruleAllowed: 1, lastRule: STATUS },
    ])
  })

  it('keeps the rule of the last app rule allow', () => {
    const counts = createAllowCount()
    counts.addRule(ALPHA, LINT, 1_000, 1_100)
    counts.addRule(ALPHA, STATUS, 1_000, 1_200)
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, ruleAllowed: 2, lastRule: STATUS }])
  })

  it('drops one source of a session and keeps the other', () => {
    const counts = createAllowCount()
    counts.start('auto-accept', ALPHA, undefined)
    counts.addRule(ALPHA, LINT, undefined, 100)
    expect(counts.drop('auto-accept', ALPHA)).toBe(true)
    expect(counts.drop('auto-accept', ALPHA)).toBe(false)
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, ruleAllowed: 1, lastRule: LINT }])
  })
})

describe('createAllowCount: the count since the last own prompt', () => {
  it('sets both sources back to 0 on a new own prompt, and keeps the last rule', () => {
    const counts = createAllowCount()
    counts.start('auto-accept', ALPHA, 1_000)
    counts.add('auto-accept', ALPHA)
    counts.addRule(ALPHA, LINT, 1_000, 1_500)
    const state = listed({ [ALPHA]: 2_000 })
    expect(counts.observe('auto-accept', state, 5_000)).toEqual({ restarted: [ALPHA], gone: [] })
    expect(counts.observe('app-rule', state, 5_000)).toEqual({ restarted: [ALPHA], gone: [] })
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0, ruleAllowed: 0, lastRule: LINT }])
    // The same prompt again sets nothing back: the count goes on from 0.
    counts.addRule(ALPHA, LINT, 2_000, 2_500)
    expect(counts.observe('app-rule', state, 6_000)).toEqual({ restarted: [], gone: [] })
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0, ruleAllowed: 1, lastRule: LINT }])
  })

  it('keeps a count for the prompt it started at, an older one or none', () => {
    const counts = createAllowCount()
    counts.addRule(ALPHA, LINT, 1_000, 1_500)
    for (const promptAt of [1_000, 500, undefined]) {
      expect(counts.observe('app-rule', listed({ [ALPHA]: promptAt }), 5_000).restarted).toEqual([])
    }
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, ruleAllowed: 1, lastRule: LINT }])
  })

  it('sets a count started without a prompt back to 0 at the first own prompt it sees', () => {
    const counts = createAllowCount()
    counts.addRule(ALPHA, LINT, undefined, 100)
    expect(counts.observe('app-rule', listed({ [ALPHA]: 3_000 }), 5_000).restarted).toEqual([ALPHA])
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, ruleAllowed: 0, lastRule: LINT }])
  })

  it('reports no restart for a count at 0, and touches only the source it observes', () => {
    const counts = createAllowCount()
    counts.start('auto-accept', ALPHA, 1_000)
    counts.addRule(ALPHA, LINT, 1_000, 1_500)
    expect(counts.observe('auto-accept', listed({ [ALPHA]: 2_000 }), 5_000).restarted).toEqual([])
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0, ruleAllowed: 1, lastRule: LINT }])
  })
})

describe('createAllowCount: an allow that precedes the scan of its prompt', () => {
  it('keeps an allow made after the prompt the scan shows only now', () => {
    const counts = createAllowCount()
    counts.addRule(ALPHA, LINT, 1_000, 5_000)
    expect(counts.observe('app-rule', listed({ [ALPHA]: 3_000 }), 6_000).restarted).toEqual([])
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, ruleAllowed: 1, lastRule: LINT }])
  })

  it('sets the count back to 0 for an allow made before the prompt', () => {
    const counts = createAllowCount()
    counts.addRule(ALPHA, LINT, 1_000, 2_000)
    expect(counts.observe('app-rule', listed({ [ALPHA]: 3_000 }), 6_000).restarted).toEqual([ALPHA])
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, ruleAllowed: 0, lastRule: LINT }])
  })

  it('keeps only the allows later than the prompt, and drops the earlier one for good', () => {
    const counts = createAllowCount()
    counts.addRule(ALPHA, LINT, 1_000, 2_000)
    counts.addRule(ALPHA, LINT, 1_000, 4_000)
    expect(counts.observe('app-rule', listed({ [ALPHA]: 3_000 }), 6_000).restarted).toEqual([ALPHA])
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, ruleAllowed: 1, lastRule: LINT }])
    // A later prompt after the kept allow sets it back to 0.
    expect(counts.observe('app-rule', listed({ [ALPHA]: 4_500 }), 7_000).restarted).toEqual([ALPHA])
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, ruleAllowed: 0, lastRule: LINT }])
  })

  it('still sets the auto-accept count back to 0 at a later prompt', () => {
    const counts = createAllowCount()
    counts.start('auto-accept', ALPHA, 1_000)
    counts.add('auto-accept', ALPHA)
    expect(counts.observe('auto-accept', listed({ [ALPHA]: 3_000 }), 6_000).restarted).toEqual([ALPHA])
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0 }])
  })
})

describe('createAllowCount: a session that leaves the state', () => {
  it('drops its count after ALLOW_COUNT_GONE_AFTER_MS without a break, and not before', () => {
    const counts = createAllowCount()
    counts.addRule(ALPHA, LINT, undefined, 100)
    const without = listed({ [BETA]: undefined })
    expect(counts.observe('app-rule', without, 0).gone).toEqual([])
    expect(counts.observe('app-rule', without, ALLOW_COUNT_GONE_AFTER_MS - 1).gone).toEqual([])
    expect(counts.entries()).toHaveLength(1)
    expect(counts.observe('app-rule', without, ALLOW_COUNT_GONE_AFTER_MS).gone).toEqual([ALPHA])
    expect(counts.entries()).toEqual([])
  })

  it('keeps a session that comes back or has a pending request, and restarts the absence on an empty list', () => {
    const counts = createAllowCount()
    counts.addRule(ALPHA, LINT, undefined, 100)
    const without = listed({ [BETA]: undefined })
    counts.observe('app-rule', without, 0)
    counts.observe('app-rule', { ...without, decisions: [{ sessionId: ALPHA }] }, 1)
    expect(counts.observe('app-rule', without, ALLOW_COUNT_GONE_AFTER_MS).gone).toEqual([])
    counts.observe('app-rule', { sessions: [], decisions: [] }, ALLOW_COUNT_GONE_AFTER_MS + 1)
    expect(counts.observe('app-rule', without, 2 * ALLOW_COUNT_GONE_AFTER_MS).gone).toEqual([])
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, ruleAllowed: 1, lastRule: LINT }])
  })

  it('drops only the observed source of a gone session', () => {
    const counts = createAllowCount()
    counts.start('auto-accept', ALPHA, undefined)
    counts.addRule(ALPHA, LINT, undefined, 100)
    const without = listed({ [BETA]: undefined })
    counts.observe('app-rule', without, 0)
    expect(counts.observe('app-rule', without, ALLOW_COUNT_GONE_AFTER_MS).gone).toEqual([ALPHA])
    expect(counts.entries()).toEqual([{ sessionId: ALPHA, allowed: 0 }])
  })
})
