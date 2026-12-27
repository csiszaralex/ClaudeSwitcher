import { isRecord, parseUserDecision, type UserDecision } from '@claudeswitcher/core'
import type { DaemonJob, DaemonState, DaemonUpdate, DiagnosticEvent, KeptFinish } from '@claudeswitcher/daemon'
import { readAppRuleProjects, type AppRuleProject } from '../shared/app-rules.js'
import { isRefusalCode, type HostDecideResult } from '../shared/decision-refusal.js'
import { readLanguage, type Language } from '../shared/i18n.js'

/**
 * The messages between the main process and the daemon host (`daemon-host/index.ts`, an Electron
 * `utilityProcess`), the one home of their shapes. Both sides receive `unknown` (the structured
 * clone of `postMessage`) and read it only through the guards below, which return `undefined` for
 * anything malformed. The host is our own code from the same build, so the guards catch a protocol
 * mismatch or a bug, not a hostile peer: the daemon's state is checked in its outline (the arrays
 * and each item's ids), and the renderer still checks every field of it (`sanitizeState`).
 *
 * The token travels only in `start`. No log line on either side carries it: of a message it
 * received the host logs only an app rule item it dropped (its folder and rule, `readMainToHost`)
 * and the position of a kept finish or running id it dropped (`readStartFinishes`), and main logs
 * only the kind of a malformed one (`describeMessage`).
 */

/**
 * Main to host: run the daemon on `port` with `token` over `claudeDir`, with these sessions in the
 * auto-accept mode, these app rules (`appRules`, main `app-rules.ts`), with the GUI `language`
 * for the statusLine's line (`shared/plan-usage.ts` `statusLineText`), and with the finishes kept
 * from before (`finishes`) and the sessions that were running then (`running`), which the daemon
 * restores while they still hold (`DaemonOptions.keptFinishes`, `runningAtQuit`; main
 * `kept-finishes.ts`), and asking for the plan usage every `usagePollMs` (0: never;
 * `shared/settings.ts` `usagePollMsOf`).
 */
export interface StartMessage {
  kind: 'start'
  claudeDir: string
  port: number
  token: string
  autoAccept: string[]
  appRules: AppRuleProject[]
  language: Language
  usagePollMs: number
  finishes: KeptFinish[]
  running: string[]
}

/** Main to host. `id` correlates the reply (`RefreshedMessage`, `DecidedMessage`). */
export type MainToHost =
  | StartMessage
  /** Run one scan now (`Daemon.refresh`); answered with `refreshed` once it ended. */
  | { kind: 'refresh'; id: number }
  /** The user's decision on a pending request (`Daemon.decide`); answered with `decided`. */
  | { kind: 'decide'; id: number; requestId: string; decision: UserDecision }
  /** The sessions in the auto-accept mode now, the whole set (main `auto-accept.ts`). */
  | { kind: 'auto-accept'; sessions: string[] }
  /** The app rules now, every project (main `app-rules.ts`). */
  | { kind: 'app-rules'; projects: AppRuleProject[] }
  /** The GUI language changed (main `index.ts` `applyLanguage`): the statusLine's line follows it. */
  | { kind: 'language'; language: Language }
  /** How often the plan usage is asked for now, in ms; 0 is never (`Daemon.setUsagePoll`). */
  | { kind: 'usage-poll'; ms: number }
  /** Stop the daemon (`Daemon.stop`, which releases every held request), answer `stopped`, and exit. */
  | { kind: 'stop' }

/** The levels of a forwarded `console` line, the ones main's file log wraps (`log-file.ts`). */
export type LogLevel = 'log' | 'warn' | 'error'

/** Host to main. */
export type HostToMain =
  /** The daemon listens on `port`; `probe` says which process probe it got. */
  | { kind: 'started'; port: number; probe: ProbeKind }
  /** `startDaemon` rejected (the port taken, for example); the host stays until main kills it. */
  | { kind: 'start-failed'; reason: string }
  /** One update of the daemon's `subscribe`, as it came. */
  | { kind: 'update'; update: DaemonUpdate }
  | { kind: 'refreshed'; id: number }
  | { kind: 'decided'; id: number; result: HostDecideResult }
  /**
   * The outcome of a decision the host's decider gave (`AutoDecider.decided`), and which part of it
   * gave the allow: the auto-accept mode, or an app rule, named by its text (the user's
   * configuration, never the command).
   */
  | ({ kind: 'auto-decided'; sessionId: string; toolName: string; result: HostDecideResult } & AutoDecisionSource)
  /** One run of a periodic job of the daemon (`DaemonOptions.onTimed`), for main's `[perf]` line. */
  | { kind: 'timed'; job: DaemonJob; ms: number; chars?: number }
  /** One `console` line of the host, formatted there (`util.formatWithOptions`), for main's log. */
  | { kind: 'log'; level: LogLevel; text: string }
  /** One diagnostic event of the daemon (`DaemonOptions.onDiagnostic`), for main's counters (`main/diagnostics.ts`). */
  | { kind: 'diagnostic'; event: DiagnosticEvent }
  /** When the daemon's last hook arrived (`Daemon.lastHookAt`); sent after a scan, when it changed. */
  | { kind: 'last-hook'; at: number }
  /** The daemon holds no kept finish or running id of the start any more (`DaemonOptions.onFinishesSettled`); at most once per host. */
  | { kind: 'finishes-settled' }
  | { kind: 'stopped' }

/** Which part of the host's decider allowed a request by itself (`daemon-host/host.ts` `createHostAutoDecider`). */
export type AutoDecisionSource = { source: 'auto-accept' } | { source: 'app-rule'; rule: string }

/** Which process probe the host runs: the koffi one, or the PowerShell fallback when koffi did not load. */
export type ProbeKind = 'native' | 'powershell'

/** Every `DaemonJob`, so a timing can be checked at run time; a job added to the type fails the type check here. */
const DAEMON_JOBS: Record<DaemonJob, true> = { scan: true, broadcast: true }

const LOG_LEVELS: Record<LogLevel, true> = { log: true, warn: true, error: true }

/** Why the daemon says a held request ended (`DiagnosticEvent` `closed`). */
export type DaemonCloseReason = Extract<DiagnosticEvent, { kind: 'closed' }>['reason']

/**
 * Every `DaemonCloseReason`, in the daemon's order (`diagnostics.ts` `CloseReason`), so a reason
 * can be checked at run time; a reason added to the daemon fails the type check here.
 */
const DAEMON_CLOSE_REASONS: Record<DaemonCloseReason, true> = {
  decided: true,
  'auto-accepted': true,
  'answered-elsewhere': true,
  'tool-ran': true,
  'turn-ended': true,
  'subagent-stopped': true,
  'session-ended': true,
  'client-closed': true,
  released: true,
  'session-gone': true,
  shutdown: true,
}

/** The daemon's close reasons in their order, for the `[diag]` line (`main/diagnostics.ts`). */
export const CLOSE_REASON_ORDER = Object.keys(DAEMON_CLOSE_REASONS) as DaemonCloseReason[]

const isString = (value: unknown): value is string => typeof value === 'string'
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isPeriod = (value: unknown): value is number => isFiniteNumber(value) && value >= 0
const isId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)
const isPort = (value: unknown): value is number => isId(value) && value >= 0 && value <= 65_535
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString)
const isDaemonJob = (value: unknown): value is DaemonJob => isString(value) && Object.hasOwn(DAEMON_JOBS, value)
const isLogLevel = (value: unknown): value is LogLevel => isString(value) && Object.hasOwn(LOG_LEVELS, value)
const isCloseReason = (value: unknown): value is DaemonCloseReason => isString(value) && Object.hasOwn(DAEMON_CLOSE_REASONS, value)

/** A `DiagnosticEvent` with exactly the fields of its kind, or `undefined`. */
function readDiagnosticEvent(raw: unknown): DiagnosticEvent | undefined {
  if (!isRecord(raw)) return undefined
  switch (raw['kind']) {
    case 'dropped-record':
      return { kind: 'dropped-record' }
    case 'unknown-notification':
      return isString(raw['type']) ? { kind: 'unknown-notification', type: raw['type'] } : undefined
    case 'version':
      return isString(raw['version']) ? { kind: 'version', version: raw['version'] } : undefined
    case 'unacknowledged': {
      const { sessionId, toolName } = raw
      return isString(sessionId) && isString(toolName) ? { kind: 'unacknowledged', sessionId, toolName } : undefined
    }
    case 'closed':
      return isCloseReason(raw['reason']) ? { kind: 'closed', reason: raw['reason'] } : undefined
    default:
      return undefined
  }
}

/**
 * A `HostDecideResult`: `{ ok: true }`, or `{ ok: false, code, reason }` with a known code and the
 * optional `subject`, nothing else.
 */
export function readDecideResult(raw: unknown): HostDecideResult | undefined {
  if (!isRecord(raw)) return undefined
  if (raw['ok'] === true) return { ok: true }
  const { code, reason, subject } = raw
  if (raw['ok'] !== false || !isRefusalCode(code) || !isString(reason)) return undefined
  if (subject === undefined) return { ok: false, code, reason }
  return isString(subject) ? { ok: false, code, reason, subject } : undefined
}

/**
 * The daemon's state in outline: two arrays, every session with a string `sessionId`, every pending
 * request with a string `id` and `sessionId`. The fields inside are the daemon's own (see the module
 * comment), so the value is passed on as it came.
 */
function readState(raw: unknown): DaemonState | undefined {
  if (!isRecord(raw)) return undefined
  const { sessions, decisions } = raw
  if (!Array.isArray(sessions) || !Array.isArray(decisions)) return undefined
  if (!sessions.every((s) => isRecord(s) && isString(s['sessionId']))) return undefined
  if (!decisions.every((d) => isRecord(d) && isString(d['id']) && isString(d['sessionId']))) return undefined
  return raw as unknown as DaemonState
}

function readUpdate(raw: unknown): DaemonUpdate | undefined {
  if (!isRecord(raw)) return undefined
  if (raw['kind'] === 'tick') return isFiniteNumber(raw['at']) ? { kind: 'tick', at: raw['at'] } : undefined
  if (raw['kind'] !== 'state') return undefined
  const state = readState(raw['state'])
  return state === undefined ? undefined : { kind: 'state', state }
}

const ignoreLine = (): void => undefined

const isFinishItem = (value: unknown): value is KeptFinish =>
  isRecord(value) && isString(value['sessionId']) && value['sessionId'] !== '' && isFiniteNumber(value['stoppedAt'])

/**
 * The kept finishes of a `start`, item by item: an item that is not an object with a non-empty
 * `sessionId` and a finite `stoppedAt` is dropped with a line to `log`, a value that is not a list
 * gives none. Never the whole start: a dropped start would leave the app without a daemon. Main
 * builds the list from checked values (`kept-finishes.ts`), so a drop means a bug.
 */
function readStartFinishes(raw: unknown, log: (line: string) => void): KeptFinish[] {
  if (!Array.isArray(raw)) {
    log("the start's finishes are not a list; starting without kept finishes")
    return []
  }
  const finishes: KeptFinish[] = []
  raw.forEach((item: unknown, index) => {
    if (isFinishItem(item)) finishes.push({ sessionId: item.sessionId, stoppedAt: item.stoppedAt })
    else log(`dropped kept finish ${String(index)} of the start: not an object with a non-empty sessionId and a finite stoppedAt`)
  })
  return finishes
}

/** The running ids of a `start`, as `readStartFinishes` reads its finishes: a bad item dropped with a line, never the start. */
function readStartRunning(raw: unknown, log: (line: string) => void): string[] {
  if (!Array.isArray(raw)) {
    log("the start's running ids are not a list; starting without them")
    return []
  }
  const running: string[] = []
  raw.forEach((item: unknown, index) => {
    if (isString(item) && item !== '') running.push(item)
    else log(`dropped running id ${String(index)} of the start: not a non-empty string`)
  })
  return running
}

/**
 * A message the host may receive, or `undefined` for anything else. The app rules (`start`'s
 * `appRules`, `app-rules`) are read item by item as from the file (`shared/app-rules.ts`
 * `readAppRuleProjects`): a bad item is dropped with a line to `log`, a value that is not a list
 * makes the message malformed. `start`'s `finishes` and `running` are read item by item too, but
 * never make it malformed (`readStartFinishes`).
 */
export function readMainToHost(raw: unknown, log: (line: string) => void = ignoreLine): MainToHost | undefined {
  if (!isRecord(raw)) return undefined
  switch (raw['kind']) {
    case 'start': {
      const { claudeDir, port, token, autoAccept, usagePollMs } = raw
      const language = readLanguage(raw['language'])
      const appRules = readAppRuleProjects(raw['appRules'], log)
      if (
        !isString(claudeDir) ||
        !isPort(port) ||
        !isString(token) ||
        !isStringArray(autoAccept) ||
        !isPeriod(usagePollMs) ||
        appRules === undefined ||
        language === undefined
      ) {
        return undefined
      }
      const finishes = readStartFinishes(raw['finishes'], log)
      const running = readStartRunning(raw['running'], log)
      return { kind: 'start', claudeDir, port, token, autoAccept: [...autoAccept], appRules, language, usagePollMs, finishes, running }
    }
    case 'refresh':
      return isId(raw['id']) ? { kind: 'refresh', id: raw['id'] } : undefined
    case 'decide': {
      const { id, requestId } = raw
      const decision = parseUserDecision(raw['decision'])
      if (!isId(id) || !isString(requestId) || decision === undefined) return undefined
      return { kind: 'decide', id, requestId, decision }
    }
    case 'auto-accept':
      return isStringArray(raw['sessions']) ? { kind: 'auto-accept', sessions: [...raw['sessions']] } : undefined
    case 'app-rules': {
      const projects = readAppRuleProjects(raw['projects'], log)
      return projects === undefined ? undefined : { kind: 'app-rules', projects }
    }
    case 'language': {
      const language = readLanguage(raw['language'])
      return language === undefined ? undefined : { kind: 'language', language }
    }
    case 'usage-poll':
      return isPeriod(raw['ms']) ? { kind: 'usage-poll', ms: raw['ms'] } : undefined
    case 'stop':
      return { kind: 'stop' }
    default:
      return undefined
  }
}

/** A message main may receive from the host, or `undefined` for anything else. */
export function readHostToMain(raw: unknown): HostToMain | undefined {
  if (!isRecord(raw)) return undefined
  switch (raw['kind']) {
    case 'started': {
      const { port, probe } = raw
      if (!isPort(port) || (probe !== 'native' && probe !== 'powershell')) return undefined
      return { kind: 'started', port, probe }
    }
    case 'start-failed':
      return isString(raw['reason']) ? { kind: 'start-failed', reason: raw['reason'] } : undefined
    case 'update': {
      const update = readUpdate(raw['update'])
      return update === undefined ? undefined : { kind: 'update', update }
    }
    case 'refreshed':
      return isId(raw['id']) ? { kind: 'refreshed', id: raw['id'] } : undefined
    case 'decided': {
      const result = readDecideResult(raw['result'])
      return isId(raw['id']) && result !== undefined ? { kind: 'decided', id: raw['id'], result } : undefined
    }
    case 'auto-decided': {
      const { sessionId, toolName, source, rule } = raw
      const result = readDecideResult(raw['result'])
      if (!isString(sessionId) || !isString(toolName) || result === undefined) return undefined
      if (source === 'auto-accept') return { kind: 'auto-decided', sessionId, toolName, result, source }
      if (source === 'app-rule' && isString(rule)) return { kind: 'auto-decided', sessionId, toolName, result, source, rule }
      return undefined
    }
    case 'timed': {
      const { job, ms, chars } = raw
      if (!isDaemonJob(job) || !isFiniteNumber(ms)) return undefined
      if (chars === undefined) return { kind: 'timed', job, ms }
      return isFiniteNumber(chars) ? { kind: 'timed', job, ms, chars } : undefined
    }
    case 'log': {
      const { level, text } = raw
      return isLogLevel(level) && isString(text) ? { kind: 'log', level, text } : undefined
    }
    case 'diagnostic': {
      const event = readDiagnosticEvent(raw['event'])
      return event === undefined ? undefined : { kind: 'diagnostic', event }
    }
    case 'last-hook':
      return isFiniteNumber(raw['at']) ? { kind: 'last-hook', at: raw['at'] } : undefined
    case 'finishes-settled':
      return { kind: 'finishes-settled' }
    case 'stopped':
      return { kind: 'stopped' }
    default:
      return undefined
  }
}

/**
 * What main logs about a message it could not read: its `kind` if it has a string one, never the
 * rest (a `start` echoed back would carry the token).
 */
export function describeMessage(raw: unknown): string {
  return isRecord(raw) && isString(raw['kind']) ? `a malformed '${raw['kind']}'` : 'a message without a kind'
}
