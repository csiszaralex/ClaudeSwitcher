/**
 * The daemon's connection as the main process sees it (`main/daemon-client.ts` `connection`), and
 * its message to the overlay (`OVERLAY_CHANNELS.daemonConnection`), the one home of both. Compiled
 * by the main and the renderer projects, so it imports no `node:` module.
 *
 * - `up`: the daemon host runs;
 * - `down`: the host was lost and a restart follows;
 * - `stopped`: the host was lost and no restart follows (`HOST_RESTART_LIMIT` ran out): only an app
 *   restart brings the daemon back.
 */
export type DaemonConnection = 'up' | 'down' | 'stopped'

/**
 * The push's payload: `true` for `up`, `false` for `down`, `'stopped'` for `stopped`. The booleans
 * are the payload from before `stopped` existed, so a reader that knows only them ignores
 * `'stopped'` and stays at the `false` that always came before it (a host is lost, `false`, before
 * its restarts can run out).
 */
type DaemonConnectionMessage = boolean | 'stopped'

export function connectionMessage(connection: DaemonConnection): DaemonConnectionMessage {
  switch (connection) {
    case 'up':
      return true
    case 'down':
      return false
    case 'stopped':
      return 'stopped'
  }
}

/** The connection a push carries, or `undefined` for anything else (IPC input). */
export function readDaemonConnection(raw: unknown): DaemonConnection | undefined {
  if (raw === true) return 'up'
  if (raw === false) return 'down'
  return raw === 'stopped' ? 'stopped' : undefined
}
