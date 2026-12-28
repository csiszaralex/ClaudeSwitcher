import { truncate } from '@claudeswitcher/core'

/**
 * The daemon's diagnostic events (`DaemonOptions.onDiagnostic`), the one home of their shapes.
 * The daemon only reports them, where each one happens; the desktop app counts them (its
 * `main/diagnostics.ts`) and logs the counts as its `[diag]` line. No event carries a secret or a
 * command: only kinds, reasons, Claude Code's own type and version names, a session id and a tool's
 * name.
 */

/**
 * Why a held permission request ended (`DecisionBroker.onClose`):
 * - `decided`: the user's decision in the app (`decide`);
 * - `auto-accepted`: the auto-accept mode's decision (`AutoDecider`);
 * - `answered-elsewhere`: the registry showed the session at work again after the request, so it was
 *   allowed at the session's own prompt (`DecisionBroker.answeredElsewhere`);
 * - `tool-ran`: a `PostToolUse` or `PostToolUseFailure` of its call, so it was answered elsewhere (VS
 *   Code, the terminal, the phone), or after its release;
 * - `turn-ended`: the main agent's turn ended (`Stop`, `StopFailure`);
 * - `subagent-stopped`: its subagent stopped (`SubagentStop`);
 * - `session-ended`: the session ended (`SessionEnd`);
 * - `client-closed`: the hook client closed the connection (a native No or Esc, or the session's
 *   process died);
 * - `released`: the app answered it with the empty 200 after `PERMISSION_RELEASE_AFTER_MS`. Its row
 *   stays, and the end of the row counts once more, by one of the other reasons. An MCP server's link or form
 *   counts only once, its row goes, also when a jump to its session hands it over;
 * - `session-gone`: a released request whose session left the registry (`pruneAbsent`);
 * - `shutdown`: the daemon stopped (`releaseAll`).
 */
export type CloseReason =
  | 'decided'
  | 'auto-accepted'
  | 'answered-elsewhere'
  | 'tool-ran'
  | 'turn-ended'
  | 'subagent-stopped'
  | 'session-ended'
  | 'client-closed'
  | 'released'
  | 'session-gone'
  | 'shutdown'

/**
 * One diagnostic event of the daemon:
 * - `dropped-record`: a session registry file (`<pid>.json`) the scan could not use, because it is
 *   not JSON or lacks a field core requires (`parseSessionRecord`). Reported once while the same file
 *   stays unusable, and again if it turns unusable again later;
 * - `unknown-notification`: a `Notification` hook whose `notification_type` the app does not know
 *   (`notification-types.ts`), each time one arrives;
 * - `version`: a Claude Code version the daemon sees for the first time in a registry record;
 * - `unacknowledged`: the app decided a request of the session (`decided` or `auto-accepted`), and
 *   nothing showed within `ACK_TIMEOUT_MS` that Claude Code went on (`ack-watch.ts`);
 * - `closed`: a held request ended, by its reason.
 */
export type DiagnosticEvent =
  | { kind: 'dropped-record' }
  | { kind: 'unknown-notification'; type: string }
  | { kind: 'version'; version: string }
  | { kind: 'unacknowledged'; sessionId: string; toolName: string }
  | { kind: 'closed'; reason: CloseReason }

/**
 * The longest Claude Code text an event carries (a notification type or a version): the values are
 * Claude Code's own, but one that is not what we expect must not flood a log line.
 */
const DIAGNOSTIC_TEXT_MAX = 64

/** A Claude Code text as an event carries it (`DIAGNOSTIC_TEXT_MAX`). */
export function diagnosticText(text: string): string {
  return truncate(text, DIAGNOSTIC_TEXT_MAX)
}

/**
 * The registry's two diagnostics, from every successful scan (`observe`): a file that turned
 * unusable since the last scan (`dropped-record`, so a file that stays broken is reported once), and
 * a version no earlier scan of this daemon showed (`version`).
 */
export function createRegistryWatch(report: (event: DiagnosticEvent) => void): {
  observe: (droppedFiles: readonly string[], versions: Iterable<string | undefined>) => void
} {
  let droppedBefore = new Set<string>()
  const versionsSeen = new Set<string>()
  return {
    observe(droppedFiles, versions) {
      const dropped = new Set(droppedFiles)
      for (const name of dropped) if (!droppedBefore.has(name)) report({ kind: 'dropped-record' })
      droppedBefore = dropped
      for (const version of versions) {
        if (version === undefined || versionsSeen.has(version)) continue
        versionsSeen.add(version)
        report({ kind: 'version', version: diagnosticText(version) })
      }
    },
  }
}
