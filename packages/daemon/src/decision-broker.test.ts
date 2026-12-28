import { PERMISSION_RELEASE_AFTER_MS, type HookDecisionBody, type UserDecision } from '@claudeswitcher/core'
import { hookPayload, parsedForm, parsedLink, parsedPayload } from '@claudeswitcher/core/testing'
import { describe, expect, it, vi } from 'vitest'
import {
  ABSENT_SESSION_GRACE_MS,
  BUSY_SETTLE_MS,
  DecisionBroker,
  type AutoDecider,
  type BrokerClock,
  type DecideResult,
  type DecisionChange,
  type ToolUseEvent,
} from './decision-broker.js'
import type { CloseReason } from './diagnostics.js'
import type { SessionFacts } from './session-store.js'

function toolUse(name: string): ToolUseEvent {
  const body = hookPayload(name)
  const sessionId = body['session_id']
  const toolName = body['tool_name']
  const toolUseId = body['tool_use_id']
  const toolInput = body['tool_input']
  if (
    typeof sessionId !== 'string' ||
    typeof toolName !== 'string' ||
    typeof toolUseId !== 'string' ||
    typeof toolInput !== 'object' ||
    toolInput === null
  ) {
    throw new Error(`not a tool-use fixture: ${name}`)
  }
  return { sessionId, toolName, toolInput: toolInput as Record<string, unknown>, toolUseId }
}

/** A fake clock: the 590 s need not be waited out, and the timers run deterministically. */
function fakeClock(): BrokerClock & { advance(ms: number): void } {
  let now = 1_000
  let nextId = 1
  const timers = new Map<number, { at: number; callback: () => void }>()
  return {
    now: () => now,
    setTimeout: (callback, ms) => {
      const id = nextId++
      timers.set(id, { at: now + ms, callback })
      return id
    },
    clearTimeout: (handle) => {
      if (typeof handle === 'number') timers.delete(handle)
    },
    advance(ms) {
      now += ms
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id)
          timer.callback()
        }
      }
    },
  }
}

/** Observes a held request: whether it has got its answer yet, and which. */
function observe(promise: Promise<HookDecisionBody | undefined>): { done: boolean; value: HookDecisionBody | undefined } {
  const state: { done: boolean; value: HookDecisionBody | undefined } = { done: false, value: undefined }
  void promise.then((value) => {
    state.done = true
    state.value = value
  })
  return state
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('DecisionBroker', () => {
  it('holds a request and answers it with the user\'s decision', async () => {
    const broker = new DecisionBroker(fakeClock())
    const held = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    const [view] = broker.views()
    expect(view?.kind).toBe('tool')
    expect(view?.released).toBe(false)

    expect(broker.decide(view!.id, { type: 'allow' })).toEqual({ ok: true })
    await flush()
    expect(held.done).toBe(true)
    expect(held.value?.hookSpecificOutput).toHaveProperty('decision', { behavior: 'allow' })
    expect(broker.views()).toEqual([])
  })

  it('refuses an invalid decision and keeps the request pending', async () => {
    const broker = new DecisionBroker(fakeClock())
    const held = observe(broker.hold(parsedPayload('permissionRequest_plan')))
    const [view] = broker.views()

    const result = broker.decide(view!.id, { type: 'allow' })
    expect(result.ok).toBe(false)
    await flush()
    expect(held.done).toBe(false)
    expect(broker.views()).toHaveLength(1)
  })

  it('answers each request exactly once: a second decision is refused', async () => {
    const broker = new DecisionBroker(fakeClock())
    const held = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    const [view] = broker.views()

    expect(broker.decide(view!.id, { type: 'deny', message: 'nem' }).ok).toBe(true)
    expect(broker.decide(view!.id, { type: 'allow' }).ok).toBe(false)
    await flush()
    expect(held.value?.hookSpecificOutput).toHaveProperty('decision', { behavior: 'deny', message: 'nem' })
  })

  it('recognises a decision made in VS Code by the PostToolUse of the same call', async () => {
    // The three fixtures are the three hooks of one call: measured, not invented.
    const broker = new DecisionBroker(fakeClock())
    broker.preToolUse(toolUse('preToolUse_bash'))
    const held = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))

    broker.postToolUse(toolUse('postToolUse_bash'))
    await flush()
    expect(held.done).toBe(true)
    expect(held.value).toBeUndefined()
    expect(broker.views()).toEqual([])
  })

  it('closes a natively allowed request whose tool then failed (PostToolUseFailure)', async () => {
    // The constructed fixture is the failing end of the measured preToolUse_bash call: the same tool_use_id.
    const broker = new DecisionBroker(fakeClock())
    broker.preToolUse(toolUse('preToolUse_bash'))
    const held = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))

    broker.postToolUse(toolUse('postToolUseFailure_bash_constructed'))
    await flush()
    expect(held.done).toBe(true)
    expect(held.value).toBeUndefined()
    expect(broker.views()).toEqual([])
  })

  it('ignores a PostToolUse of a different call', async () => {
    const broker = new DecisionBroker(fakeClock())
    broker.preToolUse(toolUse('preToolUse_bash'))
    const held = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))

    broker.postToolUse({ sessionId: toolUse('postToolUse_bash').sessionId, toolUseId: 'toolu_other' })
    await flush()
    expect(held.done).toBe(false)
  })

  it('still correlates when the PreToolUse arrives after the PermissionRequest', async () => {
    const broker = new DecisionBroker(fakeClock())
    const held = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))
    broker.preToolUse(toolUse('preToolUse_bash'))

    broker.postToolUse(toolUse('postToolUse_bash'))
    await flush()
    expect(held.done).toBe(true)
  })

  it('does not attach a PreToolUse older than a minute', async () => {
    const clock = fakeClock()
    const broker = new DecisionBroker(clock)
    broker.preToolUse(toolUse('preToolUse_bash'))
    clock.advance(61_000)
    const held = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))

    broker.postToolUse(toolUse('postToolUse_bash'))
    await flush()
    expect(held.done).toBe(false)
  })

  it('releases at 590 s with no decision, keeps the row, and refuses a late click', async () => {
    const clock = fakeClock()
    const broker = new DecisionBroker(clock)
    const held = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    const [view] = broker.views()

    clock.advance(PERMISSION_RELEASE_AFTER_MS - 1)
    await flush()
    expect(held.done).toBe(false)

    clock.advance(1)
    await flush()
    expect(held.done).toBe(true)
    expect(held.value).toBeUndefined()
    // The native prompt stayed, so the row does too, but from now on only the session's own prompt
    // can decide. The refusal names no host: the app does, by the session's source.
    expect(broker.views()[0]?.released).toBe(true)
    expect(broker.decide(view!.id, { type: 'allow' })).toEqual({
      ok: false,
      code: 'request-released',
      reason: 'The app has already released this request.',
    })

    broker.sessionStopped(view!.sessionId)
    expect(broker.views()).toEqual([])
    expect(broker.decide(view!.id, { type: 'allow' })).toEqual({
      ok: false,
      code: 'request-closed',
      reason: 'This request is already closed.',
    })
  })

  it('closes only the session that stopped', async () => {
    const broker = new DecisionBroker(fakeClock())
    const mine = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    const other = observe(broker.hold({ ...parsedPayload('permissionRequest_bash'), sessionId: 'other-session' }))

    broker.sessionStopped(parsedPayload('permissionRequest_bash').sessionId)
    await flush()
    expect(mine.done).toBe(true)
    expect(other.done).toBe(false)
    expect(broker.views().map((v) => v.sessionId)).toEqual(['other-session'])
  })

  it('closes a subagent\'s request on its SubagentStop, not the parent\'s', async () => {
    // The subagent comes with the parent's session_id: only the agent_id tells them apart.
    const broker = new DecisionBroker(fakeClock())
    const parent = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    const subagent = observe(broker.hold(parsedPayload('permissionRequest_subagent')))

    const stop = hookPayload('subagentStop')
    broker.subagentStopped(String(stop['session_id']), String(stop['agent_id']))
    await flush()
    expect(subagent.done).toBe(true)
    expect(parent.done).toBe(false)
  })

  it('answers every held request on releaseAll', async () => {
    const broker = new DecisionBroker(fakeClock())
    const first = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    const second = observe(broker.hold(parsedPayload('permissionRequest_webFetch')))

    broker.releaseAll()
    await flush()
    expect([first.done, second.done]).toEqual([true, true])
    expect([first.value, second.value]).toEqual([undefined, undefined])
    expect(broker.views()).toEqual([])
  })

  it('keeps a background subagent\'s request open on the main turn\'s Stop, and closes it on SessionEnd', async () => {
    // A `run_in_background` subagent keeps running after the main turn's Stop; its request comes with the parent's session_id.
    const broker = new DecisionBroker(fakeClock())
    const main = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    const subagent = observe(broker.hold(parsedPayload('permissionRequest_subagent')))
    const sessionId = parsedPayload('permissionRequest_bash').sessionId
    expect(parsedPayload('permissionRequest_subagent').sessionId).toBe(sessionId)

    broker.sessionStopped(sessionId)
    await flush()
    expect(main.done).toBe(true)
    expect(subagent.done).toBe(false)
    expect(broker.views().map((v) => v.agentId)).toEqual([parsedPayload('permissionRequest_subagent').agentId])

    broker.sessionEnded(sessionId)
    await flush()
    expect(subagent.done).toBe(true)
    expect(subagent.value).toBeUndefined()
    expect(broker.views()).toEqual([])
  })

  it('finishes a request without an answer when its hook client disconnects', async () => {
    const broker = new DecisionBroker(fakeClock())
    const client = new AbortController()
    const held = observe(broker.hold(parsedPayload('permissionRequest_bash'), client.signal))
    const [view] = broker.views()

    client.abort()
    await flush()
    expect(held.done).toBe(true)
    expect(held.value).toBeUndefined()
    expect(broker.views()).toEqual([])
    // The "exactly one answer" latch: a late click finds nothing any more.
    expect(broker.decide(view!.id, { type: 'allow' }).ok).toBe(false)
  })

  it('does not hold a request whose client is already gone', async () => {
    const broker = new DecisionBroker(fakeClock())
    const client = new AbortController()
    client.abort()
    const held = observe(broker.hold(parsedPayload('permissionRequest_bash'), client.signal))
    await flush()
    expect(held.done).toBe(true)
    expect(broker.views()).toEqual([])
  })

  it('prunes a released request once its session has been gone from the registry past the grace period', () => {
    const clock = fakeClock()
    const broker = new DecisionBroker(clock)
    const gone = parsedPayload('permissionRequest_bash')
    void broker.hold(gone)
    void broker.hold({ ...gone, sessionId: 'alive' })
    clock.advance(PERMISSION_RELEASE_AFTER_MS)
    expect(broker.views().every((v) => v.released)).toBe(true)

    const live = new Set(['alive'])
    broker.pruneAbsent(live)
    clock.advance(ABSENT_SESSION_GRACE_MS - 1)
    broker.pruneAbsent(live)
    expect(broker.views()).toHaveLength(2)

    clock.advance(1)
    broker.pruneAbsent(live)
    expect(broker.views().map((v) => v.sessionId)).toEqual(['alive'])
  })

  it('restarts the grace period when the session shows up in the registry again', () => {
    const clock = fakeClock()
    const broker = new DecisionBroker(clock)
    const held = parsedPayload('permissionRequest_bash')
    void broker.hold(held)
    clock.advance(PERMISSION_RELEASE_AFTER_MS)

    broker.pruneAbsent(new Set())
    clock.advance(ABSENT_SESSION_GRACE_MS - 1)
    // After one missed scan it is back: the session is alive.
    broker.pruneAbsent(new Set([held.sessionId]))
    clock.advance(ABSENT_SESSION_GRACE_MS - 1)
    broker.pruneAbsent(new Set())
    expect(broker.views()).toHaveLength(1)
  })

  it('never prunes a request the app can still decide, even if discovery does not see its session', async () => {
    // Design doc, section 8: approving works without the discovery. A request that can still be decided
    // is closed by the client disconnecting (the process's death), not by its absence from the registry.
    const clock = fakeClock()
    const broker = new DecisionBroker(clock)
    const held = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    broker.pruneAbsent(new Set())
    clock.advance(ABSENT_SESSION_GRACE_MS * 10)
    broker.pruneAbsent(new Set())
    await flush()
    expect(held.done).toBe(false)
    expect(broker.views()).toHaveLength(1)
  })

  it('matches identical parallel calls oldest-first when both PreToolUses come first', async () => {
    // Measured order: PreToolUse, then the PermissionRequest about 15 ms later. For two identical calls:
    // Pre(id1), Pre(id2), A, B, and A belongs to id1.
    const broker = new DecisionBroker(fakeClock())
    const pre = toolUse('preToolUse_bash')
    broker.preToolUse({ ...pre, toolUseId: 'toolu_1' })
    broker.preToolUse({ ...pre, toolUseId: 'toolu_2' })
    const first = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))
    const second = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))

    broker.postToolUse({ sessionId: pre.sessionId, toolUseId: 'toolu_1' })
    await flush()
    expect([first.done, second.done]).toEqual([true, false])
  })

  it('matches identical parallel calls oldest-first when they interleave', async () => {
    const broker = new DecisionBroker(fakeClock())
    const pre = toolUse('preToolUse_bash')
    broker.preToolUse({ ...pre, toolUseId: 'toolu_1' })
    const first = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))
    broker.preToolUse({ ...pre, toolUseId: 'toolu_2' })
    const second = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))

    broker.postToolUse({ sessionId: pre.sessionId, toolUseId: 'toolu_2' })
    await flush()
    expect([first.done, second.done]).toEqual([false, true])
    broker.postToolUse({ sessionId: pre.sessionId, toolUseId: 'toolu_1' })
    await flush()
    expect(first.done).toBe(true)
  })

  it('keeps the main agent and a subagent apart when they run the same command in parallel', async () => {
    // The subagent comes with the parent's session_id, only the agent_id tells them apart. Pre(main),
    // Pre(sub), then the sub's request arrives first: without the agent_id it would take the main call's id.
    const broker = new DecisionBroker(fakeClock())
    const pre = toolUse('preToolUse_bash')
    const subagentId = parsedPayload('permissionRequest_subagent').agentId
    expect(subagentId).toBe(hookPayload('subagentStop')['agent_id'])
    broker.preToolUse({ ...pre, toolUseId: 'toolu_main' })
    broker.preToolUse({ ...pre, agentId: subagentId, toolUseId: 'toolu_sub' })
    const subagent = observe(broker.hold({ ...parsedPayload('permissionRequest_bashCorrelated'), agentId: subagentId }))
    const main = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))

    broker.postToolUse({ sessionId: pre.sessionId, toolUseId: 'toolu_main' })
    await flush()
    expect([main.done, subagent.done]).toEqual([true, false])
    broker.postToolUse({ sessionId: pre.sessionId, toolUseId: 'toolu_sub' })
    await flush()
    expect(subagent.done).toBe(true)
  })

  it('does not pair a request with the Pre of an earlier auto-allowed identical call', async () => {
    // The first call ran without a permission (Pre, then Post, no PermissionRequest). If its Pre stayed
    // in the 60 s queue, the request of the next identical call would get its old id.
    const clock = fakeClock()
    const broker = new DecisionBroker(clock)
    const pre = toolUse('preToolUse_bash')
    broker.preToolUse({ ...pre, toolUseId: 'toolu_auto' })
    broker.postToolUse({ sessionId: pre.sessionId, toolUseId: 'toolu_auto' })
    clock.advance(10_000)

    broker.preToolUse({ ...pre, toolUseId: 'toolu_asked' })
    const held = observe(broker.hold(parsedPayload('permissionRequest_bashCorrelated')))
    broker.postToolUse({ sessionId: pre.sessionId, toolUseId: 'toolu_asked' })
    await flush()
    expect(held.done).toBe(true)
    expect(broker.views()).toEqual([])
  })

  it('answers a request that arrives after releaseAll at once, so shutdown cannot hang', async () => {
    const broker = new DecisionBroker(fakeClock())
    broker.releaseAll()
    const late = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    await flush()
    expect(late.done).toBe(true)
    expect(late.value).toBeUndefined()
    expect(broker.views()).toEqual([])
  })

  it('notifies listeners on every change', () => {
    const broker = new DecisionBroker(fakeClock())
    const listener = vi.fn()
    broker.onChange(listener)

    void broker.hold(parsedPayload('permissionRequest_bash'))
    expect(listener).toHaveBeenCalledTimes(1)
    broker.decide(broker.views()[0]!.id, { type: 'allow' })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('tells listeners which session lost a request to a client abort, and only then', async () => {
    const broker = new DecisionBroker(fakeClock())
    const listener = vi.fn()
    broker.onChange(listener)
    const client = new AbortController()
    void broker.hold(parsedPayload('permissionRequest_bash'), client.signal)
    const [view] = broker.views()
    expect(listener).toHaveBeenLastCalledWith({ abortedSessionId: undefined })

    client.abort()
    await flush()
    expect(listener).toHaveBeenLastCalledWith({ abortedSessionId: view!.sessionId })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('reports resolvedSessionId when the app decides', () => {
    const broker = new DecisionBroker(fakeClock())
    const listener = vi.fn()
    broker.onChange(listener)
    void broker.hold(parsedPayload('permissionRequest_bash'))
    const [view] = broker.views()
    expect(listener).toHaveBeenLastCalledWith({ abortedSessionId: undefined })
    expect(listener.mock.calls[0]).toEqual([{ abortedSessionId: undefined }])
    expect(listener.mock.calls[0]?.[0]).not.toHaveProperty('resolvedSessionId')

    broker.decide(view!.id, { type: 'allow' })
    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenLastCalledWith({
      abortedSessionId: undefined,
      resolvedSessionId: view!.sessionId,
      allowed: true,
    })
  })

  it('reports whether the app allowed: every allow form yes, a deny no', () => {
    const cases: [UserDecision, boolean][] = [
      [{ type: 'allow' }, true],
      [{ type: 'allow-with-rules', rules: [{ toolName: 'Bash', ruleContent: 'pnpm test:*' }], destination: 'session' }, true],
      [{ type: 'deny', message: 'not now' }, false],
      [{ type: 'deny' }, false],
    ]
    for (const [decision, allowed] of cases) {
      const broker = new DecisionBroker(fakeClock())
      const listener = vi.fn()
      broker.onChange(listener)
      void broker.hold(parsedPayload('permissionRequest_bash'))
      const [view] = broker.views()
      expect(broker.decide(view!.id, decision).ok).toBe(true)
      expect(listener.mock.lastCall?.[0], decision.type).toEqual({
        abortedSessionId: undefined,
        resolvedSessionId: view!.sessionId,
        allowed,
      })
    }
  })

  it('does not report resolvedSessionId when a decision is refused or closed elsewhere', () => {
    const broker = new DecisionBroker(fakeClock())
    const listener = vi.fn()
    broker.onChange(listener)
    void broker.hold(parsedPayload('permissionRequest_bash'))
    const [view] = broker.views()
    expect(broker.decide(view!.id, { type: 'answer', answers: {} }).ok).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)

    broker.sessionEnded(view!.sessionId)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener.mock.calls[1]?.[0]).not.toHaveProperty('resolvedSessionId')
  })

  it('pendingSinceBySession gives the oldest pending per session', () => {
    const clock = fakeClock()
    const broker = new DecisionBroker(clock)
    expect(broker.pendingSinceBySession()).toEqual(new Map())

    const first = parsedPayload('permissionRequest_bash')
    void broker.hold(first)
    const firstAt = clock.now()
    clock.advance(5)
    void broker.hold(first)
    clock.advance(5)
    void broker.hold({ ...first, sessionId: 'other-session' })
    const otherAt = clock.now()

    expect(broker.pendingSinceBySession()).toEqual(
      new Map([
        [first.sessionId, firstAt],
        ['other-session', otherAt],
      ]),
    )
  })

  it('reports no abort for the other ways a request closes', () => {
    const broker = new DecisionBroker(fakeClock())
    const listener = vi.fn()
    broker.onChange(listener)
    const client = new AbortController()
    void broker.hold(parsedPayload('permissionRequest_bash'), client.signal)
    broker.decide(broker.views()[0]!.id, { type: 'allow' })
    void broker.hold(parsedPayload('permissionRequest_bash'))
    broker.sessionEnded(broker.views()[0]!.sessionId)

    // After the decision the disconnect listener is already removed: a late abort signals nothing.
    client.abort()
    for (const [change] of listener.mock.calls) expect(change).toMatchObject({ abortedSessionId: undefined })
    expect(listener).toHaveBeenCalledTimes(4)
  })
})

describe('DecisionBroker: an AutoDecider', () => {
  /** A decider that answers every request with `decision`, and records what it was asked and told. */
  function decider(decision: UserDecision | undefined) {
    const asked: string[] = []
    const told: { id: string; result: DecideResult }[] = []
    const auto: AutoDecider = {
      decisionFor: (request) => {
        asked.push(request.id)
        return decision
      },
      decided: (request, result) => {
        told.push({ id: request.id, result })
      },
    }
    return { auto, asked, told }
  }

  it('answers a new request at once, and no listener ever sees it pending', async () => {
    const broker = new DecisionBroker(fakeClock())
    const seen: number[] = []
    const changes: DecisionChange[] = []
    broker.onChange((change) => {
      seen.push(broker.views().length)
      changes.push(change)
    })
    const { auto, asked, told } = decider({ type: 'allow' })
    broker.autoDecideWith(auto)

    const request = parsedPayload('permissionRequest_bash')
    const held = observe(broker.hold(request))
    await flush()

    expect(held.value?.hookSpecificOutput).toHaveProperty('decision', { behavior: 'allow' })
    expect(broker.views()).toEqual([])
    // One emit, the resolved one, with the request already gone: nothing read it as pending.
    expect(seen).toEqual([0])
    expect(changes).toEqual([{ abortedSessionId: undefined, resolvedSessionId: request.sessionId, allowed: true }])
    expect(asked).toHaveLength(1)
    expect(told).toEqual([{ id: asked[0], result: { ok: true } }])
  })

  it('lets nobody allow a tool Claude Code did not take an allow of, only deny it', async () => {
    const broker = new DecisionBroker(fakeClock())
    const { auto, asked } = decider({ type: 'allow' })
    broker.autoDecideWith(auto)
    const closed: Array<[CloseReason, boolean]> = []
    broker.onClose((_view, reason, allowed) => closed.push([reason, allowed]))
    const request = { ...parsedPayload('permissionRequest_bash'), toolName: 'mcp__mail__send' }
    void broker.hold(request)
    expect(closed).toEqual([['auto-accepted', true]])

    broker.allowedOnlyAtPrompt('mcp__mail__send')
    const held = observe(broker.hold(request))
    expect(asked).toHaveLength(1)
    const [view] = broker.views()
    expect(view?.promptOnly).toBe(true)
    expect(broker.decide(view!.id, { type: 'allow' })).toMatchObject({ ok: false, code: 'prompt-only' })
    await flush()
    expect(held.done).toBe(false)
    expect(broker.decide(view!.id, { type: 'deny', message: '' })).toEqual({ ok: true })
    expect(closed.at(-1)).toEqual(['decided', false])

    // Another tool is decided as before.
    void broker.hold({ ...request, toolName: 'mcp__mail__read' })
    expect(broker.views()).toEqual([])
  })

  it('holds the request as usual when the decider gives no decision', async () => {
    const broker = new DecisionBroker(fakeClock())
    const listener = vi.fn()
    broker.onChange(listener)
    const { auto, told } = decider(undefined)
    broker.autoDecideWith(auto)

    const held = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    await flush()
    expect(held.done).toBe(false)
    expect(broker.views()).toHaveLength(1)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(told).toEqual([])
  })

  it('holds the request as usual when its decision is refused, and tells the decider so', async () => {
    // A plan cannot be allowed by the hook (`buildHookResponse`): the refusal leaves it held.
    const broker = new DecisionBroker(fakeClock())
    const { auto, told } = decider({ type: 'allow' })
    broker.autoDecideWith(auto)

    const held = observe(broker.hold(parsedPayload('permissionRequest_plan')))
    await flush()
    expect(held.done).toBe(false)
    expect(broker.views()).toHaveLength(1)
    expect(told).toHaveLength(1)
    expect(told[0]?.result.ok).toBe(false)
  })

  it('holds the request as usual when the decider throws', async () => {
    const broker = new DecisionBroker(fakeClock())
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    broker.autoDecideWith({
      decisionFor: () => {
        throw new Error('boom')
      },
      decided: () => undefined,
    })
    const held = observe(broker.hold(parsedPayload('permissionRequest_bash')))
    await flush()
    expect(held.done).toBe(false)
    expect(broker.views()).toHaveLength(1)
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })

  it('hands the decider the facts passed to hold, and undefined when none were passed', () => {
    const broker = new DecisionBroker(fakeClock())
    const seen: Array<SessionFacts | undefined> = []
    broker.autoDecideWith({
      decisionFor: (_request, session) => {
        seen.push(session)
        return undefined
      },
      decided: () => undefined,
    })
    const facts: SessionFacts = { cwd: 'p:\\proj\\alpha', entrypoint: 'claude-vscode' }
    void broker.hold(parsedPayload('permissionRequest_bash'), undefined, facts)
    void broker.hold(parsedPayload('permissionRequest_bash'))
    expect(seen).toEqual([facts, undefined])
  })

  it('asks no more once it is removed', () => {
    const broker = new DecisionBroker(fakeClock())
    const { auto, asked } = decider({ type: 'allow' })
    broker.autoDecideWith(auto)
    broker.autoDecideWith(undefined)
    void broker.hold(parsedPayload('permissionRequest_bash'))
    expect(asked).toEqual([])
    expect(broker.views()).toHaveLength(1)
  })
})

describe('DecisionBroker.onClose', () => {
  /** A broker whose close reasons are collected, in order. */
  function closing(clock: BrokerClock = fakeClock()): { broker: DecisionBroker; reasons: CloseReason[] } {
    const broker = new DecisionBroker(clock)
    const reasons: CloseReason[] = []
    broker.onClose((_view, reason) => reasons.push(reason))
    return { broker, reasons }
  }

  it('tells the app\'s decision and the auto-accept mode\'s apart', () => {
    const { broker, reasons } = closing()
    void broker.hold(parsedPayload('permissionRequest_bash'))
    broker.decide(broker.views()[0]!.id, { type: 'allow' })
    broker.autoDecideWith({ decisionFor: () => ({ type: 'allow' }), decided: () => undefined })
    void broker.hold(parsedPayload('permissionRequest_bash'))
    expect(reasons).toEqual(['decided', 'auto-accepted'])
  })

  it('names the hook that closed a request elsewhere', () => {
    const { broker, reasons } = closing()
    broker.preToolUse(toolUse('preToolUse_bash'))
    void broker.hold(parsedPayload('permissionRequest_bashCorrelated'))
    broker.postToolUse(toolUse('postToolUse_bash'))

    const stop = hookPayload('subagentStop')
    void broker.hold(parsedPayload('permissionRequest_subagent'))
    broker.subagentStopped(String(stop['session_id']), String(stop['agent_id']))

    const main = parsedPayload('permissionRequest_bash')
    void broker.hold(main)
    broker.sessionStopped(main.sessionId)
    void broker.hold(main)
    broker.sessionEnded(main.sessionId)
    expect(reasons).toEqual(['tool-ran', 'subagent-stopped', 'turn-ended', 'session-ended'])
  })

  it('closes a request the registry shows as answered at the prompt, with an empty answer and as its session\'s change', async () => {
    const clock = fakeClock()
    const { broker, reasons } = closing(clock)
    const request = parsedPayload('permissionRequest_bash')
    const answer = observe(broker.hold(request))
    const changes: DecisionChange[] = []
    broker.onChange((change) => changes.push(change))
    clock.advance(5_000)
    const yes = clock.now()
    clock.advance(BUSY_SETTLE_MS)
    broker.answeredElsewhere(new Map([[request.sessionId, yes]]))
    expect(broker.views()).toEqual([])
    expect(reasons).toEqual(['answered-elsewhere'])
    expect(changes).toEqual([{ abortedSessionId: request.sessionId }])
    await Promise.resolve()
    expect(answer).toEqual({ done: true, value: undefined })
  })

  it('keeps a request while the busy state does not prove an answer', () => {
    const clock = fakeClock()
    const { broker } = closing(clock)
    const request = parsedPayload('permissionRequest_bash')
    const askedAt = clock.now()
    void broker.hold(request)
    clock.advance(5_000)
    // Busy since before the request, or at its very time: the turn that asks.
    broker.answeredElsewhere(new Map([[request.sessionId, askedAt - 1]]))
    broker.answeredElsewhere(new Map([[request.sessionId, askedAt]]))
    // Not settled yet, and another session's.
    broker.answeredElsewhere(new Map([[request.sessionId, clock.now() - BUSY_SETTLE_MS + 1]]))
    broker.answeredElsewhere(new Map([['another-session', askedAt + 1]]))
    expect(broker.views()).toHaveLength(1)
  })

  it.each([
    ['link', parsedLink()],
    ['form', parsedForm()],
  ])("keeps a held %s while the registry says busy: the session shows no prompt of its own meanwhile", (_kind, link) => {
    const clock = fakeClock()
    const { broker } = closing(clock)
    void broker.hold(link)
    const later = clock.now() + 1
    clock.advance(5_000)
    broker.answeredElsewhere(new Map([[link.sessionId, later]]))
    expect(broker.views()).toHaveLength(1)
  })

  it("hands a link over with an empty answer and no row left, as nobody's decision", async () => {
    const { broker, reasons } = closing(fakeClock())
    const answer = observe(broker.hold(parsedLink()))
    const changes: DecisionChange[] = []
    broker.onChange((change) => changes.push(change))
    expect(broker.decide(broker.views()[0]!.id, { type: 'hand-over' })).toEqual({ ok: true })
    await flush()
    expect(answer).toEqual({ done: true, value: undefined })
    expect(broker.views()).toEqual([])
    expect(reasons).toEqual(['released'])
    // Neither resolved nor aborted: the session's own card is the wait now.
    expect(changes).toEqual([{ abortedSessionId: undefined }])
  })

  it('hands a link over by itself at the time limit', async () => {
    const clock = fakeClock()
    const { broker, reasons } = closing(clock)
    const answer = observe(broker.hold(parsedLink()))
    clock.advance(PERMISSION_RELEASE_AFTER_MS)
    await flush()
    expect(answer).toEqual({ done: true, value: undefined })
    expect(broker.views()).toEqual([])
    expect(reasons).toEqual(['released'])
  })

  it.each([
    [{ type: 'allow' } as const, 'accept', true],
    [{ type: 'deny', message: '' } as const, 'decline', false],
  ])('answers a link: %o', async (decision, action, allowed) => {
    const { broker } = closing(fakeClock())
    const link = parsedLink()
    const answer = observe(broker.hold(link))
    const changes: DecisionChange[] = []
    broker.onChange((change) => changes.push(change))
    broker.decide(broker.views()[0]!.id, decision)
    await flush()
    expect(answer.value).toEqual({ hookSpecificOutput: { hookEventName: 'Elicitation', action } })
    expect(changes).toEqual([{ abortedSessionId: undefined, resolvedSessionId: link.sessionId, allowed }])
  })

  it('answers a form with its content, and keeps it held after a content that does not fit', async () => {
    const { broker } = closing(fakeClock())
    const answer = observe(broker.hold(parsedForm()))
    const { id } = broker.views()[0]!
    expect(broker.decide(id, { type: 'fill', content: { name: 'Spring' } })).toMatchObject({ ok: false, code: 'form-content-invalid' })
    expect(broker.views()).toHaveLength(1)
    const content = { name: 'Spring', budget: 200, platform: 'g' }
    expect(broker.decide(id, { type: 'fill', content })).toEqual({ ok: true })
    await flush()
    expect(answer.value).toEqual({ hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept', content } })
  })

  it('keeps a subagent\'s request, and every one while the session has several', () => {
    const clock = fakeClock()
    const { broker } = closing(clock)
    const main = parsedPayload('permissionRequest_bash')
    const subagent = { ...parsedPayload('permissionRequest_subagent'), sessionId: main.sessionId }
    void broker.hold(subagent)
    const yes = clock.now() + 1
    clock.advance(5_000)
    broker.answeredElsewhere(new Map([[main.sessionId, yes]]))
    expect(broker.views()).toHaveLength(1)
    void broker.hold(main)
    const later = clock.now() + 1
    clock.advance(5_000)
    broker.answeredElsewhere(new Map([[main.sessionId, later]]))
    expect(broker.views()).toHaveLength(2)
  })

  it('reports a closed connection, the release, the vanished session and the shutdown', () => {
    const clock = fakeClock()
    const { broker, reasons } = closing(clock)
    const client = new AbortController()
    void broker.hold(parsedPayload('permissionRequest_bash'), client.signal)
    client.abort()

    void broker.hold(parsedPayload('permissionRequest_bash'))
    clock.advance(PERMISSION_RELEASE_AFTER_MS)
    broker.pruneAbsent(new Set())
    clock.advance(ABSENT_SESSION_GRACE_MS)
    broker.pruneAbsent(new Set())

    void broker.hold(parsedPayload('permissionRequest_bash'))
    broker.releaseAll()
    expect(reasons).toEqual(['client-closed', 'released', 'session-gone', 'shutdown'])
  })

  it('reports nothing for a refused decision', () => {
    const { broker, reasons } = closing()
    void broker.hold(parsedPayload('permissionRequest_askSingle'))
    expect(broker.decide(broker.views()[0]!.id, { type: 'allow' }).ok).toBe(false)
    expect(reasons).toEqual([])
  })

  it('logs a listener that throws, and still closes the request', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const broker = new DecisionBroker(fakeClock())
    const failure = new Error('listener failed')
    broker.onClose(() => {
      throw failure
    })
    void broker.hold(parsedPayload('permissionRequest_bash'))
    expect(broker.decide(broker.views()[0]!.id, { type: 'allow' })).toEqual({ ok: true })
    expect(broker.views()).toEqual([])
    expect(logged).toHaveBeenCalledWith('[decisions] close listener failed', failure)
    logged.mockRestore()
  })
})
