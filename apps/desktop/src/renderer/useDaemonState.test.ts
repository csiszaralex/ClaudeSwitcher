// @vitest-environment happy-dom
import type { SessionView } from '@claudeswitcher/core'
import type { DaemonState } from '@claudeswitcher/daemon'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeSwitcherApi } from '../preload/api.js'
import { retryDelayMs, useDaemonState } from './useDaemonState.js'

describe('retryDelayMs', () => {
  it('backs off exponentially from a quarter second', () => {
    expect(retryDelayMs(1)).toBe(250)
    expect(retryDelayMs(2)).toBe(500)
    expect(retryDelayMs(3)).toBe(1000)
  })

  it('caps the wait at ten seconds so a lasting failure is not hammered', () => {
    expect(retryDelayMs(99)).toBe(10_000)
  })
})

/** An invented idle session; `n` tells them apart. */
function session(n: number, name: string): SessionView {
  return { sessionId: `6f1c2a3e-0000-4000-8000-${String(n).padStart(12, '0')}`, name, cwd: `p:\\proj\\${name}`, status: 'idle', activity: {} }
}

const ALPHA: DaemonState = { sessions: [session(1, 'alpha')], decisions: [] }
const BETA: DaemonState = { sessions: [session(2, 'beta')], decisions: [] }

/** The fixed clock of these tests; only `Date` is faked unless a test fakes the timers too. */
const NOW = Date.parse('2026-11-28T10:00:00.000Z')

/**
 * The part of the preload API the hook uses, faked: `state` answers with what the test gives
 * (`reply`), and `pushState`/`pushTick`/`pushConnection` act as the main process's pushes, to the
 * listeners subscribed at the time.
 */
function fakeBridge(reply: () => Promise<unknown>) {
  const stateListeners = new Set<(raw: unknown) => void>()
  const tickListeners = new Set<(raw: unknown) => void>()
  const connectionListeners = new Set<(raw: unknown) => void>()
  const listen = (listeners: Set<(raw: unknown) => void>) => (callback: (raw: unknown) => void) => {
    listeners.add(callback)
    return () => {
      listeners.delete(callback)
    }
  }
  const api = {
    state: vi.fn(reply),
    onStateChanged: vi.fn(listen(stateListeners)),
    onStateTick: vi.fn(listen(tickListeners)),
    onDaemonConnection: vi.fn(listen(connectionListeners)),
  }
  // Only these four are used by the hook; any other call fails the test loudly.
  window.claudeswitcher = api as unknown as ClaudeSwitcherApi
  return {
    api,
    listeners: () => stateListeners.size + tickListeners.size + connectionListeners.size,
    pushState: (raw: unknown) => {
      act(() => {
        for (const listener of stateListeners) listener(raw)
      })
    },
    pushTick: (raw: unknown) => {
      act(() => {
        for (const listener of tickListeners) listener(raw)
      })
    },
    pushConnection: (raw: unknown) => {
      act(() => {
        for (const listener of connectionListeners) listener(raw)
      })
    },
  }
}

/** Lets the pending promise chains run, inside `act`. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
  })
}

/** A reply the test resolves when it wants. */
function deferred(): { promise: Promise<unknown>; resolve: (value: unknown) => void } {
  let resolve: (value: unknown) => void = () => undefined
  const promise = new Promise<unknown>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useDaemonState', () => {
  it('shows the state of the initial request, and is connected from then on', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const bridge = fakeBridge(() => Promise.resolve(structuredClone(ALPHA)))
    const { result } = renderHook(() => useDaemonState())
    expect(result.current.connected).toBe(false)

    await settle()
    expect(result.current.sessions).toEqual(ALPHA.sessions)
    expect(result.current.connected).toBe(true)
    expect(result.current.stateVersion).toBe(1)
    // The request alone is no heartbeat.
    expect(result.current.checkedAt).toBeUndefined()
    expect(bridge.api.state).toHaveBeenCalledTimes(1)
  })

  it('subscribes to the pushes before it asks for the state', () => {
    const bridge = fakeBridge(() => new Promise<unknown>(() => undefined))
    renderHook(() => useDaemonState())
    const [subscribed] = bridge.api.onStateChanged.mock.invocationCallOrder
    const [asked] = bridge.api.state.mock.invocationCallOrder
    expect(subscribed).toBeLessThan(asked!)
  })

  it('shows every pushed state, and takes its arrival as a sign of life', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const bridge = fakeBridge(() => Promise.resolve(structuredClone(ALPHA)))
    const { result } = renderHook(() => useDaemonState())
    await settle()

    bridge.pushState(structuredClone(BETA))
    expect(result.current.sessions).toEqual(BETA.sessions)
    expect(result.current.stateVersion).toBe(2)
    expect(result.current.checkedAt).toBe(NOW)
  })

  it('ignores a malformed push and keeps the list it has', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const bridge = fakeBridge(() => Promise.resolve(structuredClone(ALPHA)))
    const { result } = renderHook(() => useDaemonState())
    await settle()

    for (const raw of [undefined, null, 'state', { sessions: 'no' }]) bridge.pushState(raw)
    expect(result.current.sessions).toEqual(ALPHA.sessions)
    expect(result.current.stateVersion).toBe(1)
    expect(result.current.checkedAt).toBeUndefined()
  })

  it('keeps a pushed state when the reply of the earlier request lands after it', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const late = deferred()
    const bridge = fakeBridge(() => late.promise)
    const { result } = renderHook(() => useDaemonState())

    bridge.pushState(structuredClone(BETA))
    expect(result.current.connected).toBe(true)
    late.resolve(structuredClone(ALPHA))
    await settle()
    expect(result.current.sessions).toEqual(BETA.sessions)
    expect(result.current.stateVersion).toBe(1)
  })

  it('takes the heartbeat time, never moves it back, ignores a malformed one, and does not count it as a state', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const bridge = fakeBridge(() => Promise.resolve(structuredClone(ALPHA)))
    const { result } = renderHook(() => useDaemonState())
    await settle()

    bridge.pushTick(NOW)
    expect(result.current.checkedAt).toBe(NOW)
    bridge.pushTick(NOW - 3000)
    bridge.pushTick('now')
    bridge.pushTick(Number.NaN)
    expect(result.current.checkedAt).toBe(NOW)
    bridge.pushTick(NOW + 3000)
    expect(result.current.checkedAt).toBe(NOW + 3000)
    expect(result.current.stateVersion).toBe(1)
  })

  it('retries a failed request with the back-off, and stays disconnected until a state arrives', async () => {
    vi.useFakeTimers()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    let calls = 0
    const bridge = fakeBridge(() => {
      calls += 1
      if (calls === 1) return Promise.reject(new Error('no handler yet'))
      if (calls === 2) return Promise.resolve({ sessions: 'no' })
      return Promise.resolve(structuredClone(ALPHA))
    })
    const { result } = renderHook(() => useDaemonState())
    await settle()
    expect(result.current.connected).toBe(false)
    expect(errors).toHaveBeenCalledTimes(1)

    await act(() => vi.advanceTimersByTimeAsync(retryDelayMs(1)))
    // The reply of the wrong shape counts as a failure too.
    expect(bridge.api.state).toHaveBeenCalledTimes(2)
    expect(result.current.connected).toBe(false)
    expect(errors).toHaveBeenCalledTimes(2)

    await act(() => vi.advanceTimersByTimeAsync(retryDelayMs(2)))
    expect(bridge.api.state).toHaveBeenCalledTimes(3)
    expect(result.current.connected).toBe(true)
    expect(result.current.sessions).toEqual(ALPHA.sessions)
  })

  it('goes disconnected when the daemon goes down, keeps the list, and connects again when it is back', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const bridge = fakeBridge(() => Promise.resolve(structuredClone(ALPHA)))
    const { result } = renderHook(() => useDaemonState())
    await settle()
    expect(result.current.connected).toBe(true)

    bridge.pushConnection(false)
    expect(result.current.connected).toBe(false)
    expect(result.current.sessions).toEqual(ALPHA.sessions)
    // A state pushed while down (the lost requests taken off) shows, but connects nothing.
    bridge.pushState(structuredClone(BETA))
    expect(result.current.sessions).toEqual(BETA.sessions)
    expect(result.current.connected).toBe(false)

    bridge.pushConnection(true)
    expect(result.current.connected).toBe(true)
  })

  it('tells the three connection states apart: up, down and stopped for good', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const bridge = fakeBridge(() => Promise.resolve(structuredClone(ALPHA)))
    const { result } = renderHook(() => useDaemonState())
    await settle()
    expect(result.current).toMatchObject({ connected: true, stopped: false })

    bridge.pushConnection(false)
    expect(result.current).toMatchObject({ connected: false, stopped: false })
    bridge.pushConnection('stopped')
    expect(result.current).toMatchObject({ connected: false, stopped: true })
    // The list stays as it was, as while the daemon is down.
    expect(result.current.sessions).toEqual(ALPHA.sessions)
  })

  it('ignores a connection push it cannot read', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const bridge = fakeBridge(() => Promise.resolve(structuredClone(ALPHA)))
    const { result } = renderHook(() => useDaemonState())
    await settle()

    for (const raw of [undefined, null, 0, 'false', 'Stopped', { up: false }]) bridge.pushConnection(raw)
    expect(result.current).toMatchObject({ connected: true, stopped: false })
  })

  it('stays disconnected on an up push before any state arrived', () => {
    const bridge = fakeBridge(() => new Promise<unknown>(() => undefined))
    const { result } = renderHook(() => useDaemonState())
    bridge.pushConnection(true)
    expect(result.current.connected).toBe(false)
  })

  it('unsubscribes and stops retrying on unmount', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const bridge = fakeBridge(() => Promise.reject(new Error('no handler yet')))
    const { unmount } = renderHook(() => useDaemonState())
    await settle()
    expect(bridge.listeners()).toBe(3)

    unmount()
    expect(bridge.listeners()).toBe(0)
    await vi.advanceTimersByTimeAsync(retryDelayMs(99))
    expect(bridge.api.state).toHaveBeenCalledTimes(1)
  })
})
