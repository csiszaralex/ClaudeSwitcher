/** A raw record from the `~/.claude/sessions/<pid>.json` file. An undocumented format. */
export interface SessionRecord {
  pid: number
  sessionId: string
  cwd: string
  startedAt: number
  procStart?: string | undefined
  entrypoint?: string | undefined
  name?: string | undefined
  bridgeSessionId?: string | null | undefined
  /**
   * The session's state according to Claude Code (2.1.296+, measured: `idle`, `busy`, `waiting`).
   * Undocumented, so it is kept as raw text: an unknown new value must not drop anything; a
   * consumer reacts only to the values it knows.
   */
  status?: string | undefined
  /** What it waits for (`permission prompt`, `INPUT_NEEDED`) when `status === 'waiting'`; otherwise `null` or absent. */
  waitingFor?: string | null | undefined
  /** When `status` last changed (epoch ms). */
  statusUpdatedAt?: number | undefined
  /**
   * The named pipe other sessions send their cross-session messages to, as raw text, for example
   * `\\.\pipe\LOCAL\cc-msg-<32 hex>`. A message that arrives names its sender by this pipe
   * (`cross-session.ts`), so it links a recipient to the session that prompted it.
   */
  messagingSocketPath?: string | undefined
  /**
   * The version of the Claude Code that runs the session, as raw text (measured: `"2.1.259"` and
   * `"2.1.301"`, `docs/design.md` "The live session registry"). Read for diagnostics only.
   */
  version?: string | undefined
}

/** A raw record from the `~/.claude/ide/<port>.lock` file. An undocumented format. */
export interface IdeLock {
  port: number
  pid: number
  workspaceFolders: string[]
  ideName?: string | undefined
  /**
   * The lock file's last write (epoch ms, the file's `mtimeMs`), when the scanner could read it.
   * It does not come from the file's content: the lock stores no time. It shows when the pid has
   * since been reused by a process started later (see `lockPredatesProcess`).
   */
  mtimeMs?: number | undefined
}

export type SessionStatus = 'waiting' | 'working' | 'idle'

/** A usage limit the account hit, as the transcript reports it (`usage-limit.ts` `usageLimitOf`). */
export interface UsageLimit {
  /** The raw `rateLimitType` (`USAGE_LIMIT_KIND` names the known ones); absent when the record has none. */
  kind?: string | undefined
  /** When the limit resets (epoch ms); absent when the record has no valid time. */
  resetsAt?: number | undefined
}

/** One window of the plan usage a report gives (`PlanUsage`). */
export interface PlanUsageWindow {
  /** How much of the window is used, in percent, as reported; never negative. */
  usedPercentage: number
  /** When the window resets (epoch ms). */
  resetsAt: number
}

/**
 * The account's plan usage from the latest report that carried one: a terminal session's statusLine
 * (`plan-usage.ts` `planUsageOf`) or Claude Code's `/usage` (`usage-command.ts`
 * `planUsageOfCommand`). Each window is absent when that report did not give it in a
 * usable form; at least one is present.
 */
export interface PlanUsage {
  /** The 5-hour window. */
  fiveHour?: PlanUsageWindow | undefined
  /** The weekly window over all models. */
  sevenDay?: PlanUsageWindow | undefined
  /** When the daemon received the report (epoch ms). */
  reportedAt: number
}

/** The plan usage the daemon holds, with how long it counts as fresh. */
export interface HeldPlanUsage extends PlanUsage {
  /** How long after `reportedAt` the usage counts as stale, in ms: it follows how often the daemon asks. */
  staleAfterMs: number
}

export interface SessionActivity {
  lastAssistantText?: string | undefined
  runningTool?: string | undefined
  /** In short, what the running tool works on (command, pattern, file name…); see `toolDetail`. */
  toolDetail?: string | undefined
  lastEventAt?: number | undefined
  /**
   * The usage limit that ended the session's last turn: set by Claude Code's synthetic limit record,
   * cleared by any later user record or non-error assistant record (`readActivityFromLines`).
   */
  usageLimit?: UsageLimit | undefined
  /**
   * `true` when an API error ended the session's last turn (no connection, an overloaded server, a
   * failed login): Claude Code's synthetic error record that is no usage limit. Cleared as
   * `usageLimit` is. The record's text is `lastAssistantText`.
   */
  apiError?: true | undefined
  /**
   * The title the session's tab shows in the VS Code extension: the latest custom title, else the
   * latest AI title (`tab-title.ts`), from the transcript tail. Absent while the tail has no title
   * record.
   */
  tabTitle?: string | undefined
  /**
   * The sessions this session works for now: one entry per sender of a cross-session message that
   * is still pending, from its arrival until the end of the turn that handles it
   * (`cross-session.ts`). Absent when there is none.
   */
  promptedBy?: PromptSender[] | undefined
  /**
   * When the user last sent the session a prompt of his own (epoch ms, the record's `timestamp`;
   * `conversation.ts` `isOwnPrompt`: not a cross-session message, a tool result or a slash command),
   * from the transcript tail. Absent while the tail holds none: a turn can outgrow the tail.
   */
  lastOwnPromptAt?: number | undefined
  /**
   * When the session wrote its last answer to the user's own prompt (epoch ms, the record's
   * `timestamp`), while a message of another session has started a turn since and the user has sent
   * no prompt (`buried-answer.ts`). Whether the user has read it is not known here. Unlike the
   * others not from the tail but from the records of the whole process (`transcript.ts`
   * `readProcessRecords`), so the daemon's transcript reader adds it.
   */
  buriedAnswerAt?: number | undefined
  /**
   * When the latest `user` or `assistant` record of the transcript tail was written (epoch ms, its
   * `timestamp`). Every turn writes such records (the prompt, a tool result, each answer), and a
   * title, `system` or `last-prompt` record is none, so this moves only with a turn, unlike
   * `lastEventAt`. A record without a parseable `timestamp` does not count. Absent while the tail
   * holds none.
   */
  lastTurnAt?: number | undefined
  /**
   * `true` when the record `lastTurnAt` names ends a turn (`cross-session.ts` `isTurnEnd`: an
   * `assistant` record with `stop_reason: "end_turn"`, or a synthetic one such as the usage limit
   * record); absent when it does not (a `tool_use` answer, a prompt, a tool result, an interruption)
   * and while `lastTurnAt` is absent.
   */
  lastTurnEnded?: true | undefined
  /**
   * The model of the session's main agent, raw (`message.model`, for example `claude-opus-5-5`): the
   * latest `assistant` record of the transcript tail that is neither synthetic nor a subagent's
   * (`agent-settings.ts` `agentSettingsOf`). Absent while the tail holds none.
   */
  model?: string | undefined
  /**
   * The thinking level of the session's main agent, raw (the record's `effort`, for example
   * `medium`), from the same record as `model`. Absent when that record has none.
   */
  effort?: string | undefined
}

/** The sender of a cross-session message, as the recipient's transcript names it (`cross-session.ts`). */
export interface PromptSender {
  /**
   * The sender's pipe without the `uds:` prefix of the message, so it equals the sender's registry
   * `messagingSocketPath` (`SessionRecord`).
   */
  pipe: string
  /** The name the message gave for its sender; absent when it gave none. */
  name?: string | undefined
}

/** An active subagent as the UI gets it: what the session's background worker is doing now. */
export interface SubagentView {
  agentId: string
  agentType?: string | undefined
  description?: string | undefined
  runningTool?: string | undefined
  toolDetail?: string | undefined
  /** The last write of the subagent's transcript (ms). */
  updatedAt: number
}

/**
 * What runs a background task (`background-tasks.ts`): a `Bash` or a `PowerShell` command (started
 * with `run_in_background`, or moved to the background by Claude Code), or an async subagent.
 */
export type BackgroundTaskKind = 'bash' | 'powershell' | 'agent'

/**
 * A background task of the session's current Claude Code process that has not ended, as the
 * transcript tells it (`background-tasks.ts` `createTaskTracker`). Display only.
 */
export interface BackgroundTaskView {
  /** The task's id: the `backgroundTaskId` of a command, the `agentId` of a subagent. The notices name it. */
  taskId: string
  kind: BackgroundTaskKind
  /**
   * A command's `tool_use` `input.command`, a subagent's `description`, at most
   * `TASK_COMMAND_MAX` characters (`commandCut` when it was longer).
   */
  command: string
  /** `true` when `command` was cut at `TASK_COMMAND_MAX`; absent when it is whole. */
  commandCut?: true | undefined
  /**
   * When the task started (epoch ms): the `timestamp` of its start record, the `tool_result`. For a
   * `moved` task that is the move, not the command's start.
   */
  startedAt: number
  /**
   * `true` when Claude Code moved a running foreground call to the background (after its timeout,
   * by the user, or to deliver a message) instead of starting it there; absent otherwise. Its
   * process was created long before `startedAt`, so the app cannot match it and does not offer to
   * stop it.
   */
  moved?: true | undefined
  /**
   * The file Claude Code writes a command's output to, as the start's result names it
   * (`toolUseResult.backgroundOutputPath`, else the last path in its text). Absent for a subagent (its `.output` is no log) and
   * when the result named none.
   */
  outputFile?: string | undefined
}

export interface LiveSession {
  record: SessionRecord
  window?: IdeLock | undefined
}

/** What the daemon sends to the UI. */
export interface SessionView {
  sessionId: string
  name: string
  cwd: string
  status: SessionStatus
  activity: SessionActivity
  /**
   * The session's own process id, the registry record's `pid` (the `claude` process). The jump to a
   * terminal session walks up from it to the window that shows the terminal. The daemon always fills
   * it; it is optional, like `windowPid`, so a view built elsewhere need not invent one.
   */
  pid?: number | undefined
  windowPid?: number | undefined
  workspaceFolder?: string | undefined
  bridgeSessionId?: string | null | undefined
  /**
   * Where the session was started according to the registry (`claude-vscode`, `cli`, …), as raw
   * text. Tab focus uses it to tell whether the session runs in the VS Code extension: for a CLI
   * session the extension's URI would open a NEW tab.
   */
  entrypoint?: string | undefined
  /**
   * The registry's `messagingSocketPath` (`SessionRecord`), raw. Another session's
   * `activity.promptedBy` names this session by it while it works on this session's message.
   */
  messagingSocketPath?: string | undefined
  waitingSince?: number | undefined
  /**
   * What the registry says the session waits for (`SessionRecord.waitingFor`, raw), only while that
   * wait counts. The desktop shows `INPUT_NEEDED` (`elicitation.ts`) as a choice.
   */
  waitingFor?: string | undefined
  notificationText?: string | undefined
  /**
   * The tool of a request the app decided, while the session's own prompt still waits for that
   * decision: Claude Code did not take the app's (daemon `ack-watch.ts`). Measured on an MCP tool
   * whose server asks for the user's own yes (`anthropic/requiresUserInteraction`): a hook cannot
   * answer that prompt. Absent once the prompt is gone.
   */
  untakenTool?: string | undefined
  /**
   * The time of the session's last `Stop` event (ms), as long as it has shown no new activity since
   * (PreToolUse, PermissionRequest, a waiting Notification, a running tool in the snapshot). It
   * shows that the session "just finished"; `status` itself is `idle` then too. Absent while a
   * subagent is active: background work goes on after the main turn's Stop, and a working subagent
   * (a running tool or an open turn, `subagent.ts` `subagentWorking`) clears it as well.
   */
  stoppedAt?: number | undefined
  /**
   * The session's active subagents, most recently written first; present only when there is one.
   * Active: it is not finished (`subagent.ts` `subagentFinished`: a resumed subagent is not), and its
   * transcript was written within `SUBAGENT_STALE_MS`. Display only.
   */
  subagents?: SubagentView[] | undefined
  /**
   * The background tasks of the session's current process that still run, by `startedAt`, then
   * `taskId`; present only when one runs. They change neither `status` nor `stoppedAt`: a session
   * whose dev server runs is idle, and its finish stays. Display only.
   */
  backgroundTasks?: BackgroundTaskView[] | undefined
}
