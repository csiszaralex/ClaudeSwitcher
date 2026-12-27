import { formatWithOptions } from 'node:util'
import type { ProcessProbe } from '@claudeswitcher/core'
import type { AutoDecider, Daemon, DaemonOptions } from '@claudeswitcher/daemon'
import type { ConsoleTarget } from '../main/log-file.js'
import { appRuleDecision, type AppRuleProject } from '../shared/app-rules.js'
import { ALLOW_DECISION, autoAcceptTakes } from '../shared/auto-accept.js'
import { errorMessage } from '../shared/error-message.js'
import { hostRefusal } from '../shared/decision-refusal.js'
import { setLanguage } from '../shared/i18n.js'
import { statusLineText } from '../shared/plan-usage.js'
import {
  describeMessage,
  readMainToHost,
  type AutoDecisionSource,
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
export type HostDaemon = Pick<Daemon, 'port' | 'subscribe' | 'refresh' | 'decide' | 'lastHookAt' | 'setUsagePoll' | 'stop'>

/** `Omit` over each member of a union, so each keeps its own fields. */
type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** What one outcome of an automatic decision tells main (`HostToMain` `auto-decided`), with its source. */
export type AutoDecidedOutcome = OmitEach<Extract<HostToMain, { kind: 'auto-decided' }>, 'kind'>

/**
 * The host's decider: the auto-accept mode first, then the app rules. `decisionFor` must answer
 * synchronously inside the broker's `hold`, so the host keeps what main sends on every change and
 * with every start: the sessions in the mode (`setSessions`) and the app rules (`setProjects`).
 *
 * 1. A session in the mode whose request `autoAcceptTakes`: `ALLOW_DECISION`, as before app rules.
 * 2. Else an app rule of the session's project (`shared/app-rules.ts` `appRuleDecision`, with the
 *    session's registry facts the broker passes): `ALLOW_DECISION` too, the plain allow, never a
 *    rule for Claude Code.
 * 3. Else `undefined`: the request is held as usual.
 *
 * Every outcome goes to `report` with the part that allowed it (`source`, and the app rule's text);
 * main counts and logs the mode's (`main/auto-accept.ts` `decided`) and logs an app rule's
 * (`main/app-rules.ts` `appRuleOutcomeLine`) and counts it with its rule (`main/allow-count.ts`
 * `addRule`). The broker calls `decided` synchronously right after
 * the `decisionFor` that gave the decision, with the same request, so the source is kept by the
 * request's id only until then.
 */
export function createHostAutoDecider(report: (outcome: AutoDecidedOutcome) => void): {
  decider: AutoDecider
  setSessions: (sessionIds: readonly string[]) => void
  setProjects: (projects: readonly AppRuleProject[]) => void
} {
  let sessions = new Set<string>()
  let projects: readonly AppRuleProject[] = []
  /** The source of each decision `decisionFor` gave and `decided` has not reported yet, by request id. */
  const sources = new Map<string, AutoDecisionSource>()
  return {
    decider: {
      decisionFor: (request, session) => {
        if (sessions.has(request.sessionId) && autoAcceptTakes(request)) {
          sources.set(request.id, { source: 'auto-accept' })
          return ALLOW_DECISION
        }
        const allowed = appRuleDecision(request, session, projects)
        if (allowed === undefined) return undefined
        sources.set(request.id, { source: 'app-rule', rule: allowed.rule })
        return ALLOW_DECISION
      },
      decided: (request, result) => {
        const source = sources.get(request.id)
        sources.delete(request.id)
        if (source === undefined) {
          // The broker reports only a decision `decisionFor` gave; nothing to attribute this one to.
          console.error(`[daemon-host] an automatic decision of ${request.toolName} without a source was not reported`)
          return
        }
        report({ sessionId: request.sessionId, toolName: request.toolName, result, ...source })
      },
    },
    setSessions: (sessionIds) => {
      sessions = new Set(sessionIds)
    },
    setProjects: (next) => {
      projects = next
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
 * keeping the GUI language main sends (`start`, `language`) for the statusLine's line and the
 * auto-accept set and app rules for its decider (`start`, `auto-accept`, `app-rules`), passing on
 * how often the plan usage is asked for (`start`, `usage-poll`),
 * forwarding the daemon's updates, timings, diagnostic events and its decider's outcomes
 * (`HostToMain`), and after a scan the time of the last hook when it changed (`last-hook`). The
 * start's kept finishes and running ids go to the daemon, which reports once when it holds none of
 * them any more (`finishes-settled`). A message it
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
  /** What main sent last, so a change during the daemon's start is not lost. */
  let usagePollMs = 0

  async function start(message: StartMessage): Promise<void> {
    auto.setSessions(message.autoAccept)
    auto.setProjects(message.appRules)
    setLanguage(message.language)
    usagePollMs = message.usagePollMs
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
        usagePollMs,
        keptFinishes: message.finishes,
        runningAtQuit: message.running,
        // Posted at once, also when the daemon reports it inside `startDaemon` (a start without
        // candidates), before `started`: main's client hands on every message of its host as it
        // comes, before the start's answer too (`main/daemon-client.ts` `launch`).
        onFinishesSettled: () => {
          port.post({ kind: 'finishes-settled' })
        },
      })
      daemon = running
      if (usagePollMs !== message.usagePollMs) running.setUsagePoll(usagePollMs)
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
    const message = readMainToHost(raw, (line) => {
      console.warn(`[daemon-host] ${line}`)
    })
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
      case 'app-rules':
        auto.setProjects(message.projects)
        return
      case 'language':
        setLanguage(message.language)
        return
      case 'usage-poll':
        usagePollMs = message.ms
        daemon?.setUsagePoll(message.ms)
        return
      case 'stop':
        void stop()
        return
    }
  })
}
