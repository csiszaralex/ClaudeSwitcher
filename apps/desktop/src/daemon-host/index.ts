import { createWin32ProcessProbe } from '@claudeswitcher/core'
import { runUsageCommand, startDaemon } from '@claudeswitcher/daemon'
import { createNativeProcessProbe } from '../main/process-probe.js'
import { forwardConsole, runDaemonHost, type HostPort } from './host.js'

/**
 * The daemon host: the entry point of the Electron `utilityProcess` that runs the daemon (the hook
 * server, the scan, the process probe and the decision broker) on an event loop of its own, apart
 * from the main process's window work (`main/daemon-client.ts` forks it). It talks to main only over
 * `process.parentPort` (`daemon-host/protocol.ts`).
 */

// Electron sets it in a utility process only (`electron.d.ts`: "A `Electron.ParentPort` property if
// this is a `UtilityProcess` (or `null` otherwise)").
const parentPort = process.parentPort as Electron.ParentPort | null
if (parentPort === null) throw new Error('daemon-host: not started as an Electron utility process')

const port: HostPort = {
  // `ParentPort`'s `message` event carries a `MessageEvent`; the message itself is its `data`.
  onMessage: (listener) => {
    parentPort.on('message', (event) => {
      listener(event.data)
    })
  },
  post: (message) => {
    parentPort.postMessage(message)
  },
}

// First, so every later line, the daemon's and core's included, reaches main's log.
forwardConsole(console, port.post)

// As in main (`main/index.ts`): only observed, so the process still ends on an uncaught exception,
// and main restarts it (`daemon-client.ts`).
process.on('uncaughtExceptionMonitor', (error, origin) => {
  console.error(`[daemon-host] ${origin}`, error)
})
// As in main: logged, and the host goes on. It holds every session's permission requests, so one
// stray promise must not end it.
process.on('unhandledRejection', (reason) => {
  console.error('[daemon-host] unhandled rejection', reason)
})

runDaemonHost({
  port,
  startDaemon: (options) => startDaemon({ ...options, runUsageCommand }),
  // The native probe first; PowerShell only when koffi cannot be loaded, as before the move.
  createProbe: () => {
    const native = createNativeProcessProbe()
    return native === undefined ? { probe: createWin32ProcessProbe(), kind: 'powershell' } : { probe: native, kind: 'native' }
  },
  exit: (code) => {
    process.exit(code)
  },
})
