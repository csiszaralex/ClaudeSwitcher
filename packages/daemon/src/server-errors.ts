import type { Server } from 'node:http'

/**
 * Logs every later `error` event of the daemon's HTTP server. An EventEmitter `error` without a
 * listener throws, which would be an uncaught exception in the main process; the listener
 * `startDaemon` adds for the listen only rejects its promise, which does nothing once it has
 * settled, so without this an error after the listen would pass in silence.
 */
export function logServerErrors(server: Server): void {
  server.on('error', (error) => {
    console.error('[daemon] server error', error)
  })
}
