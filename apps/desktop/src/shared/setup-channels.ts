/**
 * The setup window's IPC channels: the main process handles the requests and sends `changed` and
 * `captured`, the setup preload (`preload/setup.ts`) invokes and listens. Import-free: the preload
 * bundles this module, and the overlay preload must never import it (a chunk shared by the two
 * preloads would not load in a sandboxed preload).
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
} as const

/** The reply to `install`, `uninstall` and `statusLine`. */
export interface InstallReply {
  ok: boolean
  message: string
}
