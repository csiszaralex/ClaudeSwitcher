import type { TodoState } from '../shared/excluded-sessions.js'
import { t } from '../shared/i18n.js'

/**
 * The to-do mark the user sets by hand (the owner, 2026-12-03): one key on the selected row cycles
 * its session through none, a one-shot mark (it also ends with the next jump to the session from
 * the overlay or with the user's next own prompt in it) and a sticky mark (only the key takes it
 * off). Pure; App owns the key (in its window handler `onKey`, outside every text field and the
 * peek, behind the panel letters' guard, `key-guard.ts` `shortcutAllowed`) and sends the next state
 * to the main process (`OVERLAY_CHANNELS.setTodo`), which keeps the marks (`main/excluded-sessions.ts`
 * `setTodo`); `list-cleanup.ts` `exclusionTags` puts the row's tag (`todoTag`).
 */

/** A session's mark while it has one. */
export type TodoMark = Exclude<TodoState, 'none'>

/**
 * The key, `t` (teendő, to-do). No decision panel letter uses it (`decision-actions.ts`
 * `ACTION_BUTTONS`), nor does the question form (`question-keys.ts`), so with a panel open it only
 * marks the row.
 */
export const TODO_KEY = 't'

/**
 * Whether a keydown is the to-do key: `t` or `T` (Caps Lock), without Ctrl, Alt (AltGr), Meta or
 * Shift. The rest of the guard (not held, not right after the overlay appeared or a request pulled
 * the selection, not right after typing in a field) is `key-guard.ts` `shortcutAllowed`, which App
 * applies.
 */
export function isTodoKey(event: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }): boolean {
  return event.key.toLowerCase() === TODO_KEY && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
}

/** A session's mark as the overlay knows it: the mark and when it was set (epoch ms, `TodoEntry.markedAt`). */
export interface TodoView {
  mark: TodoMark
  markedAt: number
}

/**
 * The state after one press of the key: none → one-shot → sticky → none. A one-shot mark set before
 * the overlay's current opening (`shownAt`) goes off at once instead of turning sticky (the owner,
 * 2026-12-03): an old mark is pressed to clear it, and two presses would be one too many. Within one
 * opening the full cycle stays, so a mark just set can still be made sticky. Both times come from this
 * machine's clock (the main process stamps `markedAt`).
 */
export function nextTodoState(current: TodoView | undefined, shownAt: number): TodoState {
  if (current === undefined) return 'once'
  if (current.mark === 'sticky') return 'none'
  return current.markedAt < shownAt ? 'none' : 'sticky'
}

/** The row's tag of a to-do mark, with its tooltip, in the active language. */
export function todoTag(mark: TodoMark): { text: string; title: string } {
  return mark === 'once'
    ? { text: t('todo.onceTag'), title: t('todo.onceTitle') }
    : { text: t('todo.stickyTag'), title: t('todo.stickyTitle') }
}
