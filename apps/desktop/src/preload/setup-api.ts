/**
 * The API the setup window's preload (`preload/setup.ts`) exposes as `window.claudeswitcherSetup`.
 * It is its own preload and its own API, not a part of `ClaudeSwitcherApi`: the setup page gets no
 * daemon token, no pending requests and no overlay channel. In its own file for the same reason as
 * `api.ts`: the preload imports `electron`, whose types would pull Node into the renderer's check.
 * Whatever returns `unknown`, the renderer reads with a check.
 */
export interface SetupApi {
  /** The window's state; the renderer reads it with `readSetupState`. */
  load: () => Promise<unknown>
  /** Sends a `SaveRequest`; the main process answers with a `SaveResult`. */
  save: (request: unknown) => Promise<unknown>
  /** Installs the Claude Code integration; the answer is an `InstallReply`. */
  installIntegration: () => Promise<unknown>
  /** Removes the Claude Code integration; the same answer as `installIntegration`. */
  uninstallIntegration: () => Promise<unknown>
  /** Turns our statusLine on or off in Claude Code's settings.json; the same answer as `installIntegration`. */
  setStatusLine: (on: boolean) => Promise<unknown>
  /**
   * Starts (`true`) or stops a hotkey capture. While it runs, the main process suspends the app's
   * own hotkey and reads the keys itself; the Alt+Space family, which Windows would give to the system
   * menu, comes in through temporary global shortcuts (`CAPTURE_SHORTCUTS`).
   */
  setCapture: (active: boolean) => Promise<unknown>
  /**
   * Subscribes to `setup:captured`: `{ accelerator }` for a captured combination, `{ cancelled: true }`
   * when the capture ended without one (Escape, the window lost focus). The renderer reads it with
   * `readCaptured`. Returns the unsubscribe function.
   */
  onCaptured: (callback: (payload: unknown) => void) => () => void
  /**
   * Subscribes to `setup:changed` (a setting changed elsewhere, for example in the tray); the
   * returned function unsubscribes. The callback gets no `IpcRendererEvent`, which would reach
   * `ipcRenderer`.
   */
  onChanged: (callback: () => void) => () => void
  /** The active language; the renderer reads it with `readLanguage`. */
  language: () => Promise<unknown>
  /** Subscribes to `setup:language-changed` (answered like `language`); the returned function unsubscribes. */
  onLanguageChanged: (callback: (raw: unknown) => void) => () => void
  /** Opens the languages folder; the answer is `''` or the reason it failed (`readFolderReply`). */
  openLanguagesFolder: () => Promise<unknown>
  /** The rules tab's project picker (`SETUP_CHANNELS.rulesFolders`); the answer is a `RuleFolder[]`. */
  rulesFolders: () => Promise<unknown>
  /** Opens main's folder dialog (`SETUP_CHANNELS.rulesPickFolder`); the answer is a `PickFolderReply`. */
  pickRulesFolder: () => Promise<unknown>
  /** The rules of a project folder (`SETUP_CHANNELS.rulesLoad`); the answer is a `RulesLoadReply`. */
  loadRules: (folder: string) => Promise<unknown>
  /** One change of one rule (`SETUP_CHANNELS.rulesEdit`, a `RuleEditRequest`); the answer is a `RulesEditReply`. */
  editRule: (folder: string, edit: unknown) => Promise<unknown>
  /** Opens a project's settings file (`SETUP_CHANNELS.rulesOpenFile`, an `OpenRulesFileRequest`); the answer is an `OpenRulesFileReply`. */
  openRulesFile: (request: unknown) => Promise<unknown>
  /** The view the window was opened on (`SETUP_CHANNELS.view`); the renderer reads it with `readSetupView`. */
  view: () => Promise<unknown>
  /** Tells main which tab the page shows (`SETUP_CHANNELS.tab`), so it sizes the window for it. */
  showTab: (tab: unknown) => Promise<unknown>
  /**
   * Subscribes to `setup:show-view` (main opened the window on a tab, maybe with a folder; read with
   * `readSetupView`); the returned function unsubscribes.
   */
  onShowView: (callback: (raw: unknown) => void) => () => void
}
