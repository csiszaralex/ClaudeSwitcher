import type { DaemonState, DaemonUpdate } from '@claudeswitcher/daemon'
import { OVERLAY_CHANNELS } from '../shared/overlay-channels.js'

/**
 * Where the main process gets the daemon's state for the overlay: the current state and every
 * update. The daemon runs in its host process, and main's client of it (`daemon-client.ts`
 * `DaemonClient`, which mirrors the host's state) is the source; before issue #15 it was the
 * in-process `Daemon`, and the move changed only what implements this.
 */
export interface StateSource {
  /** The daemon's current state. */
  state(): DaemonState
  /** Calls `listener` with every update from now on; returns the function that unsubscribes. */
  subscribe(listener: (update: DaemonUpdate) => void): () => void
}

/** Every member is a function property, so it can be passed on unbound. */
export interface StateRelay {
  /**
   * The overlay is about to get its `shown` signal: the latest heartbeat goes to it first, since
   * none went while it was hidden. Nothing before the first heartbeat.
   */
  readonly beforeShown: () => void
  /** Stops forwarding. */
  readonly stop: () => void
}

/**
 * Forwards the daemon's updates to the overlay's page (`send`, the overlay window's push):
 *
 * - Every changed state, at once, whether the overlay shows or not. The daemon sends a state only
 *   when it changed, so a hidden overlay gets no more than a real change costs, and it has the fresh
 *   list the moment it appears: its `shown` handler selects from the list it already holds
 *   (`selectOnShow`), so a state sent only on `shown` could arrive after that selection.
 * - The heartbeat (`tick`) only while the overlay shows (`isVisible`). It comes after every scan
 *   (`POLL_INTERVAL_MS`) and changes only the status bar's "lista frissítve" time, which a hidden
 *   overlay does not show; skipping it spares the hidden page a render every scan. The latest one
 *   is kept and goes out on `beforeShown`, so the time is right from the first frame.
 */
export function createStateRelay(options: {
  source: StateSource
  send: (channel: string, payload: unknown) => void
  isVisible: () => boolean
}): StateRelay {
  const { source, send, isVisible } = options
  let lastTickAt: number | undefined
  const unsubscribe = source.subscribe((update) => {
    switch (update.kind) {
      case 'state':
        send(OVERLAY_CHANNELS.stateChanged, update.state)
        return
      case 'tick':
        lastTickAt = update.at
        if (isVisible()) send(OVERLAY_CHANNELS.stateTick, update.at)
        return
    }
  })
  return {
    beforeShown: () => {
      if (lastTickAt !== undefined) send(OVERLAY_CHANNELS.stateTick, lastTickAt)
    },
    stop: unsubscribe,
  }
}
