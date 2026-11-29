import type { DaemonState, DaemonUpdate } from '@claudeswitcher/daemon'
import { describe, expect, it } from 'vitest'
import { OVERLAY_CHANNELS } from '../shared/overlay-channels.js'
import { createStateRelay, type StateSource } from './state-relay.js'

const EMPTY: DaemonState = { sessions: [], decisions: [] }
const ONE: DaemonState = {
  sessions: [{ sessionId: '6f1c2a3e-0000-4000-8000-000000000141', name: 'alpha', cwd: 'p:\\proj\\alpha', status: 'idle', activity: {} }],
  decisions: [],
}

/** A source the test drives: `emit` sends an update to every listener subscribed at the time. */
function fakeSource(): StateSource & { emit: (update: DaemonUpdate) => void; listeners: number } {
  const listeners = new Set<(update: DaemonUpdate) => void>()
  return {
    state: () => EMPTY,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit: (update) => {
      for (const listener of listeners) listener(update)
    },
    get listeners() {
      return listeners.size
    },
  }
}

function relayWith(visible: { now: boolean }) {
  const source = fakeSource()
  const sent: [string, unknown][] = []
  const relay = createStateRelay({
    source,
    send: (channel, payload) => sent.push([channel, payload]),
    isVisible: () => visible.now,
  })
  return { source, sent, relay }
}

describe('createStateRelay', () => {
  it('forwards every changed state at once, the overlay shown or hidden', () => {
    const visible = { now: false }
    const { source, sent } = relayWith(visible)
    source.emit({ kind: 'state', state: ONE })
    visible.now = true
    source.emit({ kind: 'state', state: EMPTY })
    expect(sent).toEqual([
      [OVERLAY_CHANNELS.stateChanged, ONE],
      [OVERLAY_CHANNELS.stateChanged, EMPTY],
    ])
  })

  it('forwards the heartbeat only while the overlay shows', () => {
    const visible = { now: true }
    const { source, sent } = relayWith(visible)
    source.emit({ kind: 'tick', at: 1000 })
    visible.now = false
    source.emit({ kind: 'tick', at: 4000 })
    expect(sent).toEqual([[OVERLAY_CHANNELS.stateTick, 1000]])
  })

  it('sends the latest heartbeat before the overlay is shown, and nothing before the first one', () => {
    const visible = { now: false }
    const { source, sent, relay } = relayWith(visible)
    relay.beforeShown()
    expect(sent).toEqual([])

    source.emit({ kind: 'tick', at: 1000 })
    source.emit({ kind: 'tick', at: 4000 })
    relay.beforeShown()
    expect(sent).toEqual([[OVERLAY_CHANNELS.stateTick, 4000]])
  })

  it('stops forwarding when stopped', () => {
    const { source, sent, relay } = relayWith({ now: true })
    relay.stop()
    source.emit({ kind: 'state', state: ONE })
    source.emit({ kind: 'tick', at: 1000 })
    expect(sent).toEqual([])
    expect(source.listeners).toBe(0)
  })
})
