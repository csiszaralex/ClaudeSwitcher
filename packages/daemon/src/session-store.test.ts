import { POLL_INTERVAL_MS, type BackgroundTaskView, type LiveSession, type SessionActivity, type SessionView, type SubagentView } from '@claudeswitcher/core'
import type { SubagentReading } from './scanner.js'
import { describe, expect, it, vi } from 'vitest'
import { KEPT_FINISH_TOLERANCE_MS, KEPT_FINISH_WAIT_MS, SessionStore } from './session-store.js'

function live(sessionId: string, over: Partial<LiveSession['record']> = {}): LiveSession {
  return {
    record: {
      pid: 1, sessionId, cwd: 'p:\\proj\\alpha', startedAt: 1,
      name: 'alpha-01', bridgeSessionId: 'session_01x', ...over,
    },
    window: { port: 1000, pid: 900, workspaceFolders: ['p:\\proj\\alpha'] },
  }
}

const noActivity = new Map<string, SessionActivity>()

describe('SessionStore', () => {
  it('projects a snapshot into views', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    const [view] = store.views()
    expect(view!.sessionId).toBe('s1')
    expect(view!.name).toBe('alpha-01')
    expect(view!.pid).toBe(1)
    expect(view!.windowPid).toBe(900)
    expect(view!.workspaceFolder).toBe('p:\\proj\\alpha')
    expect(view!.bridgeSessionId).toBe('session_01x')
  })

  it('carries the registry entrypoint, so the app can tell an extension session from a CLI one', () => {
    // The tab focus URI may go only to a session running in the VS Code extension: for a CLI session
    // the extension would open a NEW tab.
    const store = new SessionStore()
    store.applySnapshot([live('s1', { entrypoint: 'claude-vscode' }), live('s2', { entrypoint: 'cli' }), live('s3')], noActivity)
    const byId = new Map(store.views().map((v) => [v.sessionId, v]))
    expect(byId.get('s1')!.entrypoint).toBe('claude-vscode')
    expect(byId.get('s2')!.entrypoint).toBe('cli')
    expect(byId.get('s3')!.entrypoint).toBeUndefined()
  })

  it('carries the messaging pipe and the senders a session works for, unchanged', () => {
    // The desktop app links a sender to its recipients by comparing the two, so neither may be reshaped.
    const pipe = String.raw`\\.\pipe\LOCAL\cc-msg-0a1b2c3d4e5f60718293a4b5c6d7e8f9`
    const store = new SessionStore()
    store.applySnapshot(
      [live('s1', { messagingSocketPath: pipe }), live('s2')],
      new Map([['s2', { runningTool: 'Bash', promptedBy: [{ pipe, name: 'alpha-01' }] }]]),
    )
    const byId = new Map(store.views().map((v) => [v.sessionId, v]))
    expect(byId.get('s1')!.messagingSocketPath).toBe(pipe)
    expect(byId.get('s2')!.messagingSocketPath).toBeUndefined()
    expect(byId.get('s2')!.activity.promptedBy).toEqual([{ pipe, name: 'alpha-01' }])
  })

  it('falls back to the directory name when the session has no name', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1', { name: undefined })], noActivity)
    expect(store.views()[0]!.name).toBe('alpha')
  })

  it('reports working while a tool is running', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], new Map([['s1', { runningTool: 'Bash' }]]))
    expect(store.views()[0]!.status).toBe('working')
  })

  it('reports idle with no tool running', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], new Map([['s1', { lastAssistantText: 'kész' }]]))
    expect(store.views()[0]!.status).toBe('idle')
  })

  it('passes the tab title through to the view unchanged', () => {
    // The desktop app matches it against the VS Code window title, so nothing may reshape it.
    const store = new SessionStore()
    store.applySnapshot([live('s1')], new Map([['s1', { lastAssistantText: 'kész', tabTitle: 'Parser munka…' }]]))
    expect(store.views()[0]!.activity.tabTitle).toBe('Parser munka…')
  })

  it('reports waiting after a permission_prompt notification', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyNotification(
      { sessionId: 's1', cwd: 'c', type: 'permission_prompt', text: 'run pnpm test?' },
      5_000,
    )
    const [view] = store.views()
    expect(view!.status).toBe('waiting')
    expect(view!.waitingSince).toBe(5_000)
    expect(view!.notificationText).toBe('run pnpm test?')
  })

  it('treats agent_needs_input as waiting too', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'agent_needs_input' }, 1)
    expect(store.views()[0]!.status).toBe('waiting')
  })

  it('keeps waiting even when a later snapshot shows a running tool', () => {
    // The snapshot comes from the transcript and can lag behind; the hook is the authoritative signal.
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 1)
    store.applySnapshot([live('s1')], new Map([['s1', { runningTool: 'Bash' }]]))
    expect(store.views()[0]!.status).toBe('waiting')
  })

  it('clears waiting on a stop lifecycle event', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 1)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' })
    const [view] = store.views()
    expect(view!.status).toBe('idle')
    expect(view!.waitingSince).toBeUndefined()
  })

  it('drops a session that has left the snapshot', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1'), live('s2')], noActivity)
    store.applySnapshot([live('s2')], noActivity)
    expect(store.views().map((v) => v.sessionId)).toEqual(['s2'])
  })

  it('lists the sessions by session id, whatever order the snapshot has', () => {
    // A fixed order keeps an unchanged state serialising identically (the identical-snapshot filter).
    const store = new SessionStore()
    store.applySnapshot([live('s3'), live('s1'), live('s2')], noActivity)
    store.applyNotification({ sessionId: 's2', cwd: 'c', type: 'permission_prompt' }, 100)
    expect(store.views().map((v) => v.sessionId)).toEqual(['s1', 's2', 's3'])
    store.applySnapshot([live('s2'), live('s3'), live('s1')], noActivity)
    expect(store.views().map((v) => v.sessionId)).toEqual(['s1', 's2', 's3'])
  })

  it('notifies listeners when state changes', () => {
    const store = new SessionStore()
    const listener = vi.fn()
    store.onChange(listener)
    store.applySnapshot([live('s1')], noActivity)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('ignores notifications for unknown sessions', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyNotification({ sessionId: 'ghost', cwd: 'c', type: 'permission_prompt' }, 1)
    expect(store.views()).toHaveLength(1)
    expect(store.views()[0]!.status).toBe('idle')
  })

  it('keeps a notification that arrived before its session was scanned', () => {
    // The hook arrives at once, but the session registry is read every 3 seconds. If the wait were
    // dropped while the session is unknown, the user would see a session WAITING for them as idle:
    // exactly what this app exists for.
    const store = new SessionStore()
    store.applySnapshot([], noActivity, 1000)
    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 1000)
    // Until the session is known it does not show either: views() iterates over the sessions.
    expect(store.views()).toHaveLength(0)

    store.applySnapshot([live('s1')], noActivity, 2000)
    expect(store.views()[0]!.status).toBe('waiting')
    expect(store.views()[0]!.waitingSince).toBe(1000)
  })

  it('drops an unmatched notification once the grace period has passed', () => {
    // Without this the wait of a session that never shows up would stay in memory forever, and a
    // reused id would look "waiting" at once.
    const store = new SessionStore()
    store.applyNotification({ sessionId: 'ghost', cwd: 'c', type: 'permission_prompt' }, 1000)
    store.applySnapshot([], noActivity, 1000 + 11_000)
    store.applySnapshot([live('ghost')], noActivity, 1000 + 11_001)
    expect(store.views()[0]!.status).toBe('idle')
  })

  it('marks a session waiting while a decision is held, before any Notification', () => {
    // The Notification comes only after about 6 s of waiting (measured); the PermissionRequest at once.
    const store = new SessionStore()
    store.applySnapshot([live('s1'), live('s2')], noActivity)
    store.applyPending(new Map([['s2', 500]]), 500)
    const views = store.views()
    const s2 = views.find((v) => v.sessionId === 's2')
    expect(s2?.status).toBe('waiting')
    expect(s2?.waitingSince).toBe(500)
    expect(views.find((v) => v.sessionId === 's1')?.status).toBe('idle')
  })
})

/** The measured order: PermissionRequest → about 6 s → Notification permission_prompt → decision. */
function heldAndNotified(store: SessionStore, sessionId: string, at: number): void {
  store.applyPending(new Map([[sessionId, at]]), at)
  store.applyNotification(
    { sessionId, cwd: 'c', type: 'permission_prompt', text: 'Claude needs your permission to use Bash' },
    at + 6_000,
  )
}

describe('SessionStore: the end of a wait', () => {
  it('clears the Notification-wait when the app resolves the decision', () => {
    // Measured live: after the decision the row stayed "waiting" until the Stop, and its text changed
    // to "Claude needs your permission to use Bash".
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    heldAndNotified(store, 's1', 1_000)

    store.applyPending(new Map(), 9_000, 's1')
    const [view] = store.views()
    expect(view?.status).toBe('idle')
    expect(view?.waitingSince).toBeUndefined()
    expect(view?.notificationText).toBeUndefined()
  })

  it('keeps the Notification-wait when the decision closed without the app (it may be another prompt)', () => {
    // The Stop or the PostToolUse clears it separately; a bare close of the pending decision does not
    // claim that the native prompt is gone.
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    heldAndNotified(store, 's1', 1_000)

    store.applyPending(new Map(), 9_000)
    expect(store.views()[0]?.status).toBe('waiting')
  })

  it('clears the Notification-wait when a tool of the session has run', () => {
    // A PostToolUse means the prompt was answered (VS Code, phone or app).
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 1_000)

    store.applyToolFinished('s1', 2_000)
    expect(store.views()[0]?.status).toBe('idle')
    expect(store.views()[0]?.notificationText).toBeUndefined()
  })

  it('keeps a session waiting through a still-pending or released decision after a tool has run', () => {
    // A decision released after 590 s stays in the broker (released), so in pendingSince too: the
    // native prompt is still open, so the session is waiting.
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    heldAndNotified(store, 's1', 1_000)

    store.applyToolFinished('s1', 591_000)
    const [view] = store.views()
    expect(view?.status).toBe('waiting')
    expect(view?.waitingSince).toBe(1_000)
  })

  it('ignores a permission_prompt that arrives within 10 s of the app\'s decision', () => {
    // The race: for a decision within 6 s the Notification comes AFTER the decision, and would otherwise
    // set the already decided session to "waiting" again.
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyPending(new Map([['s1', 1_000]]), 1_000)
    store.applyPending(new Map(), 3_000, 's1')

    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 7_000)
    expect(store.views()[0]?.status).toBe('idle')
    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 3_000 + 9_999)
    expect(store.views()[0]?.status).toBe('idle')
  })

  it('accepts a permission_prompt again once the 10 s window has passed', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyPending(new Map([['s1', 1_000]]), 1_000)
    store.applyPending(new Map(), 3_000, 's1')

    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 3_000 + 10_000)
    expect(store.views()[0]?.status).toBe('waiting')
  })

  it('lets other waiting Notification types through right after a decision', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyPending(new Map([['s1', 1_000]]), 1_000)
    store.applyPending(new Map(), 3_000, 's1')

    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'agent_needs_input' }, 4_000)
    expect(store.views()[0]?.status).toBe('waiting')
  })

  it('does not suppress a permission_prompt for a session the app did not decide', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1'), live('s2', { name: 'bravo' })], noActivity)
    store.applyPending(new Map([['s1', 1_000]]), 1_000)
    store.applyPending(new Map(), 3_000, 's1')

    store.applyNotification({ sessionId: 's2', cwd: 'c', type: 'permission_prompt' }, 4_000)
    expect(store.views().find((v) => v.sessionId === 's2')?.status).toBe('waiting')
  })

  it('clears the Notification-wait in the same change when a request closed by client abort', () => {
    // Measured (2026-10-25): after a native No or Esc no hook comes, only the held connection closes.
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    heldAndNotified(store, 's1', 1_000)
    const listener = vi.fn()
    store.onChange(listener)

    store.applyPending(new Map(), 9_000, undefined, 's1')
    const [view] = store.views()
    expect(view?.status).toBe('idle')
    expect(view?.notificationText).toBeUndefined()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('does not open the late-prompt window after a client abort', () => {
    // The window that swallows the late Notification belongs to the app's decision. After a native
    // answer the Notification of a new prompt is a real wait.
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    heldAndNotified(store, 's1', 1_000)
    store.applyPending(new Map(), 9_000, undefined, 's1')

    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 10_000)
    expect(store.views()[0]?.status).toBe('waiting')
  })

  it('makes an older registry waiting stale after a client abort, like any other closing hook', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1', { status: 'waiting', statusUpdatedAt: 1_500 })], noActivity, 2_000)
    heldAndNotified(store, 's1', 1_000)

    store.applyPending(new Map(), 9_000, undefined, 's1')
    expect(store.views()[0]?.status).toBe('idle')
  })
})

describe('SessionStore: the "just finished" mark (stoppedAt)', () => {
  it('records the time of the last Stop without changing the status values', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 5_000)
    expect(store.views()[0]?.stoppedAt).toBe(5_000)
    expect(store.views()[0]?.status).toBe('idle')

    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 8_000)
    expect(store.views()[0]?.stoppedAt).toBe(8_000)
  })

  it('has no stoppedAt for a session that has not stopped', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    expect(store.views()[0]?.stoppedAt).toBeUndefined()
  })

  it('clears stoppedAt when a tool starts (PreToolUse)', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1'), live('s2', { name: 'bravo' })], noActivity)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 5_000)
    store.applyLifecycle({ sessionId: 's2', cwd: 'c', kind: 'stop' }, 5_000)

    store.applyToolStarted('s1')
    expect(store.views().find((v) => v.sessionId === 's1')?.stoppedAt).toBeUndefined()
    expect(store.views().find((v) => v.sessionId === 's2')?.stoppedAt).toBe(5_000)
  })

  it('clears stoppedAt when a new decision is held for the session (PermissionRequest)', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 5_000)

    store.applyPending(new Map([['s1', 6_000]]), 6_000)
    expect(store.views()[0]?.stoppedAt).toBeUndefined()
  })

  it('clears stoppedAt on a waiting Notification, but not on another type', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 5_000)

    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'idle_prompt' }, 6_000)
    expect(store.views()[0]?.stoppedAt).toBe(5_000)
    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'agent_needs_input' }, 7_000)
    expect(store.views()[0]?.stoppedAt).toBeUndefined()
  })

  it('keeps stoppedAt on the late permission_prompt of an already decided request', () => {
    // It is the echo of the old, decided request, not new activity.
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyPending(new Map([['s1', 1_000]]), 1_000)
    store.applyPending(new Map(), 2_000, 's1')
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 3_000)

    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 7_000)
    expect(store.views()[0]?.stoppedAt).toBe(3_000)
  })

  it('clears stoppedAt when the snapshot reports a running tool', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 5_000)

    store.applySnapshot([live('s1')], new Map([['s1', { lastAssistantText: 'kész' }]]), 6_000)
    expect(store.views()[0]?.stoppedAt).toBe(5_000)
    store.applySnapshot([live('s1')], new Map([['s1', { runningTool: 'Bash' }]]), 7_000)
    expect(store.views()[0]?.stoppedAt).toBeUndefined()
  })

  it('forgets stoppedAt when the session ends', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 5_000)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'end' }, 6_000)
    expect(store.views()).toEqual([])

    // If the registry still shows it for one more round, it must not come back as "just finished".
    store.applySnapshot([live('s1')], noActivity, 7_000)
    expect(store.views()[0]?.stoppedAt).toBeUndefined()
  })
})

/** The registry's status fields (Claude Code 2.1.296+, measured): a waiting record. */
function registryWaiting(sessionId: string, since: number, over: Partial<LiveSession['record']> = {}): LiveSession {
  return live(sessionId, { status: 'waiting', waitingFor: 'permission prompt', statusUpdatedAt: since, ...over })
}

describe('SessionStore: waiting from the registry (after an app restart)', () => {
  it('counts a registry status of waiting as waiting, since statusUpdatedAt', () => {
    // The user's case: the session was already waiting when the app restarted. Neither a
    // PermissionRequest nor a Notification comes any more, only the registry knows.
    const store = new SessionStore()
    store.applySnapshot([live('a', { name: 'alpha' }), registryWaiting('b', 4_000, { name: 'bravo' })], noActivity, 9_000)
    const first = store.views().find((v) => v.sessionId === 'b')
    expect(first?.status).toBe('waiting')
    expect(first?.waitingSince).toBe(4_000)
    expect(first?.waitingFor).toBe('permission prompt')
    expect(first?.notificationText).toBeUndefined()
  })

  it('falls back to the old behaviour when the record has no status or no statusUpdatedAt', () => {
    const store = new SessionStore()
    store.applySnapshot(
      [live('a'), live('b', { status: 'waiting', waitingFor: 'permission prompt' }), live('c', { status: 'weird', statusUpdatedAt: 1 })],
      noActivity,
      9_000,
    )
    expect(store.views().map((v) => v.status)).toEqual(['idle', 'idle', 'idle'])
  })

  it('prefers the hook source for waitingSince when both know the wait', () => {
    const store = new SessionStore()
    store.applySnapshot([registryWaiting('s1', 1_200)], noActivity, 1_300)
    store.applyPending(new Map([['s1', 1_000]]), 1_000)
    expect(store.views()[0]?.waitingSince).toBe(1_000)
  })

  it('does not resurrect the wait from a lagging snapshot after the app decided', () => {
    // The hook comes at once, the registry is read about every 3 s: the first snapshot after the
    // decision may still show the old "waiting".
    const store = new SessionStore()
    store.applySnapshot([registryWaiting('s1', 1_000)], noActivity, 1_500)
    store.applyPending(new Map([['s1', 1_000]]), 1_000)
    store.applyPending(new Map(), 3_000, 's1')
    expect(store.views()[0]?.status).toBe('idle')
    expect(store.views()[0]?.waitingFor).toBeUndefined()

    store.applySnapshot([registryWaiting('s1', 1_000)], noActivity, 4_000)
    expect(store.views()[0]?.status).toBe('idle')
    // Not even when the lag lasts longer than the 10 s late prompt window.
    store.applySnapshot([registryWaiting('s1', 1_000)], noActivity, 30_000)
    expect(store.views()[0]?.status).toBe('idle')
  })

  it('shows a registry wait that started after the app decided, even inside the late-prompt window', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 500)
    store.applyPending(new Map([['s1', 1_000]]), 1_000)
    store.applyPending(new Map(), 3_000, 's1')
    store.applySnapshot([registryWaiting('s1', 3_500)], noActivity, 5_000)
    expect(store.views()[0]?.status).toBe('waiting')
    expect(store.views()[0]?.waitingSince).toBe(3_500)
  })

  it('clears a registry wait on PostToolUse at once, and a lagging snapshot does not bring it back', () => {
    const store = new SessionStore()
    store.applySnapshot([registryWaiting('s1', 1_000)], noActivity, 1_500)
    store.applyToolFinished('s1', 2_000)
    expect(store.views()[0]?.status).toBe('idle')
    store.applySnapshot([registryWaiting('s1', 1_000)], noActivity, 3_000)
    expect(store.views()[0]?.status).toBe('idle')
  })

  it('clears a registry wait on Stop, and a lagging snapshot does not bring it back', () => {
    const store = new SessionStore()
    store.applySnapshot([registryWaiting('s1', 1_000)], noActivity, 1_500)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 2_000)
    store.applySnapshot([registryWaiting('s1', 1_000)], noActivity, 3_000)
    expect(store.views()[0]?.status).toBe('idle')
    expect(store.views()[0]?.stoppedAt).toBe(2_000)
  })

  it('clears stoppedAt for a registry wait newer than the Stop, not for a lagging one', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 500)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 2_000)
    store.applySnapshot([registryWaiting('s1', 1_000)], noActivity, 3_000)
    expect(store.views()[0]?.stoppedAt).toBe(2_000)

    store.applySnapshot([registryWaiting('s1', 2_500)], noActivity, 4_000)
    expect(store.views()[0]?.status).toBe('waiting')
    expect(store.views()[0]?.stoppedAt).toBeUndefined()
  })
})

describe('SessionStore: "busy" from the registry', () => {
  it('reports working for a registry status of busy, also without a running tool', () => {
    // While thinking or streaming text no tool runs; this used to look idle.
    const store = new SessionStore()
    store.applySnapshot([live('s1', { status: 'busy', statusUpdatedAt: 1_000 })], noActivity, 2_000)
    expect(store.views()[0]?.status).toBe('working')
  })

  it('ignores busy without statusUpdatedAt', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1', { status: 'busy' })], noActivity, 2_000)
    expect(store.views()[0]?.status).toBe('idle')
  })

  it('does not count a busy older than the last Stop: the session has just finished', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 500)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 2_000)
    store.applySnapshot([live('s1', { status: 'busy', statusUpdatedAt: 1_000 })], noActivity, 3_000)
    expect(store.views()[0]?.status).toBe('idle')
    expect(store.views()[0]?.stoppedAt).toBe(2_000)
  })

  it('clears stoppedAt for a busy newer than the Stop: a new turn has begun', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 500)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 2_000)
    store.applySnapshot([live('s1', { status: 'busy', statusUpdatedAt: 2_500 })], noActivity, 3_000)
    expect(store.views()[0]?.status).toBe('working')
    expect(store.views()[0]?.stoppedAt).toBeUndefined()
  })

  it('keeps a hook wait over a registry busy', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 500)
    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 1_000)
    store.applySnapshot([live('s1', { status: 'busy', statusUpdatedAt: 900 })], noActivity, 2_000)
    expect(store.views()[0]?.status).toBe('waiting')
  })
})

describe('SessionStore: subagents', () => {
  const searching: SubagentView = {
    agentId: 'a1', agentType: 'general-purpose', description: 'Teszt hullám',
    runningTool: 'Grep', toolDetail: 'createPanel', updatedAt: 4_000,
  }
  // Its last record ended the turn, but its meta does not say finished yet (or never will: an older
  // version, a crash); the stale window ends it.
  const closed: SubagentReading = { agentId: 'a2', description: 'Gondolkodó', turnOpen: false, updatedAt: 3_000 }
  // Between two tools: its last record is a tool_result (or the main agent's message), the model answers next.
  const thinking: SubagentReading = { agentId: 'a3', description: 'Tűnődő', turnOpen: true, updatedAt: 3_500 }

  it('carries the active subagents into the view, and nothing when there are none', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1'), live('s2', { name: 'bravo' })], noActivity, 5_000, new Map([['s1', [searching, closed]]]))
    const byId = new Map(store.views().map((v) => [v.sessionId, v]))
    // `turnOpen` is the daemon's own: the view leaves it out.
    expect(byId.get('s1')?.subagents).toEqual([searching, { agentId: 'a2', description: 'Gondolkodó', updatedAt: 3_000 }])
    expect(byId.get('s1')?.subagents?.some((subagent) => 'turnOpen' in subagent)).toBe(false)
    expect(byId.get('s2')?.subagents).toBeUndefined()
    expect('subagents' in (byId.get('s2') ?? {})).toBe(false)
  })

  it('reports working while a subagent runs a tool, even after the main Stop', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 1_000)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 2_000)
    expect(store.views()[0]?.status).toBe('idle')

    store.applySnapshot([live('s1')], noActivity, 3_000, new Map([['s1', [searching]]]))
    expect(store.views()[0]?.status).toBe('working')
    expect(store.views()[0]?.stoppedAt).toBeUndefined()
  })

  it('reports working while a subagent waits on the model between its tools, even after the main Stop', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 1_000)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 2_000)
    store.applySnapshot([live('s1')], noActivity, 3_000, new Map([['s1', [thinking]]]))
    expect(store.views()[0]?.status).toBe('working')
    expect(store.views()[0]?.stoppedAt).toBeUndefined()

    // Fresh activity after the Stop: when the subagent disappears, the old Stop does not come back.
    store.applySnapshot([live('s1')], noActivity, 4_000)
    expect(store.views()[0]?.stoppedAt).toBeUndefined()
  })

  it('does not show "just finished" beside a subagent whose turn ended, nor count it working', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 1_000)
    store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 2_000)
    store.applySnapshot([live('s1')], noActivity, 3_000, new Map([['s1', [closed]]]))
    expect(store.views()[0]?.status).toBe('idle')
    expect(store.views()[0]?.stoppedAt).toBeUndefined()

    // A subagent whose turn ended is no fresh activity: when it disappears, the old Stop shows again.
    store.applySnapshot([live('s1')], noActivity, 4_000)
    expect(store.views()[0]?.stoppedAt).toBe(2_000)
  })

  it('keeps a hook or registry wait over a working subagent', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 500)
    store.applyNotification({ sessionId: 's1', cwd: 'c', type: 'permission_prompt' }, 1_000)
    store.applySnapshot([live('s1')], noActivity, 2_000, new Map([['s1', [searching]]]))
    expect(store.views()[0]?.status).toBe('waiting')

    const other = new SessionStore()
    other.applySnapshot([registryWaiting('s1', 1_500)], noActivity, 2_000, new Map([['s1', [searching]]]))
    expect(other.views()[0]?.status).toBe('waiting')
  })

  it('forgets the subagents of a session once the snapshot no longer has them', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 1_000, new Map([['s1', [searching]]]))
    store.applySnapshot([live('s1')], noActivity, 2_000)
    expect(store.views()[0]?.subagents).toBeUndefined()
    expect(store.views()[0]?.status).toBe('idle')
  })
})

describe('SessionStore: background tasks', () => {
  // Invented tasks in the shape the scanner gives them (core `BackgroundTaskView`).
  const server: BackgroundTaskView = {
    taskId: 'k3v9q2xw7', kind: 'bash', command: 'node server.js --port 4321', startedAt: 2_000,
    outputFile: 'C:\\Users\\alex\\AppData\\Local\\Temp\\claude\\p--proj-alpha\\s1\\tasks\\k3v9q2xw7.output',
  }
  const watcher: BackgroundTaskView = { taskId: 'p8m2d6rz4', kind: 'powershell', command: 'pnpm watch', startedAt: 1_000 }
  const review: BackgroundTaskView = { taskId: 'a1b2c3d4e5f607182', kind: 'agent', command: 'Review the parser', startedAt: 2_000 }

  it('carries the running tasks into the view, oldest first, and nothing when there are none', () => {
    const store = new SessionStore()
    // Out of order on purpose: by start, then by id at the same start.
    store.applySnapshot([live('s1'), live('s2')], noActivity, 5_000, new Map(), new Map([['s1', [server, review, watcher]]]))
    const byId = new Map(store.views().map((v) => [v.sessionId, v]))
    expect(byId.get('s1')?.backgroundTasks).toEqual([watcher, review, server])
    expect('backgroundTasks' in (byId.get('s2') ?? {})).toBe(false)
  })

  it('leaves out an empty list', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 5_000, new Map(), new Map([['s1', []]]))
    expect('backgroundTasks' in (store.views()[0] ?? {})).toBe(false)
  })

  it('changes neither the status nor the "just finished" mark', () => {
    const withTasks = new SessionStore()
    const without = new SessionStore()
    for (const store of [withTasks, without]) {
      store.applySnapshot([live('s1')], noActivity, 1_000)
      store.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 2_000)
    }
    withTasks.applySnapshot([live('s1')], noActivity, 3_000, new Map(), new Map([['s1', [server]]]))
    without.applySnapshot([live('s1')], noActivity, 3_000)
    const [view] = withTasks.views()
    expect(view).toMatchObject({ status: 'idle', stoppedAt: 2_000 })
    const rest: Partial<SessionView> = { ...view }
    delete rest.backgroundTasks
    expect(rest).toEqual(without.views()[0])

    // A working session stays working, and the tasks leave its finish as they found it.
    withTasks.applySnapshot([live('s1')], new Map([['s1', { runningTool: 'Bash' }]]), 4_000, new Map(), new Map([['s1', [server]]]))
    expect(withTasks.views()[0]).toMatchObject({ status: 'working', stoppedAt: undefined })
  })

  it('forgets the tasks of a session once the snapshot no longer has them', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 1_000, new Map(), new Map([['s1', [server]]]))
    store.applySnapshot([live('s1')], noActivity, 2_000)
    expect(store.views()[0]?.backgroundTasks).toBeUndefined()
  })
})

describe('SessionStore.statusUpdatedAt', () => {
  it('gives the registry\'s status time of a listed session, and nothing for another', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1', { status: 'busy', statusUpdatedAt: 1_500 }), live('s2')], noActivity, 2_000)
    expect(store.statusUpdatedAt('s1')).toBe(1_500)
    expect(store.statusUpdatedAt('s2')).toBeUndefined()
    expect(store.statusUpdatedAt('s3')).toBeUndefined()
  })
})

describe('SessionStore.sessionFacts', () => {
  it('gives the registry cwd and entrypoint of a listed session, and nothing for another', () => {
    const store = new SessionStore()
    store.applySnapshot(
      [live('s1', { cwd: 'p:\\proj\\beta', entrypoint: 'claude-vscode' }), live('s2')],
      noActivity,
      2_000,
    )
    expect(store.sessionFacts('s1')).toEqual({ cwd: 'p:\\proj\\beta', entrypoint: 'claude-vscode' })
    expect(store.sessionFacts('s2')).toEqual({ cwd: 'p:\\proj\\alpha', entrypoint: undefined })
    expect(store.sessionFacts('s3')).toBeUndefined()
  })

  it('follows the latest snapshot: a session that left the registry has no facts', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 2_000)
    store.applySnapshot([], noActivity, 3_000)
    expect(store.sessionFacts('s1')).toBeUndefined()
  })
})

describe('SessionStore: working right after an allow', () => {
  /** A session whose request the registry shows as waiting (stamped 1 s), held since 1 s, then decided by the app at 2 s. */
  function decided(allowed: boolean): SessionStore {
    const store = new SessionStore()
    store.applySnapshot([live('s1', { status: 'waiting', statusUpdatedAt: 1_000 })], noActivity, 1_500)
    store.applyPending(new Map([['s1', 1_000]]), 1_000)
    store.applyPending(new Map(), 2_000, 's1', undefined, allowed ? 's1' : undefined)
    return store
  }
  const status = (store: SessionStore): string | undefined => store.views()[0]?.status

  it('shows the session working at once, though the snapshot knows nothing newer than the prompt', () => {
    expect(status(decided(true))).toBe('working')
  })

  it('does not make a denied session working: the code does not know that it goes on', () => {
    expect(status(decided(false))).toBe('idle')
  })

  it('keeps working over a snapshot whose registry status is still the old one', () => {
    const store = decided(true)
    store.applySnapshot([live('s1', { status: 'waiting', statusUpdatedAt: 1_000 })], noActivity, 4_000)
    expect(status(store)).toBe('working')
  })

  it('gives way to a registry status written after the allow', () => {
    const idle = decided(true)
    idle.applySnapshot([live('s1', { status: 'idle', statusUpdatedAt: 2_500 })], noActivity, 4_000)
    expect(status(idle)).toBe('idle')

    const busy = decided(true)
    busy.applySnapshot([live('s1', { status: 'busy', statusUpdatedAt: 2_500 })], noActivity, 4_000)
    expect(status(busy)).toBe('working')
    // The mark is gone, so the registry decides from here on.
    busy.applySnapshot([live('s1', { status: 'idle', statusUpdatedAt: 5_000 })], noActivity, 6_000)
    expect(status(busy)).toBe('idle')
  })

  it('ends after its bound when nothing newer comes (a record without a status)', () => {
    const store = new SessionStore()
    store.applySnapshot([live('s1')], noActivity, 500)
    store.applyPending(new Map([['s1', 1_000]]), 1_000)
    store.applyPending(new Map(), 2_000, 's1', undefined, 's1')
    store.applySnapshot([live('s1')], noActivity, 2_000 + POLL_INTERVAL_MS)
    expect(status(store)).toBe('working')
    store.applySnapshot([live('s1')], noActivity, 62_000)
    expect(status(store)).toBe('idle')
  })

  it('ends at a Stop and at a SessionEnd', () => {
    const stopped = decided(true)
    stopped.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'stop' }, 3_000)
    expect(status(stopped)).toBe('idle')

    const ended = decided(true)
    ended.applyLifecycle({ sessionId: 's1', cwd: 'c', kind: 'end' }, 3_000)
    // The ended session is gone from the views; the next snapshot that still lists it shows it idle.
    ended.applySnapshot([live('s1', { status: 'waiting', statusUpdatedAt: 1_000 })], noActivity, 4_000)
    expect(status(ended)).toBe('idle')
  })

  it('ends at a deny or a native No of a later request', () => {
    const denied = decided(true)
    denied.applyPending(new Map([['s1', 3_000]]), 3_000)
    expect(status(denied)).toBe('waiting')
    denied.applyPending(new Map(), 4_000, 's1')
    expect(status(denied)).toBe('idle')

    const aborted = decided(true)
    aborted.applyPending(new Map([['s1', 3_000]]), 3_000)
    aborted.applyPending(new Map(), 4_000, undefined, 's1')
    expect(status(aborted)).toBe('idle')
  })

  it('lets a new wait show over it', () => {
    const store = decided(true)
    store.applyPending(new Map([['s1', 3_000]]), 3_000)
    expect(status(store)).toBe('waiting')
    store.applyPending(new Map(), 4_000, 's1', undefined, 's1')
    expect(status(store)).toBe('working')
  })
})

describe('SessionStore: kept finishes (keep)', () => {
  // Invented ids and times. The kept time is deliberately not round: the store must hand back the
  // very number main recorded its seen and cleared marks with.
  const alpha = '5f0c2a1e-8b7d-4c3e-9a21-0d6e4f7b8c90'
  const bravo = '9a3e7d52-1c4b-4f8e-b6a0-2e5d9c1f7a34'
  const keptAt = 1_796_625_600_123
  const later = keptAt + 60_000

  function stoppedAt(store: SessionStore, id: string): number | undefined {
    return store.views().find((v) => v.sessionId === id)?.stoppedAt
  }
  function keeping(
    finishes: { sessionId: string; stoppedAt: number }[],
    running: string[] = [],
  ): { store: SessionStore; settled: () => number } {
    const store = new SessionStore()
    let count = 0
    store.keep(finishes, running, () => {
      count += 1
    })
    return { store, settled: () => count }
  }

  it('restores a kept finish exactly, when the transcript has no turn record after it', () => {
    const { store } = keeping([{ sessionId: alpha, stoppedAt: keptAt }])
    store.applySnapshot([live(alpha)], new Map([[alpha, { lastTurnAt: keptAt - 2_000, lastTurnEnded: true }]]), later)
    // The same number, not a new stamp: main's seen and cleared marks are per `stoppedAt` and stay
    // main's; the store never touches them.
    expect(stoppedAt(store, alpha)).toBe(keptAt)
  })

  it('restores a kept finish whose last turn record is within the tolerance after it', () => {
    const { store } = keeping([{ sessionId: alpha, stoppedAt: keptAt }])
    store.applySnapshot([live(alpha)], new Map([[alpha, { lastTurnAt: keptAt + KEPT_FINISH_TOLERANCE_MS }]]), later)
    expect(stoppedAt(store, alpha)).toBe(keptAt)
  })

  it('drops a kept finish when a turn record came later, or when the transcript has none', () => {
    const { store } = keeping([
      { sessionId: alpha, stoppedAt: keptAt },
      { sessionId: bravo, stoppedAt: keptAt },
    ])
    const worked = new Map<string, SessionActivity>([[alpha, { lastTurnAt: keptAt + KEPT_FINISH_TOLERANCE_MS + 1, lastTurnEnded: true }]])
    store.applySnapshot([live(alpha), live(bravo)], worked, later)
    expect(stoppedAt(store, alpha)).toBeUndefined()
    expect(stoppedAt(store, bravo)).toBeUndefined()

    // Settled for good: a later reading that would pass does not bring it back.
    store.applySnapshot([live(alpha), live(bravo)], new Map([[bravo, { lastTurnAt: keptAt }]]), later + 3_000)
    expect(stoppedAt(store, bravo)).toBeUndefined()
  })

  it('lets a live Stop before the listing win over the kept finish', () => {
    const { store } = keeping([{ sessionId: alpha, stoppedAt: keptAt }])
    store.applyLifecycle({ sessionId: alpha, cwd: 'c', kind: 'stop' }, later)
    store.applySnapshot([live(alpha)], new Map([[alpha, { lastTurnAt: keptAt }]]), later + 1_000)
    expect(stoppedAt(store, alpha)).toBe(later)
  })

  it('drops the kept finish at a hook before the listing: PreToolUse, a waiting Notification, a new decision, SessionEnd', () => {
    const hooks: Array<(store: SessionStore) => void> = [
      (store) => { store.applyToolStarted(alpha) },
      (store) => { store.applyNotification({ sessionId: alpha, cwd: 'c', type: 'permission_prompt' }, later) },
      (store) => { store.applyPending(new Map([[alpha, later]]), later) },
      (store) => { store.applyLifecycle({ sessionId: alpha, cwd: 'c', kind: 'end' }, later) },
    ]
    for (const hook of hooks) {
      const { store, settled } = keeping([{ sessionId: alpha, stoppedAt: keptAt }])
      hook(store)
      expect(settled()).toBe(1)
      // Leave the wait and the decision behind, so only the candidate could bring the finish back.
      store.applyPending(new Map(), later + 500)
      store.applyNotification({ sessionId: alpha, cwd: 'c', type: 'idle_prompt' }, later + 500)
      store.applySnapshot([live(alpha)], new Map([[alpha, { lastTurnAt: keptAt }]]), later + 1_000)
      expect(stoppedAt(store, alpha)).toBeUndefined()
    }
  })

  it('clears a restored finish in the same snapshot when the session works now', () => {
    const working: SubagentReading = { agentId: 'a1', runningTool: 'Grep', updatedAt: later }
    const cases: Array<[LiveSession, SessionActivity, ReadonlyMap<string, readonly SubagentReading[]>]> = [
      [live(alpha), { lastTurnAt: keptAt, runningTool: 'Bash' }, new Map()],
      [live(alpha), { lastTurnAt: keptAt }, new Map([[alpha, [working]]])],
      [live(alpha, { status: 'busy', statusUpdatedAt: keptAt + 5_000 }), { lastTurnAt: keptAt }, new Map()],
    ]
    for (const [session, activity, subagents] of cases) {
      const { store } = keeping([{ sessionId: alpha, stoppedAt: keptAt }])
      store.applySnapshot([session], new Map([[alpha, activity]]), later, subagents)
      store.applySnapshot([live(alpha)], new Map([[alpha, { lastTurnAt: keptAt }]]), later + 3_000)
      expect(stoppedAt(store, alpha)).toBeUndefined()
    }
  })

  it('keeps a restored finish beside a registry busy from before it, a leftover', () => {
    const { store } = keeping([{ sessionId: alpha, stoppedAt: keptAt }])
    store.applySnapshot(
      [live(alpha, { status: 'busy', statusUpdatedAt: keptAt - 5_000 })],
      new Map([[alpha, { lastTurnAt: keptAt }]]),
      later,
    )
    expect(stoppedAt(store, alpha)).toBe(keptAt)
  })

  it('emits the restored finish with the first state that lists the session', () => {
    const { store } = keeping([{ sessionId: alpha, stoppedAt: keptAt }])
    const emitted: Array<number | undefined> = []
    store.onChange(() => emitted.push(stoppedAt(store, alpha)))
    store.applySnapshot([live(alpha)], new Map([[alpha, { lastTurnAt: keptAt }]]), later)
    expect(emitted).toEqual([keptAt])
  })

  it('never drops a candidate on an empty listing, and drops an unlisted one only after the wait', () => {
    const { store, settled } = keeping([{ sessionId: alpha, stoppedAt: keptAt }], [bravo])
    const other = live('c1d8f0b6-7e2a-4935-8d4c-5b9a0e3f6d21')
    // No picture yet (the process probe has no snapshot): however long, nothing is dropped.
    store.applySnapshot([], noActivity, later)
    store.applySnapshot([], noActivity, later + 10 * KEPT_FINISH_WAIT_MS)
    // The first listing starts the wait.
    const first = later + 20 * KEPT_FINISH_WAIT_MS
    store.applySnapshot([other], noActivity, first)
    store.applySnapshot([other], noActivity, first + KEPT_FINISH_WAIT_MS - 1)
    expect(settled()).toBe(0)
    // An empty listing after the wait drops nothing either.
    store.applySnapshot([], noActivity, first + KEPT_FINISH_WAIT_MS)
    expect(settled()).toBe(0)

    // The next listing after the wait: the kept finish is still a candidate and is restored; the
    // running candidate, unlisted, is dropped.
    store.applySnapshot([other, live(alpha)], new Map([[alpha, { lastTurnAt: keptAt }]]), first + KEPT_FINISH_WAIT_MS + 1)
    expect(stoppedAt(store, alpha)).toBe(keptAt)
    expect(settled()).toBe(1)
    store.applySnapshot(
      [other, live(alpha), live(bravo)],
      new Map<string, SessionActivity>([[bravo, { lastTurnAt: keptAt, lastTurnEnded: true }]]),
      first + KEPT_FINISH_WAIT_MS + 3_000,
    )
    expect(stoppedAt(store, bravo)).toBeUndefined()
  })

  it('drops an unlisted kept finish at the first listing the wait after the first one, not before', () => {
    const { store, settled } = keeping([{ sessionId: alpha, stoppedAt: keptAt }])
    const other = live('c1d8f0b6-7e2a-4935-8d4c-5b9a0e3f6d21')
    store.applySnapshot([other], noActivity, later)
    store.applySnapshot([other], noActivity, later + KEPT_FINISH_WAIT_MS - 1)
    expect(settled()).toBe(0)
    store.applySnapshot([other], noActivity, later + KEPT_FINISH_WAIT_MS)
    expect(settled()).toBe(1)
    store.applySnapshot([other, live(alpha)], new Map([[alpha, { lastTurnAt: keptAt }]]), later + KEPT_FINISH_WAIT_MS + 3_000)
    expect(stoppedAt(store, alpha)).toBeUndefined()
  })

  it('reports settled once: at once without candidates, else when no candidate of either kind waits', () => {
    expect(keeping([]).settled()).toBe(1)

    const { store, settled } = keeping([{ sessionId: alpha, stoppedAt: keptAt }], [bravo])
    store.applySnapshot([live(alpha)], new Map([[alpha, { lastTurnAt: keptAt }]]), later)
    expect(settled()).toBe(0)
    store.applySnapshot([live(alpha), live(bravo)], noActivity, later + 3_000)
    expect(settled()).toBe(1)
    store.applySnapshot([live(alpha), live(bravo)], noActivity, later + 6_000)
    store.applyLifecycle({ sessionId: alpha, cwd: 'c', kind: 'stop' }, later + 7_000)
    expect(settled()).toBe(1)
  })

  it('reports settled after the state that carries the restored finish', () => {
    const store = new SessionStore()
    const order: string[] = []
    store.onChange(() => order.push(`state ${String(stoppedAt(store, alpha))}`))
    store.keep([{ sessionId: alpha, stoppedAt: keptAt }], [], () => order.push('settled'))
    store.applySnapshot([live(alpha)], new Map([[alpha, { lastTurnAt: keptAt }]]), later)
    expect(order).toEqual([`state ${String(keptAt)}`, 'settled'])
  })
})

describe('SessionStore: a session running at quit (keep)', () => {
  const alpha = 'e7b2c4d9-3f1a-4a6b-8c5e-1d0f9a2b7c63'
  const turnEndAt = 1_796_625_900_456
  const now = turnEndAt + 120_000
  const ended: SessionActivity = { lastTurnAt: turnEndAt, lastTurnEnded: true }

  function running(): SessionStore {
    const store = new SessionStore()
    store.keep([], [alpha], () => undefined)
    return store
  }
  const stoppedAt = (store: SessionStore): number | undefined => store.views()[0]?.stoppedAt

  it('gives an idle session whose last turn record ends a turn a new finish at that record', () => {
    const store = running()
    store.applySnapshot([live(alpha, { status: 'idle', statusUpdatedAt: turnEndAt + 100 })], new Map([[alpha, ended]]), now)
    expect(stoppedAt(store)).toBe(turnEndAt)
    expect(store.views()[0]?.status).toBe('idle')
  })

  it('gives none to a session still working or waiting', () => {
    const cases: Array<(store: SessionStore) => void> = [
      (store) => { store.applySnapshot([live(alpha)], new Map([[alpha, { ...ended, runningTool: 'Bash' }]]), now) },
      (store) => { store.applySnapshot([live(alpha, { status: 'busy', statusUpdatedAt: turnEndAt - 50_000 })], new Map([[alpha, ended]]), now) },
      (store) => { store.applySnapshot([registryWaiting(alpha, turnEndAt + 1_000)], new Map([[alpha, ended]]), now) },
      (store) => {
        store.applyPending(new Map([[alpha, now - 1_000]]), now - 1_000)
        store.applySnapshot([live(alpha)], new Map([[alpha, ended]]), now)
      },
      (store) => {
        const working: SubagentReading = { agentId: 'a1', turnOpen: true, updatedAt: now - 500 }
        store.applySnapshot([live(alpha)], new Map([[alpha, ended]]), now, new Map([[alpha, [working]]]))
      },
    ]
    for (const scan of cases) {
      const store = running()
      scan(store)
      expect(stoppedAt(store)).toBeUndefined()
    }
  })

  it('gives none when the last turn record does not end a turn, when there is none, or when the session was not running', () => {
    for (const activity of [{ lastTurnAt: turnEndAt }, {}]) {
      const store = running()
      store.applySnapshot([live(alpha)], new Map([[alpha, activity]]), now)
      expect(stoppedAt(store)).toBeUndefined()
    }
    const idleAtQuit = new SessionStore()
    idleAtQuit.keep([], [], () => undefined)
    idleAtQuit.applySnapshot([live(alpha)], new Map([[alpha, ended]]), now)
    expect(stoppedAt(idleAtQuit)).toBeUndefined()
  })

  it('settles the candidate at its listing: a session busy then gets no finish later', () => {
    const store = running()
    store.applySnapshot([live(alpha)], new Map([[alpha, { ...ended, runningTool: 'Bash' }]]), now)
    store.applySnapshot([live(alpha)], new Map([[alpha, ended]]), now + 3_000)
    expect(stoppedAt(store)).toBeUndefined()
  })

  it('lets a live Stop before the listing win', () => {
    const store = running()
    store.applyLifecycle({ sessionId: alpha, cwd: 'c', kind: 'stop' }, now - 1_000)
    store.applySnapshot([live(alpha)], new Map([[alpha, ended]]), now)
    expect(stoppedAt(store)).toBe(now - 1_000)
  })

  it('gives way to a kept finish that holds, and wins over one that fails', () => {
    const keptAt = turnEndAt + 500
    const holds = new SessionStore()
    holds.keep([{ sessionId: alpha, stoppedAt: keptAt }], [alpha], () => undefined)
    holds.applySnapshot([live(alpha)], new Map([[alpha, ended]]), now)
    expect(stoppedAt(holds)).toBe(keptAt)

    const olderKept = turnEndAt - 60_000
    const fails = new SessionStore()
    fails.keep([{ sessionId: alpha, stoppedAt: olderKept }], [alpha], () => undefined)
    fails.applySnapshot([live(alpha)], new Map([[alpha, ended]]), now)
    expect(stoppedAt(fails)).toBe(turnEndAt)
  })
})

describe('SessionStore: a decision Claude Code did not take', () => {
  const waiting = (statusUpdatedAt: number): LiveSession => live('s1', { status: 'waiting', statusUpdatedAt })
  /** The app allowed the request of a session whose registry wait began at 900. */
  function decided(): SessionStore {
    const store = new SessionStore()
    store.applySnapshot([waiting(900)], noActivity, 950)
    store.applyPending(new Map([['s1', 900]]), 950)
    store.applyPending(new Map(), 1_000, 's1', undefined, 's1')
    return store
  }

  it('shows the session waiting again, with the tool, since the prompt opened', () => {
    const store = decided()
    expect(store.views()[0]).toMatchObject({ status: 'working', untakenTool: undefined })
    expect(store.applyUntaken('s1', 'mcp__mail__send')).toBe(true)
    expect(store.views()[0]).toMatchObject({ status: 'waiting', waitingSince: 900, untakenTool: 'mcp__mail__send' })
    // The same wait at the next scan.
    store.applySnapshot([waiting(900)], noActivity, 12_000)
    expect(store.views()[0]).toMatchObject({ status: 'waiting', untakenTool: 'mcp__mail__send' })
  })

  it.each([
    ['the prompt was answered', live('s1', { status: 'busy', statusUpdatedAt: 13_000 })],
    ['another prompt opened', waiting(13_000)],
  ])('forgets the tool once %s', (_name, next) => {
    const store = decided()
    store.applyUntaken('s1', 'mcp__mail__send')
    store.applySnapshot([next], noActivity, 13_500)
    expect(store.views()[0]!.untakenTool).toBeUndefined()
  })

  it('forgets it on the hook of the tool that ran', () => {
    const store = decided()
    store.applyUntaken('s1', 'mcp__mail__send')
    store.applyToolFinished('s1', 13_000)
    expect(store.views()[0]).toMatchObject({ status: 'idle', untakenTool: undefined })
  })

  it('changes nothing while the registry does not show the wait, or another request is held', () => {
    const store = decided()
    store.applySnapshot([live('s1', { status: 'busy', statusUpdatedAt: 800 })], noActivity, 12_000)
    expect(store.applyUntaken('s1', 'Bash')).toBe(false)
    expect(store.applyUntaken('unknown', 'Bash')).toBe(false)
    store.applySnapshot([waiting(900)], noActivity, 12_000)
    store.applyPending(new Map([['s1', 11_000]]), 12_000)
    expect(store.applyUntaken('s1', 'Bash')).toBe(false)
    expect(store.views()[0]!.untakenTool).toBeUndefined()
  })
})
