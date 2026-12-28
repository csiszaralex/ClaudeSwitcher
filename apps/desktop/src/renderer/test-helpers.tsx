/**
 * The shared kit of the overlay's component tests (`*.test.tsx` in this folder, which run in
 * happy-dom): a fake `window.claudeswitcher` that implements the whole preload API and records
 * every call and pushes the daemon's state as the main process does, the builders of the invented
 * sessions and requests, and `renderOverlay`, which renders the real `App` the way `main.tsx`
 * `Root` does, so a test states only its data. It also holds the setup window's fake preload API
 * (`fakeSetupApi`), for the setup window's and the rules tab's tests. Only tests import it: the renderer's own type check
 * (`tsconfig.web.json`) excludes it, the tests' one (`tsconfig.web.test.json`) checks it, and no
 * entry point of the bundle imports it.
 */
import type { AskQuestion, SessionView } from '@claudeswitcher/core'
import type { DaemonState, PendingDecisionView } from '@claudeswitcher/daemon'
import { act, cleanup, configure, render } from '@testing-library/react'
import { userEvent, type UserEvent } from '@testing-library/user-event'
import type { JSX } from 'react'
import { onTestFinished, vi, type Mock } from 'vitest'
import type { ClaudeSwitcherApi } from '../preload/api.js'
import type { SetupApi } from '../preload/setup-api.js'
import type { AutoAcceptEntry } from '../shared/auto-accept.js'
import type { DueEntry, ExcludedReply, TodoState, WeeklyReset } from '../shared/excluded-sessions.js'
import { activeLanguage } from '../shared/i18n.js'
import type { ConversationReply, TaskOutputReply, TaskStopReply } from '../shared/overlay-channels.js'
import { acknowledgeFinish, clearFinish, seenFinishesReply, type SeenFinish } from '../shared/session-finished.js'
import { App } from './App.js'
import { SHORTCUT_ARM_MS, TYPING_COOLDOWN_MS } from './key-guard.js'
import { useAutoAccept } from './useAutoAccept.js'
import { useDaemonState } from './useDaemonState.js'
import { useExcludedSessions } from './useExcludedSessions.js'
import { useSeenFinishes } from './useSeenFinishes.js'

// `waitFor` waits on real timers, and its default of 1 s ran out on a busy machine.
configure({ asyncUtilTimeout: 10_000 })

/** The fake API: every method of `ClaudeSwitcherApi` as a vitest mock, so a test checks its calls. */
type FakeApi = { [K in keyof ClaudeSwitcherApi]: Mock<ClaudeSwitcherApi[K]> }

/** The data a test starts from. Everything is optional; the defaults are an empty list and no reply of note. */
export interface OverlaySetup {
  sessions?: SessionView[]
  decisions?: PendingDecisionView[]
  /** The sessions already excluded from the list (`main/excluded-sessions.ts`), while idle. */
  excluded?: readonly string[]
  /** The sessions already excluded from the list while running, which stay out when they run again. */
  excludedWhileRunning?: readonly string[]
  /** The sessions that came back because they started running, until the first jump to each. */
  returned?: readonly string[]
  /** The sessions already excluded until a time (epoch ms), while idle. */
  excludedUntil?: readonly DueEntry[]
  /** The sessions whose exclusion time has passed, with the due mark. */
  due?: readonly DueEntry[]
  /** The sessions with a to-do mark set by hand (T): sticky or one-shot. */
  todo?: readonly { sessionId: string; sticky: boolean }[]
  /** The sessions muted by hand (N). */
  muted?: readonly string[]
  /** The weekly reset from `config.json`. */
  weeklyReset?: WeeklyReset
  /** The peek's reply (`OVERLAY_CHANNELS.conversation`); an empty history by default. */
  conversation?: ConversationReply
  /** The details view's replies (`OVERLAY_CHANNELS.taskOutput`) by task id; `empty` for a task not named. */
  taskOutput?: Readonly<Record<string, TaskOutputReply>>
  /** The stop's reply (`OVERLAY_CHANNELS.stopTask`); one process stopped by default. */
  taskStop?: TaskStopReply
  /** The line about the integration (`OVERLAY_CHANNELS.integrationNotice`); none by default. */
  integrationNotice?: string
  /**
   * The sessions already in the auto-accept mode, with their counts, and the ones an app rule
   * allowed for, with that count and the last rule (`main/allow-count.ts` `entries`).
   */
  autoAccept?: readonly AutoAcceptEntry[]
}

/** The fixed start of the overlay's clock: only `Date` is faked, so the key letters arm when a test says so. */
export const START = Date.parse('2026-11-21T10:00:00.000Z')

/** The fake main process's excluded sessions, and the overlay's listeners of their push. */
interface FakeExclusion {
  /** Session id to `whileRunning`, in the order they were excluded. */
  excluded: Map<string, boolean>
  /** Session id to the time it is excluded until, for those excluded until a time. */
  until: Map<string, number>
  returned: Set<string>
  /** Session id to the time it was excluded until, for those with the due mark. */
  due: Map<string, number>
  /** Session id to whether its to-do mark is sticky, in the order they were marked. */
  todo: Map<string, { sticky: boolean; markedAt: number }>
  muted: Set<string>
  weeklyReset: WeeklyReset | undefined
  push: Set<(raw: unknown) => void>
}

function fakeExclusion(setup: OverlaySetup): FakeExclusion {
  const timed = setup.excludedUntil ?? []
  return {
    excluded: new Map<string, boolean>([
      ...(setup.excluded ?? []).map((id): [string, boolean] => [id, false]),
      ...(setup.excludedWhileRunning ?? []).map((id): [string, boolean] => [id, true]),
      ...timed.map((entry): [string, boolean] => [entry.sessionId, false]),
    ]),
    until: new Map(timed.map((entry) => [entry.sessionId, entry.until])),
    returned: new Set(setup.returned ?? []),
    due: new Map((setup.due ?? []).map((entry) => [entry.sessionId, entry.until])),
    todo: new Map((setup.todo ?? []).map((entry) => [entry.sessionId, { sticky: entry.sticky, markedAt: START - 60_000 }])),
    muted: new Set(setup.muted ?? []),
    weeklyReset: setup.weeklyReset,
    push: new Set(),
  }
}

/** The excluded sessions in their wire format (`ExcludedReply`). */
function excludedReply({ excluded, until, returned, due, todo, muted, weeklyReset }: FakeExclusion): ExcludedReply {
  return {
    excluded: [...excluded].map(([sessionId, whileRunning]) => {
      const time = until.get(sessionId)
      return time === undefined ? { sessionId, whileRunning } : { sessionId, whileRunning, until: time }
    }),
    returned: [...returned],
    due: [...due].map(([sessionId, time]) => ({ sessionId, until: time })),
    // The renderer does not read `markedAt`: only the main process ends a one-shot mark.
    todo: [...todo].map(([sessionId, { sticky, markedAt }]) => ({ sessionId, sticky, markedAt })),
    muted: [...muted],
    ...(weeklyReset === undefined ? {} : { weeklyReset }),
  }
}

/**
 * The fake preload API. It answers like the main process: the state over IPC, the seen finishes,
 * the excluded sessions and the auto-accept sessions in their wire formats, a clear, an exclusion,
 * a time from the bar, a Delete or Backspace on a due row, a to-do mark (T), a jump (Enter, which sees the finish as
 * `acknowledgeFinish`) and a completed Shift+A hold applied with the main process's rules (only a listed session; `shared/session-finished.ts`
 * `clearFinish`; an exclusion remembers whether the session was running and ends its returned and
 * due marks but keeps the to-do mark, as
 * `main/excluded-sessions.ts` `exclude`; a time must be a finite number in the future and keeps an
 * excluded session's `whileRunning`, as `excludeUntil`), and every decision accepted. A jump does not end a returned mark here: that is the main process's, which then pushes
 * (`pushExcluded`). The auto-accept toggle
 * only records the session (its count starts at 0); the main side is `main/auto-accept.test.ts`'s.
 */
function fakeApi(
  setup: OverlaySetup,
  state: DaemonState,
  shown: Set<(preferred: string | undefined) => void>,
  statePush: Set<(raw: unknown) => void>,
  autoAcceptPush: Set<(raw: unknown) => void>,
  exclusion: FakeExclusion,
  connectionPush: Set<(raw: unknown) => void>,
): FakeApi {
  const seen = new Map<string, SeenFinish>()
  const { excluded, until, returned, due, todo, muted } = exclusion
  const autoAccept = new Map((setup.autoAccept ?? []).map((entry) => [entry.sessionId, { ...entry }]))
  const autoAcceptReply = (): AutoAcceptEntry[] => [...autoAccept.values()].map((entry) => ({ ...entry }))
  const listed = (sessionId: string): SessionView | undefined => state.sessions.find((s) => s.sessionId === sessionId)
  return {
    state: vi.fn(() => Promise.resolve(structuredClone(state))),
    onStateChanged: vi.fn((callback: (raw: unknown) => void) => {
      statePush.add(callback)
      return () => {
        statePush.delete(callback)
      }
    }),
    // No test needs the heartbeat: it changes only the status bar's time (`useDaemonState.test.ts`).
    onStateTick: vi.fn(() => () => undefined),
    // Every reading of the push is `useDaemonState.test.ts`'s; here only what the status bar shows.
    onDaemonConnection: vi.fn((callback: (raw: unknown) => void) => {
      connectionPush.add(callback)
      return () => {
        connectionPush.delete(callback)
      }
    }),
    finishesSeen: vi.fn(() => Promise.resolve(seenFinishesReply(seen))),
    clearFinish: vi.fn((sessionId: string) => {
      const view = listed(sessionId)
      if (view !== undefined) clearFinish(seen, view, state.sessions)
      return Promise.resolve(seenFinishesReply(seen))
    }),
    seeFinish: vi.fn((sessionId: string) => {
      const view = listed(sessionId)
      if (view !== undefined) acknowledgeFinish(seen, view, state.sessions)
      return Promise.resolve(seenFinishesReply(seen))
    }),
    excludedSessions: vi.fn(() => Promise.resolve(excludedReply(exclusion))),
    setExcluded: vi.fn((sessionId: string, exclude: boolean) => {
      const view = listed(sessionId)
      if (exclude && view !== undefined && !excluded.has(sessionId)) {
        excluded.set(sessionId, view.status !== 'idle')
        returned.delete(sessionId)
        due.delete(sessionId)
      }
      if (!exclude) {
        excluded.delete(sessionId)
        until.delete(sessionId)
      }
      return Promise.resolve(excludedReply(exclusion))
    }),
    setExcludedUntil: vi.fn((sessionId: string, time: number) => {
      const view = listed(sessionId)
      const valid = Number.isFinite(time) && time > Date.now()
      if (valid && (excluded.has(sessionId) || view !== undefined)) {
        if (!excluded.has(sessionId) && view !== undefined) excluded.set(sessionId, view.status !== 'idle')
        until.set(sessionId, time)
        returned.delete(sessionId)
        due.delete(sessionId)
      }
      return Promise.resolve(excludedReply(exclusion))
    }),
    clearDue: vi.fn((sessionId: string) => {
      due.delete(sessionId)
      return Promise.resolve(excludedReply(exclusion))
    }),
    setTodo: vi.fn((sessionId: string, next: TodoState) => {
      if (next === 'none') todo.delete(sessionId)
      else if (listed(sessionId) !== undefined || todo.has(sessionId)) todo.set(sessionId, { sticky: next === 'sticky', markedAt: Date.now() })
      return Promise.resolve(excludedReply(exclusion))
    }),
    setMuted: vi.fn((sessionId: string, next: boolean) => {
      if (!next) muted.delete(sessionId)
      else if (listed(sessionId) !== undefined) muted.add(sessionId)
      return Promise.resolve(excludedReply(exclusion))
    }),
    onExcludedChanged: vi.fn((callback: (raw: unknown) => void) => {
      exclusion.push.add(callback)
      return () => {
        exclusion.push.delete(callback)
      }
    }),
    autoAccept: vi.fn(() => Promise.resolve(autoAcceptReply())),
    setAutoAccept: vi.fn((sessionId: string, on: boolean) => {
      // As main's counter: the mode's part comes and goes, an app rule's count stays.
      const entry = autoAccept.get(sessionId)
      if (on && listed(sessionId) !== undefined && entry?.allowed === undefined) autoAccept.set(sessionId, { ...entry, sessionId, allowed: 0 })
      if (!on && entry !== undefined) {
        const rest = { ...entry }
        delete rest.allowed
        if (rest.ruleAllowed === undefined) autoAccept.delete(sessionId)
        else autoAccept.set(sessionId, rest)
      }
      return Promise.resolve(autoAcceptReply())
    }),
    onAutoAcceptChanged: vi.fn((callback: (raw: unknown) => void) => {
      autoAcceptPush.add(callback)
      return () => {
        autoAcceptPush.delete(callback)
      }
    }),
    // As main's jump: the session's finish counts as seen (`acknowledgeFinish`), read on the next `shown`.
    focusSession: vi.fn((sessionId: string) => {
      const view = listed(sessionId)
      if (view !== undefined) acknowledgeFinish(seen, view, state.sessions)
      return Promise.resolve(true)
    }),
    conversation: vi.fn(() => Promise.resolve(setup.conversation ?? { ok: true, version: 'v1', entries: [] })),
    taskOutput: vi.fn((_sessionId: string, taskId: string) =>
      Promise.resolve(setup.taskOutput?.[taskId] ?? { ok: false, reason: 'empty' }),
    ),
    stopTask: vi.fn<ClaudeSwitcherApi['stopTask']>(() => Promise.resolve(setup.taskStop ?? { ok: true, processes: 1 })),
    hide: vi.fn(() => Promise.resolve()),
    openSettings: vi.fn(() => Promise.resolve()),
    openRules: vi.fn<ClaudeSwitcherApi['openRules']>(() => Promise.resolve()),
    decide: vi.fn(() => Promise.resolve({ ok: true })),
    openLink: vi.fn<ClaudeSwitcherApi['openLink']>(() => Promise.resolve({ ok: true })),
    // Saved and allowed; the main side's checks and refusals are `main/app-rule-allow.test.ts`'s.
    allowWithAppRule: vi.fn(() => Promise.resolve({ ok: true })),
    settings: vi.fn(() => Promise.resolve({ hideAfterLastDecision: true })),
    integrationNotice: vi.fn<ClaudeSwitcherApi['integrationNotice']>(() => Promise.resolve(setup.integrationNotice)),
    appVersion: vi.fn(() => Promise.resolve('0.0.0-test')),
    // The tests' language is the process's, `hu` (`main/i18n-test-setup.ts`); a switch is `language.test.ts`'s.
    language: vi.fn(() => Promise.resolve(activeLanguage())),
    onLanguageChanged: vi.fn(() => () => undefined),
    onShown: vi.fn((callback: (preferred: string | undefined) => void) => {
      shown.add(callback)
      return () => {
        shown.delete(callback)
      }
    }),
  }
}

/**
 * `main.tsx` `Root` without its error boundaries: the daemon state, the seen finishes, the excluded
 * and the auto-accept sessions, then App.
 */
function Overlay(): JSX.Element {
  const overlay = useDaemonState()
  const [seenFinishes, trackSeen] = useSeenFinishes()
  const [exclusion, trackExcluded] = useExcludedSessions()
  const [autoAccept, trackAutoAccept] = useAutoAccept()
  return (
    <App
      overlay={overlay}
      seenFinishes={seenFinishes}
      trackSeen={trackSeen}
      exclusion={exclusion}
      trackExcluded={trackExcluded}
      autoAccept={autoAccept}
      trackAutoAccept={trackAutoAccept}
    />
  )
}

/** Lets the pending timers of zero delay and the promise chains behind them run, inside `act`. */
async function settle(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
  }
}

export interface RenderedOverlay {
  api: FakeApi
  user: UserEvent
  /** The overlay appears again (`OVERLAY_CHANNELS.shown`), without a session to select. */
  show: () => Promise<void>
  /**
   * A changed state from the daemon, as the main process pushes it (`OVERLAY_CHANNELS.stateChanged`);
   * the fake main process sees the new state too.
   */
  sendState: (next: DaemonState) => void
  /** The main process's push of the daemon's connection (`OVERLAY_CHANNELS.daemonConnection`), as it sends it. */
  pushConnection: (raw: boolean | 'stopped') => void
  /** The main process's push of the auto-accept sessions (`OVERLAY_CHANNELS.autoAcceptChanged`). */
  pushAutoAccept: (entries: readonly AutoAcceptEntry[]) => void
  /**
   * The main process's push of the excluded sessions (`OVERLAY_CHANNELS.excludedChanged`): the fake
   * main process takes `reply` as its own value, then sends it.
   */
  pushExcluded: (reply: ExcludedReply) => void
  /** Moves the clock past the key letters' arming and the pause after typing (`key-guard.ts`). */
  armKeys: () => void
  /** Lets the replies in flight land. */
  settle: () => Promise<void>
}

/**
 * Renders the overlay with `setup` as the daemon's state and the main process's data, waits until
 * the state has arrived the way `useDaemonState` gets it (the request over IPC), and cleans
 * everything up when the test finishes.
 */
export async function renderOverlay(setup: OverlaySetup = {}): Promise<RenderedOverlay> {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  const shown = new Set<(preferred: string | undefined) => void>()
  const statePush = new Set<(raw: unknown) => void>()
  const autoAcceptPush = new Set<(raw: unknown) => void>()
  const connectionPush = new Set<(raw: unknown) => void>()
  const exclusion = fakeExclusion(setup)
  // The daemon's state, which the fake main process reads too; a push replaces it.
  const state: DaemonState = { sessions: setup.sessions ?? [], decisions: setup.decisions ?? [] }
  const api = fakeApi(setup, state, shown, statePush, autoAcceptPush, exclusion, connectionPush)
  window.claudeswitcher = api
  onTestFinished(() => {
    cleanup()
    vi.useRealTimers()
  })

  render(<Overlay />)
  await settle()
  if (api.state.mock.calls.length === 0) throw new Error('the overlay did not ask for the state')

  return {
    api,
    user: userEvent.setup(),
    show: async () => {
      act(() => {
        for (const callback of shown) callback(undefined)
      })
      await settle()
    },
    sendState: (next) => {
      if (statePush.size === 0) throw new Error('the overlay does not listen to the state push')
      state.sessions = next.sessions
      state.decisions = next.decisions
      act(() => {
        for (const callback of statePush) callback(structuredClone(next))
      })
    },
    pushConnection: (raw) => {
      act(() => {
        for (const callback of connectionPush) callback(raw)
      })
    },
    pushAutoAccept: (entries) => {
      act(() => {
        for (const callback of autoAcceptPush) callback(structuredClone(entries))
      })
    },
    pushExcluded: (reply) => {
      exclusion.excluded.clear()
      exclusion.until.clear()
      for (const entry of reply.excluded) {
        exclusion.excluded.set(entry.sessionId, entry.whileRunning)
        if (entry.until !== undefined) exclusion.until.set(entry.sessionId, entry.until)
      }
      exclusion.returned.clear()
      for (const id of reply.returned) exclusion.returned.add(id)
      exclusion.due.clear()
      for (const entry of reply.due) exclusion.due.set(entry.sessionId, entry.until)
      exclusion.todo.clear()
      for (const entry of reply.todo) exclusion.todo.set(entry.sessionId, { sticky: entry.sticky, markedAt: entry.markedAt })
      exclusion.muted.clear()
      for (const id of reply.muted) exclusion.muted.add(id)
      act(() => {
        for (const callback of exclusion.push) callback(excludedReply(exclusion))
      })
    },
    armKeys: () => {
      vi.setSystemTime(Date.now() + SHORTCUT_ARM_MS + TYPING_COOLDOWN_MS)
    },
    settle,
  }
}

/** An invented session id, a well-formed UUID; `n` tells them apart. */
export function sessionId(n: number): string {
  return `6f1c2a3e-0000-4000-8000-${String(n).padStart(12, '0')}`
}

/** An idle session named `name` in an invented folder; `overrides` sets the rest. */
export function session(n: number, name: string, overrides: Partial<SessionView> = {}): SessionView {
  return { sessionId: sessionId(n), name, cwd: `p:\\proj\\${name}`, status: 'idle', activity: {}, ...overrides }
}

/** A held Bash request of the session, readable and not released, with an invented command. */
export function bashRequest(n: number, command: string): PendingDecisionView {
  return {
    id: `req-${String(n)}`,
    createdAt: START - 60_000,
    released: false,
    sessionId: sessionId(n),
    cwd: `p:\\proj\\${String(n)}`,
    toolName: 'Bash',
    toolInput: { command },
    kind: 'tool',
    summary: command,
    suggestedRules: [],
    questions: [],
    readable: true,
  }
}

/** A held link of an MCP server for the session, with an invented address. */
export function linkRequest(n: number): PendingDecisionView {
  const link = { url: 'https://approve.example.com/a/1', host: 'approve.example.com' }
  return { ...bashRequest(n, ''), toolName: 'ads', toolInput: { url: link.url }, kind: 'link', summary: 'Approve the change.', link }
}

/** A held form of an MCP server for the session, with an invented field of every type. */
export function formRequest(n: number): PendingDecisionView {
  const options = (...labels: string[]) => labels.map((label) => ({ value: label.toLowerCase(), label }))
  return {
    ...bashRequest(n, ''),
    toolName: 'ads',
    toolInput: {},
    kind: 'form',
    summary: 'Fill in the campaign.',
    fields: [
      { key: 'name', title: 'Name', description: 'At least 3 letters', required: true, type: 'text', minLength: 3 },
      { key: 'email', title: 'Email', required: false, type: 'text', format: 'email' },
      { key: 'budget', title: 'Budget', required: true, type: 'number', integer: true, minimum: 100, initial: 1000 },
      { key: 'platform', title: 'Platform', required: true, type: 'choice', options: options('Google', 'Meta') },
      { key: 'days', title: 'Days', required: false, type: 'choices', options: options('Mon', 'Wed', 'Fri') },
      { key: 'live', title: 'Live', required: false, type: 'boolean', initial: false },
    ],
  }
}

/** A held AskUserQuestion request of the session, readable and not released, with invented questions. */
export function questionRequest(n: number, questions: AskQuestion[]): PendingDecisionView {
  return {
    ...bashRequest(n, ''),
    toolName: 'AskUserQuestion',
    toolInput: { questions },
    kind: 'question',
    summary: questions[0]?.question ?? '',
    questions,
  }
}

/** The list's session rows, in order. */
export function rows(): HTMLLIElement[] {
  return [...document.querySelectorAll<HTMLLIElement>('li.session')]
}

/** The shown names of the list's rows, in order. */
export function rowNames(): string[] {
  return rows().map((row) => row.querySelector('.name-text')?.textContent ?? '')
}

/** The row whose shown name is `name`; throws when there is none. */
export function row(name: string): HTMLLIElement {
  const found = rows().find((candidate) => candidate.querySelector('.name-text')?.textContent === name)
  if (found === undefined) throw new Error(`no row named ${name}`)
  return found
}

/** The shown name of the selected row, or `undefined` when no row is selected. */
export function selectedName(): string | undefined {
  return document.querySelector('li.session.selected .name-text')?.textContent ?? undefined
}

/** The search field, or `null` while the search is closed. */
export function searchField(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('input.search-field')
}

/** The setup window's fake API: every method of `SetupApi` as a vitest mock. */
export type FakeSetupApi = { [K in keyof SetupApi]: Mock<SetupApi[K]> }

/**
 * A fake `window.claudeswitcherSetup`: each method answers as given in `answers`, else with a reply
 * of no note (no folders, a refused load, the settings tab). `showView` delivers a
 * `setup:show-view` push to the page's listener, as main's `webContents.send` would.
 */
export function fakeSetupApi(answers: Partial<SetupApi> = {}): { api: FakeSetupApi; showView: (raw: unknown) => void } {
  const listeners = new Set<(raw: unknown) => void>()
  const unsubscribe = (): (() => void) => () => undefined
  const api: FakeSetupApi = {
    load: vi.fn(answers.load ?? (() => Promise.resolve(undefined))),
    save: vi.fn(answers.save ?? (() => Promise.resolve({ ok: true }))),
    installIntegration: vi.fn(answers.installIntegration ?? (() => Promise.resolve({ ok: true, message: '' }))),
    uninstallIntegration: vi.fn(answers.uninstallIntegration ?? (() => Promise.resolve({ ok: true, message: '' }))),
    setStatusLine: vi.fn(answers.setStatusLine ?? (() => Promise.resolve({ ok: true, message: '' }))),
    setCapture: vi.fn(answers.setCapture ?? (() => Promise.resolve(undefined))),
    onCaptured: vi.fn(answers.onCaptured ?? unsubscribe),
    onChanged: vi.fn(answers.onChanged ?? unsubscribe),
    language: vi.fn(answers.language ?? (() => Promise.resolve(undefined))),
    onLanguageChanged: vi.fn(answers.onLanguageChanged ?? unsubscribe),
    openLanguagesFolder: vi.fn(answers.openLanguagesFolder ?? (() => Promise.resolve(''))),
    rulesFolders: vi.fn(answers.rulesFolders ?? (() => Promise.resolve([]))),
    pickRulesFolder: vi.fn(answers.pickRulesFolder ?? (() => Promise.resolve({ ok: false, code: 'cancelled' }))),
    loadRules: vi.fn(answers.loadRules ?? (() => Promise.resolve({ ok: false, code: 'folder-refused' }))),
    editRule: vi.fn(answers.editRule ?? (() => Promise.resolve({ ok: true }))),
    openRulesFile: vi.fn(answers.openRulesFile ?? (() => Promise.resolve({ ok: true }))),
    view: vi.fn(answers.view ?? (() => Promise.resolve({ tab: 'settings' }))),
    showTab: vi.fn(answers.showTab ?? (() => Promise.resolve(undefined))),
    onShowView: vi.fn((callback: (raw: unknown) => void) => {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    }),
  }
  const showView = (raw: unknown): void => {
    act(() => {
      for (const listener of listeners) listener(raw)
    })
  }
  return { api, showView }
}
