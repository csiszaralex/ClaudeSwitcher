import { describe, expect, it } from 'vitest'
import { liveWindow, percentText, statusLineText } from './plan-usage.js'

// A fixed zone, so the tests do not depend on the machine's. Every value below is invented.
const ZONE = 'Europe/Budapest'
/** 2026-12-01 20:00 in Budapest. */
const NOW = Date.parse('2026-12-01T19:00:00.000Z')
/** 00:40 the next night in Budapest. */
const FIVE_HOUR_RESET = Date.parse('2026-12-01T23:40:00.000Z')
/** Thursday 07:00 in Budapest. */
const WEEK_RESET = Date.parse('2026-12-03T06:00:00.000Z')
const USAGE = {
  fiveHour: { usedPercentage: 7, resetsAt: FIVE_HOUR_RESET },
  sevenDay: { usedPercentage: 1, resetsAt: WEEK_RESET },
  reportedAt: NOW,
}

// The English line, in the built-in en.yml: `daemon-host/host.test.ts` (this project's tests cannot
// load a language file).
describe('statusLineText', () => {
  it('gives the model, the 5-hour window with its reset time and the weekly window, in Hungarian', () => {
    expect(statusLineText({ model: 'Opus 5.5', usage: USAGE, now: NOW }, ZONE)).toBe('Opus 5.5 · 5ó 7% (0:40) · hét 1%')
  })

  it('leaves out what it does not have: the model, a window, or the whole usage', () => {
    expect(statusLineText({ usage: USAGE, now: NOW }, ZONE)).toBe('5ó 7% (0:40) · hét 1%')
    expect(statusLineText({ model: 'Opus 5.5', usage: { sevenDay: USAGE.sevenDay, reportedAt: NOW }, now: NOW }, ZONE)).toBe(
      'Opus 5.5 · hét 1%',
    )
    expect(statusLineText({ model: 'Opus 5.5', now: NOW }, ZONE)).toBe('Opus 5.5')
    expect(statusLineText({ now: NOW }, ZONE)).toBe('')
  })

  it('leaves out a window whose reset has passed', () => {
    expect(statusLineText({ model: 'Opus 5.5', usage: USAGE, now: FIVE_HOUR_RESET }, ZONE)).toBe('Opus 5.5 · hét 1%')
  })
})

describe('liveWindow and percentText', () => {
  it('counts a window until its reset', () => {
    expect(liveWindow(USAGE.fiveHour, FIVE_HOUR_RESET - 1)).toBe(true)
    expect(liveWindow(USAGE.fiveHour, FIVE_HOUR_RESET)).toBe(false)
    expect(liveWindow(undefined, NOW)).toBe(false)
  })

  it('rounds the percentage down, so only a reached limit reads 100', () => {
    expect(percentText({ usedPercentage: 99.6, resetsAt: WEEK_RESET })).toBe('99')
    expect(percentText({ usedPercentage: 100, resetsAt: WEEK_RESET })).toBe('100')
    expect(percentText({ usedPercentage: 23.5, resetsAt: WEEK_RESET })).toBe('23')
  })
})
