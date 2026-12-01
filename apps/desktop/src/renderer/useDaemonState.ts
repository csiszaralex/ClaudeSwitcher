import type { DaemonState } from '@claudeswitcher/daemon'
import { useEffect, useState } from 'react'
import { readDaemonConnection, type DaemonConnection } from '../shared/daemon-connection.js'
import { readTickAt, sanitizeState } from './state-message.js'

export interface OverlayState extends DaemonState {
  /**
   * False until the daemon's state has arrived from the main process (while the first request is
   * retried, too), and while the main process says the daemon is down (`daemonConnection`, its host
   * process was lost) until it says it is back: the list is not the daemon's live one then.
   */
  connected: boolean
  /**
   * True while the main process says the daemon stopped for good (`daemonConnection` `'stopped'`:
   * its host's restarts ran out), so only an app restart brings it back; `connected` is false then.
   */
  stopped: boolean
  /**
   * When the daemon last signalled that it is alive (`Date.now()`): the time of its latest scan
   * (the heartbeat, `OVERLAY_CHANNELS.stateTick`), or the arrival of a pushed state. `undefined`
   * until a signal came. Not the time of the last CHANGE: the daemon does not resend an identical
   * snapshot, so "no change" and "stopped" can be told apart only through this signal.
   */
  checkedAt: number | undefined
  /**
   * The count of applied states (a push or the reply to the initial request). From it the top
   * ErrorBoundary knows a new state came and can retry rendering. The heartbeat does not increase
   * it: the same state would fail the same way.
   */
  stateVersion: number
}

/**
 * The wait before the given retry of the initial state request. It starts at a quarter second and
 * stops at ten seconds: a failure that passes is retried fast, one that stays is not hammered.
 */
export function retryDelayMs(attempt: number): number {
  return Math.min(10_000, 250 * 2 ** Math.max(0, attempt - 1))
}

/**
 * The daemon's state from the main process: requested once when the page loads
 * (`OVERLAY_CHANNELS.state`), then every change as the main process pushes it (`stateChanged`),
 * the heartbeat (`stateTick`) and the daemon going down, back, or down for good (`daemonConnection`).
 * Every state goes through `sanitizeState`, every heartbeat through `readTickAt`, every connection
 * through `readDaemonConnection`: anything can come over the IPC.
 */
export function useDaemonState(): OverlayState {
  const [state, setState] = useState<DaemonState>({ sessions: [], decisions: [] })
  const [received, setReceived] = useState(false)
  const [connection, setConnection] = useState<DaemonConnection>('up')
  const [checkedAt, setCheckedAt] = useState<number | undefined>()
  const [stateVersion, setStateVersion] = useState(0)

  useEffect(() => {
    const api = window.claudeswitcher
    let closed = false
    let attempt = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    // Once a push has arrived, the reply to the request must not overwrite it: the main process may
    // have read that reply before the change the push carries.
    let receivedPush = false

    const apply = (next: DaemonState): void => {
      setState(next)
      setStateVersion((version) => version + 1)
      setReceived(true)
    }
    // The latest signal wins: the heartbeat sent before a `shown` may be older than a state pushed
    // while the overlay was hidden.
    const alive = (at: number): void => {
      setCheckedAt((current) => (current === undefined || at > current ? at : current))
    }

    // The pushes are subscribed BEFORE the request. The main process pushes only changes, so a
    // change between a request made first and the subscription would be lost, and the overlay would
    // stay stale until something changes AGAIN.
    const stopState = api.onStateChanged((raw) => {
      if (closed) return
      const clean = sanitizeState(raw)
      if (clean === undefined) return
      receivedPush = true
      // A pushed state proves that the daemon is alive, as a heartbeat does.
      alive(Date.now())
      apply(clean)
    })
    const stopTick = api.onStateTick((raw) => {
      if (closed) return
      const at = readTickAt(raw)
      if (at !== undefined) alive(at)
    })
    // Only the main process's word starts or ends a loss of the connection: a state pushed while the
    // daemon is down (its lost requests taken off the list) does not make it connected.
    const stopConnection = api.onDaemonConnection((raw) => {
      if (closed) return
      const next = readDaemonConnection(raw)
      if (next !== undefined) setConnection(next)
    })

    // A failed request (or a reply of the wrong shape) is retried, or the overlay would show no
    // list until the next change, which on an idle machine may be long. The `.catch` is there
    // because an uncaught rejection in the renderer would be silent.
    const request = (): void => {
      api
        .state()
        .then((raw) => {
          if (closed) return
          const clean = sanitizeState(raw)
          if (clean === undefined) throw new Error('the state has an unexpected shape')
          if (!receivedPush) apply(clean)
          // A sign for a test launch in the renderer's console: the hidden overlay loads its page
          // too, so the line proves that React ran and the IPC answered.
          console.info('[overlay] live updates connected')
        })
        .catch((error: unknown) => {
          if (closed) return
          console.error('[overlay] could not read the initial state', error)
          attempt += 1
          retry = setTimeout(request, retryDelayMs(attempt))
        })
    }
    request()

    return () => {
      closed = true
      if (retry !== undefined) clearTimeout(retry)
      stopState()
      stopTick()
      stopConnection()
    }
  }, [])

  return { ...state, connected: received && connection === 'up', stopped: connection === 'stopped', checkedAt, stateVersion }
}
