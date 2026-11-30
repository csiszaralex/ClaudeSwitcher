import { utilityProcess } from 'electron'
import type { HostProcess } from './daemon-client.js'

/**
 * The name of the daemon host's process: Electron's `ForkOptions.serviceName` ("Name of the process
 * that will appear in `name` property of `ProcessMetric` returned by `app.getAppMetrics` and
 * `child-process-gone` event of `app`", `electron.d.ts`).
 */
const HOST_SERVICE_NAME = 'ClaudeSwitcher daemon'

/**
 * Forks the daemon host (`entry`, the built `daemon-host/index.ts`) as an Electron utility process
 * and adapts it to `HostProcess`. Only after the app's `ready` event (`electron.d.ts`:
 * "`utilityProcess.fork` can only be called after the `ready` event has been emitted on `App`").
 * The host's stdout and stderr stay Electron's default, `inherit`: its `console` goes to main as
 * messages (`daemon-host/host.ts` `forwardConsole`), so only what bypasses `console` (a native
 * crash report) reaches the terminal of a repo build.
 */
export function forkDaemonHost(entry: string): HostProcess {
  const child = utilityProcess.fork(entry, [], { serviceName: HOST_SERVICE_NAME })
  return {
    pid: () => child.pid,
    post: (message) => {
      child.postMessage(message)
    },
    // Unlike `process.parentPort` in the host, the main side's `message` event carries the message itself.
    onMessage: (listener) => {
      child.on('message', listener)
    },
    onExit: (listener) => {
      child.on('exit', listener)
    },
    kill: () => {
      child.kill()
    },
  }
}
