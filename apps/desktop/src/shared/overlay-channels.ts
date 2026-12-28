import type { ConversationEntry } from '@claudeswitcher/core'

/**
 * The overlay's IPC channels: the main process handles the requests and sends `shown` and the
 * pushes, the overlay preload (`preload/index.ts`) invokes and listens. Only a type import here: the
 * preload bundles this module, and the setup preload must never import it (a chunk shared by the
 * two preloads would not load in a sandboxed preload).
 */
export const OVERLAY_CHANNELS = {
  /**
   * The daemon's current state (main `state-relay.ts` `StateSource`), a `DaemonState`; the
   * renderer reads it with a check (`sanitizeState`).
   */
  state: 'daemon:state',
  /**
   * Pushed by the main process with every changed daemon state, whether the overlay shows or not
   * (`state-relay.ts` `createStateRelay`), as `state` answers. The daemon never pushes an unchanged
   * state again.
   */
  stateChanged: 'daemon:state-changed',
  /**
   * The daemon's heartbeat: the time (epoch ms) of its latest successful scan, pushed after every
   * scan while the overlay shows and once right before every `shown` (`createStateRelay`). The
   * renderer reads it with a check (`readTickAt`).
   */
  stateTick: 'daemon:state-tick',
  /**
   * Pushed by the main process whenever the daemon goes down (`false`: its host process was lost),
   * comes back (`true`: a restarted host scanned once) or stays down for good (`'stopped'`: the
   * restarts ran out), `main/daemon-client.ts` `onConnection`; `'stopped'` once more before every
   * `shown` while it lasts. The payload: `shared/daemon-connection.ts`, which the renderer reads it
   * with (`readDaemonConnection`). While the daemon is down, `state` rejects, so a page loaded then
   * stays disconnected until a state arrives.
   */
  daemonConnection: 'daemon:connection',
  /**
   * The finishes the user has seen (main `index.ts` `finishesSeen`), as `seenFinishesReply` gives
   * them; the renderer reads them with a check (`readSeenFinishes`).
   */
  finishesSeen: 'session:finishes-seen',
  /**
   * Clears the ✓ of a session's finish (Delete or Backspace on its row, `shared/session-finished.ts`
   * `clearFinish`); the argument is the session id. Answers like `finishesSeen`, so the list
   * redraws at once.
   */
  clearFinish: 'session:clear-finish',
  /**
   * The user opened the session's peek (Space): its finish counts as seen, as a jump does
   * (`shared/session-finished.ts` `acknowledgeFinish`); the argument is the session id. Answers like
   * `finishesSeen`, so the ✓ turns blue at once.
   */
  seeFinish: 'session:see-finish',
  /**
   * The sessions the user moved out of the list, the ones that came back because they started
   * running or because their time passed, the to-do marks, and the weekly reset (main
   * `excluded-sessions.ts`), as a `shared/excluded-sessions.ts` `ExcludedReply`; the renderer reads
   * it with a check (`readExcludedSessions`).
   */
  excludedSessions: 'session:excluded',
  /**
   * Moves a session out of the list or brings it back (Delete or Backspace on its row, once it
   * shows no ✓ and no due mark, `renderer/list-cleanup.ts` `doneKeyAction`). The arguments are the
   * session id and `true` to exclude, `false` to bring back; the direction is explicit, so a key
   * pressed twice before the reply does the same thing twice. Answers like `excludedSessions`.
   */
  setExcluded: 'session:set-excluded',
  /**
   * Excludes a session until a time, or sets a new time for an excluded one (Shift+Delete or
   * Shift+Backspace on its row, then the time bar). The arguments are the session id and the time
   * (epoch ms), which the main process refuses unless it is a finite number in the future
   * (`excludeUntil`). Answers like `excludedSessions`.
   */
  setExcludedUntil: 'session:set-excluded-until',
  /**
   * Ends the due mark of a session whose exclusion time passed (Delete or Backspace on its row);
   * the argument is the session id. Answers like `excludedSessions`.
   */
  clearDue: 'session:clear-due',
  /**
   * Sets a session's to-do mark (T on its row): the arguments are the session id and the state
   * (`shared/excluded-sessions.ts` `TodoState`: `none`, `once` or `sticky`); the state is explicit,
   * so a key pressed twice before the reply sets the same again. The main process checks both
   * (`setTodo`). Answers like `excludedSessions`.
   */
  setTodo: 'session:set-todo',
  /**
   * Mutes a session or takes the mute off (N on its row): the arguments are the session id and
   * `muted`, explicit as `setTodo`'s state. The main process checks both (`setMuted`). Answers like
   * `excludedSessions`.
   */
  setMuted: 'session:set-muted',
  /**
   * Pushed by the main process whenever the excluded, the returned, the due or the to-do sessions
   * change without a request of the overlay (a session that came back because it started running or
   * because its time passed, a mark the first jump or a new prompt ended, a session gone), with the
   * same reply as
   * `excludedSessions`.
   */
  excludedChanged: 'session:excluded-changed',
  /**
   * The sessions in the auto-accept mode and their counts (main `auto-accept.ts`), and the ones an
   * app rule allowed for, with that count and the last rule (main `allow-count.ts`), as an array of
   * `AutoAcceptEntry`; the renderer reads it with a check (`readAutoAccept`).
   */
  autoAccept: 'session:auto-accept',
  /**
   * Turns the auto-accept mode on or off for a session (on: the Shift+A hold on its row; off: one
   * Shift+A press). The arguments are the session id and `true` for on, `false` for off; the
   * direction is explicit, as for `setExcluded`. Answers like `autoAccept`.
   */
  setAutoAccept: 'session:set-auto-accept',
  /**
   * Pushed by the main process whenever the sessions in the auto-accept mode, the app rules' counts
   * or their rule change (a request allowed by the mode or by an app rule while the overlay shows,
   * a count set back to 0, a session gone), with the same array as
   * `autoAccept`.
   */
  autoAcceptChanged: 'session:auto-accept-changed',
  decide: 'decision:decide',
  /**
   * "Itt mindig" on the decision panel: saves app rules for the request's session's project and
   * allows the request (main `app-rule-allow.ts`). The one argument is an `AllowWithAppRulePayload`,
   * read strictly (`readAllowWithAppRule`); the folder is not in it: main takes it from the session's
   * registry `cwd`. Answers like `decide` (`DecideOutcome`).
   */
  allowWithAppRule: 'decision:allow-with-app-rule',
  /**
   * Opens the link of a held `link` request in the browser and hides the overlay (main
   * `link-request.ts` `openLinkHandler`). The one argument is the request's id: main reads the link
   * from the daemon's mirror and checks it again, so the renderer sends no address. Answers like
   * `decide` (`DecideOutcome`); it decides nothing.
   */
  openLink: 'decision:open-link',
  /** Jumps to a session's window. It hands the session's held `link` and `form` requests over first (`handOverElicitations`). */
  focusSession: 'session:focus',
  /**
   * Ctrl+, in the overlay: opens the setup window on its settings tab, as the tray's "Beállítások"
   * item does (main `setupWindow.open({ showAll: true, tab: 'settings' })`). No argument.
   */
  openSettings: 'overlay:open-settings',
  /**
   * R on a row, and the decision panel's "Szabályok…": opens the setup window on the rules tab, on
   * the project of a session. The one argument is the session id (a non-empty string, at most
   * `MAX_OPEN_RULES_ID_LENGTH` characters in main `overlay-open.ts` `readSessionId`); main takes the
   * folder from that session's registry `cwd` in the daemon's mirror, so the renderer sends no path.
   * An unknown session or a `cwd` without a project opens the tab without a folder.
   */
  openRules: 'overlay:open-rules',
  /**
   * A session's recent conversation for the peek (main `conversation-reader.ts`), as a
   * `ConversationReply`; the renderer reads it with a check (`readConversationReply`).
   */
  conversation: 'session:conversation',
  /**
   * The last lines of a running background task's output for the details view (main
   * `task-output.ts` `createTaskOutputReader`), as a `TaskOutputReply`; the renderer reads it with a
   * check (`renderer/background-tasks.ts` `readTaskOutputReply`). The arguments are the session id
   * and the task id, each read strictly (main `overlay-open.ts` `readSessionId`); main takes the
   * file from the task in the daemon's mirror, so the renderer sends no path.
   */
  taskOutput: 'session:task-output',
  /**
   * Stops a running background Bash task's processes, after the user confirmed it in the details
   * view (main `task-stop.ts` `stopBackgroundTask`), as a `TaskStopReply`; the renderer reads it
   * with a check (`renderer/background-tasks.ts` `readTaskStopReply`). The arguments are the
   * session id and the task id, each read strictly (main `overlay-open.ts` `readSessionId`); main
   * finds the process from the task in the daemon's mirror, so the renderer names no process.
   */
  stopTask: 'session:stop-task',
  hide: 'overlay:hide',
  settings: 'settings:get',
  /**
   * The overlay's line about a Claude Code integration that keeps requests away (main
   * `claude-integration.ts` `overlayIntegrationNotice`), or `undefined`; the renderer reads it with a
   * check (`readIntegrationNotice`).
   */
  integrationNotice: 'integration:notice',
  /** This app's version (main `app.getVersion()`); the renderer reads it with a check (`readAppVersion`). */
  appVersion: 'app:version',
  /** The active language (`shared/i18n.ts` `Language`); the renderer reads it with a check (`readLanguage`). */
  language: 'i18n:language',
  /** Pushed by the main process with the new language when the active one changed, as `language` answers. */
  languageChanged: 'i18n:language-changed',
  /**
   * Pushed by the main process when the overlay window is shown. The optional argument is the
   * session id to select (a clicked notification); the renderer reads it with a check.
   */
  shown: 'overlay:shown',
} as const

/**
 * The reply to `decide`, which the renderer reads with a check: allowed, or refused with the reason
 * to show. The desktop's own shape: the daemon's `DecideResult` fits it, and whatever more it
 * carries stays out of the guards that read it (`daemon-host/protocol.ts` `readDecideResult`,
 * `renderer/decision-actions.ts` `readDecideResult`).
 */
export type DecideOutcome = { ok: true } | { ok: false; reason: string }

/** The argument of `allowWithAppRule`: the pending request's id and the rules to save, each in `formatRule` form. */
export interface AllowWithAppRulePayload {
  requestId: string
  rules: string[]
}

/**
 * The reply to `conversation`. `version` changes whenever the transcript does (its size and last
 * write), so the renderer can skip an unchanged reply. `unknown-session`: no live session has the
 * id; `missing`: the session has no transcript yet; `unreadable`: reading it failed.
 */
export type ConversationReply =
  | { ok: true; version: string; entries: ConversationEntry[] }
  | { ok: false; reason: 'unknown-session' | 'missing' | 'unreadable' }

/**
 * Why `taskOutput` gives no lines. `unknown-session`: no live session has the id; `unknown-task`:
 * the task id is malformed; `ended-unread`: the session no longer lists the task and main never
 * read its output, so it has no path to read (the view asks only for tasks it showed, which came
 * from the same mirror, so such a task ended before its output was opened); `no-output`: the task
 * has no output file main may read (a subagent, a task whose start named none, or a path outside
 * the measured layout); `missing`: the file is not there; `empty`: it holds no line yet;
 * `unreadable`: reading it failed.
 */
export const TASK_OUTPUT_REFUSALS = ['unknown-session', 'unknown-task', 'ended-unread', 'no-output', 'missing', 'empty', 'unreadable'] as const

export type TaskOutputRefusal = (typeof TASK_OUTPUT_REFUSALS)[number]

/**
 * The reply to `taskOutput`. `version` changes whenever the file does (its size and last write), so
 * the renderer can skip an unchanged reply. `lines`: the last lines, oldest first; `cut`: the file
 * holds more than the lines shown.
 */
export type TaskOutputReply = { ok: true; version: string; lines: string[]; cut: boolean } | { ok: false; reason: TaskOutputRefusal }

/**
 * Why `stopTask` stopped nothing (main `task-stop.ts`). `unknown-session`: no live session with a
 * process has the id; `unknown-task`: the session lists no such task; `not-stoppable`: not a Bash
 * task (a PowerShell task or a subagent), a task Claude Code moved to the background itself
 * (`BackgroundTaskView.moved`), or its process tree holds this app's own process;
 * `command-cut`: its command was cut, so it cannot be matched exactly; `query-failed`: the process
 * query or the process list failed; `not-found`: no process matched; `ambiguous`: more than one
 * did; `changed`: the matched process is gone or another process took its pid; `stop-failed`: the
 * matched process could not be stopped (or the reply could not be read).
 */
export const TASK_STOP_REFUSALS = [
  'unknown-session',
  'unknown-task',
  'not-stoppable',
  'command-cut',
  'query-failed',
  'not-found',
  'ambiguous',
  'changed',
  'stop-failed',
] as const

export type TaskStopRefusal = (typeof TASK_STOP_REFUSALS)[number]

/** The reply to `stopTask`. `processes`: how many processes of the task's tree are stopped or already gone. */
export type TaskStopReply = { ok: true; processes: number } | { ok: false; reason: TaskStopRefusal }
