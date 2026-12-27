import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SeenFinish } from '../shared/session-finished.js'
import {
  KEPT_FINISHES_VERSION,
  KEPT_FINISHES_WRITE_DELAY_MS,
  createKeptFinishes,
  keptFinishesOf,
  keptFinishesPath,
  keptFinishesText,
  loadKeptFinishes,
  readKeptFinishes,
  seedSeenFinishes,
  startListsOf,
  type KeptFinishes,
  type KeptSession,
} from './kept-finishes.js'

// Invented ids and times only.
const ALPHA = '5f0c2a1e-8b7d-4c3e-9a21-0d6e4f7b8c90'
const BETA = '9a3e7d52-1c4b-4f8e-b6a0-2e5d9c1f7a34'
const GAMMA = 'c1d8f0b6-7e2a-4935-8d4c-5b9a0e3f6d21'
const DELTA = 'e7b2c4d9-3f1a-4a6b-8c5e-1d0f9a2b7c63'
const T1 = 1_796_625_600_000
const T2 = 1_796_625_720_000
const T3 = 1_796_625_840_000

const GOOD: KeptFinishes = {
  finishes: [
    { sessionId: ALPHA, stoppedAt: T1, mark: 'unseen' },
    { sessionId: BETA, stoppedAt: T2, mark: 'seen' },
    { sessionId: GAMMA, stoppedAt: T3, mark: 'cleared' },
  ],
  running: [DELTA],
}

const fileOf = (value: unknown): string => JSON.stringify(value)

const session = (sessionId: string, extra: Partial<KeptSession> = {}): KeptSession => ({ sessionId, status: 'idle', ...extra })

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('keptFinishesPath', () => {
  it('names finishes.json in the given directory', () => {
    expect(keptFinishesPath('p:\\data\\desktop')).toBe(path.join('p:\\data\\desktop', 'finishes.json'))
  })
})

describe('readKeptFinishes', () => {
  it('reads a good file', () => {
    expect(readKeptFinishes(fileOf({ version: KEPT_FINISHES_VERSION, ...GOOD }))).toEqual({ ok: true, kept: GOOD })
    expect(readKeptFinishes(fileOf({ version: 1, finishes: [], running: [] }))).toEqual({ ok: true, kept: { finishes: [], running: [] } })
  })

  it('names the reason of every bad file', () => {
    const good = { version: 1, ...GOOD }
    const entry = GOOD.finishes[0]!
    const cases: Array<[string, string]> = [
      ['{', 'not-json'],
      ['', 'not-json'],
      [fileOf([]), 'not-an-object'],
      [fileOf(null), 'not-an-object'],
      [fileOf('text'), 'not-an-object'],
      [fileOf({ ...good, extra: true }), 'keys'],
      [fileOf({ finishes: [], running: [] }), 'keys'],
      [fileOf({ ...good, version: 2 }), 'version'],
      [fileOf({ ...good, version: '1' }), 'version'],
      [fileOf({ ...good, finishes: {} }), 'entries'],
      [fileOf({ ...good, finishes: [ALPHA] }), 'entries'],
      [fileOf({ ...good, finishes: [{ ...entry, sessionId: '' }] }), 'entries'],
      [fileOf({ ...good, finishes: [{ ...entry, sessionId: 5 }] }), 'entries'],
      [fileOf({ ...good, finishes: [{ ...entry, stoppedAt: '1' }] }), 'entries'],
      [fileOf({ ...good, finishes: [{ ...entry, stoppedAt: null }] }), 'entries'],
      [fileOf({ ...good, finishes: [{ ...entry, mark: 'green' }] }), 'entries'],
      [fileOf({ ...good, finishes: [{ sessionId: ALPHA, stoppedAt: T1 }] }), 'entries'],
      [fileOf({ ...good, finishes: [{ ...entry, extra: 1 }] }), 'entries'],
      [fileOf({ ...good, finishes: [entry, { ...entry, stoppedAt: T2 }] }), 'entries'],
      [fileOf({ ...good, running: DELTA }), 'running'],
      [fileOf({ ...good, running: [''] }), 'running'],
      [fileOf({ ...good, running: [7] }), 'running'],
      [fileOf({ ...good, running: [DELTA, DELTA] }), 'running'],
    ]
    for (const [text, reason] of cases) {
      expect(readKeptFinishes(text), text).toEqual({ ok: false, reason })
    }
  })
})

describe('loadKeptFinishes', () => {
  const file = keptFinishesPath('p:\\data\\desktop')

  it('reads the file at its path', async () => {
    const lines: string[] = []
    const read = vi.fn(() => Promise.resolve(fileOf({ version: 1, ...GOOD })))
    expect(await loadKeptFinishes('p:\\data\\desktop', (line) => lines.push(line), read)).toEqual(GOOD)
    expect(read).toHaveBeenCalledWith(file)
    expect(lines).toEqual([])
  })

  it('starts empty without a log line when the file is missing', async () => {
    const lines: string[] = []
    const missing = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    expect(await loadKeptFinishes('p:\\data\\desktop', (line) => lines.push(line), () => Promise.reject(missing))).toEqual({
      finishes: [],
      running: [],
    })
    expect(lines).toEqual([])
  })

  it('starts empty with one line naming the reason, never the content, for a bad or unreadable file', async () => {
    const busy = Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' })
    const cases: Array<[() => Promise<string>, string]> = [
      [() => Promise.reject(busy), 'unreadable'],
      [() => Promise.resolve('{'), 'not-json'],
      [() => Promise.resolve(fileOf({ version: 2, ...GOOD })), 'version'],
      [() => Promise.resolve(fileOf({ version: 1, ...GOOD, running: [DELTA, DELTA] })), 'running'],
      [() => Promise.resolve(fileOf({ version: 1, finishes: [{ sessionId: ALPHA, stoppedAt: T1, mark: 'x' }], running: [] })), 'entries'],
    ]
    for (const [read, reason] of cases) {
      const lines: string[] = []
      expect(await loadKeptFinishes('p:\\data\\desktop', (line) => lines.push(line), read)).toEqual({ finishes: [], running: [] })
      expect(lines).toEqual([`[claudeswitcher] finishes.json not used (${reason}); starting without kept finishes`])
      for (const secret of [ALPHA, DELTA, String(T1), 'EBUSY']) expect(lines[0]).not.toContain(secret)
    }
  })
})

describe('seedSeenFinishes and startListsOf', () => {
  it('seeds the seen and cleared marks, and leaves the unseen ones out', () => {
    const seen = new Map<string, SeenFinish>()
    seedSeenFinishes(seen, GOOD)
    expect([...seen]).toEqual([
      [BETA, { stoppedAt: T2, cleared: false }],
      [GAMMA, { stoppedAt: T3, cleared: true }],
    ])
  })

  it('hands every entry, without its mark, and the running ids to the start', () => {
    expect(startListsOf(GOOD)).toEqual({
      finishes: [
        { sessionId: ALPHA, stoppedAt: T1 },
        { sessionId: BETA, stoppedAt: T2 },
        { sessionId: GAMMA, stoppedAt: T3 },
      ],
      running: [DELTA],
    })
  })
})

describe('keptFinishesOf', () => {
  it('writes every listed finish with the mark finishesSeen gives for that stoppedAt', () => {
    const seen = new Map<string, SeenFinish>([
      [BETA, { stoppedAt: T2, cleared: false }],
      [GAMMA, { stoppedAt: T3, cleared: true }],
      // A mark of an older finish: the newer one is unseen.
      [DELTA, { stoppedAt: T1, cleared: true }],
    ])
    const sessions = [
      session(DELTA, { stoppedAt: T3 }),
      session(GAMMA, { stoppedAt: T3 }),
      session(ALPHA, { stoppedAt: T1 }),
      session(BETA, { stoppedAt: T2 }),
    ]
    expect(keptFinishesOf(sessions, seen, undefined).finishes).toEqual([
      { sessionId: ALPHA, stoppedAt: T1, mark: 'unseen' },
      { sessionId: BETA, stoppedAt: T2, mark: 'seen' },
      { sessionId: GAMMA, stoppedAt: T3, mark: 'cleared' },
      { sessionId: DELTA, stoppedAt: T3, mark: 'unseen' },
    ])
  })

  it('leaves out a listed session without a stoppedAt, kept or not', () => {
    const seen = new Map<string, SeenFinish>([[ALPHA, { stoppedAt: T1, cleared: false }]])
    const carried = { finishes: [{ sessionId: ALPHA, stoppedAt: T1 }], running: [] }
    expect(keptFinishesOf([session(ALPHA, { status: 'working' })], seen, carried).finishes).toEqual([])
  })

  it('keeps the mark of an answer read while its session works again, not an unread one', () => {
    const answered = session(ALPHA, { status: 'working', activity: { buriedAnswerAt: T1 } })
    for (const cleared of [false, true]) {
      const seen = new Map<string, SeenFinish>([[ALPHA, { stoppedAt: T1, cleared }]])
      expect(keptFinishesOf([answered], seen, undefined).finishes).toEqual([{ sessionId: ALPHA, stoppedAt: T1, mark: cleared ? 'cleared' : 'seen' }])
    }
    expect(keptFinishesOf([answered], new Map(), undefined).finishes).toEqual([])
    const older = new Map<string, SeenFinish>([[ALPHA, { stoppedAt: T1 - 1, cleared: false }]])
    expect(keptFinishesOf([answered], older, undefined).finishes).toEqual([])
  })

  it('counts a working and a waiting session as running, and an idle one that waits on a session it prompted, never a plain idle one', () => {
    // An invented pipe in the measured shape (design doc "Cross-session messages").
    const pipe = String.raw`\\.\pipe\LOCAL\cc-msg-0a1b2c3d4e5f60718293a4b5c6d7e8f9`
    const sessions = [
      session(DELTA, { status: 'working' }),
      session(BETA, { status: 'waiting' }),
      session(ALPHA, { stoppedAt: T1, name: 'alpha', messagingSocketPath: pipe }),
      session(GAMMA, { status: 'idle', stoppedAt: T2 }),
      session('f0e1d2c3-b4a5-4968-8776-655443322110', { status: 'working', activity: { promptedBy: [{ pipe, name: 'alpha' }] } }),
    ]
    expect(keptFinishesOf(sessions, new Map(), undefined).running).toEqual([ALPHA, BETA, DELTA, 'f0e1d2c3-b4a5-4968-8776-655443322110'])
    expect(keptFinishesOf([session(ALPHA, { stoppedAt: T1, messagingSocketPath: pipe })], new Map(), undefined).running).toEqual([])
  })

  it('carries the entries and running ids of the last start only while their session is unlisted, and not once settled', () => {
    const seen = new Map<string, SeenFinish>([[GAMMA, { stoppedAt: T3, cleared: true }]])
    const carried = {
      finishes: [
        { sessionId: GAMMA, stoppedAt: T3 },
        { sessionId: ALPHA, stoppedAt: T1 },
      ],
      running: [DELTA, BETA],
    }
    const listed = [session(ALPHA), session(BETA)]
    expect(keptFinishesOf(listed, seen, carried)).toEqual({
      finishes: [{ sessionId: GAMMA, stoppedAt: T3, mark: 'cleared' }],
      running: [DELTA],
    })
    expect(keptFinishesOf([], seen, carried)).toEqual({
      finishes: [
        { sessionId: ALPHA, stoppedAt: T1, mark: 'unseen' },
        { sessionId: GAMMA, stoppedAt: T3, mark: 'cleared' },
      ],
      running: [BETA, DELTA],
    })
    // Settled: nothing is carried any more.
    expect(keptFinishesOf([], seen, undefined)).toEqual({ finishes: [], running: [] })
  })
})

describe('keptFinishesText', () => {
  it('is the indented JSON with a final newline, the same text for the same content', () => {
    const text = keptFinishesText(GOOD)
    expect(text.endsWith('}\n')).toBe(true)
    expect(JSON.parse(text)).toEqual({ version: 1, ...GOOD })
    expect(text).toBe(`${JSON.stringify({ version: 1, ...GOOD }, null, 2)}\n`)
    expect(readKeptFinishes(text)).toEqual({ ok: true, kept: GOOD })
  })
})

describe('createKeptFinishes', () => {
  const file = keptFinishesPath('p:\\data\\desktop')
  const changed: KeptFinishes = { finishes: [{ sessionId: ALPHA, stoppedAt: T1, mark: 'seen' }], running: [] }
  const changedAgain: KeptFinishes = { finishes: [{ sessionId: ALPHA, stoppedAt: T1, mark: 'cleared' }], running: [] }

  type Write = (file: string, text: string) => Promise<void>

  function harness(initial: KeptFinishes = GOOD, write = vi.fn<Write>(() => Promise.resolve())) {
    const lines: string[] = []
    const errors: Array<[string, unknown]> = []
    const store = createKeptFinishes({
      file,
      initial,
      write,
      log: (line) => lines.push(line),
      error: (line, error) => errors.push([line, error]),
    })
    return { store, write, lines, errors }
  }

  /** Lets the write chain's promises run. */
  async function settle(): Promise<void> {
    for (let turn = 0; turn < 5; turn++) await Promise.resolve()
  }

  it('writes nothing for a start that changes nothing, also at a flush', async () => {
    vi.useFakeTimers()
    const { store, write } = harness()
    store.observe({ finishes: [...GOOD.finishes].reverse(), running: GOOD.running })
    await vi.advanceTimersByTimeAsync(KEPT_FINISHES_WRITE_DELAY_MS * 3)
    await store.flush()
    expect(write).not.toHaveBeenCalled()
  })

  it('writes once, KEPT_FINISHES_WRITE_DELAY_MS after the first change, the newest text', async () => {
    vi.useFakeTimers()
    const { store, write } = harness()
    store.observe(changed)
    await vi.advanceTimersByTimeAsync(KEPT_FINISHES_WRITE_DELAY_MS - 1000)
    store.observe(changedAgain)
    await vi.advanceTimersByTimeAsync(999)
    expect(write).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(write.mock.calls).toEqual([[file, keptFinishesText(changedAgain)]])
    await vi.advanceTimersByTimeAsync(KEPT_FINISHES_WRITE_DELAY_MS * 3)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('writes at most once per KEPT_FINISHES_WRITE_DELAY_MS under constant change', async () => {
    vi.useFakeTimers()
    const { store, write } = harness()
    for (let second = 0; second < 20; second++) {
      store.observe({ finishes: [{ sessionId: ALPHA, stoppedAt: T1 + second, mark: 'unseen' }], running: [] })
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(write).toHaveBeenCalledTimes(4)
  })

  it('flush cancels the timer and writes the current text at once', async () => {
    vi.useFakeTimers()
    const { store, write } = harness()
    store.observe(changed)
    await store.flush()
    expect(write.mock.calls).toEqual([[file, keptFinishesText(changed)]])
    await vi.advanceTimersByTimeAsync(KEPT_FINISHES_WRITE_DELAY_MS * 2)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('never overlaps two writes, and the last text wins', async () => {
    vi.useFakeTimers()
    const finishers: Array<() => void> = []
    let inFlight = 0
    let most = 0
    const write = vi.fn<Write>(() => {
      inFlight += 1
      most = Math.max(most, inFlight)
      return new Promise<void>((resolve) => {
        finishers.push(() => {
          inFlight -= 1
          resolve()
        })
      })
    })
    const { store } = harness(GOOD, write)
    store.observe(changed)
    await vi.advanceTimersByTimeAsync(KEPT_FINISHES_WRITE_DELAY_MS)
    expect(write).toHaveBeenCalledTimes(1)
    store.observe(changedAgain)
    const flushed = store.flush()
    await settle()
    // The first write is still in flight: the flush waits for it.
    expect(write).toHaveBeenCalledTimes(1)
    finishers[0]!()
    await settle()
    expect(write).toHaveBeenCalledTimes(2)
    finishers[1]!()
    await flushed
    expect(most).toBe(1)
    expect(write.mock.calls.at(-1)).toEqual([file, keptFinishesText(changedAgain)])
  })

  it('logs a failing write once per run of failures, and once more when a write succeeds again', async () => {
    vi.useFakeTimers()
    let failing = true
    const write = vi.fn<Write>(() => (failing ? Promise.reject(new Error('EPERM: operation not permitted')) : Promise.resolve()))
    const { store, lines, errors } = harness(GOOD, write)
    store.observe(changed)
    await store.flush()
    store.observe(changedAgain)
    await store.flush()
    expect(write).toHaveBeenCalledTimes(2)
    expect(errors).toEqual([
      ['[claudeswitcher] could not write finishes.json; the marks live in memory until a write succeeds', expect.any(Error)],
    ])
    failing = false
    store.observe(changed)
    await store.flush()
    expect(lines).toEqual(['[claudeswitcher] finishes.json written again'])
    expect(errors).toHaveLength(1)
  })
})
