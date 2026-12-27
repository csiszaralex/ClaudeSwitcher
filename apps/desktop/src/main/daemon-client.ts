import type { UserDecision } from '@claudeswitcher/core'
import type { DaemonJob, DaemonState, DaemonUpdate } from '@claudeswitcher/daemon'
import type { AutoDecidedOutcome } from '../daemon-host/host.js'
import {
  describeMessage,
  readHostToMain,
  type HostToMain,
  type MainToHost,
  type ProbeKind,
  type StartMessage,
} from '../daemon-host/protocol.js'
import type { AppRuleProject } from '../shared/app-rules.js'
import type { DaemonConnection } from '../shared/daemon-connection.js'
import { hostRefusal, type HostDecideResult } from '../shared/decision-refusal.js'
import type { Language } from '../shared/i18n.js'
import type { DiagEvent } from './diagnostics.js'
import type { StateSource } from './state-relay.js'

/**
 * How long a decision waits for the host's reply before it counts as refused (`host-no-reply`, `shared/decision-refusal.ts`).
 * The host decides synchronously, so a reply comes at once unless its event loop is stuck; then the
 * user gets an answer instead of a panel that hangs. A late reply is dropped, and the state that
 * follows shows what became of the request. A bound, not a measurement.
 */
export const DECIDE_TIMEOUT_MS = 5000
/** At most this many restarts of a lost host within `HOST_RESTART_WINDOW_MS`; then it stays down (`stopped`). */
export const HOST_RESTART_LIMIT = 3
export const HOST_RESTART_WINDOW_MS = 60_000
/**
 * The wait before a restart, so a host that dies at once does not use up `HOST_RESTART_LIMIT` within
 * milliseconds, and the dead host's port is free again. A bound, not a measurement.
 */
export const HOST_RESTART_DELAY_MS = 1000

/** One forked host process, as the client uses it; `main/host-process.ts` adapts Electron's `UtilityProcess`. */
export interface HostProcess {
  /** The process id once it spawned (`UtilityProcess.pid`), for the log. */
  pid(): number | undefined
  post(message: MainToHost): void
  /** Every message the host posted, as it came. */
  onMessage(listener: (raw: unknown) => void): void
  /** The process ended, with its exit code. */
  onExit(listener: (code: number) => void): void
  /** Ends the process (`UtilityProcess.kill`). */
  kill(): void
}

export interface DaemonClientOptions {
  /** Starts a new host process (`utilityProcess.fork` of `daemon-host/index.ts`). */
  fork: () => HostProcess
  /** What every start of the host gets: the same on a restart, so the installed hooks stay valid. */
  start: { claudeDir: string; port: number; token: string }
  /** The GUI language the first start gets; `setLanguage` changes it for the running host and every restart. */
  language: Language
  /** How often the first start asks for the plan usage, in ms (0: never); `setUsagePoll` changes it for the running host and every restart. */
  usagePollMs: number
  /** The app rules the first start gets (main `app-rules.ts`); `setAppRules` changes them for the running host and every restart. */
  appRules: readonly AppRuleProject[]
  /**
   * The kept finishes and running ids a start gets (`StartMessage` `finishes`, `running`), called
   * for every start, the first and every restart: for the first, what `finishes.json` held; for a
   * restart, what main would write at that moment (`main/kept-finishes.ts` `keptFinishesOf`), so a
   * restarted host gets back the finishes its predecessor showed.
   */
  kept: () => Pick<StartMessage, 'finishes' | 'running'>
  /**
   * The current host's daemon holds no kept finish or running id of its start any more
   * (`finishes-settled`), at most once per host. It may come before the host's `started`.
   */
  onFinishesSettled: () => void
  /** True once the app quits: a lost host is then not restarted. */
  isQuitting: () => boolean
  /** One run of a daemon job (`DaemonOptions.onTimed`), for the `[perf]` line. */
  onTimed: (job: DaemonJob, ms: number, chars?: number) => void
  /**
   * The outcome of a decision of the host's decider, with its source: the auto-accept mode's
   * (`main/auto-accept.ts` `decided`) or an app rule's (`main/app-rules.ts` `appRuleOutcomeLine`,
   * counted by `main/allow-count.ts` `addRule`).
   */
  onAutoDecided: (outcome: AutoDecidedOutcome) => void
  /**
   * A diagnostic event (`main/diagnostics.ts` `record`): every one the host's daemon reports, and a
   * `closed` `host-lost` for every request the mirror held when its host was lost.
   */
  onDiagnostic: (event: DiagEvent) => void
}

/**
 * The daemon as main sees it, with the daemon in its host process. It mirrors the host's state: a
 * `state()` read is the last state the host sent, synchronous as before the move, and `subscribe`
 * hands on the host's updates (`StateSource`, for `createStateRelay`). Every member is a function
 * property, so it can be passed on unbound.
 */
export interface DaemonClient extends StateSource {
  /** The port the daemon listens on (the one the first start got). */
  readonly port: number
  /** The process probe the first start got. */
  readonly probe: ProbeKind
  /** The host's process id, for the log; `undefined` while there is no host. */
  readonly pid: () => number | undefined
  /** False while the host is lost (until a restart succeeded) and after the stop. */
  readonly isUp: () => boolean
  /**
   * `up` while `isUp`; `down` while the host is lost and a restart follows, and after the stop;
   * `stopped` once the restarts ran out (`HOST_RESTART_LIMIT`): it stays down until the app restarts.
   */
  readonly connection: () => DaemonConnection
  /** Calls `listener` with every change of `connection`; returns the function that unsubscribes. */
  readonly onConnection: (listener: (connection: DaemonConnection) => void) => () => void
  /** How many times a lost host was started again since the app started (each try counts). */
  readonly restarts: () => number
  /** The time of the daemon's latest successful scan (its heartbeat, `tick`); `undefined` before the first. */
  readonly lastScanAt: () => number | undefined
  /** When the last hook reached the daemon (`last-hook`, after a scan); `undefined` before the first, kept across restarts. */
  readonly lastHookAt: () => number | undefined
  /** Runs one scan in the host; resolves once it ended, or the host did (never rejects). */
  readonly refresh: () => Promise<void>
  /** The user's decision on a pending request; refused without a running host or a reply in time. Never rejects. */
  readonly decide: (id: string, decision: UserDecision) => Promise<HostDecideResult>
  /** The sessions in the auto-accept mode now; sent to the host when the set changed, and with every (re)start. */
  readonly setAutoAccept: (sessionIds: readonly string[]) => void
  /** The app rules now, every project; sent to the running host at once, and with every (re)start. */
  readonly setAppRules: (projects: readonly AppRuleProject[]) => void
  /** The GUI language now, for the statusLine's line; sent to the running host, and with every (re)start. */
  readonly setLanguage: (language: Language) => void
  /** How often the plan usage is asked for now, in ms (0: never); sent to the running host when it changed, and with every (re)start. */
  readonly setUsagePoll: (ms: number) => void
  /** Stops the daemon (its held requests get their empty 200s) and resolves once the host stopped or ended. No restart from then on. */
  readonly stop: () => Promise<void>
  /** Ends the host at once: the quit's last resort after a stop that did not finish in time (`quit-sequence.ts`). */
  readonly kill: () => void
}

type Phase = 'starting' | 'up' | 'down' | 'stopping' | 'stopped'

/** A copy of the app rules, so a later change of the caller's value reaches neither the client nor a message. */
function copyProjects(projects: readonly AppRuleProject[]): AppRuleProject[] {
  return projects.map((project) => ({ folder: project.folder, rules: [...project.rules] }))
}

/** A started host's answer to `start`. */
interface Started {
  port: number
  probe: ProbeKind
}

/**
 * Starts the daemon host and resolves with the client once its daemon listens; rejects, with the
 * host's reason, when the first start fails (the startup error dialog). A host that ends later
 * without a stop is lost: the client marks the daemon down (`isUp`, `onConnection`), drops the
 * pending requests from the mirror (their hook connections died with the host), refuses the
 * decisions waiting for a reply, and starts a new host with the same token and port after
 * `HOST_RESTART_DELAY_MS`, at most `HOST_RESTART_LIMIT` times within `HOST_RESTART_WINDOW_MS`; after
 * that it stays down and says so (`connection` `stopped`), and while the app quits it stays down
 * too. A restarted host scans once before the daemon counts as up again. Every start carries the
 * kept finishes and running ids main gives at that moment (`DaemonClientOptions.kept`).
 */
export async function startDaemonClient(options: DaemonClientOptions): Promise<DaemonClient> {
  let phase: Phase = 'starting'
  const phaseNow = (): Phase => phase
  let child: HostProcess | undefined
  let mirror: DaemonState = { sessions: [], decisions: [] }
  const listeners = new Set<(update: DaemonUpdate) => void>()
  const connectionListeners = new Set<(connection: DaemonConnection) => void>()
  let nextId = 1
  const pendingDecides = new Map<number, { resolve: (result: HostDecideResult) => void; timer: ReturnType<typeof setTimeout> }>()
  const pendingRefreshes = new Map<number, () => void>()
  let autoAccept: string[] = []
  let appRules: AppRuleProject[] = copyProjects(options.appRules)
  let language = options.language
  let usagePollMs = options.usagePollMs
  /** The set the current host has, as a key; `undefined` while there is no host. */
  let sentAutoAccept: string | undefined
  /** The times of the restarts within the window. */
  let restarts: number[] = []
  let restartTimer: ReturnType<typeof setTimeout> | undefined
  /** True once the restarts ran out: no restart follows any more (`connection` is `stopped`). */
  let gaveUp = false
  let restartCount = 0
  let lastScanAt: number | undefined
  let lastHookAt: number | undefined
  const stopWaiters: Array<() => void> = []

  function emit(update: DaemonUpdate): void {
    for (const listener of listeners) {
      // As the daemon's own `emit`: a failing listener must not keep the others from the update.
      try {
        listener(update)
      } catch (error) {
        console.error('[claudeswitcher] a daemon state listener failed', error)
      }
    }
  }

  function announce(connection: DaemonConnection): void {
    for (const listener of connectionListeners) {
      try {
        listener(connection)
      } catch (error) {
        console.error('[claudeswitcher] a daemon connection listener failed', error)
      }
    }
  }

  /** Answers every request still waiting for the host that ended. */
  function failPending(): void {
    for (const [id, pending] of pendingDecides) {
      clearTimeout(pending.timer)
      pending.resolve(hostRefusal('host-exited'))
      pendingDecides.delete(id)
    }
    for (const [id, resolve] of pendingRefreshes) {
      resolve()
      pendingRefreshes.delete(id)
    }
  }

  /** The messages of the current host other than the answers to `start` (those go to `launch`). */
  function handle(message: HostToMain): void {
    switch (message.kind) {
      case 'update':
        if (message.update.kind === 'state') mirror = message.update.state
        else lastScanAt = message.update.at
        emit(message.update)
        return
      case 'refreshed':
        pendingRefreshes.get(message.id)?.()
        pendingRefreshes.delete(message.id)
        return
      case 'decided': {
        const pending = pendingDecides.get(message.id)
        if (pending === undefined) return
        clearTimeout(pending.timer)
        pendingDecides.delete(message.id)
        pending.resolve(message.result)
        return
      }
      case 'auto-decided': {
        const { sessionId, toolName, result } = message
        options.onAutoDecided(
          message.source === 'app-rule'
            ? { sessionId, toolName, result, source: 'app-rule', rule: message.rule }
            : { sessionId, toolName, result, source: 'auto-accept' },
        )
        return
      }
      case 'timed':
        options.onTimed(message.job, message.ms, message.chars)
        return
      case 'log':
        // The host's own `console` lines, told apart from main's in the one log file (`log-file.ts`).
        console[message.level](`[host] ${message.text}`)
        return
      case 'diagnostic':
        options.onDiagnostic(message.event)
        return
      case 'last-hook':
        lastHookAt = message.at
        return
      case 'finishes-settled':
        options.onFinishesSettled()
        return
      case 'stopped':
        for (const done of stopWaiters.splice(0)) done()
        return
      case 'started':
      case 'start-failed':
        return
    }
  }

  /**
   * Forks a host and starts its daemon. Resolves once it listens; rejects when it reports a failed
   * start (the host is then ended) or ends first. The host's later end goes to `lost`.
   */
  function launch(): Promise<Started> {
    const host = options.fork()
    child = host
    sentAutoAccept = JSON.stringify(autoAccept)
    return new Promise<Started>((resolve, reject) => {
      let started = false
      host.onMessage((raw) => {
        if (child !== host) return
        const message = readHostToMain(raw)
        if (message === undefined) {
          console.error(`[claudeswitcher] ignored ${describeMessage(raw)} from the daemon host`)
          return
        }
        if (message.kind === 'started' && !started) {
          started = true
          resolve({ port: message.port, probe: message.probe })
          return
        }
        if (message.kind === 'start-failed' && !started) {
          started = true
          // No longer the current host, so its end goes nowhere: the caller decides what follows.
          child = undefined
          sentAutoAccept = undefined
          host.kill()
          reject(new Error(message.reason))
          return
        }
        handle(message)
      })
      host.onExit((code) => {
        if (child !== host) return
        child = undefined
        sentAutoAccept = undefined
        failPending()
        for (const done of stopWaiters.splice(0)) done()
        if (!started) {
          started = true
          reject(new Error(`the daemon host ended with code ${String(code)} before its daemon started`))
          return
        }
        lost(code)
      })
      const { finishes, running } = options.kept()
      host.post({
        kind: 'start',
        ...options.start,
        autoAccept: [...autoAccept],
        appRules: copyProjects(appRules),
        language,
        usagePollMs,
        finishes: finishes.map(({ sessionId, stoppedAt }) => ({ sessionId, stoppedAt })),
        running: [...running],
      })
    })
  }

  /** A host that was running ended without a stop. */
  function lost(code: number): void {
    if (phase === 'stopping' || phase === 'stopped') {
      phase = 'stopped'
      return
    }
    console.error(`[claudeswitcher] the daemon host ended unexpectedly with code ${String(code)}; the daemon is down`)
    const wasUp = phase === 'up'
    phase = 'down'
    if (mirror.decisions.length > 0) {
      for (let held = 0; held < mirror.decisions.length; held++) options.onDiagnostic({ kind: 'closed', reason: 'host-lost' })
      mirror = { ...mirror, decisions: [] }
      emit({ kind: 'state', state: mirror })
    }
    if (wasUp) announce('down')
    scheduleRestart()
  }

  function scheduleRestart(): void {
    if (options.isQuitting() || phase !== 'down') return
    const now = Date.now()
    restarts = restarts.filter((at) => now - at < HOST_RESTART_WINDOW_MS)
    if (restarts.length >= HOST_RESTART_LIMIT) {
      console.error(
        `[claudeswitcher] the daemon host was restarted ${String(HOST_RESTART_LIMIT)} times within ${String(HOST_RESTART_WINDOW_MS / 1000)} s; it stays down until the app restarts`,
      )
      gaveUp = true
      announce('stopped')
      return
    }
    restarts.push(now)
    restartTimer = setTimeout(() => {
      restartTimer = undefined
      void restart(restarts.length)
    }, HOST_RESTART_DELAY_MS)
  }

  async function restart(attempt: number): Promise<void> {
    if (options.isQuitting() || phase !== 'down') return
    restartCount += 1
    console.log(`[claudeswitcher] restarting the daemon host (restart ${String(attempt)} within ${String(HOST_RESTART_WINDOW_MS / 1000)} s)`)
    try {
      await launch()
    } catch (error) {
      console.error('[claudeswitcher] the daemon host did not start again', error)
      // `launch` ended a host that reported the failure, and neither its end nor that of a host that
      // ended before it started reaches `lost`: the next try is scheduled here.
      scheduleRestart()
      return
    }
    await refresh()
    // The quit may have begun meanwhile, or the new host ended already (its exit went to `lost`).
    // Read through a function: the check above would narrow `phase` across the awaits.
    if (phaseNow() !== 'down' || child === undefined) return
    phase = 'up'
    console.log(`[claudeswitcher] the daemon host is running again (pid ${String(child.pid())})`)
    announce('up')
  }

  function refresh(): Promise<void> {
    const host = child
    if (host === undefined) return Promise.resolve()
    const id = nextId++
    return new Promise<void>((resolve) => {
      pendingRefreshes.set(id, resolve)
      host.post({ kind: 'refresh', id })
    })
  }

  function decide(requestId: string, decision: UserDecision): Promise<HostDecideResult> {
    const host = child
    if (phase !== 'up' || host === undefined) return Promise.resolve(hostRefusal('host-not-running'))
    const id = nextId++
    return new Promise<HostDecideResult>((resolve) => {
      const timer = setTimeout(() => {
        pendingDecides.delete(id)
        console.error(`[claudeswitcher] the daemon host did not answer a decision within ${String(DECIDE_TIMEOUT_MS)} ms`)
        resolve(hostRefusal('host-no-reply'))
      }, DECIDE_TIMEOUT_MS)
      pendingDecides.set(id, { resolve, timer })
      host.post({ kind: 'decide', id, requestId, decision })
    })
  }

  let started: Started
  try {
    started = await launch()
  } catch (error) {
    phase = 'stopped'
    throw error
  }
  phase = 'up'

  return {
    port: started.port,
    probe: started.probe,
    pid: () => child?.pid(),
    isUp: () => phase === 'up',
    connection: () => (phase === 'up' ? 'up' : gaveUp ? 'stopped' : 'down'),
    onConnection: (listener) => {
      const entry = (connection: DaemonConnection): void => {
        listener(connection)
      }
      connectionListeners.add(entry)
      return () => {
        connectionListeners.delete(entry)
      }
    },
    restarts: () => restartCount,
    lastScanAt: () => lastScanAt,
    lastHookAt: () => lastHookAt,
    state: () => mirror,
    subscribe: (listener) => {
      // A wrapper of its own, so the same function subscribed twice is two subscriptions (as the daemon's).
      const entry = (update: DaemonUpdate): void => {
        listener(update)
      }
      listeners.add(entry)
      return () => {
        listeners.delete(entry)
      }
    },
    refresh,
    decide,
    setAutoAccept: (sessionIds) => {
      autoAccept = [...sessionIds]
      const key = JSON.stringify(autoAccept)
      if (child === undefined || key === sentAutoAccept) return
      sentAutoAccept = key
      child.post({ kind: 'auto-accept', sessions: [...autoAccept] })
    },
    setAppRules: (projects) => {
      appRules = copyProjects(projects)
      child?.post({ kind: 'app-rules', projects: copyProjects(appRules) })
    },
    setLanguage: (next) => {
      language = next
      child?.post({ kind: 'language', language })
    },
    setUsagePoll: (ms) => {
      if (ms === usagePollMs) return
      usagePollMs = ms
      child?.post({ kind: 'usage-poll', ms })
    },
    stop: () => {
      if (restartTimer !== undefined) clearTimeout(restartTimer)
      restartTimer = undefined
      const wasUp = phase === 'up'
      phase = phase === 'stopped' ? 'stopped' : 'stopping'
      if (wasUp) announce('down')
      const host = child
      if (host === undefined) {
        phase = 'stopped'
        return Promise.resolve()
      }
      return new Promise<void>((resolve) => {
        stopWaiters.push(resolve)
        host.post({ kind: 'stop' })
      })
    },
    kill: () => {
      if (child === undefined) return
      console.error('[claudeswitcher] ending the daemon host')
      child.kill()
    },
  }
}
