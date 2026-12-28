import type { BackgroundTaskView, HeldPlanUsage, PlanUsageWindow, SessionView, SubagentView } from '@claudeswitcher/core'
import type { DaemonState, PendingDecisionView } from '@claudeswitcher/daemon'
import { isDecisionKind, isFormField, isRecord } from '@claudeswitcher/core/browser'

function isQuestion(value: unknown): boolean {
  if (!isRecord(value)) return false
  const options = value['options']
  return (
    typeof value['question'] === 'string' &&
    typeof value['multiSelect'] === 'boolean' &&
    Array.isArray(options) &&
    options.every((option: unknown) => isRecord(option) && typeof option['label'] === 'string')
  )
}

/** The link of a `link` request (core `elicitation.ts` `RequestLink`). */
function isLink(value: unknown): boolean {
  return isRecord(value) && typeof value['url'] === 'string' && typeof value['host'] === 'string'
}

/**
 * A pending decision from the daemon. Only what the panel can safely display gets through: a bad
 * element silently drops out here instead of throwing at render time, where an ErrorBoundary would
 * replace the panel or the whole overlay with an error text.
 */
function isDecision(value: unknown): value is PendingDecisionView {
  if (!isRecord(value)) return false
  const questions = value['questions']
  const rules = value['suggestedRules']
  return (
    typeof value['id'] === 'string' &&
    typeof value['sessionId'] === 'string' &&
    typeof value['toolName'] === 'string' &&
    typeof value['summary'] === 'string' &&
    // Optional in `PermissionRequestInfo`: absent when the tool gives no description. If present it
    // must be a string, the panel renders it as one.
    optionalString(value['description']) &&
    // `cwd` is always a string from the daemon ('' when the body had none): the panel shows it and
    // `buildRows` takes the name of a row without a session from it.
    typeof value['cwd'] === 'string' &&
    // Optional: the raw `permission_mode`, shown by the panel when it is not `default`.
    optionalString(value['permissionMode']) &&
    typeof value['released'] === 'boolean' &&
    // Required: from it the panel decides whether to offer allowing. A missing flag must not count as readable.
    typeof value['readable'] === 'boolean' &&
    // Optional: only the session's own prompt can allow it.
    (value['promptOnly'] === undefined || value['promptOnly'] === true) &&
    isDecisionKind(value['kind']) &&
    // Required for a `link`: the panel names its host, and opens it by the request's id (main `link-request.ts`).
    (value['kind'] !== 'link' || isLink(value['link'])) &&
    // Required for a `form`: without its fields there is nothing to fill in.
    (value['kind'] !== 'form' || (Array.isArray(value['fields']) && value['fields'].every(isFormField))) &&
    Array.isArray(questions) &&
    questions.every(isQuestion) &&
    Array.isArray(rules) &&
    rules.every((rule: unknown) => isRecord(rule) && typeof rule['toolName'] === 'string')
  )
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

/**
 * An active subagent from the daemon. Strict: a field of the wrong type would write `[object Object]`
 * or a number into the row text, and a missing required field (`agentId`, `updatedAt`) signals a
 * bad shape. As with the other fields: the bad session drops out, the render does not throw.
 */
function isSubagent(value: unknown): value is SubagentView {
  return (
    isRecord(value) &&
    typeof value['agentId'] === 'string' &&
    typeof value['updatedAt'] === 'number' &&
    optionalString(value['agentType']) &&
    optionalString(value['description']) &&
    optionalString(value['runningTool']) &&
    optionalString(value['toolDetail'])
  )
}

/**
 * A running background task from the daemon (`SessionView.backgroundTasks`). Strict, as a subagent:
 * the tag counts the list, and the details view shows the kind, the command and the run time, so a
 * field of the wrong type drops the session instead of throwing at render time.
 */
function isBackgroundTask(value: unknown): value is BackgroundTaskView {
  if (!isRecord(value)) return false
  const kind = value['kind']
  return (
    typeof value['taskId'] === 'string' &&
    (kind === 'bash' || kind === 'powershell' || kind === 'agent') &&
    typeof value['command'] === 'string' &&
    (value['commandCut'] === undefined || value['commandCut'] === true) &&
    isFiniteNumber(value['startedAt']) &&
    (value['moved'] === undefined || value['moved'] === true) &&
    optionalString(value['outputFile'])
  )
}

/**
 * Whether a session's `activity.promptedBy` is absent or a list of senders the links can read: a
 * string `pipe` and, if present, a string `name`. A bad one drops the session, like a bad subagent.
 */
function hasValidSenders(activity: unknown): boolean {
  const senders = isRecord(activity) ? activity['promptedBy'] : undefined
  return (
    senders === undefined ||
    (Array.isArray(senders) &&
      senders.every((sender: unknown) => isRecord(sender) && typeof sender['pipe'] === 'string' && optionalString(sender['name'])))
  )
}

/**
 * Whether a session's `activity.model` and `activity.effort` are absent or strings: the source line
 * shows them as text (`agent-label.ts` `agentLabel`). A bad one drops the session, like a bad sender.
 */
function hasValidAgent(activity: unknown): boolean {
  return !isRecord(activity) || (optionalString(activity['model']) && optionalString(activity['effort']))
}

/** Whether a session's `activity.buriedAnswerAt` is absent or a finite number: the list sorts by it. A bad one drops the session. */
function hasValidAnswer(activity: unknown): boolean {
  return !isRecord(activity) || activity['buriedAnswerAt'] === undefined || isFiniteNumber(activity['buriedAnswerAt'])
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** A window of the plan usage, or `undefined` unless both numbers are finite (the daemon checked the range). */
function readUsageWindow(value: unknown): PlanUsageWindow | undefined {
  if (!isRecord(value)) return undefined
  const { usedPercentage, resetsAt } = value
  return isFiniteNumber(usedPercentage) && isFiniteNumber(resetsAt) ? { usedPercentage, resetsAt } : undefined
}

/**
 * The state's plan usage (`DaemonState.usage`), checked: a finite `reportedAt` and `staleAfterMs`, and the windows that
 * read (`readUsageWindow`). `undefined` when it is absent or malformed, or has no window left: the
 * status bar then shows no usage, and the sessions are unaffected.
 */
function readPlanUsage(value: unknown): HeldPlanUsage | undefined {
  if (!isRecord(value) || !isFiniteNumber(value['reportedAt']) || !isFiniteNumber(value['staleAfterMs'])) return undefined
  const fiveHour = readUsageWindow(value['fiveHour'])
  const sevenDay = readUsageWindow(value['sevenDay'])
  if (fiveHour === undefined && sevenDay === undefined) return undefined
  return {
    ...(fiveHour === undefined ? {} : { fiveHour }),
    ...(sevenDay === undefined ? {} : { sevenDay }),
    reportedAt: value['reportedAt'],
    staleAfterMs: value['staleAfterMs'],
  }
}

/**
 * Cleans a state payload, or returns `undefined`. Never throws.
 *
 * Every state the overlay gets goes through this: the reply to its request and every push
 * (`OVERLAY_CHANNELS.state`, `stateChanged`, `useDaemonState`). Anything can come over the IPC.
 *
 * It filters the ELEMENTS too, not just the containers. A `sessions: [null]` would pass a bare
 * `Array.isArray` check, App would throw on `view.sessionId`, and the ErrorBoundary would show an
 * error text instead of the list until a state without the bad element arrives. Dropping one
 * malformed element is better than losing the whole list.
 */
export function sanitizeState(payload: unknown): DaemonState | undefined {
  if (!isRecord(payload)) return undefined

  const sessions = payload['sessions']
  const decisions = payload['decisions']
  if (!Array.isArray(sessions)) return undefined
  const usage = readPlanUsage(payload['usage'])

  return {
    sessions: sessions.filter(
      (view: unknown): view is SessionView =>
        isRecord(view) &&
        typeof view['sessionId'] === 'string' &&
        // Optional in `SessionView`: present only on a session that "just finished" (session-marker.ts
        // `statusMarker` reads it). If present it must be a number, the time the type declares.
        (view['stoppedAt'] === undefined || typeof view['stoppedAt'] === 'number') &&
        // Optional: comes from the registry record when it is there. If present, a string, the raw
        // `entrypoint` value.
        optionalString(view['entrypoint']) &&
        // Optional: what the registry says it waits for, for the marker (`sessionState`).
        optionalString(view['waitingFor']) &&
        // Optional: the tool of a decision Claude Code did not take; the row and the notice name it.
        optionalString(view['untakenTool']) &&
        // Optional: the registry's pipe. If present, a string: the links between the sessions
        // (`shared/prompt-links.ts`) compare it with the senders' pipes.
        optionalString(view['messagingSocketPath']) &&
        // Optional: the senders the session works for. If present, a list of senders with a string pipe.
        hasValidSenders(view['activity']) &&
        // Optional: the main agent's model and effort. If present, strings.
        hasValidAgent(view['activity']) &&
        hasValidAnswer(view['activity']) &&
        // Optional: present only with an active subagent. If present, every element has the shape
        // the row summary reads.
        (view['subagents'] === undefined || (Array.isArray(view['subagents']) && view['subagents'].every(isSubagent))) &&
        // Optional: present only while a background task runs. If present, every element has the
        // shape the tag and the details view read.
        (view['backgroundTasks'] === undefined ||
          (Array.isArray(view['backgroundTasks']) && view['backgroundTasks'].every(isBackgroundTask))),
    ),
    // The daemon always sends it; its absence does not drop the sessions either, it means "no pending decision".
    decisions: Array.isArray(decisions) ? decisions.filter(isDecision) : [],
    // Optional: the plan usage. A malformed one is dropped alone.
    ...(usage === undefined ? {} : { usage }),
  }
}

/**
 * The time (epoch ms) a heartbeat push carries (`OVERLAY_CHANNELS.stateTick`), or `undefined` when
 * it is not a finite number. Never throws.
 */
export function readTickAt(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}
