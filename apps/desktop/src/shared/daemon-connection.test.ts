import { describe, expect, it } from 'vitest'
import { connectionMessage, readDaemonConnection, type DaemonConnection } from './daemon-connection.js'

describe('the daemonConnection push', () => {
  it('reads back every connection it sends', () => {
    for (const connection of ['up', 'down', 'stopped'] satisfies DaemonConnection[]) {
      expect(readDaemonConnection(structuredClone(connectionMessage(connection)))).toBe(connection)
    }
  })

  it('keeps the booleans of the older payload, so a reader that knows only them still works', () => {
    expect(connectionMessage('up')).toBe(true)
    expect(connectionMessage('down')).toBe(false)
  })

  it('reads nothing else', () => {
    for (const raw of [undefined, null, 0, 1, 'up', 'down', 'Stopped', { up: true }]) {
      expect(readDaemonConnection(raw)).toBeUndefined()
    }
  })
})
