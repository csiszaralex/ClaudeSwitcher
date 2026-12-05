import { copyFile, mkdir, readFile, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  applyRuleEdit,
  isCanonicalJson,
  isMissingPathError,
  lastPathSegment,
  projectFolder,
  projectKey,
  readPermissionLists,
  SettingsWriteRefused,
  transformSettingsFile,
  userSettingsPath,
  type RuleEdit,
  type RuleEditResult,
  type SettingsFs,
} from '@claudeswitcher/core'
import { errorMessage } from '../shared/error-message.js'
import type {
  OpenRulesFileReply,
  PickFolderReply,
  RuleEditRequest,
  RuleFileSource,
  RuleFolder,
  RulesEditRefusal,
  RulesEditReply,
  RuleSourceReply,
  RulesLoadReply,
} from '../shared/setup-channels.js'
import type { AppRules } from './app-rules.js'

/**
 * The main side of the settings window's rules tab (design
 * docs/superpowers/specs/2026-12-03-rules-design.md §2.6): read the permission rules that apply to a
 * project from Claude Code's three settings files and the app rules, and change one rule at a time.
 * Only the `permissions` lists ever leave this module, never a file's text: the user file holds the
 * hook token in `env` (spec §1.4). Every request names a folder, which must be a project main
 * knows (`RulesService.load`), checked before anything is read.
 */

/**
 * The file operations of the service: core `SettingsFs` for the reads and the writer, `mkdir` and
 * `rmdir` (neither recursive) for a project's `.claude` folder, and `realpath` to tell whether that
 * folder is Claude Code's configuration directory under another name.
 */
export interface RulesFs extends SettingsFs {
  mkdir(dir: string): Promise<void>
  rmdir(dir: string): Promise<void>
  realpath(file: string): Promise<string>
}

const nodeRulesFs: RulesFs = {
  readFile,
  writeFile,
  rename,
  unlink,
  copyFile,
  mkdir: async (dir) => {
    await mkdir(dir)
  },
  rmdir,
  realpath: (file) => realpath(file),
}

export interface RulesServiceOptions {
  /** Claude Code's configuration directory (core `paths.ts` `resolveClaudeDir`); the user file is its `settings.json`. */
  claudeDir: string
  /** The real file system by default; a fake in tests. */
  fs?: RulesFs
  /** The registry `cwd` of every session the daemon lists now (`DaemonClient.state`, `SessionView.cwd`). */
  sessionFolders: () => readonly string[]
  /** The app rules store (`main/app-rules.ts`). */
  appRules: Pick<AppRules, 'list' | 'readable' | 'add' | 'replace' | 'remove'>
  /** Main's folder dialog (`dialog.showOpenDialog`): the chosen folder, or `undefined` when none was chosen. */
  chooseFolder: () => Promise<string | undefined>
  /** Opens a file in its default app (`shell.openPath`): `''`, or the error. */
  openPath: (file: string) => Promise<string>
  /** Writes one line to the main log; `console.log` in the app. */
  log: (line: string) => void
}

export interface RulesService {
  /**
   * The projects the picker offers: the sessions' folders first, then the app rules' projects, then the
   * folders main's dialog returned in this run, one per `projectKey`, in their display form (core
   * `projectFolder`; a folder without one is left out).
   */
  folders(): RuleFolder[]
  /** Opens main's folder dialog; the chosen folder is accepted from then on, until the app quits. */
  pickFolder(): Promise<PickFolderReply>
  /**
   * The four sources of the project, in the order user, project, local, app. A folder main does not
   * know is refused before any read. Never rejects.
   */
  load(folder: string): Promise<RulesLoadReply>
  /**
   * One change of one list. For a Claude Code file the change is applied inside core
   * `transformSettingsFile` to the file as read at that moment (`applyRuleEdit`), with the canonical
   * check on the same read (`requireCanonical`), CRLF kept (`keepLineEnds`), the one-time backup for
   * the user file only. The user file is never created; a project file (and its `.claude` folder)
   * only on `add`. The app source goes to the app rules store. Never rejects.
   */
  edit(folder: string, edit: RuleEditRequest): Promise<RulesEditReply>
  /** Opens a Claude Code settings file of the project (`shell.openPath`), for a file the app does not rewrite. */
  openFile(folder: string, source: RuleFileSource): Promise<OpenRulesFileReply>
}

/** The Node file system error code, if any. */
function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

/**
 * Why a file that exists cannot be shown, in English, from the error alone. A JSON parse error's
 * message can quote a part of the text (V8: `Unexpected token 'x', "…" is not valid JSON`), and
 * the user file holds the token, so only the line and column are taken from it.
 */
function parseProblem(error: unknown): string {
  const at = /\(line (\d+) column (\d+)\)/.exec(errorMessage(error))
  return at?.[1] !== undefined && at[2] !== undefined ? `not valid JSON (line ${at[1]}, column ${at[2]})` : 'not valid JSON'
}

/** A refusal of `applyRuleEdit`, thrown inside the write's transform, so nothing is written. */
class EditRefused extends Error {
  constructor(readonly refusal: Extract<RuleEditResult, { ok: false }>['refusal']) {
    super(refusal)
  }
}

/** The tab's code of a core `applyRuleEdit` refusal. */
function editRefusalCode(refusal: EditRefused['refusal']): RulesEditRefusal {
  switch (refusal) {
    case 'invalid-edit':
    case 'replace-needs-next':
      return 'invalid-request'
    case 'invalid-rule':
    case 'duplicate':
    case 'changed-meanwhile':
      return refusal
    case 'settings-not-object':
    case 'permissions-not-object':
    case 'field-wrong-type':
      return 'wrong-types'
  }
}

/** The tab's code of a core `SettingsWriteRefused`. */
function writeRefusalCode(reason: SettingsWriteRefused['reason']): RulesEditRefusal {
  switch (reason) {
    case 'unreadable':
    case 'hand-formatted':
      return reason
    case 'missing':
      return 'file-missing'
  }
}

/**
 * True when the two paths name the same file, compared resolved and case-folded. Folding more
 * than NTFS does can only make a project file count as the user file, the stricter side.
 */
function samePath(a: string, b: string): boolean {
  return path.win32.resolve(a).toLowerCase() === path.win32.resolve(b).toLowerCase()
}

/** The core edit of a request, `next` only when given (`exactOptionalPropertyTypes`). */
function coreEdit(edit: RuleEditRequest): RuleEdit {
  return { kind: edit.kind, op: edit.op, rule: edit.rule, ...(edit.next === undefined ? {} : { next: edit.next }) }
}

/** The log's words for an edit: the rule texts only (rules are configuration), never a file's text. */
function editText(edit: RuleEditRequest): string {
  switch (edit.op) {
    case 'add':
      return `added ${edit.kind} rule ${edit.rule}`
    case 'remove':
      return `removed ${edit.kind} rule ${edit.rule}`
    case 'replace':
      return `replaced ${edit.kind} rule ${edit.rule} with ${edit.next ?? ''}`
  }
}

export function createRulesService(options: RulesServiceOptions): RulesService {
  const fs = options.fs ?? nodeRulesFs
  /** The folders main's own dialog returned in this run, by `projectKey`, in their display form. */
  const picked = new Map<string, string>()

  /** The sessions' and the app rules' projects, by `projectKey`, in their display form; the first spelling wins. */
  function knownFolders(): Map<string, string> {
    const known = new Map<string, string>()
    const candidates = [...options.sessionFolders(), ...options.appRules.list().map((project) => project.folder)]
    for (const candidate of candidates) {
      const display = projectFolder(candidate)
      const key = projectKey(candidate)
      if (display !== undefined && key !== undefined && !known.has(key)) known.set(key, display)
    }
    return known
  }

  /**
   * The project of `folder` in its display form as main knows it, or `undefined` when main does not
   * know it: the one gate before every read, write and open.
   */
  function allowed(folder: string): string | undefined {
    const key = projectKey(folder)
    if (key === undefined) return undefined
    return knownFolders().get(key) ?? picked.get(key)
  }

  /** The file of a Claude Code source. On Windows both project files are in the folder itself (spec §1.4). */
  function fileOf(source: RuleFileSource, folder: string): string {
    switch (source) {
      case 'user':
        return userSettingsPath(options.claudeDir)
      case 'project':
        return path.win32.join(folder, '.claude', 'settings.json')
      case 'local':
        return path.win32.join(folder, '.claude', 'settings.local.json')
    }
  }

  async function readSource(source: RuleFileSource, folder: string): Promise<RuleSourceReply> {
    let raw: string
    try {
      raw = await fs.readFile(fileOf(source, folder), 'utf8')
    } catch (error) {
      if (isMissingPathError(error)) return { source, state: 'missing' }
      return { source, state: 'unreadable', message: `cannot be read (${errorCode(error) ?? 'unknown error'})` }
    }
    if (raw.trim() === '') return { source, state: 'unreadable', message: 'the file is empty' }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      return { source, state: 'unreadable', message: parseProblem(error) }
    }
    const read = readPermissionLists(parsed)
    if (!read.ok) {
      const message =
        read.problem === 'settings-not-object'
          ? 'not a JSON object'
          : read.problem === 'permissions-not-object'
            ? 'permissions is not an object'
            : `permissions.${read.field ?? '?'} has the wrong type`
      return { source, state: 'unreadable', message }
    }
    return { source, state: isCanonicalJson(raw) ? 'ok' : 'hand-formatted', lists: read.lists }
  }

  function appSource(folder: string): RuleSourceReply {
    // The store then applies no app rule and refuses every change; the tab must not show an empty, editable list.
    if (!options.appRules.readable()) {
      return { source: 'app', state: 'unreadable', message: 'app-rules.json cannot be used; fix it by hand' }
    }
    const key = projectKey(folder)
    const rules = options.appRules.list().find((project) => projectKey(project.folder) === key)?.rules ?? []
    return {
      source: 'app',
      state: 'ok',
      lists: { allow: [...rules], ask: [], deny: [], additionalDirectories: [], defaultMode: undefined },
    }
  }

  async function editFile(folder: string, source: RuleFileSource, edit: RuleEditRequest): Promise<RulesEditReply> {
    const file = fileOf(source, folder)
    const userPath = userSettingsPath(options.claudeDir)
    const what = `${editText(edit)} in the ${source} settings of ${folder}`
    const failed = (error: unknown): RulesEditReply => {
      options.log(`[claudeswitcher] rules: ${what} failed: ${errorMessage(error)}`)
      return { ok: false, code: 'write-failed' }
    }
    // A session started in the home folder has the user file as its project file when the
    // configuration directory is `<home>\.claude`, by its text or by its real path. It is then the
    // user file in every rule (never created, backed up) and written under the user file's own
    // path, so the one file has one write queue (`transformSettingsFile` keys it by path).
    let userFile = source === 'user' || samePath(file, userPath)
    // The same folder by its real path, and the same file name (the local file there is another file).
    if (!userFile && path.win32.basename(file).toLowerCase() === path.basename(userPath).toLowerCase()) {
      const claudeDir = await sameRealFolder(path.win32.dirname(file), path.dirname(userPath))
      if (claudeDir === 'unknown') return failed(new Error(`cannot tell whether ${file} is the user settings file`))
      userFile = claudeDir === 'same'
    }
    // Only an add to a project file may create it, and with it its `.claude` folder (never the
    // project folder itself: not recursive). An existing folder is fine. A folder made here is
    // removed again when nothing was written (not recursive: only while it is still empty).
    let madeFolder: string | undefined
    if (!userFile && edit.op === 'add') {
      const folderToMake = path.win32.dirname(file)
      try {
        await fs.mkdir(folderToMake)
        madeFolder = folderToMake
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') return failed(error)
      }
    }
    const reply = await writeEdit(userFile ? userPath : file, userFile, edit, what)
    if (!reply.ok && madeFolder !== undefined) await fs.rmdir(madeFolder).catch(() => undefined)
    return reply
  }

  /**
   * Whether two folders are the same by their real paths (`fs.realpath`), for a link or another
   * spelling of the same folder as far as `realpath` resolves it. `different` when either does not
   * exist; `unknown` for any other error, which the caller refuses.
   */
  async function sameRealFolder(a: string, b: string): Promise<'same' | 'different' | 'unknown'> {
    try {
      const [realA, realB] = await Promise.all([fs.realpath(a), fs.realpath(b)])
      return samePath(realA, realB) ? 'same' : 'different'
    } catch (error) {
      return isMissingPathError(error) ? 'different' : 'unknown'
    }
  }

  /** The write of one edit to `target`, inside core `transformSettingsFile`; logs the outcome. */
  async function writeEdit(target: string, userFile: boolean, edit: RuleEditRequest, what: string): Promise<RulesEditReply> {
    const refused = (code: RulesEditRefusal): RulesEditReply => {
      options.log(`[claudeswitcher] rules: refused (${code}): ${what}`)
      return { ok: false, code }
    }
    const change = coreEdit(edit)
    try {
      await transformSettingsFile(
        target,
        (existing) => {
          const result = applyRuleEdit(existing, change)
          if (!result.ok) throw new EditRefused(result.refusal)
          return result.settings
        },
        {
          fs,
          keepLineEnds: true,
          requireCanonical: true,
          requireExisting: userFile || edit.op !== 'add',
          // The user file keeps the one-time backup; a backup beside a project file would show in `git status`.
          backup: userFile,
        },
      )
    } catch (error) {
      if (error instanceof EditRefused) return refused(editRefusalCode(error.refusal))
      if (error instanceof SettingsWriteRefused) return refused(writeRefusalCode(error.reason))
      // The writer's messages name the file, never its text.
      options.log(`[claudeswitcher] rules: ${what} failed: ${errorMessage(error)}`)
      return { ok: false, code: 'write-failed' }
    }
    options.log(`[claudeswitcher] rules: ${what}`)
    return { ok: true }
  }

  /** The app source: through the store, which checks every rule (`appRuleProblem`), writes and logs. Only `allow`. */
  async function editApp(folder: string, edit: RuleEditRequest): Promise<RulesEditReply> {
    if (edit.kind !== 'allow') return { ok: false, code: 'invalid-request' }
    let result: Awaited<ReturnType<AppRules['add']>>
    switch (edit.op) {
      case 'add':
        result = await options.appRules.add(folder, [edit.rule])
        break
      case 'remove':
        result = await options.appRules.remove(folder, edit.rule)
        break
      case 'replace':
        if (edit.next === undefined) return { ok: false, code: 'invalid-request' }
        result = await options.appRules.replace(folder, edit.rule, edit.next)
        break
    }
    if (result.ok) {
      // The store skips a rule it already has (`add`) and a `replace` with the same text: for the tab
      // that is a duplicate, as in a Claude Code file.
      return result.changed ? { ok: true } : { ok: false, code: 'duplicate' }
    }
    switch (result.code) {
      case 'rule-refused':
        return { ok: false, code: 'app-rule-refused', problem: result.problem }
      case 'rule-missing':
        return { ok: false, code: 'changed-meanwhile' }
      case 'rule-exists':
        return { ok: false, code: 'duplicate' }
      case 'file-unreadable':
        return { ok: false, code: 'unreadable' }
      case 'write-failed':
        return { ok: false, code: 'write-failed' }
      case 'folder-invalid':
        return { ok: false, code: 'folder-refused' }
      case 'no-rules':
        return { ok: false, code: 'invalid-request' }
    }
  }

  return {
    folders() {
      const known = knownFolders()
      const offered = [...known.values(), ...[...picked].filter(([key]) => !known.has(key)).map(([, display]) => display)]
      return offered.map((folder) => ({ folder, name: lastPathSegment(folder) ?? folder }))
    },

    async pickFolder() {
      const chosen = await options.chooseFolder()
      if (chosen === undefined) return { ok: false, code: 'cancelled' }
      const display = projectFolder(chosen)
      const key = projectKey(chosen)
      if (display === undefined || key === undefined) return { ok: false, code: 'folder-invalid' }
      picked.set(key, display)
      return { ok: true, folder: { folder: display, name: lastPathSegment(display) ?? display } }
    },

    async load(folder) {
      const project = allowed(folder)
      if (project === undefined) return { ok: false, code: 'folder-refused' }
      const files = await Promise.all((['user', 'project', 'local'] as const).map((source) => readSource(source, project)))
      return { ok: true, folder: project, sources: [...files, appSource(project)] }
    },

    async edit(folder, edit) {
      const project = allowed(folder)
      if (project === undefined) return { ok: false, code: 'folder-refused' }
      // The rule texts' form, before anything is touched: core's own check, on an empty settings
      // object (where only these refusals can come before `changed-meanwhile`).
      const probe = applyRuleEdit({}, coreEdit(edit))
      if (!probe.ok && probe.refusal !== 'changed-meanwhile') return { ok: false, code: editRefusalCode(probe.refusal) }
      return edit.source === 'app' ? editApp(project, edit) : editFile(project, edit.source, edit)
    },

    async openFile(folder, source) {
      const project = allowed(folder)
      if (project === undefined) return { ok: false, code: 'folder-refused' }
      const file = fileOf(source, project)
      const failure = await options.openPath(file).catch((error: unknown) => errorMessage(error) || 'unknown error')
      if (failure === '') return { ok: true }
      options.log(`[claudeswitcher] rules: could not open the ${source} settings of ${project}: ${failure}`)
      return { ok: false, code: 'open-failed' }
    },
  }
}
