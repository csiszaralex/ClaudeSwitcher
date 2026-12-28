import { peekScrollTop } from './peek.js'

/** The parts of the decision panel that scroll (styles.css): a command or a diff, the questions and the fields, a plan, the panel itself. */
const SCROLLERS = '.decision-scroll, .question-list, .plan, .decision'

/**
 * PageUp and PageDown on the list scroll the decision panel's long content by a page, so a long
 * command, diff or plan can be read without the mouse. Of the parts that scroll, the one with the
 * most hidden moves. False for any other key, with a modifier, and when everything fits.
 */
export function scrollPanel(event: KeyboardEvent): boolean {
  if ((event.key !== 'PageUp' && event.key !== 'PageDown') || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false
  const hidden = (box: Element): number => box.scrollHeight - box.clientHeight
  const [box] = [...document.querySelectorAll(SCROLLERS)].filter((one) => hidden(one) > 0).sort((a, b) => hidden(b) - hidden(a))
  const top = box === undefined ? undefined : peekScrollTop(event.key, box)
  if (box === undefined || top === undefined) return false
  box.scrollTop = top
  return true
}
