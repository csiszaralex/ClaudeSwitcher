import { describe, expect, it } from 'vitest'
import { planUsageOf, statusLineModelOf } from './plan-usage.js'

/** Invented times: 2030-01-01T00:00:00Z and a week later, in Unix seconds as the input gives them. */
const FIVE_HOUR_RESET_S = 1_893_456_000
const WEEK_RESET_S = 1_894_060_800
const REPORTED_AT = 1_893_450_000_000

/** A statusLine input in the measured shape (`docs/design.md`), with invented values. */
function input(rateLimits: unknown): Record<string, unknown> {
  return {
    session_id: '6f1c2a9e-0b7d-4c3e-9a51-2d8e4f6b7c10',
    cwd: 'p:\\proj\\alpha',
    model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
    version: '2.1.332',
    ...(rateLimits === undefined ? {} : { rate_limits: rateLimits }),
  }
}

describe('planUsageOf', () => {
  it('reads both windows, the reset times in epoch ms', () => {
    const usage = planUsageOf(
      input({
        five_hour: { used_percentage: 7, resets_at: FIVE_HOUR_RESET_S },
        seven_day: { used_percentage: 1.5, resets_at: WEEK_RESET_S },
      }),
      REPORTED_AT,
    )
    expect(usage).toEqual({
      fiveHour: { usedPercentage: 7, resetsAt: FIVE_HOUR_RESET_S * 1000 },
      sevenDay: { usedPercentage: 1.5, resetsAt: WEEK_RESET_S * 1000 },
      reportedAt: REPORTED_AT,
    })
  })

  it('gives nothing before the first API reply, when the input has no rate_limits', () => {
    expect(planUsageOf(input(undefined), REPORTED_AT)).toBeUndefined()
  })

  it('keeps one window when the other is missing or unusable', () => {
    expect(planUsageOf(input({ seven_day: { used_percentage: 40, resets_at: WEEK_RESET_S } }), REPORTED_AT)).toEqual({
      sevenDay: { usedPercentage: 40, resetsAt: WEEK_RESET_S * 1000 },
      reportedAt: REPORTED_AT,
    })
    const partial = planUsageOf(
      input({ five_hour: { used_percentage: 7, resets_at: FIVE_HOUR_RESET_S }, seven_day: { used_percentage: 'a lot' } }),
      REPORTED_AT,
    )
    expect(partial).toEqual({ fiveHour: { usedPercentage: 7, resetsAt: FIVE_HOUR_RESET_S * 1000 }, reportedAt: REPORTED_AT })
  })

  it('ignores a window it does not know, such as spend_limit', () => {
    expect(
      planUsageOf(input({ spend_limit: { used_percentage: 62, resets_at: WEEK_RESET_S } }), REPORTED_AT),
    ).toBeUndefined()
  })

  it.each([
    ['a negative percentage', { used_percentage: -1, resets_at: FIVE_HOUR_RESET_S }],
    ['an infinite percentage', { used_percentage: Number.POSITIVE_INFINITY, resets_at: FIVE_HOUR_RESET_S }],
    ['a percentage as text', { used_percentage: '7', resets_at: FIVE_HOUR_RESET_S }],
    ['no percentage', { resets_at: FIVE_HOUR_RESET_S }],
    ['no reset time', { used_percentage: 7 }],
    ['a zero reset time', { used_percentage: 7, resets_at: 0 }],
    ['a negative reset time', { used_percentage: 7, resets_at: -5 }],
    ['a reset time as text', { used_percentage: 7, resets_at: '1893456000' }],
    ['a reset time no Date can hold', { used_percentage: 7, resets_at: 9e15 }],
    ['not an object', 7],
    ['null', null],
    ['an array', [7, FIVE_HOUR_RESET_S]],
  ])('drops a window with %s', (_name, window) => {
    expect(planUsageOf(input({ five_hour: window }), REPORTED_AT)).toBeUndefined()
  })

  it('keeps a percentage of 100 and above as reported', () => {
    expect(planUsageOf(input({ five_hour: { used_percentage: 100, resets_at: FIVE_HOUR_RESET_S } }), REPORTED_AT)?.fiveHour).toEqual({
      usedPercentage: 100,
      resetsAt: FIVE_HOUR_RESET_S * 1000,
    })
    expect(planUsageOf(input({ five_hour: { used_percentage: 104, resets_at: FIVE_HOUR_RESET_S } }), REPORTED_AT)?.fiveHour?.usedPercentage).toBe(104)
  })

  it.each([
    ['rate_limits as an array', input([])],
    ['rate_limits as text', input('five_hour')],
    ['rate_limits as null', input(null)],
    ['an array input', []],
    ['a text input', 'rate_limits'],
    ['null', null],
  ])('gives nothing for %s', (_name, raw) => {
    expect(planUsageOf(raw, REPORTED_AT)).toBeUndefined()
  })
})

describe('statusLineModelOf', () => {
  it('reads model.display_name', () => {
    expect(statusLineModelOf(input(undefined))).toBe('Opus 5.5')
  })

  it('puts the name on one line and cuts a long one', () => {
    expect(statusLineModelOf({ model: { display_name: '  Opus\n5.5 ' } })).toBe('Opus 5.5')
    const long = statusLineModelOf({ model: { display_name: 'x'.repeat(100) } })
    expect(long).toHaveLength(40)
    expect(long?.endsWith('…')).toBe(true)
  })

  it.each([
    ['no model', {}],
    ['a model as text', { model: 'Opus 5.5' }],
    ['an empty name', { model: { display_name: ' ' } }],
    ['a name that is not text', { model: { display_name: 5 } }],
    ['not an object', 'model'],
  ])('gives nothing for %s', (_name, raw) => {
    expect(statusLineModelOf(raw)).toBeUndefined()
  })
})
