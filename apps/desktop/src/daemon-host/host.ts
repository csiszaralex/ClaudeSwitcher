import { formatWithOptions } from 'node:util'
import type { ProcessProbe } from '@claudeswitcher/core'
import type { AutoDecider, Daemon, DaemonOptions } from '@claudeswitcher/daemon'
import type { ConsoleTarget } from '../main/log-file.js'
import { ALLOW_DECISION, autoAcceptTakes } from '../shared/auto-accept.js'
import { errorMessage } from '../shared/error-message.js'
import { hostRefusal } from '../shared/decision-refusal.js'
import { setLanguage } from '../shared/i18n.js'
import { statusLineText } from '../shared/plan-usage.js'
import {
  describeMessage,
  readMainToHost,
  type HostToMain,
  type LogLevel,
  type ProbeKind,
  type StartMessage,
} from './protocol.js'

/** The host's side of the channel to main: Electron's `process.parentPort`, faked in tests. */
export interface HostPort {
  /** Calls `listener` with every message main sent, as it came (the `data` of Electron's `MessageEvent`). */
  readonly onMessage: (listener: (raw: unknown) => void) => void
  readonly post: (message: HostToMain) => void
}

/** The part of the running daemon the host uses; `startDaemon`'s `Daemon` fits it. */
export type HostDaemon = Pick<Daemon, 'port' | 'subscribe' | 'refresh' | 'decide' | 'lastHookAt' | 'stop'>

/** What one outcome of an auto-accept decision tells main (`HostToMain` `auto-decided`). */
export type AutoDecidedOutcome = Omit<Extract<HostToMain, { kind: 'auto-decided' }>, 'kind'>

/**
 * The auto-accept mode's decider in the host. `decisionFor` must answer synchronously inside the
 * broker's `hold`, so the host keeps the set of sessions in the mode, which main sends on every
 * change and with every start (`setSessions`), and decides with `autoAcceptTakes`. Every outcome
 * goes to `report`; main counts and logs it (`main/auto-accept.ts` `decided`).
 */
export function createHostAutoDecider(report: (outcome: AutoDecidedOutcome) => void): {
  decider: AutoDecider
  setSessions: (sessionIds: readonly string[]) => void
} {
  let sessions = new Set<string>()
  return {
    decider: {
      decisionFor: (request) => (sessions.has(request.sessionId) && autoAcceptTakes(request) ? ALLOW_DECISION : undefined),
      decided: (request, result) => {
        report({ sessionId: request.sessionId, toolName: request.toolName, result })
      },
    },
    setSessions: (sessionIds) => {
      sessions = new Set(sessionIds)
    },
  }
}

const LEVELS: readonly LogLevel[] = ['log', 'warn', 'error']

/**
 * Sends every `console.log`, `console.warn` and `console.error` of the host to main as a `log`
 * message, formatted here the way `console` formats (so an `Error` keeps its stack), instead of
 * printing it: main writes it to its log with a prefix (`main/daemon-client.ts`). The daemon and
 * core log through `console`, so no call site changes.
 */
export function forwardConsole(target: ConsoleTarget, post: (message: HostToMain) => void): void {
  for (const level of LEVELS) {
    target[level] = (...args: unknown[]): void => {
      post({ kind: 'log', level, text: formatWithOptions({ colors: false }, ...args) })
    }
  }
}

export interface HostDeps {
  port: HostPort
  startDaemon: (options: DaemonOptions) => Promise<HostDaemon>
  /** Creates the process probe: the native one, else the PowerShell fallback (`daemon-host/index.ts`). */
  createProbe: () => { probe: ProcessProbe; kind: ProbeKind }
  /** Ends the host process (`process.exit`). */
  exit: (code: number) => void
}

/**
 * The daemon host: runs the daemon on main's `start` and answers main's messages (`MainToHost`),
 * keeping the GUI language main sends (`start`, `language`) for the statusLine's line,
 * forwarding the daemon's updates, timings, diagnostic events and auto-accept outcomes
 * (`HostToMain`), and after a scan the time of the last hook when it changed (`last-hook`). A message it
 * cannot read is logged by its kind only and dropped. One `start` per process: main forks a new host
 * for a restart. On `stop` it stops the daemon (a stop that failed is logged), answers `stopped`
 * and exits; a `stop` during the start waits for it.
 */
export function runDaemonHost(deps: HostDeps): void {
  const { port } = deps
  const auto = createHostAutoDecider((outcome) => {
    port.post({ kind: 'auto-decided', ...outcome })
  })
  let daemon: HostDaemon | undefined
  let starting: Promise<void> | undefined
  let stopping = false

  async function start(message: StartMessage): Promise<void> {
    auto.setSessions(message.autoAccept)
    setLanguage(message.language)
    try {
      const { probe, kind } = deps.createProbe()
      const running = await deps.startDaemon({
        claudeDir: message.claudeDir,
        probe,
        port: message.port,
        token: message.token,
        onTimed: (job, ms, chars) => {
          port.post(chars === undefined ? { kind: 'timed', job, ms } : { kind: 'timed', job, ms, chars })
        },
        autoDecider: auto.decider,
        onDiagnostic: (event) => {
          port.post({ kind: 'diagnostic', event })
        },
        // The statusLine's line in the GUI language this process got from main (`setLanguage`).
        statusLineText: (report) => statusLineText(report),
      })
      daemon = running
      // At most one message per scan, only when a hook came since the last one.
      let postedHookAt: number | undefined
      running.subscribe((update) => {
        port.post({ kind: 'update', update })
        if (update.kind !== 'tick') return
        const at = running.lastHookAt()
        if (at === undefined || at === postedHookAt) return
        postedHookAt = at
        port.post({ kind: 'last-hook', at })
      })
      port.post({ kind: 'started', port: running.port, probe: kind })
    } catch (error) {
      port.post({ kind: 'start-failed', reason: errorMessage(error) })
    }
  }

  async function refresh(id: number): Promise<void> {
    // `refresh` never rejects (the daemon logs a failed scan), so the reply always goes.
    if (daemon !== undefined && !stopping) await daemon.refresh()
    port.post({ kind: 'refreshed', id })
  }

  async function stop(): Promise<void> {
    if (stopping) return
    stopping = true
    await starting
    try {
      await daemon?.stop()
    } catch (error) {
      console.error('[daemon-host] the daemon stop failed', error)
    }
    daemon = undefined
    port.post({ kind: 'stopped' })
    deps.exit(0)
  }

  port.onMessage((raw) => {
    const message = readMainToHost(raw)
    if (message === undefined) {
      console.error(`[daemon-host] ignored ${describeMessage(raw)}`)
      return
    }
    switch (message.kind) {
      case 'start':
        if (starting !== undefined || stopping) {
          console.warn('[daemon-host] a second start was ignored')
          return
        }
        starting = start(message)
        return
      case 'refresh':
        void refresh(message.id)
        return
      case 'decide': {
        const result = daemon === undefined || stopping ? hostRefusal('host-not-running') : daemon.decide(message.requestId, message.decision)
        port.post({ kind: 'decided', id: message.id, result })
        return
      }
      case 'auto-accept':
        auto.setSessions(message.sessions)
        return
      case 'language':
        setLanguage(message.language)
        return
      case 'stop':
        void stop()
        return
    }
  })
}
