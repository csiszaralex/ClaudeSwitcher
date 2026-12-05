import type { AppRuleProblem, PermissionKind } from '@claudeswitcher/core'

/**
 * The setup window's IPC channels: the main process handles the requests and sends `changed`,
 * `captured`, `languageChanged` and `showView`, the setup preload (`preload/setup.ts`) invokes and listens. Only type imports here:
 * the preload bundles this module, and the overlay preload must never import it (a chunk shared by
 * the two preloads would not load in a sandboxed preload).
 */
export const SETUP_CHANNELS = {
  load: 'setup:load',
  save: 'setup:save',
  install: 'setup:install',
  uninstall: 'setup:uninstall',
  /**
   * Turns our statusLine on (`true`) or off (anything else) in Claude Code's settings.json; answers
   * an `InstallReply`.
   */
  statusLine: 'setup:status-line',
  capture: 'setup:capture',
  /** Pushed when a setting changed elsewhere, for example in the tray. */
  changed: 'setup:changed',
  /** Pushed when a hotkey capture ended, with a `CapturedPayload` (`main/setup-window.ts`). */
  captured: 'setup:captured',
  /** The active language (`shared/i18n.ts` `Language`); the renderer reads it with `readLanguage`. */
  language: 'setup:language',
  /** Pushed with the new language when the active one changed (`main/index.ts` `applyLanguage`). */
  languageChanged: 'setup:language-changed',
  /**
   * Opens the languages folder (`main/languages.ts` `languagesDir`) in the file manager, creating it
   * first; answers `''`, or the reason it did not open.
   */
  openLanguages: 'setup:open-languages',
  /**
   * The rules tab's project picker: the folders of the sessions the daemon lists, of the app rules
   * and the ones the dialog (`rulesPickFolder`) returned in this run, one per project (core
   * `projectKey`); answers `RuleFolder[]` (`main/rules-service.ts` `folders`).
   */
  rulesFolders: 'rules:folders',
  /**
   * "Mappa választása…": main's own folder dialog; answers a `PickFolderReply`. A folder chosen
   * there is accepted by `rulesLoad`, `rulesEdit` and `rulesOpenFile` until the app quits.
   */
  rulesPickFolder: 'rules:pick-folder',
  /** The rules that apply to a project folder (one string argument); answers a `RulesLoadReply`. */
  rulesLoad: 'rules:load',
  /** One change of one rule list: the folder and a `RuleEditRequest`; answers a `RulesEditReply`. */
  rulesEdit: 'rules:edit',
  /**
   * Opens a Claude Code settings file of the project in its default app (`shell.openPath`), for a
   * file the app does not rewrite: an `OpenRulesFileRequest`; answers an `OpenRulesFileReply`. The
   * renderer names the file by its source, never by a path.
   */
  rulesOpenFile: 'rules:open-file',
  /**
   * Pushed to an open window to show a tab, with a `SetupView` (`main/setup-window.ts` `open`): the
   * rules tab, on a project folder when it names one, or the settings tab.
   */
  showView: 'setup:show-view',
  /**
   * The `SetupView` the window was last opened on; the page asks it once when it starts, since a push
   * sent while the page loads would find no listener yet.
   */
  view: 'setup:view',
  /** The tab the page shows now (a `SetupTab`), so main sizes the window for it; answers nothing. */
  tab: 'setup:tab',
} as const

/** The setup window's tabs: today's settings page, and the rules of a project. */
export type SetupTab = 'settings' | 'rules'

const SETUP_TABS: readonly SetupTab[] = ['settings', 'rules']

/** IPC input: one of the setup window's tabs. */
export function isSetupTab(value: unknown): value is SetupTab {
  return SETUP_TABS.some((tab) => tab === value)
}

/** Which tab the window shows, and for the rules tab the project folder to show first, if any. */
export type SetupView = { tab: 'settings' } | { tab: 'rules'; folder?: string }

/** The reply to `install`, `uninstall` and `statusLine`. */
export interface InstallReply {
  ok: boolean
  message: string
}

/**
 * Where a permission rule lives: Claude Code's user file (`~/.claude/settings.json`, core `paths.ts`
 * `userSettingsPath`), the project's shared file (`<folder>\.claude\settings.json`) and local file
 * (`<folder>\.claude\settings.local.json`), or the app's own rules (`main/app-rules.ts`).
 */
export type RuleSource = 'user' | 'project' | 'local' | 'app'

/** The sources that are Claude Code settings files. */
export type RuleFileSource = Exclude<RuleSource, 'app'>

/** A project the picker offers: the folder in its display form (core `projectFolder`) and its last segment. */
export interface RuleFolder {
  folder: string
  name: string
}

/** The answer to `rulesPickFolder`: the chosen folder, or why there is none. */
export type PickFolderReply =
  | { ok: true; folder: RuleFolder }
  /** `cancelled`: the dialog was closed without a folder; `folder-invalid`: no absolute Windows path (core `projectFolder`). */
  | { ok: false; code: 'cancelled' | 'folder-invalid' }

/** The permission lists of one source (core `permission-lists.ts` `readPermissionLists`), and nothing else of the file. */
export interface RuleLists {
  allow: string[]
  ask: string[]
  deny: string[]
  additionalDirectories: string[]
  defaultMode: string | undefined
}

/**
 * One source as read now:
 * - `ok`: its lists; the app may edit it;
 * - `hand-formatted`: its lists, read-only: the file is not in the form the app writes (core
 *   `isCanonicalJson`), so a write would change more than the edit;
 * - `partial`: only the app source: its rules as the app reads them, read-only, because the file holds
 *   an item the reader drops (`main/app-rules.ts` `AppRulesState`), which a write would lose;
 * - `missing`: the file does not exist;
 * - `unreadable`: it cannot be read, is empty, does not parse, or its `permissions` part has the
 *   wrong shape; `message` says which in English, with at most a line and column, never a part of
 *   the file's text.
 * The app source is `ok` with its rules as `allow`, `partial` with the rules that were read, or
 * `unreadable` while the app rules store cannot use `app-rules.json` (`main/app-rules.ts`
 * `AppRules.state`).
 */
export type RuleSourceReply =
  | { source: RuleSource; state: 'ok' | 'hand-formatted' | 'partial'; lists: RuleLists }
  | { source: RuleSource; state: 'missing' }
  | { source: RuleSource; state: 'unreadable'; message: string }

/**
 * Why a request about a project was refused before anything was read:
 * - `invalid-request`: the arguments do not have the exact shape (`main/setup-ipc.ts`);
 * - `folder-refused`: the folder is no project main knows: not a listed session's `cwd`, not an
 *   app rule's project, not a folder main's own dialog returned in this run.
 */
type RulesRequestRefusal = 'invalid-request' | 'folder-refused'

/** The answer to `rulesLoad`: the project's folder in its display form and its four sources (user, project, local, app). */
export type RulesLoadReply =
  | { ok: true; folder: string; sources: RuleSourceReply[] }
  | { ok: false; code: RulesRequestRefusal }

/**
 * One change of one list: `add` appends `rule`, `remove` drops it, `replace` puts `next` in its
 * place. `next` is present exactly for `replace`. The app source takes only `allow`.
 */
export interface RuleEditRequest {
  source: RuleSource
  kind: PermissionKind
  op: 'add' | 'remove' | 'replace'
  rule: string
  next?: string
}

/**
 * Why an edit was refused; nothing was written:
 * - `invalid-request`, `folder-refused`: as `RulesRequestRefusal`;
 * - `invalid-rule`: the text to write (`add`'s `rule`, `replace`'s `next`) is not one rule of a
 *   settings file (core `app-rule.ts` `settingsRuleTool`); the rule a `remove` or `replace` names
 *   only has to be in the list;
 * - `app-rule-refused`: an app rule core `appRuleProblem` refuses (`problem`);
 * - `duplicate`: the list already has the rule to add, or the new text of a `replace`;
 * - `changed-meanwhile`: the rule to remove or replace is no longer in the list as read now; the
 *   tab reloads;
 * - `hand-formatted`: the file as read now is not in the form the app writes; it is never rewritten;
 * - `unreadable`: the file as read now cannot be read, stays empty, does not parse or is not an
 *   object (for the app source: `app-rules.json` holds what the app cannot read);
 * - `file-missing`: the file does not exist, and the edit does not create it: the user file never,
 *   a project file only on `add`;
 * - `wrong-types`: `permissions` is not an object, or the edited list not a list of strings;
 * - `write-failed`: making the `.claude` folder, telling whether it is the user's configuration
 *   directory (`realpath`), the backup or the write failed; the reason is in the log.
 */
export type RulesEditRefusal =
  | RulesRequestRefusal
  | 'invalid-rule'
  | 'duplicate'
  | 'changed-meanwhile'
  | 'hand-formatted'
  | 'unreadable'
  | 'file-missing'
  | 'wrong-types'
  | 'write-failed'

/** The answer to `rulesEdit`. */
export type RulesEditReply =
  | { ok: true }
  | { ok: false; code: RulesEditRefusal }
  | { ok: false; code: 'app-rule-refused'; problem: AppRuleProblem }

/** The argument of `rulesOpenFile`. */
export interface OpenRulesFileRequest {
  folder: string
  source: RuleFileSource
}

/** The answer to `rulesOpenFile`; `open-failed`: `shell.openPath` answered an error, which is in the log. */
export type OpenRulesFileReply = { ok: true } | { ok: false; code: RulesRequestRefusal | 'open-failed' }
