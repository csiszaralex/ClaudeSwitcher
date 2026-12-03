import type { PlanUsage } from '@claudeswitcher/core'
import { describe, expect, it } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import { CLI_ENTRYPOINT, VSCODE_ENTRYPOINT } from '../shared/entrypoint.js'
import { PLAN_USAGE_STALE_MS, atUsageLimit, planUsageNote, planUsageStale } from './plan-usage.js'

// A fixed zone, so the tests do not depend on the machine's. Every value below is invented.
const ZONE = 'Europe/Budapest'
/** 2026-12-01 20:00 in Budapest. */
const NOW = Date.parse('2026-12-01T19:00:00.000Z')
/** 00:40 the next night in Budapest. */
const FIVE_HOUR_RESET = Date.parse('2026-12-01T23:40:00.000Z')
/** Thursday 07:00 in Budapest. */
const WEEK_RESET = Date.parse('2026-12-03T06:00:00.000Z')

function usage(fiveHour = 7, sevenDay = 1, reportedAt = NOW): PlanUsage {
  return {
    fiveHour: { usedPercentage: fiveHour, resetsAt: FIVE_HOUR_RESET },
    sevenDay: { usedPercentage: sevenDay, resetsAt: WEEK_RESET },
    reportedAt,
  }
}

const TERMINAL = { status: 'working' as const, entrypoint: CLI_ENTRYPOINT, activity: {} }
const VSCODE = { status: 'idle' as const, entrypoint: VSCODE_ENTRYPOINT, activity: {} }

describe('planUsageStale', () => {
  it('is fresh while a terminal session runs and the last report is at most 10 minutes old', () => {
    expect(planUsageStale(usage(), [VSCODE, TERMINAL], NOW + PLAN_USAGE_STALE_MS)).toBe(false)
  })

  it('is stale after 10 minutes without a report', () => {
    expect(planUsageStale(usage(), [TERMINAL], NOW + PLAN_USAGE_STALE_MS + 1)).toBe(true)
  })

  it('is stale once no terminal session runs, at once: a VS Code session never reports', () => {
    expect(planUsageStale(usage(), [VSCODE], NOW)).toBe(true)
    expect(planUsageStale(usage(), [], NOW)).toBe(true)
  })
})

describe('planUsageNote', () => {
  it('shows nothing before the first report', () => {
    expect(planUsageNote(undefined, [TERMINAL], NOW, ZONE)).toBeUndefined()
  })

  it('shows both windows, the 5-hour one with its reset time in brackets and in full in the tooltip, in Hungarian', () => {
    expect(planUsageNote(usage(), [TERMINAL], NOW, ZONE)).toEqual({
      text: '5 óra: 7% (0:40) · hét: 1%',
      title: '5 óra: 7% (0:40) · hét: 1%\nA csomag kerete egy terminálos session statusLine-jából, utolsó jelentés: 20:00. Az 5 órás keret 0:40-kor nullázódik. A heti keret csütörtök 7:00-kor nullázódik.',
      stale: false,
    })
  })

  it('shows the same in English', () => {
    useBuiltInLanguage('en')
    expect(planUsageNote(usage(), [TERMINAL], NOW, ZONE)).toEqual({
      text: '5h: 7% (0:40) · week: 1%',
      title: "5h: 7% (0:40) · week: 1%\nThe plan's usage from a terminal session's statusLine, last report: 20:00. The 5-hour window resets at 0:40. The weekly window resets at Thursday 7:00.",
      stale: false,
    })
  })

  it('keeps a stale value, marked and with the reason in its tooltip', () => {
    const note = planUsageNote(usage(), [VSCODE], NOW, ZONE)
    expect(note?.text).toBe('5 óra: 7% (0:40) · hét: 1% (régi adat)')
    expect(note?.stale).toBe(true)
    expect(note?.title.split('\n')[0]).toBe(note?.text)
    expect(note?.title).toMatch(/Régi adat: 10 perce nem jött jelentés, vagy nem fut terminálos session\.$/)
  })

  it('marks a stale value in English too', () => {
    useBuiltInLanguage('en')
    const note = planUsageNote(usage(), [TERMINAL], NOW + PLAN_USAGE_STALE_MS + 1, ZONE)
    expect(note?.text).toBe('5h: 7% (0:40) · week: 1% (stale)')
    expect(note?.title).toMatch(/Stale: no report for 10 minutes, or no terminal session runs\.$/)
  })

  it('drops a window once its reset passed, and the note once none is left', () => {
    expect(planUsageNote(usage(7, 1, FIVE_HOUR_RESET), [TERMINAL], FIVE_HOUR_RESET, ZONE)?.text).toBe('hét: 1%')
    expect(planUsageNote(usage(7, 1, WEEK_RESET), [TERMINAL], WEEK_RESET, ZONE)).toBeUndefined()
  })

  it('shows a usage with one window only', () => {
    const weekly: PlanUsage = { sevenDay: { usedPercentage: 40, resetsAt: WEEK_RESET }, reportedAt: NOW }
    expect(planUsageNote(weekly, [TERMINAL], NOW, ZONE)?.text).toBe('hét: 40%')
  })
})

describe('atUsageLimit', () => {
  it('is off below 100 % and without a limit', () => {
    expect(atUsageLimit(usage(99.9, 99.9), [TERMINAL], NOW)).toBe(false)
    expect(atUsageLimit(undefined, [], NOW)).toBe(false)
  })

  it('is on when either window is at 100 % or more, stale or not', () => {
    expect(atUsageLimit(usage(100, 1), [TERMINAL], NOW)).toBe(true)
    expect(atUsageLimit(usage(7, 104), [], NOW)).toBe(true)
  })

  it('goes off at the window reset, on the clock alone', () => {
    expect(atUsageLimit(usage(100, 1), [TERMINAL], FIVE_HOUR_RESET - 1)).toBe(true)
    expect(atUsageLimit(usage(100, 1), [TERMINAL], FIVE_HOUR_RESET)).toBe(false)
  })

  it('is on while an idle session stopped at its usage limit, until its reset', () => {
    const limited = { status: 'idle' as const, activity: { usageLimit: { kind: 'five_hour', resetsAt: FIVE_HOUR_RESET } } }
    expect(atUsageLimit(undefined, [VSCODE, limited], NOW)).toBe(true)
    expect(atUsageLimit(undefined, [limited], FIVE_HOUR_RESET)).toBe(false)
  })

  it('leaves out a usage limit without a reset time, and one of a session that works again', () => {
    expect(atUsageLimit(undefined, [{ status: 'idle', activity: { usageLimit: { kind: 'five_hour' } } }], NOW)).toBe(false)
    expect(
      atUsageLimit(undefined, [{ status: 'working', activity: { usageLimit: { kind: 'five_hour', resetsAt: FIVE_HOUR_RESET } } }], NOW),
    ).toBe(false)
  })
})
