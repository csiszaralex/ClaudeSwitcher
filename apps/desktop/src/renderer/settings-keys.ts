/**
 * The two keys that open the setup window from the overlay. Pure; App owns them (in its window
 * handler `onKey`) and sends the request to the main process (`OVERLAY_CHANNELS.openSettings`,
 * `OVERLAY_CHANNELS.openRules`), which opens the window (`main/overlay-open.ts`).
 */

/** The character of the settings chord, with Ctrl. */
const SETTINGS_KEY = ','

/** The key that opens the rules of the selected row's project (`isRulesKey`), lower case. */
export const RULES_KEY = 'r'

/**
 * Whether a keydown is Ctrl+`,`, which opens the settings. Not with Alt or Meta: AltGr on the
 * Hungarian layout arrives as Ctrl+Alt. Shift is not accepted either: Shift+`,` is `?` on the
 * Hungarian layout (the key help's key) and `<` on the US one, so with Shift `event.key` is no comma
 * anyway.
 *
 * The comma is recognised by the character the key produces (`event.key`), which follows the
 * layout, so it is the key the user sees printed `,` wherever it sits. `event.code === 'Comma'` is
 * the physical position of the US layout's comma, which on another layout can hold a different
 * character (Dvorak: `w`), so it is only the fallback for a keydown whose `key` is no single
 * character (an IME's `Process`, `Unidentified`, `Dead`), where the position is all there is.
 * This is a design choice from the DOM's definitions; it has not been measured on a Hungarian
 * keyboard, which the live test does.
 */
export function isSettingsChord(event: { key: string; code: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }): boolean {
  if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false
  return event.key === SETTINGS_KEY || (event.key.length !== 1 && event.code === 'Comma')
}

/**
 * Whether a keydown is the rules key: `r` or `R` (Caps Lock), without Ctrl, Alt (AltGr), Meta or
 * Shift. No decision panel letter uses it (`decision-actions.ts` `ACTION_BUTTONS`: A, D, S, P, G,
 * I), nor does the question form (`question-keys.ts`), the peek, the search (a text field) or the
 * key help. The rest of the guard (not held, not right after the overlay appeared or a request
 * pulled the selection, not right after typing in a field) is `key-guard.ts` `shortcutAllowed`,
 * which App applies.
 */
export function isRulesKey(event: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }): boolean {
  return event.key.toLowerCase() === RULES_KEY && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
}
