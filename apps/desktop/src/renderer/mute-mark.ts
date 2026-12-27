import { t } from '../shared/i18n.js'

/**
 * The mute mark the user sets by hand (the owner, 2026-12-27, for a session other agents talk
 * through): N on the selected row mutes its session or takes the mute off. A muted session's row
 * stays in sight, dimmed, at the bottom of the list with its live marker (`rows.ts` `rowGroup`); its
 * finish does not come up, colour the tray or notify. Its requests and waits count as any session's.
 * Pure; App owns the key (in its window handler `onKey`, behind the same guard as T) and sends the
 * new state to the main process (`OVERLAY_CHANNELS.setMuted`), which keeps it
 * (`main/excluded-sessions.ts` `setMuted`).
 */

/**
 * The key, `n` (néma, muted). No decision panel letter uses it (`decision-actions.ts`
 * `ACTION_BUTTONS`), nor does the question form (`question-keys.ts`).
 */
export const MUTE_KEY = 'n'

/** Whether a keydown is the mute key: `n` or `N`, without Ctrl, Alt (AltGr), Meta or Shift, as `todo-mark.ts` `isTodoKey`. */
export function isMuteKey(event: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }): boolean {
  return event.key.toLowerCase() === MUTE_KEY && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
}

/** The muted row's tag, with its tooltip, in the active language. */
export function muteTag(): { text: string; title: string } {
  return { text: t('mute.tag'), title: t('mute.title') }
}
