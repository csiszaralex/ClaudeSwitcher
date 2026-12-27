import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { createUsagePoll, findClaude, type UsageRun } from './usage-poll.js'

// Invented numbers in the measured shape (core `usage-command.ts`).
const NOW = Date.parse('2026-12-27T00:30:00.000Z')
const EVERY_MS = 5 * 60_000
const ANSWER = JSON.stringify({ is_error: false, result: 'Current session: 12% used · resets Dec 27, 3:10am (UTC)' })

let log: MockInstance<typeof console.log>
let warn: MockInstance<typeof console.warn>

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A poll whose runs the test ends by hand; run n (from 1) has the pid 1000 + n. */
function harness() {
  const runs: { signal: AbortSignal; answer: (stdout: string) => void; fail: (reason: string) => void }[] = []
  const usages: unknown[] = []
  const poll = createUsagePoll(
    (signal): UsageRun => {
      const output = new Promise<string>((resolve, reject) => {
        runs.push({
          signal,
          answer: resolve,
          fail: (reason) => {
            reject(new Error(reason))
          },
        })
      })
      return { pid: 1000 + runs.length, output }
    },
    (usage) => usages.push(usage),
    EVERY_MS,
  )
  const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)
  return { poll, runs, usages, settle }
}

describe('createUsagePoll', () => {
  it('asks at the first tick with a live session and hands on the answer with its arrival time', async () => {
    const h = harness()
    h.poll.tick(NOW, 0, undefined)
    expect(h.runs).toHaveLength(0)
    h.poll.tick(NOW, 1, undefined)
    vi.setSystemTime(NOW + 4000)
    h.runs[0]?.answer(ANSWER)
    await h.settle()
    expect(h.usages).toEqual([{ fiveHour: { usedPercentage: 12, resetsAt: Date.parse('2026-12-27T03:10:00.000Z') }, reportedAt: NOW + 4000 }])
  })

  it('asks again only a period after the last try, also after a failed one', async () => {
    const h = harness()
    h.poll.tick(NOW, 1, undefined)
    h.runs[0]?.fail('offline')
    await h.settle()
    h.poll.tick(NOW + EVERY_MS - 1, 1, undefined)
    expect(h.runs).toHaveLength(1)
    h.poll.tick(NOW + EVERY_MS, 1, undefined)
    expect(h.runs).toHaveLength(2)
  })

  it('does not ask while the held usage is young, whoever reported it', () => {
    const h = harness()
    h.poll.tick(NOW, 1, NOW - EVERY_MS + 1)
    expect(h.runs).toHaveLength(0)
    h.poll.tick(NOW, 1, NOW - EVERY_MS)
    expect(h.runs).toHaveLength(1)
  })

  it('follows a new period at once, and 0 turns it off', async () => {
    const h = harness()
    h.poll.tick(NOW, 1, undefined)
    h.runs[0]?.answer(ANSWER)
    await h.settle()
    h.poll.setEvery(0)
    h.poll.tick(NOW + 10 * EVERY_MS, 1, NOW)
    expect(h.runs).toHaveLength(1)
    h.poll.setEvery(2 * EVERY_MS)
    h.poll.tick(NOW + 2 * EVERY_MS - 1, 1, NOW)
    expect(h.runs).toHaveLength(1)
    h.poll.tick(NOW + 2 * EVERY_MS, 1, NOW)
    expect(h.runs).toHaveLength(2)
  })

  it('never runs two at once', () => {
    const h = harness()
    h.poll.tick(NOW, 1, undefined)
    h.poll.tick(NOW + 2 * EVERY_MS, 1, undefined)
    expect(h.runs).toHaveLength(1)
  })

  it("claims its run's pid while it runs and shortly after, and no other", async () => {
    const h = harness()
    expect(h.poll.isOwnPid(1001)).toBe(false)
    h.poll.tick(NOW, 1, undefined)
    expect(h.poll.isOwnPid(1001)).toBe(true)
    expect(h.poll.isOwnPid(1002)).toBe(false)
    h.runs[0]?.answer(ANSWER)
    await h.settle()
    vi.setSystemTime(NOW + 9_999)
    expect(h.poll.isOwnPid(1001)).toBe(true)
    vi.setSystemTime(NOW + 10_000)
    expect(h.poll.isOwnPid(1001)).toBe(false)
  })

  it('logs an outcome once, until it changes', async () => {
    const h = harness()
    const ends = [
      () => h.runs.at(-1)?.fail('the run failed (1)'),
      () => h.runs.at(-1)?.fail('the run failed (1)'),
      () => h.runs.at(-1)?.answer('not JSON'),
      () => h.runs.at(-1)?.answer(ANSWER),
      () => h.runs.at(-1)?.answer(ANSWER),
    ]
    for (const [n, end] of ends.entries()) {
      h.poll.tick(NOW + n * EVERY_MS, 1, undefined)
      end()
      await h.settle()
    }
    expect(h.runs).toHaveLength(5)
    expect(warn.mock.calls.flat()).toEqual(['[usage] claude /usage: the run failed (1)', '[usage] the answer of claude /usage was not readable: it is not JSON'])
    expect(log.mock.calls.flat()).toEqual(['[usage] the plan usage was read with claude /usage'])
  })

  it('says once that claude.exe was not found, and keeps looking', async () => {
    const run = vi.fn(() => undefined)
    const poll = createUsagePoll(run, () => undefined, EVERY_MS)
    poll.tick(NOW, 1, undefined)
    await vi.advanceTimersByTimeAsync(0)
    poll.tick(NOW + EVERY_MS, 1, undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('ends the running run at stop, silently, and starts none after', async () => {
    const h = harness()
    h.poll.tick(NOW, 1, undefined)
    h.poll.stop()
    expect(h.runs[0]?.signal.aborted).toBe(true)
    h.runs[0]?.answer(ANSWER)
    await h.settle()
    h.poll.tick(NOW + EVERY_MS, 1, undefined)
    expect(h.runs).toHaveLength(1)
    expect(h.usages).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('findClaude', () => {
  const HOME = path.resolve('home')
  const NATIVE = path.join(HOME, '.local', 'bin', 'claude.exe')
  const TOOLS = path.resolve('tools')

  it("prefers the native installer's place, then takes the PATH's first", () => {
    const search = ['relative', path.resolve('empty'), TOOLS].join(path.delimiter)
    const there = new Set([NATIVE, path.join(TOOLS, 'claude.exe'), path.join('relative', 'claude.exe')])
    expect(findClaude(HOME, search, (file) => there.has(file))).toBe(NATIVE)
    there.delete(NATIVE)
    expect(findClaude(HOME, search, (file) => there.has(file))).toBe(path.join(TOOLS, 'claude.exe'))
    expect(findClaude(HOME, search, () => false)).toBeUndefined()
  })
})
