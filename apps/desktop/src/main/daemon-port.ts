/**
 * The daemon's fixed port. Not ephemeral, because the installed hooks get this URL in
 * settings.json: a port that changed on every restart would make them dead after each restart.
 *
 * Its one home: the daemon binds it (in its host process, started with it by `main/index.ts`
 * `startDaemonClient`), and the installed hooks point at it (`claude-integration.ts`, which re-exports it). The renderer never gets it: the overlay
 * reads the daemon's state over IPC.
 */
export const DAEMON_PORT = 47821
