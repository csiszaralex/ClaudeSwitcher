import { randomUUID } from 'node:crypto'
import {
  PERMISSION_RELEASE_AFTER_MS,
  POLL_INTERVAL_MS,
  buildHookResponse,
  isElicitation,
  type HookDecisionBody,
  type PermissionRequestInfo,
  type UserDecision,
} from '@claudeswitcher/core'
import type { CloseReason } from './diagnostics.js'
import type { SessionFacts } from './session-store.js'

/**
 * A RELEASED request is kept this long after its session dropped out of the registry snapshot: ten
 * polls (`POLL_INTERVAL_MS`), so a missed or half-written registry file does not close a live
 * session. When the session's process died, no SessionEnd comes, and without this the row would
 * stay forever. A request that can still be decided is NEVER closed by this (design doc, section 8:
 * approving works without the discovery); that one is closed by the hook client disconnecting,
 * which comes with the process's death.
 */
export const ABSENT_SESSION_GRACE_MS = 10 * POLL_INTERVAL_MS

/**
 * How long the registry must have shown a session busy again before its held request counts as
 * answered at its own prompt (`answeredElsewhere`). Not a measurement: a guard against a scan that
 * catches the moment between two prompts.
 */
export const BUSY_SETTLE_MS = 1_000

/** How long a PreToolUse waits for its PermissionRequest to arrive. */
const PRE_TOOL_USE_TTL_MS = 60_000
/** An upper bound on the unmatched PreToolUse events, so even a busy session does not leak. */
const PRE_TOOL_USE_CAP = 500

export interface PendingDecisionView extends PermissionRequestInfo {
  id: string
  createdAt: number
  /** True once the app released it (after `PERMISSION_RELEASE_AFTER_MS`): from then on it can be decided only at the session's own prompt (VS Code, the terminal) or on the phone. */
  released: boolean
  /**
   * Present when Claude Code did not take an allow of this tool before (`allowedOnlyAtPrompt`): only
   * the session's own prompt can allow it. The app can still deny it.
   */
  promptOnly?: true | undefined
}

/** A tool call from the PreToolUse / PostToolUse hook. */
export interface ToolUseEvent {
  sessionId: string
  /** The subagent's `agent_id`; absent for a call of the main agent. A subagent comes with the parent's session_id. */
  agentId?: string | undefined
  toolName: string
  toolInput: Record<string, unknown>
  toolUseId: string
}

/**
 * The broker's own refusals, each with its English reason for the log: the request is gone, the
 * app released it, or its tool can be allowed only at the session's own prompt (`promptOnly`). Host-neutral: the app names the session's own host with a released request (the
 * desktop's `releasedMessage`), the one home of that wording, and shows every refusal in its own
 * words, by the code.
 */
const BROKER_REFUSALS = {
  'request-closed': 'This request is already closed.',
  'request-released': 'The app has already released this request.',
  'prompt-only': "Claude Code takes an allow of this tool only at the session's own prompt.",
} as const

/** A refusal of the core's (`buildHookResponse`): the decision is not valid for its request. */
type CoreRefusal = Extract<ReturnType<typeof buildHookResponse>, { ok: false }>

/**
 * The result of `decide`: done, or refused with a code (the core's or the broker's own), an English
 * reason for the log and, for some of the core's codes, the question it is about (`subject`).
 */
export type DecideResult =
  | { ok: true }
  | CoreRefusal
  | { ok: false; code: keyof typeof BROKER_REFUSALS; reason: string }

function brokerRefusal(code: keyof typeof BROKER_REFUSALS): DecideResult {
  return { ok: false, code, reason: BROKER_REFUSALS[code] }
}

/** The cause of a change, which the listeners get beyond a bare "something happened". */
export interface DecisionChange {
  /**
   * The session one of whose requests this change closed because the hook client closed the
   * connection (a native No or Esc in VS Code, or the death of the session's process), or because the
   * registry showed a native Yes (`answeredElsewhere`). `undefined` on every other change.
   */
  readonly abortedSessionId: string | undefined
  /**
   * Set only by a successful `decide`: the session whose request the app just resolved. The broker
   * emits exactly once, synchronously, inside `decide`, so a listener can tell this change apart
   * from every other kind. Absent on all other changes.
   */
  readonly resolvedSessionId?: string
  /**
   * With `resolvedSessionId` only: whether the app's answer let the call go on (a plain allow, a rule,
   * an edit mode, a question's answers, a link's "done", a
   * filled-in form), so the session works on.
   */
  readonly allowed?: boolean
}

const NO_ABORT: DecisionChange = { abortedSessionId: undefined }

/**
 * Decides a newly held request at once, before any listener hears of it (`DecisionBroker.autoDecideWith`).
 * The desktop app's per-session auto-accept mode is one: a request it allows is answered and closed
 * before the broker's first emit for it, so no listener, and so no broadcast, ever sees it pending.
 * It is also given the requesting session's registry facts, so it can decide by where the session
 * works; the broker only passes them on.
 */
export interface AutoDecider {
  /**
   * The decision for the newly held request, or `undefined` to hold it as usual. Called
   * synchronously inside `hold`, once per request; a throw counts as `undefined`. `session` is what
   * `hold` was given: the registry facts of the requesting session, `undefined` when the registry
   * did not list it then.
   */
  decisionFor(request: PendingDecisionView, session: SessionFacts | undefined): UserDecision | undefined
  /**
   * The outcome of the decision `decisionFor` gave, as `decide` returned it. A refused decision
   * leaves the request held as usual. A throw is only logged.
   */
  decided(request: PendingDecisionView, result: DecideResult): void
}

/** Time and timers. Fakeable in tests, so the release time need not be waited out. */
export interface BrokerClock {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

/** The real clock, with timers that do not keep the process alive. */
export const systemClock: BrokerClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms)
    // A held decision must not keep the process alive on exit.
    handle.unref()
    return handle
  },
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}

interface Pending {
  view: PendingDecisionView
  key: string
  toolUseId: string | undefined
  timer: unknown
  /** Since when its session is missing from the registry snapshot; `undefined` while it is there. */
  absentSince: number | undefined
  /** Removes the client disconnect listener. Runs on close and on release. */
  detach: () => void
  respond: (body: HookDecisionBody | undefined) => void
}

/** Serialisation independent of key order, so the PreToolUse and the PermissionRequest input match. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * The key that pairs a PreToolUse with its PermissionRequest. `agentId` is part of it because a
 * subagent requests with the parent's session_id: without it the same parallel call of the main
 * agent and of a subagent could take each other's id.
 */
function callKey(
  sessionId: string,
  agentId: string | undefined,
  toolName: string,
  toolInput: Record<string, unknown>,
): string {
  return `${sessionId}\u0000${agentId ?? ''}\u0000${toolName}\u0000${stable(toolInput)}`
}

/**
 * The owner of the held requests (PermissionRequests, and MCP servers' links and forms, `isElicitation`): the
 * only real concurrent state machine of the system.
 *
 * A decision can come from three sources, and the first one wins: the app (`decide`, or its
 * `AutoDecider` at once inside `hold`), VS Code or the
 * phone (`answeredElsewhere`, `postToolUse`, `sessionStopped`, `sessionEnded`, `subagentStopped`),
 * or the release. The hook client disconnecting and the clean-up of a vanished session's released request (`pruneAbsent`)
 * close without an answer. Every held request gets exactly one answer: the `respond` function's own
 * latch guarantees it, whichever path gets there first.
 */
export class DecisionBroker {
  readonly #clock: BrokerClock
  readonly #releaseAfterMs: number
  readonly #pending = new Map<string, Pending>()
  readonly #listeners: Array<(change: DecisionChange) => void> = []
  readonly #closeListeners: Array<(view: PendingDecisionView, reason: CloseReason, allowed: boolean) => void> = []
  /** The tools whose allow Claude Code did not take (`allowedOnlyAtPrompt`), while this daemon runs. */
  readonly #promptOnlyTools = new Set<string>()
  #recentPre: Array<{ key: string; toolUseId: string; at: number }> = []
  /** True after `releaseAll`: the daemon is shutting down and no new request is held. */
  #closed = false
  /** Asked about every newly held request (`autoDecideWith`); none by default. */
  #autoDecider: AutoDecider | undefined

  constructor(clock: BrokerClock = systemClock, releaseAfterMs: number = PERMISSION_RELEASE_AFTER_MS) {
    this.#clock = clock
    this.#releaseAfterMs = releaseAfterMs
  }

  onChange(listener: (change: DecisionChange) => void): void {
    this.#listeners.push(listener)
  }

  /**
   * Calls `listener` whenever a held request ends, with why (`CloseReason`): once when its row
   * closes, and once more when the release answers it (`released`). `allowed`: the app's decision let the
   * call go on. A throw is logged.
   */
  onClose(listener: (view: PendingDecisionView, reason: CloseReason, allowed: boolean) => void): void {
    this.#closeListeners.push(listener)
  }

  /** Asks `decider` about every request held from now on (`AutoDecider`); `undefined` stops asking. */
  autoDecideWith(decider: AutoDecider | undefined): void {
    this.#autoDecider = decider
  }

  /**
   * Claude Code did not take the app's allow of this tool: its later requests are held as `promptOnly`,
   * and neither the user nor the `AutoDecider` can allow them here. In memory only, so a wrong guess
   * lasts until the next start.
   */
  allowedOnlyAtPrompt(toolName: string): void {
    this.#promptOnlyTools.add(toolName)
  }

  /**
   * Holds the request. The returned promise resolves with the hook's answer; `undefined` = no decision.
   *
   * @param signal The hook client's connection. When it closes (cancelled in VS Code, the session's
   * process died), there is nobody to answer: the request closes without an answer and leaves the list.
   * @param session The requesting session's registry facts at this moment (`undefined`: not listed, or
   * none given), handed to the `AutoDecider` and kept nowhere.
   */
  hold(
    request: PermissionRequestInfo,
    signal?: AbortSignal,
    session?: SessionFacts,
  ): Promise<HookDecisionBody | undefined> {
    // Nothing is held after shutdown (releaseAll): a request arriving then would otherwise hold up
    // server.close() until the release. The empty 200 is "no decision", the native prompt stays.
    if (this.#closed || signal?.aborted === true) return Promise.resolve(undefined)

    const id = randomUUID()
    const key = callKey(request.sessionId, request.agentId, request.toolName, request.toolInput)
    const toolUseId = this.#takeRecentPre(key)

    return new Promise<HookDecisionBody | undefined>((resolve) => {
      let settled = false
      const onAbort = (): void => {
        this.#finish(id, undefined, 'client-closed', { abortedSessionId: request.sessionId })
      }
      const pending: Pending = {
        view: {
          ...request,
          id,
          createdAt: this.#clock.now(),
          released: false,
          ...(this.#promptOnlyTools.has(request.toolName) ? { promptOnly: true as const } : {}),
        },
        key,
        toolUseId,
        timer: undefined,
        absentSince: undefined,
        detach: () => {
          signal?.removeEventListener('abort', onAbort)
        },
        respond: (body) => {
          if (settled) return
          settled = true
          resolve(body)
        },
      }
      pending.timer = this.#clock.setTimeout(() => {
        this.#release(id)
      }, this.#releaseAfterMs)
      this.#pending.set(id, pending)
      signal?.addEventListener('abort', onAbort, { once: true })
      // Before the first emit: a request decided here reaches the listeners only as resolved by the
      // app (`decide`'s one emit), never as pending.
      if (this.#autoDecided(pending.view, session)) return
      this.#emit()
    })
  }

  /** Asks the `AutoDecider`, if any, about a request just held; true if its decision closed the request. */
  #autoDecided(view: PendingDecisionView, session: SessionFacts | undefined): boolean {
    const decider = this.#autoDecider
    if (decider === undefined || view.promptOnly === true) return false
    let decision: UserDecision | undefined
    try {
      decision = decider.decisionFor(view, session)
    } catch (error) {
      console.error('[decisions] auto decider failed', error)
      return false
    }
    if (decision === undefined) return false
    const result = this.#decide(view.id, decision, 'auto-accepted')
    try {
      decider.decided(view, result)
    } catch (error) {
      console.error('[decisions] auto decider failed', error)
    }
    return result.ok
  }

  /** The user's decision from the app. On an invalid decision the request stays pending. */
  decide(id: string, decision: UserDecision): DecideResult {
    return this.#decide(id, decision, 'decided')
  }

  /** `decide`, for the user's decision or the auto-accept mode's (`reason`). */
  #decide(id: string, decision: UserDecision, reason: 'decided' | 'auto-accepted'): DecideResult {
    const pending = this.#pending.get(id)
    if (pending === undefined) return brokerRefusal('request-closed')
    if (pending.view.released) return brokerRefusal('request-released')
    if (pending.view.promptOnly === true && decision.type !== 'deny') return brokerRefusal('prompt-only')
    const result = buildHookResponse(pending.view, decision)
    if (!result.ok) return result
    // Not the app's answer: the session's own card comes now, so its wait must not count as resolved.
    if (decision.type === 'hand-over') {
      this.#release(id)
      return { ok: true }
    }
    this.#finish(id, result.body, reason, {
      abortedSessionId: undefined,
      resolvedSessionId: pending.view.sessionId,
      allowed: decision.type !== 'deny',
    })
    return { ok: true }
  }

  /** The PreToolUse brings the `tool_use_id` that the PermissionRequest lacks. */
  preToolUse(event: ToolUseEvent): void {
    const key = callKey(event.sessionId, event.agentId, event.toolName, event.toolInput)
    // If the PermissionRequest got here first for some reason, it is bound now.
    for (const pending of this.#pending.values()) {
      if (pending.key === key && pending.toolUseId === undefined) {
        pending.toolUseId = event.toolUseId
        return
      }
    }
    const now = this.#clock.now()
    this.#recentPre = this.#recentPre
      .filter((entry) => now - entry.at < PRE_TOOL_USE_TTL_MS)
      .slice(-(PRE_TOOL_USE_CAP - 1))
    this.#recentPre.push({ key, toolUseId: event.toolUseId, at: now })
  }

  /**
   * The tool has run (successfully or with an error), so the decision was already made elsewhere
   * (VS Code, phone).
   *
   * The call's Pre also leaves the list if it is still there: the Pre of a call that ran without a
   * permission would stay there for 60 s, and an identical call that does ask for permission would
   * get the old id.
   */
  postToolUse(event: { sessionId: string; toolUseId: string }): void {
    this.#recentPre = this.#recentPre.filter((entry) => entry.toolUseId !== event.toolUseId)
    this.#closeWhere((pending) => pending.toolUseId === event.toolUseId, 'tool-ran')
  }

  /**
   * The session's main turn ended (Stop): the MAIN agent's requests are no longer pending. The
   * subagents' requests still are: a `run_in_background` subagent keeps running after the Stop and
   * requests with the parent's session_id. Those are closed by the SubagentStop, the PostToolUse,
   * the client disconnecting or the SessionEnd.
   */
  sessionStopped(sessionId: string): void {
    this.#closeWhere((pending) => pending.view.sessionId === sessionId && pending.view.agentId === undefined, 'turn-ended')
  }

  /** The session ended (SessionEnd): nothing is pending for it any more, its subagents included. */
  sessionEnded(sessionId: string): void {
    this.#closeWhere((pending) => pending.view.sessionId === sessionId, 'session-ended')
  }

  /** A subagent stopped. It runs under the parent's session_id, so the agent_id decides. */
  subagentStopped(sessionId: string, agentId: string): void {
    this.#closeWhere((pending) => pending.view.sessionId === sessionId && pending.view.agentId === agentId, 'subagent-stopped')
  }

  /**
   * After a fresh registry snapshot: closes the requests a Yes at the session's own prompt answered,
   * while the allowed command still runs; its PostToolUse comes only when it ends, and nothing else
   * tells. `busySince` holds the sessions the registry shows `busy`, with the time that began: it is
   * `waiting` while the prompt is open and turns `busy` at the Yes (measured, design doc 3.4).
   *
   * Only where that `busy` can mean nothing else: it began after the request, `BUSY_SETTLE_MS` ago or
   * more, and the request is the session's only one and its main agent's. With several, or a
   * subagent's, the registry does not say whose prompt was answered; the PostToolUse closes those. If
   * it were wrong, the hook gets the empty 200, so the native prompt would still be there. Never a
   * link or a form: while the app holds it there is no prompt of the session to answer.
   */
  answeredElsewhere(busySince: ReadonlyMap<string, number>): void {
    const settled = this.#clock.now() - BUSY_SETTLE_MS
    const held = [...this.#pending]
    for (const [id, { view }] of held) {
      const since = busySince.get(view.sessionId)
      if (since === undefined || since <= view.createdAt || since > settled || view.agentId !== undefined || isElicitation(view.kind)) continue
      if (held.some(([other, pending]) => other !== id && pending.view.sessionId === view.sessionId)) continue
      this.#finish(id, undefined, 'answered-elsewhere', { abortedSessionId: view.sessionId })
    }
  }

  /**
   * After a fresh registry snapshot: closes the RELEASED requests whose session has been missing for
   * longer than the grace period (see ABSENT_SESSION_GRACE_MS). It tracks the start of the absence for
   * every request, so a request released just now also closes at once if its session vanished long
   * ago. Call it only after a successful scan: a failed scan is not an "empty registry".
   */
  pruneAbsent(liveSessionIds: ReadonlySet<string>): void {
    const now = this.#clock.now()
    this.#closeWhere((pending) => {
      if (liveSessionIds.has(pending.view.sessionId)) {
        pending.absentSince = undefined
        return false
      }
      pending.absentSince ??= now
      return pending.view.released && now - pending.absentSince >= ABSENT_SESSION_GRACE_MS
    }, 'session-gone')
  }

  /** Releases every held request when the daemon shuts down, BEFORE `server.close()`. */
  releaseAll(): void {
    this.#closed = true
    for (const pending of this.#pending.values()) {
      this.#clock.clearTimeout(pending.timer)
      pending.detach()
      pending.respond(undefined)
      this.#reportClose(pending.view, 'shutdown')
    }
    this.#pending.clear()
    this.#emit()
  }

  views(): PendingDecisionView[] {
    return [...this.#pending.values()].map((pending) => pending.view).sort((a, b) => a.createdAt - b.createdAt)
  }

  /** For each session with a held request, the `createdAt` of its oldest one. */
  pendingSinceBySession(): Map<string, number> {
    const since = new Map<string, number>()
    for (const { view } of this.#pending.values()) {
      const earlier = since.get(view.sessionId)
      if (earlier === undefined || view.createdAt < earlier) since.set(view.sessionId, view.createdAt)
    }
    return since
  }

  /**
   * The oldest identical PreToolUse not paired yet. Measured order: PreToolUse, then the
   * PermissionRequest about 15 ms later, and Claude Code sends the requests in the order of the
   * calls. For two identical calls in the order Pre(id1), Pre(id2), A, B, A belongs to id1: searching
   * from the newest would swap them, and id1's PostToolUse would close B. This is also right for the
   * interleaved order Pre(id1), A, Pre(id2), B.
   */
  #takeRecentPre(key: string): string | undefined {
    const now = this.#clock.now()
    const index = this.#recentPre.findIndex((entry) => entry.key === key && now - entry.at < PRE_TOOL_USE_TTL_MS)
    if (index === -1) return undefined
    const [entry] = this.#recentPre.splice(index, 1)
    return entry?.toolUseId
  }

  #release(id: string): void {
    const pending = this.#pending.get(id)
    if (pending === undefined || pending.view.released) return
    // Its card appears only now, and the registry then shows the session waiting: no row to keep.
    if (isElicitation(pending.view.kind)) {
      this.#finish(id, undefined, 'released')
      return
    }
    // The answer has gone out and the connection closes normally: watching for a disconnect is no longer needed.
    pending.detach()
    pending.respond(undefined)
    // The row stays, as the native prompt does. It is closed by the registry (answeredElsewhere),
    // the PostToolUse, the Stop / SessionEnd / SubagentStop, or (if the session vanished from the registry) by pruneAbsent.
    pending.view = { ...pending.view, released: true }
    this.#reportClose(pending.view, 'released')
    this.#emit()
  }

  #finish(id: string, body: HookDecisionBody | undefined, reason: CloseReason, change: DecisionChange = NO_ABORT): void {
    const pending = this.#pending.get(id)
    if (pending === undefined) return
    this.#clock.clearTimeout(pending.timer)
    pending.detach()
    pending.respond(body)
    this.#pending.delete(id)
    // Before the change: a listener of the change (the daemon's broadcast) sees the request gone,
    // and the diagnostics hear why first.
    this.#reportClose(pending.view, reason, change.allowed === true)
    this.#emit(change)
  }

  #closeWhere(predicate: (pending: Pending) => boolean, reason: CloseReason): void {
    for (const [id, pending] of [...this.#pending]) {
      if (predicate(pending)) this.#finish(id, undefined, reason)
    }
  }

  /** Tells the `onClose` listeners why a request ended. */
  #reportClose(view: PendingDecisionView, reason: CloseReason, allowed = false): void {
    for (const listener of this.#closeListeners) {
      try {
        listener(view, reason, allowed)
      } catch (error) {
        console.error('[decisions] close listener failed', error)
      }
    }
  }

  #emit(change: DecisionChange = NO_ABORT): void {
    for (const listener of this.#listeners) {
      try {
        listener(change)
      } catch (error) {
        console.error('[decisions] listener failed', error)
      }
    }
  }
}
