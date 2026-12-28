import type { UserDecision } from '@claudeswitcher/core'
import type { TodoState } from '../shared/excluded-sessions.js'

/**
 * The API exposed to the renderer, in a single declaration. The preload's `api` object implements
 * it, and it is the type of the renderer's `window.claudeswitcher` (see `renderer/window-api.ts`).
 * It lives in its own file because the preload imports the `electron` module, whose types would
 * pull the Node types into the renderer's type check. Whatever returns `unknown`, the renderer
 * reads with a check.
 */
export interface ClaudeSwitcherApi {
  /** The daemon's state; the renderer reads it with `sanitizeState`. */
  state: () => Promise<unknown>
  /**
   * Subscribes to the main process's push of every changed daemon state (answered like `state`);
   * the returned function unsubscribes. As with `onShown`, the callback gets only the payload.
   */
  onStateChanged: (callback: (raw: unknown) => void) => () => void
  /**
   * Subscribes to the daemon's heartbeat, the time of its latest successful scan; the renderer
   * reads it with `readTickAt`. The returned function unsubscribes.
   */
  onStateTick: (callback: (raw: unknown) => void) => () => void
  /**
   * Subscribes to the main process's push of the daemon going down (`false`) or coming back
   * (`true`); the renderer reads only a boolean. The returned function unsubscribes.
   */
  onDaemonConnection: (callback: (raw: unknown) => void) => () => void
  /**
   * The finishes the user has seen (`seenFinishesReply`); the renderer reads them with
   * `readSeenFinishes`.
   */
  finishesSeen: () => Promise<unknown>
  /** Clears the ✓ of the session's finish; answers like `finishesSeen`. */
  clearFinish: (sessionId: string) => Promise<unknown>
  /** Counts the session's finish as seen (its peek opened); answers like `finishesSeen`. */
  seeFinish: (sessionId: string) => Promise<unknown>
  /**
   * The sessions moved out of the list, the ones that came back because they started running or
   * because their time passed, the to-do marks, and the weekly reset; the renderer reads them with
   * `readExcludedSessions`.
   */
  excludedSessions: () => Promise<unknown>
  /** Moves the session out of the list (`true`) or brings it back (`false`); answers like `excludedSessions`. */
  setExcluded: (sessionId: string, excluded: boolean) => Promise<unknown>
  /** Excludes the session until `until` (epoch ms), or sets a new time; answers like `excludedSessions`. */
  setExcludedUntil: (sessionId: string, until: number) => Promise<unknown>
  /** Ends the due mark of the session; answers like `excludedSessions`. */
  clearDue: (sessionId: string) => Promise<unknown>
  /** Sets the session's to-do mark (`TodoState`); answers like `excludedSessions`. */
  setTodo: (sessionId: string, state: TodoState) => Promise<unknown>
  /** Mutes the session (`true`) or takes the mute off; answers like `excludedSessions`. */
  setMuted: (sessionId: string, muted: boolean) => Promise<unknown>
  /**
   * Subscribes to the main process's push of the excluded sessions (answered like
   * `excludedSessions`); the returned function unsubscribes. As with `onShown`, the callback gets
   * only the payload.
   */
  onExcludedChanged: (callback: (raw: unknown) => void) => () => void
  /**
   * The sessions in the auto-accept mode and their counts, and the app rules' counts with their last
   * rule; the renderer reads them with `readAutoAccept`.
   */
  autoAccept: () => Promise<unknown>
  /** Turns the auto-accept mode on (`true`) or off (`false`) for the session; answers like `autoAccept`. */
  setAutoAccept: (sessionId: string, on: boolean) => Promise<unknown>
  /**
   * Subscribes to the main process's push of the auto-accept sessions (answered like `autoAccept`);
   * the returned function unsubscribes. As with `onShown`, the callback gets only the payload.
   */
  onAutoAcceptChanged: (callback: (raw: unknown) => void) => () => void
  /** Jumps to the session's window; false when none came to the front, and the overlay then stays open. */
  focusSession: (sessionId: string) => Promise<boolean>
  /** Opens the setup window on its settings tab (Ctrl+,). */
  openSettings: () => Promise<void>
  /** Opens the setup window on the rules tab, on the project of the session (R, the panel's "Szabályok…"); the folder is main's, from the session. */
  openRules: (sessionId: string) => Promise<void>
  /**
   * The session's recent conversation; the main process gives a `ConversationReply`, the renderer
   * reads it with a check (`readConversationReply`).
   */
  conversation: (sessionId: string) => Promise<unknown>
  /**
   * The last lines of a background task's output (the details view); the main process gives a
   * `TaskOutputReply`, the renderer reads it with a check (`readTaskOutputReply`).
   */
  taskOutput: (sessionId: string, taskId: string) => Promise<unknown>
  /**
   * Stops a background task's processes, after the user confirmed it in the details view; the main
   * process gives a `TaskStopReply`, the renderer reads it with a check (`readTaskStopReply`).
   */
  stopTask: (sessionId: string, taskId: string) => Promise<unknown>
  hide: () => Promise<void>
  /** The main process gives the reply as a `DecideResult`; the renderer reads it with a check. */
  decide: (id: string, decision: UserDecision) => Promise<unknown>
  /** Opens a `link` request's link in the browser, by the request's id. Answers like `decide`; it decides nothing. */
  openLink: (requestId: string) => Promise<unknown>
  /**
   * "Itt mindig": saves `rules` as app rules of the request's session's project and allows the
   * request. No folder: the main process takes it from the session. Answers like `decide`.
   */
  allowWithAppRule: (requestId: string, rules: string[]) => Promise<unknown>
  /** The main process gives `{ hideAfterLastDecision }`; the renderer reads it with a check (`readOverlaySettings`). */
  settings: () => Promise<unknown>
  /** The line about an outdated or missing integration, or `undefined`; the renderer reads it with a check (`readIntegrationNotice`). */
  integrationNotice: () => Promise<unknown>
  /** The main process gives this app's version as a string; the renderer reads it with a check (`readAppVersion`). */
  appVersion: () => Promise<unknown>
  /** The active language; the renderer reads it with a check (`readLanguage`). */
  language: () => Promise<unknown>
  /**
   * Subscribes to the main process's push of a new active language (answered like `language`); the
   * returned function unsubscribes. As with `onShown`, the callback gets only the payload.
   */
  onLanguageChanged: (callback: (raw: unknown) => void) => () => void
  /**
   * Subscribes to the overlay's appearance; the returned function unsubscribes. The renderer gets
   * only its own callback, not the `IpcRendererEvent`: through that `ipcRenderer` would be reachable.
   * The callback gets the session id the main process asked to select (a clicked notification), or
   * `undefined`; the preload passes it on only if it is a string.
   */
  onShown: (callback: (preferredSessionId: string | undefined) => void) => () => void
}
