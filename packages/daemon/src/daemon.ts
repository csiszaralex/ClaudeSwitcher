import type { Server as HttpServer, IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { performance } from 'node:perf_hooks'
import { serve, type ServerType } from '@hono/node-server'
import {
  DAEMON_HOST,
  POLL_INTERVAL_MS,
  isElicitation,
  MCP_TOOL_PREFIX,
  planUsageOf,
  statusLineModelOf,
  type HeldPlanUsage,
  type PlanUsage,
  type ProcessProbe,
  type SessionView,
  type UserDecision,
} from '@claudeswitcher/core'
import { createAckWatch } from './ack-watch.js'
import { DecisionBroker, systemClock, type AutoDecider, type DecideResult, type PendingDecisionView } from './decision-broker.js'
import { createRegistryWatch, diagnosticText, type DiagnosticEvent } from './diagnostics.js'
import { createHookApp } from './hook-server.js'
import { isKnownNotificationType } from './notification-types.js'
import { scanSessions } from './scanner.js'
import { logServerErrors } from './server-errors.js'
import { SessionStore, type KeptFinish } from './session-store.js'
import { createTranscriptCache } from './transcript-cache.js'
import { createToken } from './token.js'
import { createUsagePoll, type RunUsageCommand } from './usage-poll.js'

export type { AutoDecider, PendingDecisionView } from './decision-broker.js'
export type { KeptFinish, SessionFacts } from './session-store.js'
export type { DiagnosticEvent } from './diagnostics.js'
export { createToken, isToken } from './token.js'
export { runUsageCommand } from './usage-poll.js'

export interface DaemonState {
  sessions: SessionView[]
  decisions: PendingDecisionView[]
  /**
   * The account's plan usage from the latest report that carried one, whichever source gave it: a
   * terminal session's statusLine (core `plan-usage.ts` `planUsageOf`) or the daemon's own question
   * (`usage-poll.ts`, only with `DaemonOptions.runUsageCommand`). Kept until the next such report; a
   * report without it does not clear it. Absent until the first, and after a restart of the daemon.
   */
  usage?: HeldPlanUsage | undefined
}

/** What the statusLine reply line is built from (`DaemonOptions.statusLineText`). */
export interface StatusLineReport {
  /** The model's name the report gave (core `statusLineModelOf`, for example `Opus 5.5`). */
  model?: string | undefined
  /** The plan usage the daemon holds after the report (`DaemonState.usage`). */
  usage?: PlanUsage | undefined
  /** When the report arrived (`Date.now()`). */
  now: number
}

/**
 * What the daemon tells a `subscribe` listener: a changed state (an identical snapshot is not sent
 * again), or a heartbeat (`tick`) after every successful scan, with its time (`Date.now()`). The
 * heartbeat is how a reader tells "alive, no change" from "the scanning stopped".
 */
export type DaemonUpdate = { kind: 'state'; state: DaemonState } | { kind: 'tick'; at: number }

export interface Daemon {
  readonly port: number
  readonly token: string
  state(): DaemonState
  /**
   * Calls `listener` with every update (`DaemonUpdate`) from now on, never with the current state:
   * read that with `state()` after subscribing. Returns the function that unsubscribes. A listener
   * must not change the state it gets; one that throws is logged, and the others still get the update.
   */
  subscribe(listener: (update: DaemonUpdate) => void): () => void
  refresh(): Promise<void>
  /** The user's decision on a pending request (from the overlay, over IPC). */
  decide(id: string, decision: UserDecision): DecideResult
  /** When the last hook request that passed the token check arrived (`Date.now()`); `undefined` before the first. */
  lastHookAt(): number | undefined
  /** Changes how often the plan usage is asked for (`DaemonOptions.usagePollMs`); 0 turns it off. */
  setUsagePoll(ms: number): void
  stop(): Promise<void>
}

/** The daemon's periodic jobs that `DaemonOptions.onTimed` reports. */
export type DaemonJob = 'scan' | 'broadcast'

export interface DaemonOptions {
  claudeDir: string
  probe: ProcessProbe
  /** The poll period in ms, `POLL_INTERVAL_MS` by default. 0 turns it off (for tests). */
  pollMs?: number | undefined
  /**
   * The port the daemon binds to. 0: ephemeral (for tests). The desktop app passes a fixed port,
   * because the installed hooks get a fixed URL in settings.json.
   */
  port?: number | undefined
  /** The daemon's token. Random when not given. The desktop app passes a persistent token, for the same reason. */
  token?: string | undefined
  /**
   * Called after every run of a periodic job with its time in ms (`performance.now()`), for the
   * desktop app's performance log. `scan`: one `refresh` that ran a scan (a call that joined the
   * running one is not counted), failed ones too, its wall time (the scan is asynchronous, so other
   * work interleaves). `broadcast`: one state broadcast, the time of its synchronous body (building
   * the state, `JSON.stringify`, the comparison with the last state and the calls of the `subscribe`
   * listeners), and the serialised state's length in UTF-16 code units (`chars`), also when the state
   * equals the last one and is not sent. Must not throw.
   */
  onTimed?: ((job: DaemonJob, ms: number, chars?: number) => void) | undefined
  /**
   * Asked about every newly held permission request before any listener hears of it
   * (`AutoDecider`): a request it decides is answered and closed at once, so no broadcast and no
   * later `state()` carries it. None by default: every request is held for the user.
   */
  autoDecider?: AutoDecider | undefined
  /**
   * Called with every diagnostic event (`DiagnosticEvent`, `diagnostics.ts`), where it happens: a
   * registry file the scan dropped, an unknown notification type, a Claude Code version seen first,
   * a decision Claude Code did not acknowledge, a held request that ended. A throw is logged.
   */
  onDiagnostic?: ((event: DiagnosticEvent) => void) | undefined
  /**
   * Builds the line the statusLine command prints from a report (`StatusLineReport`). The desktop
   * app writes it in the GUI language. The model's name alone when not given. A throw answers an
   * empty line.
   */
  statusLineText?: ((report: StatusLineReport) => string) | undefined
  /**
   * Runs Claude Code's `/usage` for the plan usage (`usage-poll.ts` `runUsageCommand`), asked after
   * a scan at most every `usagePollMs`. Not given: the usage comes only from the statusLine, and
   * the daemon starts no Claude Code (the tests).
   */
  runUsageCommand?: RunUsageCommand | undefined
  /** How often `runUsageCommand` is asked, in ms; 0, the default, is never. `Daemon.setUsagePoll` changes it. */
  usagePollMs?: number | undefined
  /**
   * The finishes of an earlier run (`KeptFinish`), restored at their session's first listing when
   * the transcript shows no turn since (`session-store.ts` `SessionStore.keep`). None by default.
   */
  keptFinishes?: readonly KeptFinish[] | undefined
  /**
   * The session ids that were running (not idle) at the end of an earlier run. Such a session that
   * the first listing finds idle, with a last turn record that ends a turn, gets a new finish stamped
   * with that record's time (`SessionStore.keep`). None by default.
   */
  runningAtQuit?: readonly string[] | undefined
  /**
   * Called once, when neither a kept finish nor a session running at quit waits for its listing any
   * more: during `startDaemon` when it got none, else right after the state broadcast that settled
   * the last one. A throw is logged.
   */
  onFinishesSettled?: (() => void) | undefined
}

/** The reply line without `DaemonOptions.statusLineText`: the model's name, else nothing. */
function modelOnly(report: StatusLineReport): string {
  return report.model ?? ''
}

export async function startDaemon(options: DaemonOptions): Promise<Daemon> {
  const {
    claudeDir,
    probe,
    pollMs = POLL_INTERVAL_MS,
    port: requestedPort = 0,
    onTimed,
    onDiagnostic,
    statusLineText = modelOnly,
  } = options
  const token = options.token ?? createToken()

  const sessions = new SessionStore()
  // Before the server takes a hook and before the first scan: a hook that comes before a session's
  // listing must find its candidates in place to drop them.
  sessions.keep(options.keptFinishes ?? [], options.runningAtQuit ?? [], options.onFinishesSettled ?? (() => undefined))
  const decisions = new DecisionBroker()
  decisions.autoDecideWith(options.autoDecider)

  function report(event: DiagnosticEvent): void {
    if (onDiagnostic === undefined) return
    // A diagnostic must never break the hook, the scan or the decision it describes.
    try {
      onDiagnostic(event)
    } catch (error) {
      console.error('[daemon] a diagnostic listener failed', error)
    }
  }
  const registryWatch = createRegistryWatch(report)
  // A decision of the app counts as acknowledged by the session's next hook, or by its registry
  // status changing after it (`ack-watch.ts`).
  const ack = createAckWatch({
    clock: systemClock,
    statusChangedSince: (sessionId, since) => {
      const changedAt = sessions.statusUpdatedAt(sessionId)
      return changedAt !== undefined && changedAt > since
    },
    report: (sessionId, toolName, allowed) => {
      report({ kind: 'unacknowledged', sessionId, toolName })
      // Its prompt is still open. An MCP tool is remembered: its server may ask for the user's own
      // yes every time, which no hook can give, so the next allow would be lost too.
      if (sessions.applyUntaken(sessionId, toolName) && allowed && toolName.startsWith(MCP_TOOL_PREFIX)) decisions.allowedOnlyAtPrompt(toolName)
    },
  })
  decisions.onClose((view, reason, allowed) => {
    report({ kind: 'closed', reason })
    // A held link or form leaves the session `busy`, so its answer changes no status `ack` could see.
    if ((reason === 'decided' || reason === 'auto-accepted') && !isElicitation(view.kind)) ack.decided(view.sessionId, view.toolName, allowed)
  })
  let lastHookAt: number | undefined
  let usage: PlanUsage | undefined
  function keepUsage(reported: PlanUsage): void {
    usage = reported
    broadcast()
  }
  // Without `runUsageCommand` it never asks, and only says how long a statusLine report is fresh.
  const usagePoll = createUsagePoll(
    options.runUsageCommand ?? (() => undefined),
    keepUsage,
    options.runUsageCommand === undefined ? 0 : (options.usagePollMs ?? 0),
  )

  const app = createHookApp(
    token,
    {
      onNotification: (event) => {
        if (!isKnownNotificationType(event.type)) report({ kind: 'unknown-notification', type: diagnosticText(event.type) })
        sessions.applyNotification(event)
      },
      onLifecycle: (event) => {
        ack.acknowledged(event.sessionId)
        sessions.applyLifecycle(event)
        // End of the turn or of the session: if the user denied in VS Code, this is the only way to
        // learn it (a denial has no PostToolUse). The Stop closes only the main agent's requests; a
        // background subagent's request keeps the session waiting through #pending.
        if (event.kind === 'stop') decisions.sessionStopped(event.sessionId)
        if (event.kind === 'end') decisions.sessionEnded(event.sessionId)
        void refresh()
      },
      onPermissionRequest: (request, signal) => {
        ack.acknowledged(request.sessionId)
        return decisions.hold(request, signal, sessions.sessionFacts(request.sessionId))
      },
      onPreToolUse: (event) => {
        ack.acknowledged(event.sessionId)
        sessions.applyToolStarted(event.sessionId)
        decisions.preToolUse(event)
      },
      onPostToolUse: (event) => {
        // The Notification wait first, then the pending decision: so no intermediate state shows a
        // "waiting" session without a pending decision, which keeps it waiting until the broker closes it.
        ack.acknowledged(event.sessionId)
        sessions.applyToolFinished(event.sessionId)
        decisions.postToolUse(event)
      },
      onSubagentStop: (event) => {
        ack.acknowledged(event.sessionId)
        decisions.subagentStopped(event.sessionId, event.agentId)
      },
      onStatusLine: (input) => {
        const now = Date.now()
        const reported = planUsageOf(input, now)
        if (reported !== undefined) keepUsage(reported)
        return statusLineText({ model: statusLineModelOf(input), usage, now })
      },
      onReceived: () => {
        lastHookAt = Date.now()
      },
    },
    // Diagnostics, off by default. The real shape of the hooks is undocumented, and a misread field
    // name looks the same as missing data; with this the raw body can be inspected without changing
    // the code.
    process.env['CLAUDESWITCHER_HOOK_LOG'],
  )

  const server: ServerType = await new Promise((resolve, reject) => {
    const s = serve({ fetch: app.fetch, hostname: DAEMON_HOST, port: requestedPort }, () => {
      resolve(s)
    })
    // On a port in use, listen emits an `error` event. Without a handler it would be an uncaught
    // exception; this way startDaemon rejects, and the desktop app shows a start-up error dialog.
    s.on('error', reject)
  })
  const port = (server.address() as AddressInfo).port
  // The @hono/node-server `serve()` returns a node:http Server with the default (not HTTP/2)
  // configuration.
  logServerErrors(server as HttpServer)
  const connections = trackOpenRequests(server as HttpServer)

  function state(): DaemonState {
    return { sessions: sessions.views(), decisions: decisions.views(), ...(usage === undefined ? {} : { usage: { ...usage, staleAfterMs: usagePoll.staleAfterMs() } }) }
  }

  const listeners = new Set<(update: DaemonUpdate) => void>()
  function emit(update: DaemonUpdate): void {
    for (const listener of listeners) {
      // A failing listener must not break the hook or the scan that caused the update, nor keep the
      // other listeners from it.
      try {
        listener(update)
      } catch (error) {
        console.error('[daemon] a state listener failed', error)
      }
    }
  }

  // The SessionStore signals on every `apply*` call, also when the state did not change, so every
  // poll (`POLL_INTERVAL_MS`) would send the same snapshot again. The filter is here on purpose, not
  // in the store: the store only says "something happened", the broadcast decides what is worth
  // sending. Comparing the serialised form is exact, unlike a field-by-field diff, which can be got
  // wrong.
  let lastBroadcast = ''
  function broadcast(): void {
    const started = performance.now()
    const current = state()
    const message = JSON.stringify(current)
    if (message !== lastBroadcast) {
      lastBroadcast = message
      emit({ kind: 'state', state: current })
    }
    onTimed?.('broadcast', performance.now() - started, message.length)
  }

  sessions.onChange(broadcast)

  // `resolvedSessionId` marks a change the app itself caused (a successful decide), so the store
  // can clear the pending state and the Notification wait in one step, with a single broadcast.
  decisions.onChange(({ abortedSessionId, resolvedSessionId, allowed }) => {
    // The oldest pending decision per session: while it lasts, the session is waiting. The store
    // emits and that broadcasts: the list of decisions goes out this way too.
    const pendingSince = decisions.pendingSinceBySession()
    // The client closed the connection (native No or Esc), or the registry showed a native
    // Yes: the Notification wait is cleared only if the session has no other held request left. If it
    // has, the prompt may still be open, and its close takes the wait away.
    const abortedByClient =
      abortedSessionId !== undefined && !pendingSince.has(abortedSessionId) ? abortedSessionId : undefined
    // An allow from the app (the panel, a rule, an answer, the auto-accept mode) shows the session
    // working at once, not idle until the next scan (`session-store.ts` `#allowedAt`).
    const allowedByApp = allowed === true ? resolvedSessionId : undefined
    sessions.applyPending(pendingSince, Date.now(), resolvedSessionId, abortedByClient, allowedByApp)
  })

  // Per session, the transcript's path and reading while the file stays unchanged (`transcript-cache.ts`).
  const transcripts = createTranscriptCache()

  let refreshing: Promise<void> | undefined
  async function refresh(): Promise<void> {
    // Only one scan at a time: the poll and the lifecycle hooks can start it overlapping.
    if (refreshing !== undefined) return refreshing
    refreshing = (async () => {
      const started = performance.now()
      try {
        const now = Date.now()
        // The label of a subagent with a pending decision is needed even when the subagent has not
        // written for long (it waits for a permission). The source is the broker itself, so there is
        // no separate copy that could go stale.
        const heldAgents = new Set(
          decisions.views().flatMap((view) => (view.agentId === undefined ? [] : [view.agentId])),
        )
        const snapshot = await scanSessions(claudeDir, probe, now, heldAgents, transcripts, (pid) => usagePoll.isOwnPid(pid))
        sessions.applySnapshot(snapshot.sessions, snapshot.activities, now, snapshot.subagents, snapshot.tasks)
        registryWatch.observe(
          snapshot.droppedRecords,
          snapshot.sessions.map(({ record }) => record.version),
        )
        // Before the prune, on the same snapshot: a Yes in VS Code shows only in the registry until
        // the allowed command ends. A record without the time says nothing.
        decisions.answeredElsewhere(
          new Map(
            snapshot.sessions.flatMap(({ record }) =>
              record.status === 'busy' && record.statusUpdatedAt !== undefined ? [[record.sessionId, record.statusUpdatedAt]] : [],
            ),
          ),
        )
        // Only after a successful scan: a failed scan is not "every session vanished".
        decisions.pruneAbsent(new Set(snapshot.sessions.map((session) => session.record.sessionId)))
        // A heartbeat after EVERY successful scan, even when the snapshot did not change. Without it
        // the reader cannot tell "alive, just no change" from "the poll stopped", and for a
        // monitoring tool the worst outcome is a stale list that looks live. A sign that only the
        // process lives would NOT cover this: it stays alive even when the scanning died.
        emit({ kind: 'tick', at: Date.now() })
        usagePoll.tick(Date.now(), snapshot.sessions.length, usage?.reportedAt)
      } catch (error) {
        console.error('[daemon] refresh failed', error)
      } finally {
        refreshing = undefined
        onTimed?.('scan', performance.now() - started)
      }
    })()
    return refreshing
  }

  const timer = pollMs > 0 ? setInterval(() => void refresh(), pollMs) : undefined
  timer?.unref()

  return {
    port,
    token,
    state,
    subscribe: (listener) => {
      // A wrapper of its own, so the same function subscribed twice is two subscriptions.
      const entry = (update: DaemonUpdate): void => {
        listener(update)
      }
      listeners.add(entry)
      return () => {
        listeners.delete(entry)
      }
    },
    refresh,
    decide: (id, decision) => decisions.decide(id, decision),
    lastHookAt: () => lastHookAt,
    setUsagePoll: (ms) => {
      if (options.runUsageCommand === undefined) return
      usagePoll.setEvery(ms)
      // The held usage's `staleAfterMs` follows at once.
      broadcast()
    },
    async stop() {
      if (timer !== undefined) clearInterval(timer)
      ack.stop()
      usagePoll.stop()
      // The held requests must be answered BEFORE the server closes: with the open connections
      // server.close() would never return otherwise. This also closes the broker: a
      // PermissionRequest arriving meanwhile or later gets an empty 200 at once.
      decisions.releaseAll()
      // Wait for a running scan: after shutdown no working promise may remain that keeps the
      // process alive.
      await refreshing?.catch(() => undefined)
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
        connections.destroyIdle()
      })
    },
  }
}

/**
 * `server.close()` closes an idle keep-alive connection after a finished request, but not one that
 * has not carried a request yet, and it does not return until the client closes that one. Measured
 * (2026-10-28, Node 24): after an aborted held request the Node `fetch` opens such an empty
 * connection and closes it only about 4 s later. That is longer than the desktop app waits on quit
 * (`STOP_TIMEOUT_MS`).
 * So on shutdown every connection without an open request is destroyed. One with an open request is
 * not: the empty 200 of `releaseAll` may still be on its way there.
 */
function trackOpenRequests(server: HttpServer): { destroyIdle(): void } {
  const openRequests = new Map<Socket, number>()
  server.on('connection', (socket: Socket) => {
    openRequests.set(socket, 0)
    socket.on('close', () => openRequests.delete(socket))
  })
  server.on('request', (request: IncomingMessage, response: ServerResponse) => {
    const socket = request.socket
    openRequests.set(socket, (openRequests.get(socket) ?? 0) + 1)
    response.on('close', () => {
      const open = openRequests.get(socket)
      if (open !== undefined) openRequests.set(socket, open - 1)
    })
  })
  return {
    destroyIdle() {
      for (const [socket, open] of openRequests) if (open === 0) socket.destroy()
    },
  }
}
