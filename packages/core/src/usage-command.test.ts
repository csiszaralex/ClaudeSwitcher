import { describe, expect, it } from 'vitest'
import { planUsageOfCommand, usageProblemOfCommand } from './usage-command.js'

// The measured shape (2.1.358) with invented numbers and times.
const NOW = Date.parse('2026-12-27T00:30:00.000Z')
const SESSION = 'Current session: 12% used · resets Dec 27, 3:10am (Europe/Budapest)'
const WEEK = 'Current week (all models): 34% used · resets Dec 31, 7am (Europe/Budapest)'
const MODEL_WEEK = 'Current week (Fable): 56% used · resets Dec 31, 7am (Europe/Budapest)'

function output(...lines: string[]): string {
  const text = ['You are currently using your subscription', '', ...lines, '', "What's contributing", 'Current things: 99% used'].join('\n')
  return JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: text })
}

/** The 5-hour window's reset in a text with this reset part, as an ISO time. */
function resetOf(reset: string, now = NOW): string | undefined {
  const at = planUsageOfCommand(output(`Current session: 1% used · resets ${reset}`), now)?.fiveHour?.resetsAt
  return at === undefined ? undefined : new Date(at).toISOString()
}

describe('planUsageOfCommand', () => {
  it('reads both windows, and not the weekly one of a single model', () => {
    expect(planUsageOfCommand(output(SESSION, MODEL_WEEK, WEEK), NOW)).toEqual({
      fiveHour: { usedPercentage: 12, resetsAt: Date.parse('2026-12-27T02:10:00.000Z') },
      sevenDay: { usedPercentage: 34, resetsAt: Date.parse('2026-12-31T06:00:00.000Z') },
      reportedAt: NOW,
    })
  })

  it('reads the lines with the time gone between the percentage and the reset', () => {
    // How the text reads without `DISABLE_TELEMETRY` in the environment (measured 2026-12-27).
    const session = SESSION.replace('used ·', 'used · 1h 38m of 5h ·')
    const week = WEEK.replace('used ·', 'used · day 3 of 7 · a further part ·')
    expect(planUsageOfCommand(output(session, week), NOW)).toEqual(planUsageOfCommand(output(SESSION, WEEK), NOW))
    expect(planUsageOfCommand(output(session), NOW)?.fiveHour?.usedPercentage).toBe(12)
  })

  it('reads one window when the other is missing or reads otherwise', () => {
    expect(planUsageOfCommand(output(WEEK), NOW)?.fiveHour).toBeUndefined()
    const usage = planUsageOfCommand(output('Current session: 0% used', WEEK), NOW)
    expect(usage).toEqual({ sevenDay: { usedPercentage: 34, resetsAt: Date.parse('2026-12-31T06:00:00.000Z') }, reportedAt: NOW })
  })

  it('reads noon, midnight and the afternoon', () => {
    expect(resetOf('Dec 27, 12pm (UTC)')).toBe('2026-12-27T12:00:00.000Z')
    expect(resetOf('Dec 28, 12:05am (UTC)')).toBe('2026-12-28T00:05:00.000Z')
    expect(resetOf('Dec 27, 11:59pm (UTC)')).toBe('2026-12-27T23:59:00.000Z')
  })

  it('finds the year around the turn of the year, both ways', () => {
    expect(resetOf('Jan 2, 7am (UTC)', Date.parse('2026-12-30T00:00:00.000Z'))).toBe('2027-01-02T07:00:00.000Z')
    expect(resetOf('Dec 31, 11pm (UTC)', Date.parse('2027-01-01T00:30:00.000Z'))).toBe('2026-12-31T23:00:00.000Z')
  })

  it('takes the offset of the reset itself on the day the clocks change', () => {
    const now = Date.parse('2026-03-28T22:00:00.000Z')
    // Budapest goes from UTC+1 to UTC+2 on 2026-03-29 at 01:00 UTC.
    expect(resetOf('Mar 29, 1:30am (Europe/Budapest)', now)).toBe('2026-03-29T00:30:00.000Z')
    expect(resetOf('Mar 29, 3:30am (Europe/Budapest)', now)).toBe('2026-03-29T01:30:00.000Z')
    expect(resetOf('Mar 28, 11pm (America/New_York)', now)).toBe('2026-03-29T03:00:00.000Z')
  })

  it.each([
    ['an unknown zone', 'Dec 27, 3:10am (Nowhere/Atall)'],
    ['an unknown month', 'Dez 27, 3:10am (UTC)'],
    ['an hour past 12', 'Dec 27, 13pm (UTC)'],
    ['a minute past 59', 'Dec 27, 3:60am (UTC)'],
    ['a time without a zone', 'Dec 27, 3:10am'],
    ['another form', 'in 3 hours'],
  ])('gives nothing for %s', (_name, reset) => {
    expect(resetOf(reset)).toBeUndefined()
  })

  it.each([
    ['no JSON', 'Error: offline'],
    ['an empty output', ''],
    ['a JSON that is not an object', '[]'],
    ['a run that failed', JSON.stringify({ is_error: true, result: SESSION })],
    ['no text', JSON.stringify({ is_error: false, result: 7 })],
  ])('gives nothing for %s', (_name, stdout) => {
    expect(planUsageOfCommand(stdout, NOW)).toBeUndefined()
  })
})

describe('usageProblemOfCommand', () => {
  it.each([
    ['', 'it is empty'],
    ['Error: offline', 'it is not JSON'],
    ['[]', 'it is not a JSON object'],
    [JSON.stringify({ is_error: true, result: SESSION }), 'it reports an error'],
    [JSON.stringify({ is_error: false, result: 7 }), 'it has no text'],
    [output(MODEL_WEEK), 'it has no line of a window'],
    [output('Current session: 1% used, resets soon'), 'the lines of the windows read in an unknown form'],
  ])('says why %j is not readable', (stdout, problem) => {
    expect(planUsageOfCommand(stdout, NOW)).toBeUndefined()
    expect(usageProblemOfCommand(stdout)).toBe(problem)
  })
})
