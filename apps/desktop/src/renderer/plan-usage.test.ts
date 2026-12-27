import type { HeldPlanUsage } from '@claudeswitcher/core'
import { describe, expect, it } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import { atUsageLimit, planUsageNote, planUsageStale } from './plan-usage.js'

// A fixed zone, so the tests do not depend on the machine's. Every value below is invented.
const ZONE = 'Europe/Budapest'
/** 2026-12-01 20:00 in Budapest. */
const NOW = Date.parse('2026-12-01T19:00:00.000Z')
/** 00:40 the next night in Budapest. */
const FIVE_HOUR_RESET = Date.parse('2026-12-01T23:40:00.000Z')
/** Thursday 07:00 in Budapest. */
const WEEK_RESET = Date.parse('2026-12-03T06:00:00.000Z')

const STALE_AFTER_MS = 10 * 60_000

function usage(fiveHour = 7, sevenDay = 1, reportedAt = NOW): HeldPlanUsage {
  return {
    fiveHour: { usedPercentage: fiveHour, resetsAt: FIVE_HOUR_RESET },
    sevenDay: { usedPercentage: sevenDay, resetsAt: WEEK_RESET },
    reportedAt,
    staleAfterMs: STALE_AFTER_MS,
  }
}

const WORKING = { status: 'working' as const, activity: {} }
const IDLE = { status: 'idle' as const, activity: {} }

describe('planUsageStale', () => {
  it('is fresh until the last report is 10 minutes old, whatever sessions run', () => {
    expect(planUsageStale(usage(), NOW + STALE_AFTER_MS)).toBe(false)
    expect(planUsageStale(usage(), NOW + STALE_AFTER_MS + 1)).toBe(true)
    expect(planUsageStale({ ...usage(), staleAfterMs: 2 * STALE_AFTER_MS }, NOW + STALE_AFTER_MS + 1)).toBe(false)
  })
})

describe('planUsageNote', () => {
  it('shows nothing before the first report', () => {
    expect(planUsageNote(undefined, NOW, ZONE)).toBeUndefined()
  })

  it('shows both windows, the 5-hour one with its reset time in brackets and in full in the tooltip, in Hungarian', () => {
    expect(planUsageNote(usage(), NOW, ZONE)).toEqual({
      text: '5 óra: 7% (0:40) · hét: 1%',
      title: '5 óra: 7% (0:40) · hét: 1%\nA csomag kerete, utoljára lekérve: 20:00. Az 5 órás keret 0:40-kor nullázódik. A heti keret csütörtök 7:00-kor nullázódik.',
      stale: false,
    })
  })

  it('shows the same in English', () => {
    useBuiltInLanguage('en')
    expect(planUsageNote(usage(), NOW, ZONE)).toEqual({
      text: '5h: 7% (0:40) · week: 1%',
      title: "5h: 7% (0:40) · week: 1%\nThe plan's usage, last read at 20:00. The 5-hour window resets at 0:40. The weekly window resets at Thursday 7:00.",
      stale: false,
    })
  })

  it('keeps a stale value, marked and with the reason in its tooltip', () => {
    const note = planUsageNote(usage(), NOW + STALE_AFTER_MS + 1, ZONE)
    expect(note?.text).toBe('5 óra: 7% (0:40) · hét: 1% (régi adat)')
    expect(note?.stale).toBe(true)
    expect(note?.title.split('\n')[0]).toBe(note?.text)
    expect(note?.title).toMatch(/Régi adat: több mint 10 perce nem frissült\.$/)
  })

  it('marks a stale value in English too', () => {
    useBuiltInLanguage('en')
    const note = planUsageNote(usage(), NOW + STALE_AFTER_MS + 1, ZONE)
    expect(note?.text).toBe('5h: 7% (0:40) · week: 1% (stale)')
    expect(note?.title).toMatch(/Stale: not refreshed for more than 10 minutes\.$/)
  })

  it('drops a window once its reset passed, and the note once none is left', () => {
    expect(planUsageNote(usage(7, 1, FIVE_HOUR_RESET), FIVE_HOUR_RESET, ZONE)?.text).toBe('hét: 1%')
    expect(planUsageNote(usage(7, 1, WEEK_RESET), WEEK_RESET, ZONE)).toBeUndefined()
  })

  it('shows a usage with one window only', () => {
    const weekly: HeldPlanUsage = { sevenDay: { usedPercentage: 40, resetsAt: WEEK_RESET }, reportedAt: NOW, staleAfterMs: STALE_AFTER_MS }
    expect(planUsageNote(weekly, NOW, ZONE)?.text).toBe('hét: 40%')
  })
})

describe('atUsageLimit', () => {
  it('is off below 100 % and without a limit', () => {
    expect(atUsageLimit(usage(99.9, 99.9), [WORKING], NOW)).toBe(false)
    expect(atUsageLimit(undefined, [], NOW)).toBe(false)
  })

  it('is on when either window is at 100 % or more, stale or not', () => {
    expect(atUsageLimit(usage(100, 1), [WORKING], NOW)).toBe(true)
    expect(atUsageLimit(usage(7, 104), [], NOW)).toBe(true)
  })

  it('goes off at the window reset, on the clock alone', () => {
    expect(atUsageLimit(usage(100, 1), [WORKING], FIVE_HOUR_RESET - 1)).toBe(true)
    expect(atUsageLimit(usage(100, 1), [WORKING], FIVE_HOUR_RESET)).toBe(false)
  })

  it('is on while an idle session stopped at its usage limit, until its reset', () => {
    const limited = { status: 'idle' as const, activity: { usageLimit: { kind: 'five_hour', resetsAt: FIVE_HOUR_RESET } } }
    expect(atUsageLimit(undefined, [IDLE, limited], NOW)).toBe(true)
    expect(atUsageLimit(undefined, [limited], FIVE_HOUR_RESET)).toBe(false)
  })

  it('leaves out a usage limit without a reset time, and one of a session that works again', () => {
    expect(atUsageLimit(undefined, [{ status: 'idle', activity: { usageLimit: { kind: 'five_hour' } } }], NOW)).toBe(false)
    expect(
      atUsageLimit(undefined, [{ status: 'working', activity: { usageLimit: { kind: 'five_hour', resetsAt: FIVE_HOUR_RESET } } }], NOW),
    ).toBe(false)
  })
})
