import type { KeyboardEvent } from 'react'
import { isSubmitChord } from './decision-actions.js'

/**
 * The `onKeyDown` of the panel's small forms (the deny reason, the rule editor, the plan's feedback):
 * as in the question form, no key pressed inside one reaches App's window handler or the panel's
 * letters, also on its buttons and check boxes. Else Space on "Mégse" opened the peek, or an arrow
 * moved the selection, and the text typed was gone. Esc runs `leave`, Ctrl+Enter `submit`, where given.
 */
export function formKeyDown(leave: () => void, submit?: () => void): (event: KeyboardEvent<HTMLFormElement>) => void {
  return (event) => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      leave()
    } else if (submit !== undefined && isSubmitChord(event)) {
      event.preventDefault()
      if (!event.repeat) submit()
    }
  }
}
