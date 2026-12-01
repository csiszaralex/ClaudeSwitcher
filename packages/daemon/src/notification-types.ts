/**
 * The `notification_type` values of Claude Code's `Notification` hook, the one home of what the
 * app knows about them. Undocumented in full, so both lists are measured, not taken from docs.
 */

/** The types that mean the session waits for the user (`session-store.ts` `applyNotification`). */
export const WAITING_TYPES: ReadonlySet<string> = new Set(['permission_prompt', 'agent_needs_input', 'elicitation_dialog'])

/**
 * Every type Claude Code 2.1.332 sends, read on 2026-12-01 from the extension's bundled
 * `claude.exe`: its array of notification types (the one that starts with `"permission_prompt"`),
 * and the two its MCP elicitation code sends beside it (`elicitation_complete`,
 * `elicitation_response`). The ones outside `WAITING_TYPES` end a wait, as any type does that is
 * not a waiting one. A type outside this list is counted (`isKnownNotificationType`, the daemon's
 * `unknown-notification` diagnostic): a new or renamed type that should mean a wait shows up there.
 */
const KNOWN_TYPES: ReadonlySet<string> = new Set([
  ...WAITING_TYPES,
  'idle_prompt',
  'auth_success',
  'agent_completed',
  'elicitation_url_dialog',
  'elicitation_complete',
  'elicitation_response',
  'worker_permission_prompt',
  'push_notification',
  'computer_use_enter',
  'computer_use_exit',
  'quota_auto_resume_fired',
  'quota_auto_resume_stale',
  'quota_auto_resume_disabled',
  'model_refusal_fallback',
  'auth_storage_failure',
  'plugin_notification',
])

/** Whether the app knows `type` (`KNOWN_TYPES`). */
export function isKnownNotificationType(type: string): boolean {
  return KNOWN_TYPES.has(type)
}
