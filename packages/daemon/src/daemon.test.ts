import { mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import path from 'node:path'
import { fakeProbe, elicitationPayload, hookPayload, tempDir, writeSessionRecord } from '@claudeswitcher/core/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACK_TIMEOUT_MS } from './ack-watch.js'
import { BUSY_SETTLE_MS, systemClock } from './decision-broker.js'
import {
  isToken,
  startDaemon,
  type Daemon,
  type DaemonState,
  type DaemonUpdate,
  type DiagnosticEvent,
  type KeptFinish,
  type SessionFacts,
  type StatusLineReport,
} from './daemon.js'
import { waitFor } from './test-helpers.js'

const aliveProbe = fakeProbe()
let running: Daemon | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await running?.stop()
  running = undefined
})

async function fixture(): Promise<string> {
  const dir = await tempDir('cs-daemon-')
  await writeSessionRecord(dir)
  return dir
}

describe('startDaemon', () => {
  it('binds to loopback on an ephemeral port and exposes a token', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    expect(running.port).toBeGreaterThan(0)
    expect(isToken(running.token)).toBe(true)
  })

  it('serves the scanned sessions', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    await running.refresh()
    expect(running.state().sessions.map((s) => s.sessionId)).toEqual(['sid-100'])
  })

  it('marks a session waiting when a notification hook posts', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    await running.refresh()

    const res = await fetch(`http://127.0.0.1:${running.port}/hooks/notification`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${running.token}` },
      body: JSON.stringify({
        session_id: 'sid-100',
        cwd: 'p:\\proj\\alpha',
        notification_type: 'permission_prompt',
        notification_text: 'run pnpm test?',
      }),
    })
    expect(res.status).toBe(200)
    expect(running.state().sessions[0]!.status).toBe('waiting')
  })

  it('rejects an unauthenticated hook post', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const res = await fetch(`http://127.0.0.1:${running.port}/hooks/notification`, {
      method: 'POST', body: '{}',
    })
    expect(res.status).toBe(401)
  })

  it('reports the time of every scan and every broadcast, the unsent ones too, to onTimed', async () => {
    const timed: { job: string; ms: number; chars: number | undefined }[] = []
    running = await startDaemon({
      claudeDir: await fixture(),
      probe: aliveProbe,
      pollMs: 0,
      onTimed: (job, ms, chars) => timed.push({ job, ms, chars }),
    })
    await running.refresh()
    await running.refresh()

    expect(timed.filter(({ job }) => job === 'scan')).toHaveLength(2)
    // The second scan's snapshot is identical: its broadcast is not sent, but it is still timed.
    const broadcasts = timed.filter(({ job }) => job === 'broadcast')
    expect(broadcasts.length).toBeGreaterThanOrEqual(2)
    expect(broadcasts.at(-1)?.chars).toBe(JSON.stringify(running.state()).length)
    expect(timed.every(({ ms }) => ms >= 0)).toBe(true)
  })

  it('uses the token it is given instead of generating one', async () => {
    const token = 'a'.repeat(32)
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0, token })
    expect(running.token).toBe(token)
  })

  it('binds the port it is given, and fails loudly when that port is taken', async () => {
    // The desktop app passes a fixed port so the installed hooks stay live after a restart. A port in
    // use is therefore a start-up ERROR, not a silent switch to another port: the switch is exactly
    // what would make the installed hooks dead.
    const first = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    try {
      await expect(
        startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0, port: first.port }),
      ).rejects.toThrow(/EADDRINUSE/)
    } finally {
      await first.stop()
    }
  })
})

/** The states among the updates, in order. */
function statesOf(updates: readonly DaemonUpdate[]): DaemonState[] {
  return updates.flatMap((update) => (update.kind === 'state' ? [update.state] : []))
}

/** Subscribes to the daemon and collects every update it sends, in order. */
function collect(daemon: Daemon): { updates: DaemonUpdate[]; unsubscribe: () => void } {
  const updates: DaemonUpdate[] = []
  const unsubscribe = daemon.subscribe((update) => {
    updates.push(update)
  })
  return { updates, unsubscribe }
}

describe('startDaemon: subscribe', () => {
  it('sends a changed state and a tick after every scan, but not an unchanged state again', async () => {
    // Two contracts, and the point is the two together. An identical snapshot is not sent again: the
    // poll runs every 3 seconds, which would be twenty identical states a minute. But a heartbeat
    // goes out after EVERY scan, or the reader could not tell "alive, no change" from "stopped".
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const { updates } = collect(running)

    const before = Date.now()
    await running.refresh()
    await running.refresh()

    expect(updates.map((update) => update.kind)).toEqual(['state', 'tick', 'tick'])
    const [first, tick] = updates
    expect(first).toEqual({ kind: 'state', state: running.state() })
    expect(tick?.kind === 'tick' ? tick.at : undefined).toBeGreaterThanOrEqual(before)
  })

  it('sends no tick for a failed scan', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failing = fakeProbe({ refresh: () => Promise.reject(new Error('snapshot failed')) })
    running = await startDaemon({ claudeDir: await fixture(), probe: failing, pollMs: 0 })
    const { updates } = collect(running)
    await running.refresh()
    expect(updates).toEqual([])
    expect(logged).toHaveBeenCalledWith('[daemon] refresh failed', expect.any(Error))
  })

  it('sends the state a hook changed, without a scan', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    const { updates } = collect(daemon)

    void postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    await waitFor(() => daemon.state().decisions)

    const last = updates.at(-1)
    expect(last?.kind).toBe('state')
    expect(last?.kind === 'state' ? last.state : undefined).toEqual(daemon.state())
    expect(daemon.state().decisions).toHaveLength(1)
  })

  it('stops sending to a listener that unsubscribed, and keeps sending to the others', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const gone = collect(running)
    const kept = collect(running)
    gone.unsubscribe()
    await running.refresh()
    expect(gone.updates).toEqual([])
    expect(kept.updates.map((update) => update.kind)).toEqual(['state', 'tick'])
  })

  it('logs a listener that throws, and still sends the update to the others', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const failure = new Error('listener failed')
    running.subscribe(() => {
      throw failure
    })
    const kept = collect(running)
    await running.refresh()
    expect(kept.updates.map((update) => update.kind)).toEqual(['state', 'tick'])
    expect(logged).toHaveBeenCalledWith('[daemon] a state listener failed', failure)
  })
})

function postHook(daemon: Daemon, route: string, body: unknown): Promise<Response> {
  return fetch(`http://127.0.0.1:${daemon.port}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.token}` },
    body: JSON.stringify(body),
  })
}

describe('startDaemon: held decisions', () => {
  it('holds a PermissionRequest until the user decides, then answers with the decision', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    const response = postHook(daemon, '/hooks/permission-request', hookPayload('permissionRequest_bash'))

    const [pending] = await waitFor(() => daemon.state().decisions)
    expect(daemon.decide(pending!.id, { type: 'allow' })).toEqual({ ok: true })
    const res = await response
    expect(await res.json()).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    })
    expect(daemon.state().decisions).toEqual([])
  })

  it('closes a held request with an empty 200 when VS Code answers first', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await postHook(daemon, '/hooks/pre-tool-use', hookPayload('preToolUse_bash'))
    const response = postHook(daemon, '/hooks/permission-request', hookPayload('permissionRequest_bashCorrelated'))
    await waitFor(() => daemon.state().decisions)

    await postHook(daemon, '/hooks/post-tool-use', hookPayload('postToolUse_bash'))
    const res = await response
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
    expect(daemon.state().decisions).toEqual([])
  })

  it('marks the session waiting while its decision is held', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    // A measured payload, matched to the session of the fixture registry.
    void postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })

    await waitFor(() => daemon.state().decisions)
    expect(daemon.state().sessions[0]?.status).toBe('waiting')
  })

  it('clears the waiting row when the app decides, and ignores the late permission_prompt', async () => {
    // Measured live: after the decision the row stayed "waiting" until the Stop. For a decision within
    // 6 s the Notification arrives AFTER the decision, and that must not be taken as a new wait either.
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    const request = { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' }
    const prompt = { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' }
    const response = postHook(daemon, '/hooks/permission-request', request)
    const [pending] = await waitFor(() => daemon.state().decisions)
    await postHook(daemon, '/hooks/notification', prompt)
    expect(daemon.state().sessions[0]?.notificationText).toBe('Claude needs your permission to use Write')

    expect(daemon.decide(pending!.id, { type: 'allow' })).toEqual({ ok: true })
    await response
    // Allowed, so working at once (`session-store.ts` `#allowedAt`), not waiting.
    expect(daemon.state().sessions[0]?.status).toBe('working')
    expect(daemon.state().sessions[0]?.notificationText).toBeUndefined()

    await postHook(daemon, '/hooks/notification', prompt)
    expect(daemon.state().sessions[0]?.status).toBe('working')
  })

  it('sends the decided session as no longer waiting in a single state', async () => {
    // Between two separate updates the renderer would briefly see a session already decided but
    // still "waiting".
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    void postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    const [pending] = await waitFor(() => daemon.state().decisions)
    await postHook(daemon, '/hooks/notification', { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' })

    const { updates } = collect(daemon)

    daemon.decide(pending!.id, { type: 'allow' })

    const states = statesOf(updates)
    expect(states).toHaveLength(1)
    expect(states[0]?.decisions).toEqual([])
    expect(states[0]?.sessions[0]?.status).toBe('working')
  })

  it('shows a session the app denied as idle, not working', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    void postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    const [pending] = await waitFor(() => daemon.state().decisions)

    expect(daemon.decide(pending!.id, { type: 'deny', message: 'not now' })).toEqual({ ok: true })
    expect(daemon.state().sessions[0]?.status).toBe('idle')
  })

  it('answers a request its AutoDecider takes at once, and never sends it as pending', async () => {
    const decided: string[] = []
    running = await startDaemon({
      claudeDir: await fixture(),
      probe: aliveProbe,
      pollMs: 0,
      autoDecider: {
        decisionFor: (request) => (request.kind === 'tool' ? { type: 'allow' } : undefined),
        decided: (request, result) => {
          if (result.ok) decided.push(request.toolName)
        },
      },
    })
    const daemon = running
    await daemon.refresh()

    const { updates } = collect(daemon)

    const res = await postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    expect(await res.json()).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    })
    // The late permission_prompt of a decided request is no wait (`LATE_PROMPT_WINDOW_MS`).
    await postHook(daemon, '/hooks/notification', { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' })

    expect(decided).toEqual(['Bash'])
    expect(daemon.state().decisions).toEqual([])
    // The mode's allow is an allow from the app too: the session works on.
    expect(daemon.state().sessions[0]?.status).toBe('working')
    for (const state of statesOf(updates)) expect(state.decisions).toEqual([])
  })

  it('gives its AutoDecider the registry cwd and entrypoint of the requesting session', async () => {
    const dir = await tempDir('cs-daemon-')
    await mkdir(path.join(dir, 'sessions'), { recursive: true })
    await writeFile(
      path.join(dir, 'sessions', '100.json'),
      JSON.stringify({
        pid: 100, sessionId: 'sid-100', cwd: 'p:\\proj\\alpha', startedAt: 1, procStart: 'ps-100',
        entrypoint: 'claude-vscode',
      }),
    )
    const seen: Array<SessionFacts | undefined> = []
    running = await startDaemon({
      claudeDir: dir,
      probe: aliveProbe,
      pollMs: 0,
      autoDecider: {
        decisionFor: (_request, session) => {
          seen.push(session)
          return undefined
        },
        decided: () => undefined,
      },
    })
    const daemon = running
    await daemon.refresh()

    void postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    await waitFor(() => daemon.state().decisions)
    void postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_bash'), session_id: 'sid-unlisted' })
    await waitFor(() => (daemon.state().decisions.length === 2 ? [true] : []))
    expect(seen).toEqual([{ cwd: 'p:\\proj\\alpha', entrypoint: 'claude-vscode' }, undefined])
  })

  it('holds a request its AutoDecider does not take, as without one', async () => {
    running = await startDaemon({
      claudeDir: await fixture(),
      probe: aliveProbe,
      pollMs: 0,
      autoDecider: { decisionFor: () => undefined, decided: () => undefined },
    })
    const daemon = running
    void postHook(daemon, '/hooks/permission-request', hookPayload('permissionRequest_bash'))
    const [pending] = await waitFor(() => daemon.state().decisions)
    expect(pending?.toolName).toBe('Bash')
  })

  it('clears the waiting row when a tool of the session has run', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    await postHook(daemon, '/hooks/notification', { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' })
    expect(daemon.state().sessions[0]?.status).toBe('waiting')

    await postHook(daemon, '/hooks/post-tool-use', { ...hookPayload('postToolUse_bash'), session_id: 'sid-100' })
    expect(daemon.state().sessions[0]?.status).toBe('idle')
  })

  it('closes the row and clears the wait when a natively allowed tool fails (PostToolUseFailure)', async () => {
    // PostToolUseFailure comes to the PostToolUse route: the failing tool has run too, the decision was made.
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    await postHook(daemon, '/hooks/pre-tool-use', { ...hookPayload('preToolUse_bash'), session_id: 'sid-100' })
    const response = postHook(daemon, '/hooks/permission-request', {
      ...hookPayload('permissionRequest_bashCorrelated'),
      session_id: 'sid-100',
    })
    await waitFor(() => daemon.state().decisions)
    await postHook(daemon, '/hooks/notification', { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' })
    expect(daemon.state().sessions[0]?.status).toBe('waiting')

    await postHook(daemon, '/hooks/post-tool-use', { ...hookPayload('postToolUseFailure_bash_constructed'), session_id: 'sid-100' })
    expect(await (await response).text()).toBe('')
    expect(daemon.state().decisions).toEqual([])
    expect(daemon.state().sessions[0]?.status).toBe('idle')
  })

  it('ends the main turn on StopFailure: the row closes, the wait clears, and the session just finished', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    const response = postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    await waitFor(() => daemon.state().decisions)
    await postHook(daemon, '/hooks/notification', { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' })

    const before = Date.now()
    await postHook(daemon, '/hooks/lifecycle/stop', { ...hookPayload('stopFailure_rateLimit_constructed'), session_id: 'sid-100' })
    expect(await (await response).text()).toBe('')
    expect(daemon.state().decisions).toEqual([])
    expect(daemon.state().sessions[0]?.status).toBe('idle')
    expect(daemon.state().sessions[0]?.stoppedAt).toBeGreaterThanOrEqual(before)
  })

  it('reports when the session stopped, until a tool starts again', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    const before = Date.now()
    await postHook(daemon, '/hooks/lifecycle/stop', { ...hookPayload('stop'), session_id: 'sid-100' })
    const stoppedAt = daemon.state().sessions[0]?.stoppedAt
    expect(stoppedAt).toBeGreaterThanOrEqual(before)
    expect(daemon.state().sessions[0]?.status).toBe('idle')

    await postHook(daemon, '/hooks/pre-tool-use', { ...hookPayload('preToolUse_bash'), session_id: 'sid-100' })
    expect(daemon.state().sessions[0]?.stoppedAt).toBeUndefined()
  })

  it('keeps a background subagent\'s request held through the main Stop, and the session waiting', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    const main = postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    void postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_subagent'), session_id: 'sid-100' })
    await waitFor(() => (daemon.state().decisions.length === 2 ? daemon.state().decisions : []))

    await postHook(daemon, '/hooks/lifecycle/stop', { ...hookPayload('stop'), session_id: 'sid-100' })
    expect(await (await main).text()).toBe('')
    expect(daemon.state().decisions.map((d) => d.agentId)).toEqual(['ad0b11acf46ef176e'])
    expect(daemon.state().sessions[0]?.status).toBe('waiting')

    await postHook(daemon, '/hooks/subagent-stop', { ...hookPayload('subagentStop'), session_id: 'sid-100' })
    expect(daemon.state().decisions).toEqual([])
    expect(daemon.state().sessions[0]?.status).toBe('idle')
  })

  it('keeps the label of a subagent that waits on a held decision longer than the staleness window', async () => {
    // Constructed subagent files in the measured layout (see core subagent.ts), not real content.
    const dir = await fixture()
    const agentId = String(hookPayload('permissionRequest_subagent')['agent_id'])
    const project = path.join(dir, 'projects', 'encoded-alpha')
    const subagents = path.join(project, 'sid-100', 'subagents')
    await mkdir(subagents, { recursive: true })
    await writeFile(path.join(project, 'sid-100.jsonl'), '')
    const transcript = path.join(subagents, `agent-${agentId}.jsonl`)
    await writeFile(transcript, `${JSON.stringify({ type: 'api-request', agentId, isSidechain: true })}\n`)
    await writeFile(
      path.join(subagents, `agent-${agentId}.meta.json`),
      JSON.stringify({ agentType: 'general-purpose', description: 'Teszt hullám' }),
    )
    const silentSince = (Date.now() - 10 * 60_000) / 1000
    await utimes(transcript, silentSince, silentSince)

    running = await startDaemon({ claudeDir: dir, probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    expect(daemon.state().sessions[0]?.subagents).toBeUndefined()

    void postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_subagent'), session_id: 'sid-100' })
    await waitFor(() => daemon.state().decisions)
    await daemon.refresh()
    expect(daemon.state().sessions[0]?.subagents?.map((s) => [s.agentId, s.description])).toEqual([
      [agentId, 'Teszt hullám'],
    ])
  })

  it('drops a held request when the hook client disconnects, over a real socket', async () => {
    // Cancelled in VS Code, or the session's process died: neither a Stop nor a PostToolUse comes, only
    // the connection closes. There is nobody to answer, and the row must not stay waiting for a decision.
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    const client = new AbortController()
    const response = fetch(`http://127.0.0.1:${daemon.port}/hooks/permission-request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.token}` },
      body: JSON.stringify(hookPayload('permissionRequest_bash')),
      signal: client.signal,
    })
    await waitFor(() => daemon.state().decisions)

    client.abort()
    await expect(response).rejects.toThrow()
    await waitFor(() => (daemon.state().decisions.length === 0 ? [true] : []))
    expect(daemon.state().decisions).toEqual([])
  })

  /** A held request that the test closes from the client's side (a native No or Esc in VS Code). */
  function abortableRequest(daemon: Daemon, body: unknown): { abort: () => Promise<void> } {
    const client = new AbortController()
    const response = fetch(`http://127.0.0.1:${daemon.port}/hooks/permission-request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.token}` },
      body: JSON.stringify(body),
      signal: client.signal,
    })
    return {
      abort: async () => {
        client.abort()
        await response.catch(() => undefined)
      },
    }
  }

  it('clears the waiting row in a single state when the native prompt is answered after the Notification', async () => {
    // Measured (2026-10-25): after a native No or Esc no Stop, PostToolUse or Notification comes, only
    // the held connection closes. After about 6 s of waiting the permission_prompt has already set the
    // wait, and nothing else would clear it.
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    const held = abortableRequest(daemon, { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    await waitFor(() => daemon.state().decisions)
    await postHook(daemon, '/hooks/notification', { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' })
    expect(daemon.state().sessions[0]?.notificationText).toBe('Claude needs your permission to use Write')

    const { updates } = collect(daemon)

    await held.abort()
    await waitFor(() => (daemon.state().decisions.length === 0 ? [true] : []))

    const states = statesOf(updates)
    expect(daemon.state().sessions[0]?.status).toBe('idle')
    expect(daemon.state().sessions[0]?.notificationText).toBeUndefined()
    expect(states).toHaveLength(1)
    expect(states[0]?.decisions).toEqual([])
    expect(states[0]?.sessions[0]?.status).toBe('idle')
  })

  it('takes the waiting row away after a Yes in VS Code while the allowed command still runs', async () => {
    // Measured (2026-12-27): the registry is `waiting` while the prompt is open and `busy` from the
    // Yes on; the PostToolUse comes only when the command ends.
    const claudeDir = await fixture()
    const setStatus = async (status: string, statusUpdatedAt: number): Promise<void> => {
      const dir = path.join(claudeDir, 'sessions')
      const [name] = await readdir(dir)
      const file = path.join(dir, String(name))
      const record = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
      await writeFile(file, JSON.stringify({ ...record, status, statusUpdatedAt }))
    }
    running = await startDaemon({ claudeDir, probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    const response = postHook(daemon, '/hooks/permission-request', { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    const [request] = await waitFor(() => daemon.state().decisions)
    await postHook(daemon, '/hooks/notification', { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' })
    const askedAt = request?.createdAt ?? 0

    // Real time: past `BUSY_SETTLE_MS`, so only the status keeps the row while the prompt is open.
    await setStatus('waiting', askedAt + 1)
    await new Promise((resolve) => setTimeout(resolve, BUSY_SETTLE_MS + 50))
    await daemon.refresh()
    expect(daemon.state().decisions).toHaveLength(1)

    await setStatus('busy', askedAt + 2)
    await daemon.refresh()
    expect(daemon.state().decisions).toEqual([])
    expect(daemon.state().sessions[0]?.status).toBe('working')
    expect(daemon.state().sessions[0]?.notificationText).toBeUndefined()
    expect(await (await response).text()).toBe('')
  })

  it('keeps the Notification-wait while another request of the session is still held, and clears it with the last one', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    const first = abortableRequest(daemon, { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    await waitFor(() => daemon.state().decisions)
    const second = abortableRequest(daemon, { ...hookPayload('permissionRequest_subagent'), session_id: 'sid-100' })
    await waitFor(() => (daemon.state().decisions.length === 2 ? [true] : []))
    await postHook(daemon, '/hooks/notification', { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' })

    await first.abort()
    await waitFor(() => (daemon.state().decisions.length === 1 ? [true] : []))
    expect(daemon.state().sessions[0]?.status).toBe('waiting')
    expect(daemon.state().sessions[0]?.notificationText).toBe('Claude needs your permission to use Write')

    await second.abort()
    await waitFor(() => (daemon.state().decisions.length === 0 ? [true] : []))
    expect(daemon.state().sessions[0]?.status).toBe('idle')
    expect(daemon.state().sessions[0]?.notificationText).toBeUndefined()
  })

  it('takes a permission_prompt after a native answer as a real wait, unlike after an app decision', async () => {
    // A native answer within 6 s sends no Notification, so one arriving later belongs to a new prompt.
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    const held = abortableRequest(daemon, { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' })
    await waitFor(() => daemon.state().decisions)
    await held.abort()
    await waitFor(() => (daemon.state().decisions.length === 0 ? [true] : []))

    await postHook(daemon, '/hooks/notification', { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' })
    expect(daemon.state().sessions[0]?.status).toBe('waiting')
  })

  it('answers held requests on stop instead of hanging the shutdown', async () => {
    // Because of the held connections server.close() would otherwise never return.
    const daemon = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const response = postHook(daemon, '/hooks/permission-request', hookPayload('permissionRequest_bash'))
    await waitFor(() => daemon.state().decisions)

    await daemon.stop()
    const res = await response
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
  })

  it('stops without waiting for a connection that has not sent a request yet', async () => {
    // The Node fetch opens such a connection after an aborted held request. Without the fix stop()
    // would wait until the client closes it, and this client does not: the test would time out.
    const daemon = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const silent = connect(daemon.port, '127.0.0.1')
    const closed = new Promise((resolve) => silent.on('close', resolve))
    silent.on('error', () => undefined)
    await new Promise((resolve) => silent.on('connect', resolve))
    // A full request on ANOTHER connection: the server accepts the connections in the order they
    // arrive, so by the time of the answer it has accepted the silent one too.
    expect((await postHook(daemon, '/hooks/notification', hookPayload('notification_permissionPrompt'))).status).toBe(200)

    await daemon.stop()
    await closed
  })
})

describe('startDaemon: diagnostics', () => {
  async function withDiagnostics(claudeDir?: string): Promise<{ daemon: Daemon; events: DiagnosticEvent[] }> {
    const events: DiagnosticEvent[] = []
    const daemon = await startDaemon({
      claudeDir: claudeDir ?? (await fixture()),
      probe: aliveProbe,
      pollMs: 0,
      onDiagnostic: (event) => events.push(event),
    })
    running = daemon
    return { daemon, events }
  }

  it('keeps the time of the last hook that passed the token check, not of a refused one', async () => {
    const { daemon } = await withDiagnostics()
    expect(daemon.lastHookAt()).toBeUndefined()
    await fetch(`http://127.0.0.1:${daemon.port}/hooks/notification`, { method: 'POST', body: '{}' })
    expect(daemon.lastHookAt()).toBeUndefined()

    const before = Date.now()
    await postHook(daemon, '/hooks/notification', { ...hookPayload('notification_permissionPrompt'), session_id: 'sid-100' })
    expect(daemon.lastHookAt()).toBeGreaterThanOrEqual(before)
  })

  it('reports an unknown notification type, not a known one', async () => {
    const { daemon, events } = await withDiagnostics()
    await postHook(daemon, '/hooks/notification', { session_id: 'sid-100', cwd: 'c', notification_type: 'idle_prompt' })
    await postHook(daemon, '/hooks/notification', { session_id: 'sid-100', cwd: 'c', notification_type: 'brand_new_prompt' })
    expect(events).toEqual([{ kind: 'unknown-notification', type: 'brand_new_prompt' }])
  })

  it('reports an unusable registry file and a version seen first, from the scan', async () => {
    const dir = await fixture()
    await writeFile(path.join(dir, 'sessions', '200.json'), '{"pid": 200')
    await writeFile(
      path.join(dir, 'sessions', '300.json'),
      JSON.stringify({ pid: 300, sessionId: 'sid-300', cwd: 'p:\proj\beta', startedAt: 1, procStart: 'ps-300', version: '2.1.330' }),
    )
    const { daemon, events } = await withDiagnostics(dir)
    await daemon.refresh()
    await daemon.refresh()
    expect(events).toEqual([{ kind: 'dropped-record' }, { kind: 'version', version: '2.1.330' }])
  })

  it('reports why a held request closed', async () => {
    const { daemon, events } = await withDiagnostics()
    const response = postHook(daemon, '/hooks/permission-request', hookPayload('permissionRequest_bash'))
    const [pending] = await waitFor(() => daemon.state().decisions)
    daemon.decide(pending!.id, { type: 'allow' })
    await response
    expect(events).toEqual([{ kind: 'closed', reason: 'decided' }])
  })

  it('reports a decision Claude Code did not acknowledge within ACK_TIMEOUT_MS, and not one it did', async () => {
    // The wait's timer is caught and run by hand, so the test needs neither 10 s nor fake timers
    // (which would stop the fetches and `waitFor`).
    const ackTimers: (() => void)[] = []
    const realSetTimeout = systemClock.setTimeout
    vi.spyOn(systemClock, 'setTimeout').mockImplementation((callback, ms) => {
      if (ms !== ACK_TIMEOUT_MS) return realSetTimeout(callback, ms)
      ackTimers.push(callback)
      return undefined
    })
    const { daemon, events } = await withDiagnostics()
    await daemon.refresh()
    const request = { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100' }
    const decideNext = async (): Promise<void> => {
      const response = postHook(daemon, '/hooks/permission-request', request)
      const [held] = await waitFor(() => daemon.state().decisions)
      daemon.decide(held!.id, { type: 'allow' })
      await response
    }

    await decideNext()
    for (const run of ackTimers.splice(0)) run()
    expect(events.filter(({ kind }) => kind === 'unacknowledged')).toEqual([
      { kind: 'unacknowledged', sessionId: 'sid-100', toolName: 'Bash' },
    ])

    await decideNext()
    await postHook(daemon, '/hooks/lifecycle/stop', { session_id: 'sid-100', cwd: 'c' })
    for (const run of ackTimers.splice(0)) run()
    expect(events.filter(({ kind }) => kind === 'unacknowledged')).toHaveLength(1)

    // The registry never showed a wait, so nothing says the prompt is still open.
    expect(daemon.state().sessions[0]!.untakenTool).toBeUndefined()

    // A link's answer changes no status of its busy session: it is not waited for at all.
    const response = postHook(daemon, '/hooks/elicitation', elicitationPayload({ session_id: 'sid-100' }))
    const [link] = await waitFor(() => daemon.state().decisions)
    daemon.decide(link!.id, { type: 'allow' })
    await response
    expect(ackTimers).toEqual([])
  })
})

describe('startDaemon: a decision the session\'s prompt did not take', () => {
  it.each([
    ['an allowed MCP tool', 'mcp__mail__send', { type: 'allow' } as const, true],
    ['a denied MCP tool', 'mcp__mail__send', { type: 'deny', message: '' } as const, undefined],
    ['an allowed command', 'Bash', { type: 'allow' } as const, undefined],
  ])('shows the session waiting again, and remembers only an allow of an MCP tool: %s', async (_name, toolName, decision, promptOnly) => {
    const ackTimers: (() => void)[] = []
    const realSetTimeout = systemClock.setTimeout
    vi.spyOn(systemClock, 'setTimeout').mockImplementation((callback, ms) => {
      if (ms !== ACK_TIMEOUT_MS) return realSetTimeout(callback, ms)
      ackTimers.push(callback)
      return undefined
    })
    const dir = await fixture()
    await writeFile(
      path.join(dir, 'sessions', '100.json'),
      JSON.stringify({ pid: 100, sessionId: 'sid-100', cwd: 'p:\\proj\\alpha', startedAt: 1, status: 'waiting', statusUpdatedAt: 1 }),
    )
    running = await startDaemon({ claudeDir: dir, probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await daemon.refresh()
    const request = { ...hookPayload('permissionRequest_bash'), session_id: 'sid-100', tool_name: toolName }
    const first = postHook(daemon, '/hooks/permission-request', request)
    const [held] = await waitFor(() => daemon.state().decisions)
    daemon.decide(held!.id, decision)
    await first
    for (const run of ackTimers.splice(0)) run()
    expect(daemon.state().sessions[0]).toMatchObject({ status: 'waiting', untakenTool: toolName })

    const second = postHook(daemon, '/hooks/permission-request', request)
    const [next] = await waitFor(() => daemon.state().decisions)
    expect(next!.promptOnly).toBe(promptOnly)
    daemon.decide(next!.id, { type: 'deny', message: '' })
    await second
  })
})

describe('startDaemon: the statusLine report', () => {
  /** Invented reset times in Unix seconds, as the input gives them. */
  const FIVE_HOUR_RESET_S = 1_893_456_000
  const WEEK_RESET_S = 1_894_060_800

  function report(rateLimits?: unknown): Record<string, unknown> {
    return {
      session_id: '9a4e1c27-5b3f-4d80-a6e2-7f1b0c3d8e95',
      model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
      ...(rateLimits === undefined ? {} : { rate_limits: rateLimits }),
    }
  }

  it('keeps the latest usage with its arrival time in the state, and sends the state', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    expect(daemon.state().usage).toBeUndefined()
    const updates: DaemonUpdate[] = []
    daemon.subscribe((update) => updates.push(update))

    const before = Date.now()
    const res = await postHook(daemon, '/statusline', report({ five_hour: { used_percentage: 7, resets_at: FIVE_HOUR_RESET_S } }))
    expect(res.status).toBe(200)
    const usage = daemon.state().usage
    expect(usage?.fiveHour).toEqual({ usedPercentage: 7, resetsAt: FIVE_HOUR_RESET_S * 1000 })
    expect(usage?.sevenDay).toBeUndefined()
    expect(usage?.reportedAt).toBeGreaterThanOrEqual(before)
    const sent = updates.filter((update): update is Extract<DaemonUpdate, { kind: 'state' }> => update.kind === 'state')
    expect(sent.at(-1)?.state.usage).toEqual(usage)
  })

  it('keeps the usage through a report without rate_limits, and replaces it with the next one that has them', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const daemon = running
    await postHook(daemon, '/statusline', report({ five_hour: { used_percentage: 7, resets_at: FIVE_HOUR_RESET_S } }))
    const first = daemon.state().usage
    await postHook(daemon, '/statusline', report())
    expect(daemon.state().usage).toEqual(first)
    await postHook(daemon, '/statusline', report({ five_hour: { used_percentage: 'bad' } }))
    expect(daemon.state().usage).toEqual(first)
    await postHook(daemon, '/statusline', report({ seven_day: { used_percentage: 2, resets_at: WEEK_RESET_S } }))
    expect(daemon.state().usage?.fiveHour).toBeUndefined()
    expect(daemon.state().usage?.sevenDay).toEqual({ usedPercentage: 2, resetsAt: WEEK_RESET_S * 1000 })
  })

  it("asks with runUsageCommand after a scan, keeps the answer as the usage, and keeps the run's own session out", async () => {
    let answer: (stdout: string) => void = () => undefined
    const output = new Promise<string>((resolve) => {
      answer = resolve
    })
    // The fixture's one session is pid 100: the first scan lists it, so the run starts, and the run
    // then claims that pid.
    const runUsageCommand = vi.fn(() => ({ pid: 100, output }))
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0, runUsageCommand, usagePollMs: 300_000 })
    const daemon = running
    await daemon.refresh()
    expect(daemon.state().sessions).toHaveLength(1)
    await daemon.refresh()
    expect(daemon.state().sessions).toHaveLength(0)

    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    answer(JSON.stringify({ is_error: false, result: 'Current session: 12% used · resets Dec 27, 3:10am (UTC)' }))
    await vi.waitFor(() => {
      expect(daemon.state().usage).toBeDefined()
    })
    expect(daemon.state().usage?.fiveHour?.usedPercentage).toBe(12)
    expect(runUsageCommand).toHaveBeenCalledTimes(1)
    // Stale after two polls, and at least 10 minutes; a new period counts for the held usage at once.
    expect(daemon.state().usage?.staleAfterMs).toBe(600_000)
    daemon.setUsagePoll(1_800_000)
    expect(daemon.state().usage?.staleAfterMs).toBe(3_600_000)
    daemon.setUsagePoll(0)
    expect(daemon.state().usage?.staleAfterMs).toBe(600_000)
  })

  it('answers the model alone without statusLineText', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const res = await postHook(running, '/statusline', report({ five_hour: { used_percentage: 7, resets_at: FIVE_HOUR_RESET_S } }))
    expect(await res.text()).toBe('Opus 5.5')
  })

  it('builds the line with statusLineText from the model, the usage it holds and the time', async () => {
    const statusLineText = vi.fn((r: StatusLineReport) => `${r.model ?? '?'} ${String(r.usage?.fiveHour?.usedPercentage ?? '-')}`)
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0, statusLineText })
    const daemon = running
    await postHook(daemon, '/statusline', report({ five_hour: { used_percentage: 7, resets_at: FIVE_HOUR_RESET_S } }))
    // A later report without rate_limits still gets the usage the daemon holds.
    const res = await postHook(daemon, '/statusline', report())
    expect(await res.text()).toBe('Opus 5.5 7')
    expect(statusLineText.mock.calls.at(-1)?.[0].now).toBeTypeOf('number')
  })

  it('refuses a report without the token and keeps no usage from it', async () => {
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0 })
    const res = await fetch(`http://127.0.0.1:${running.port}/statusline`, {
      method: 'POST',
      body: JSON.stringify(report({ five_hour: { used_percentage: 7, resets_at: FIVE_HOUR_RESET_S } })),
    })
    expect(res.status).toBe(401)
    expect(running.state().usage).toBeUndefined()
    expect(running.lastHookAt()).toBeUndefined()
  })
})

describe('startDaemon: kept finishes', () => {
  // Invented times; the transcript is constructed in the measured record shape (core `transcript.ts`).
  const turnEndAt = Date.parse('2026-11-30T09:15:00.000Z')
  const keptAt = turnEndAt + 250
  const kept: KeptFinish[] = [{ sessionId: 'sid-100', stoppedAt: keptAt }]

  /** The fixture's session with a transcript whose last record ends a turn at `turnEndAt`. */
  async function endedFixture(): Promise<string> {
    const dir = await fixture()
    const project = path.join(dir, 'projects', 'encoded-alpha')
    await mkdir(project, { recursive: true })
    const record = (type: string, at: number, message: Record<string, unknown>): string =>
      JSON.stringify({ sessionId: 'sid-100', type, timestamp: new Date(at).toISOString(), message })
    await writeFile(
      path.join(project, 'sid-100.jsonl'),
      [
        record('user', turnEndAt - 30_000, { role: 'user', content: 'Mondj egy szót.' }),
        record('assistant', turnEndAt, { model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Alma.' }] }),
      ].join('\n') + '\n',
    )
    return dir
  }

  it('restores a kept finish in the state of the first scan, and reports settled after it', async () => {
    const settled = vi.fn()
    running = await startDaemon({
      claudeDir: await endedFixture(),
      probe: aliveProbe,
      pollMs: 0,
      keptFinishes: kept,
      onFinishesSettled: settled,
    })
    const { updates } = collect(running)
    expect(settled).not.toHaveBeenCalled()

    await running.refresh()
    expect(statesOf(updates)[0]?.sessions[0]?.stoppedAt).toBe(keptAt)
    expect(settled).toHaveBeenCalledOnce()
  })

  it('gives a session running at quit that ended its turn a finish at the turn end', async () => {
    running = await startDaemon({ claudeDir: await endedFixture(), probe: aliveProbe, pollMs: 0, runningAtQuit: ['sid-100'] })
    await running.refresh()
    expect(running.state().sessions[0]?.stoppedAt).toBe(turnEndAt)
  })

  it('lets a hook before the first scan drop the kept finish', async () => {
    running = await startDaemon({
      claudeDir: await endedFixture(),
      probe: aliveProbe,
      pollMs: 0,
      keptFinishes: kept,
    })
    await postHook(running, '/hooks/pre-tool-use', { ...hookPayload('preToolUse_bash'), session_id: 'sid-100' })
    await running.refresh()
    expect(running.state().sessions[0]?.stoppedAt).toBeUndefined()
  })

  it('reports settled at once without candidates', async () => {
    const settled = vi.fn()
    running = await startDaemon({ claudeDir: await fixture(), probe: aliveProbe, pollMs: 0, onFinishesSettled: settled })
    expect(settled).toHaveBeenCalledOnce()
    await running.refresh()
    expect(settled).toHaveBeenCalledOnce()
  })
})
