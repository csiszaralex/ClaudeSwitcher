import { unwatchFile, watchFile, type Stats } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  appRuleProblem,
  isNotFoundError,
  isRecord,
  projectFolder,
  projectKey,
  transformSettingsFile,
  type AppRuleProblem,
  type SettingsFs,
} from '@claudeswitcher/core'
import type { AutoDecidedOutcome } from '../daemon-host/host.js'
import { APP_RULES_VERSION, readAppRules, ruleLabel, type AppRuleProject } from '../shared/app-rules.js'
import { errorMessage, jsonProblem } from '../shared/error-message.js'
import { activeLanguage, formatMessage } from '../shared/i18n.js'
import type { MessageKey } from '../shared/message-keys.js'

/** The path of the app rules file in Electron's `userData` directory, beside `config.json`. */
export function appRulesPath(dir: string): string {
  return path.join(dir, 'app-rules.json')
}

/**
 * Why a change of the app rules was refused; nothing was written:
 * - `file-unreadable`: the file could not be read or parsed at `load`, or as read for the write it
 *   is not a version 1 object, or it holds an item the reader drops (`shared/app-rules.ts`
 *   `readAppRules`). The user fixes it by hand; the app never rewrites what it cannot read whole.
 * - `write-failed`: the write itself failed (core `transformSettingsFile` refused or the disk did);
 *   the reason is in the log.
 * - `folder-invalid`: the folder is not an absolute path (core `projectFolder`).
 * - `no-rules`: `add` without a rule.
 * - `rule-refused`: a rule `appRuleProblem` refuses (`rule`, `problem`).
 * - `rule-missing`: the rule to replace or remove is not (or no longer) in the project.
 * - `rule-exists`: the new text of a `replace` is already another rule of the project.
 */
export type AppRulesRefusal =
  | 'file-unreadable'
  | 'write-failed'
  | 'folder-invalid'
  | 'no-rules'
  | 'rule-refused'
  | 'rule-missing'
  | 'rule-exists'

/**
 * The message of each refusal but `rule-refused` (whose text names the rule and its problem,
 * `shared/app-rules.ts` `appRuleProblemText`). A `Record`, so a new code fails the type check here
 * until it has its message.
 */
const REFUSAL_MESSAGES: Readonly<Record<Exclude<AppRulesRefusal, 'rule-refused'>, MessageKey>> = {
  'file-unreadable': 'appRule.save.file-unreadable',
  'write-failed': 'appRule.save.write-failed',
  'folder-invalid': 'appRule.save.folder-invalid',
  'no-rules': 'appRule.save.no-rules',
  'rule-missing': 'appRule.save.rule-missing',
  'rule-exists': 'appRule.save.rule-exists',
}

/** A refused change in the active language. */
export function appRulesRefusalText(code: Exclude<AppRulesRefusal, 'rule-refused'>): string {
  return formatMessage(activeLanguage(), REFUSAL_MESSAGES[code])
}

/** The result of a change: done (`changed` false when the rules already were so), or refused. */
type AppRulesResult =
  | { ok: true; changed: boolean }
  | { ok: false; code: 'rule-refused'; rule: string; problem: AppRuleProblem }
  | { ok: false; code: Exclude<AppRulesRefusal, 'rule-refused'> }

type Refusal = Extract<AppRulesResult, { ok: false }>

/**
 * How often the file's size and last write are polled for a hand edit (`watchFile`). A bound, not
 * a measurement: a hand edit, a removed rule included, reaches the daemon host within about this.
 */
const WATCH_INTERVAL_MS = 2000

/** Starts calling `onChange` when the file changes; returns the function that stops it. */
type FileWatcher = (file: string, onChange: () => void) => () => void

/**
 * Node's stat polling (`fs.watchFile`): it works on Windows and for a file that does not exist yet;
 * a change of the last write time or of the size counts. Not persistent: it never keeps the process
 * alive.
 */
const pollFile: FileWatcher = (file, onChange) => {
  const listener = (current: Stats, previous: Stats): void => {
    if (current.mtimeMs !== previous.mtimeMs || current.size !== previous.size) onChange()
  }
  watchFile(file, { interval: WATCH_INTERVAL_MS, persistent: false }, listener)
  return () => {
    unwatchFile(file, listener)
  }
}

/**
 * How the file read now can be used:
 * - `ok`: it reads whole (a missing file and one holding only `{}` included); the rules apply and
 *   every change is accepted;
 * - `partial`: the reader dropped an item (`readAppRules`, logged); the rest applies, but no change
 *   is written, so the dropped item is not lost: every change refuses with `file-unreadable`;
 * - `unreadable`: nothing could be used (the file cannot be read, does not parse, is not a version 1
 *   object, or its `projects` is not a list): no app rule applies and every change refuses with
 *   `file-unreadable`.
 */
export type AppRulesState = 'ok' | 'partial' | 'unreadable'

export interface AppRulesOptions {
  /** The file (`appRulesPath`); its directory must exist. */
  file: string
  /** The real file system by default; a fake in tests (core `SettingsFs`). */
  fs?: SettingsFs
  /** Watches the file for `watch`: Node's stat polling every `WATCH_INTERVAL_MS` by default, a fake in tests. */
  watcher?: FileWatcher
  /** Writes one line to the main log; `console.log` in the app. */
  log: (line: string) => void
  /**
   * Called with every project whenever the rules the store keeps change: after a change it wrote,
   * when a change found the file edited by hand since, or when the watch read a hand edit (never
   * from `load`). Main sends them to the daemon host (`DaemonClient.setAppRules`).
   */
  onChange: (projects: AppRuleProject[]) => void
}

export interface AppRules {
  /**
   * Reads the file. A missing file, or one holding only `{}`, means no app rules and is writable; a
   * missing one is not created by this. A file that cannot be read, does not parse, is not a
   * version 1 object, or whose `projects` is not a list means no app rules too, is logged, and is
   * never written: every change refuses with `file-unreadable` until a later read (`load`, or the
   * watch) reads it whole again. A bad item inside drops only that item (logged), and the file is
   * still never rewritten while it holds one (`file-unreadable` at the write). Never rejects, and
   * does not call `onChange`: main reads `list` for the daemon host's `start`.
   */
  load(): Promise<void>
  /**
   * Starts watching the file (`AppRulesOptions.watcher`): after each change it is read again as by
   * `load`, and rules that differ from the kept ones go to `onChange`. So a hand edit, a removed
   * rule included, reaches the daemon host while the app runs, and a file broken by hand means no
   * app rules (`onChange([])`): fail closed. It also reads the file once at its start, for an edit
   * since `load`. A second call does nothing.
   */
  watch(): void
  /** Stops the watch (the app's quit). */
  stop(): void
  /** Every project and its rules, a copy. */
  list(): AppRuleProject[]
  /**
   * How the last read (`load`, or the watch) found the file (`AppRulesState`). Only `ok` accepts a
   * change; `partial` keeps `list` as read, `unreadable` leaves it empty.
   */
  state(): AppRulesState
  /**
   * Adds `rules` to the project of `folder` (by `projectKey`), creating its entry (with `folder` in
   * its display form, `projectFolder`) when missing. A rule already present is skipped; any rule
   * `appRuleProblem` refuses refuses the whole call, so nothing is written.
   */
  add(folder: string, rules: readonly string[]): Promise<AppRulesResult>
  /** Replaces the rule `old` of the project with `next`, in its place. */
  replace(folder: string, old: string, next: string): Promise<AppRulesResult>
  /** Removes `rule` from the project; removing its last rule removes the project's entry. */
  remove(folder: string, rule: string): Promise<AppRulesResult>
}

/** A refusal thrown inside the write's transform, so nothing is written. */
class RefusedError extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.code)
  }
}

/** Thrown inside the write's transform when the rules stay as they are, so the file is not rewritten either. */
class UnchangedError extends Error {}

const copy = (projects: readonly AppRuleProject[]): AppRuleProject[] =>
  projects.map((project) => ({ folder: project.folder, rules: [...project.rules] }))

/**
 * The app rules store: `app-rules.json` in `userData` (spec §2.1), owned by the main process. Every
 * change is an operation applied to the file as read at that moment, inside core
 * `transformSettingsFile` (queued per file, atomic, never writing over a file that does not parse;
 * `backup: false`, as `config.json`). The file keeps its other top-level keys; each project entry
 * is written as `{ folder, rules }`, the folder in its display form. A hand edit is read again
 * while the app runs (`watch`).
 */
export function createAppRules(options: AppRulesOptions): AppRules {
  const readText = (file: string): Promise<string> =>
    options.fs === undefined ? readFile(file, 'utf8') : options.fs.readFile(file, 'utf8')
  let projects: AppRuleProject[] = []
  /** How the last read found the file; every change but one on an `ok` file refuses. */
  let state: AppRulesState = 'ok'
  let stopWatch: (() => void) | undefined
  /**
   * Every read and every change, one after the other: a read the watch started can neither
   * interleave with a change (and bring back the rules from before it) nor be overtaken by one.
   */
  let tail: Promise<unknown> = Promise.resolve()

  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task)
    tail = run.catch(() => undefined)
    return run
  }

  /** Keeps `next` as the rules and, when they differ from the ones kept, hands them to `onChange` (true then). */
  function adopt(next: AppRuleProject[]): boolean {
    if (JSON.stringify(next) === JSON.stringify(projects)) return false
    projects = next
    options.onChange(copy(projects))
    return true
  }

  /** The file as `load` reads it: its projects and how far it can be used (`AppRulesState`; never written unless `ok`). Logs why. */
  async function readState(): Promise<{ projects: AppRuleProject[]; state: AppRulesState }> {
    let raw: string
    try {
      raw = await readText(options.file)
    } catch (error) {
      if (isNotFoundError(error)) return { projects: [], state: 'ok' }
      options.log(`[claudeswitcher] app rules: none; the file cannot be read: ${errorMessage(error)}`)
      return { projects: [], state: 'unreadable' }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      options.log(`[claudeswitcher] app rules: none; the file does not parse (${jsonProblem(error)}), and is not written until fixed`)
      return { projects: [], state: 'unreadable' }
    }
    // As `current` for a write: `{}` holds no rule, and writing over it loses nothing.
    if (isRecord(parsed) && Object.keys(parsed).length === 0) return { projects: [], state: 'ok' }
    // Every line the reader logs once the file is a version 1 object is one dropped item.
    const dropped: string[] = []
    const loaded = readAppRules(parsed, (line) => {
      dropped.push(line)
      options.log(line)
    })
    if (loaded === undefined) {
      options.log('[claudeswitcher] app rules: none; the file is not written until fixed')
      return { projects: [], state: 'unreadable' }
    }
    return { projects: loaded, state: dropped.length > 0 ? 'partial' : 'ok' }
  }

  /** Reads the file again after the watch saw it change. */
  function reload(): Promise<void> {
    return serial(async () => {
      const read = await readState()
      state = read.state
      if (adopt(read.projects)) {
        options.log(`[claudeswitcher] app rules: the file changed; ${String(projects.length)} project(s) with rules now`)
      }
    })
  }

  /** The projects of the file as read for a write; throws `file-unreadable` unless it reads whole. */
  function current(existing: Record<string, unknown>): AppRuleProject[] {
    // A missing file arrives as `{}` (`transformSettingsFile`), and so does a file holding only `{}`:
    // neither holds a rule, so writing over it loses nothing.
    if (Object.keys(existing).length === 0) return []
    const dropped: string[] = []
    const found = readAppRules(existing, (line) => dropped.push(line))
    if (found === undefined || dropped.length > 0) throw new RefusedError({ ok: false, code: 'file-unreadable' })
    return found
  }

  function change(what: string, operation: (projects: AppRuleProject[]) => AppRuleProject[] | Refusal): Promise<AppRulesResult> {
    return serial(() => changeNow(what, operation))
  }

  async function changeNow(
    what: string,
    operation: (projects: AppRuleProject[]) => AppRuleProject[] | Refusal,
  ): Promise<AppRulesResult> {
    if (state !== 'ok') return { ok: false, code: 'file-unreadable' }
    // Set by the transform, which runs again on a conflict: its last run is what was written.
    let written = projects
    try {
      await transformSettingsFile(
        options.file,
        (existing) => {
          const before = current(existing)
          const after = operation(copy(before))
          if (!Array.isArray(after)) throw new RefusedError(after)
          written = after
          // Not even the formatting of a file whose rules stay the same is touched.
          if (JSON.stringify(after) === JSON.stringify(before)) throw new UnchangedError()
          return { ...existing, version: APP_RULES_VERSION, projects: copy(after) }
        },
        { backup: false, ...(options.fs === undefined ? {} : { fs: options.fs }) },
      )
    } catch (error) {
      if (error instanceof UnchangedError) {
        // The file as read now, which a hand edit since `load` may have changed: adopted all the same.
        adopt(written)
        return { ok: true, changed: false }
      }
      if (error instanceof RefusedError) {
        if (error.refusal.code === 'file-unreadable') {
          options.log(`[claudeswitcher] app rules: ${what} refused: the file holds what the app cannot read; fix it by hand`)
        }
        return error.refusal
      }
      options.log(`[claudeswitcher] app rules: ${what} failed: ${errorMessage(error)}`)
      return { ok: false, code: 'write-failed' }
    }
    options.log(`[claudeswitcher] app rules: ${what}`)
    adopt(written)
    return { ok: true, changed: true }
  }

  /** The display form and key of `folder`, or `undefined` for a path that is not absolute. */
  function folderOf(folder: string): { display: string; key: string } | undefined {
    const display = projectFolder(folder)
    const key = projectKey(folder)
    return display === undefined || key === undefined ? undefined : { display, key }
  }

  const refusedRule = (rules: readonly string[]): Refusal | undefined => {
    for (const rule of rules) {
      const problem = appRuleProblem(rule)
      if (problem !== undefined) return { ok: false, code: 'rule-refused', rule, problem }
    }
    return undefined
  }

  const indexOf = (list: readonly AppRuleProject[], key: string): number =>
    list.findIndex((project) => projectKey(project.folder) === key)

  return {
    load: () =>
      serial(async () => {
        const read = await readState()
        projects = read.projects
        state = read.state
      }),
    watch() {
      if (stopWatch !== undefined) return
      stopWatch = (options.watcher ?? pollFile)(options.file, () => {
        void reload()
      })
      // The watcher sees only what changes from now on: an edit between `load` and this call is read here.
      void reload()
    },
    stop() {
      stopWatch?.()
      stopWatch = undefined
    },
    list: () => copy(projects),
    state: () => state,
    add(folder, rules) {
      const target = folderOf(folder)
      if (target === undefined) return Promise.resolve({ ok: false, code: 'folder-invalid' })
      if (rules.length === 0) return Promise.resolve({ ok: false, code: 'no-rules' })
      const refused = refusedRule(rules)
      if (refused !== undefined) return Promise.resolve(refused)
      return change(`added ${rules.map(ruleLabel).join(', ')} for ${target.display}`, (list) => {
        const index = indexOf(list, target.key)
        const project = list[index] ?? { folder: target.display, rules: [] }
        for (const rule of rules) if (!project.rules.includes(rule)) project.rules.push(rule)
        if (index === -1) list.push(project)
        return list
      })
    },
    replace(folder, old, next) {
      const target = folderOf(folder)
      if (target === undefined) return Promise.resolve({ ok: false, code: 'folder-invalid' })
      const refused = refusedRule([next])
      if (refused !== undefined) return Promise.resolve(refused)
      return change(`replaced ${ruleLabel(old)} with ${ruleLabel(next)} for ${target.display}`, (list) => {
        const rules = list[indexOf(list, target.key)]?.rules
        const at = rules?.indexOf(old) ?? -1
        if (rules === undefined || at === -1) return { ok: false, code: 'rule-missing' }
        if (old === next) return list
        if (rules.includes(next)) return { ok: false, code: 'rule-exists' }
        rules[at] = next
        return list
      })
    },
    remove(folder, rule) {
      const target = folderOf(folder)
      if (target === undefined) return Promise.resolve({ ok: false, code: 'folder-invalid' })
      return change(`removed ${ruleLabel(rule)} for ${target.display}`, (list) => {
        const index = indexOf(list, target.key)
        const project = list[index]
        if (project === undefined || !project.rules.includes(rule)) return { ok: false, code: 'rule-missing' }
        project.rules = project.rules.filter((kept) => kept !== rule)
        // No entry without rules: the last rule removed takes the project with it.
        if (project.rules.length === 0) list.splice(index, 1)
        return list
      })
    },
  }
}

/**
 * The main log's line about an app rule's allow (`daemon-host/host.ts` `createHostAutoDecider`):
 * the session, the tool's name and the rule by its tool name (`ruleLabel`), never the rule's text,
 * the command or any other tool input (the outcome carries none), as the auto-accept mode's lines
 * (`main/auto-accept.ts`).
 */
export function appRuleOutcomeLine(outcome: Extract<AutoDecidedOutcome, { source: 'app-rule' }>): string {
  const { sessionId, toolName, rule, result } = outcome
  return result.ok
    ? `[claudeswitcher] app rule: allowed ${toolName} of session ${sessionId} by the ${ruleLabel(rule)}`
    : `[claudeswitcher] app rule: the allow of ${toolName} of session ${sessionId} by the ${ruleLabel(rule)} was refused: ${result.reason}`
}
