import { t } from '../shared/i18n.js'
import { AUTO_ACCEPT_HOLD_MS } from './auto-accept-hold.js'
import { ACTION_BUTTONS, OPENED_LINK_BUTTONS } from './decision-actions.js'
import { EXCLUDED_TEXT } from './list-cleanup.js'
import { searchKeysLabel } from './session-search.js'
import { RULES_KEY } from './settings-keys.js'
import { MUTE_KEY } from './mute-mark.js'
import { TODO_KEY } from './todo-mark.js'

/**
 * The key help (`?`): a list of what each key does, in place of the list. Pure; App owns its state
 * and its keys (in its window handler `onKey`: `?` outside every text field opens it, `?` or Esc
 * closes it, the scroll keys of the peek scroll it, every other key does nothing), `KeyHelp.tsx`
 * draws it, and it closes on every `shown` and when the window loses the focus.
 *
 * The lines restate what the key handlers do: App's `onKey`, `onPeekKey` and `onTasksKey`, the decision panel's
 * letters (`ACTION_BUTTONS`, guarded by `key-guard.ts` `shortcutAllowed`), the to-do key
 * (`todo-mark.ts` `TODO_KEY`), and the question form's keys (`question-keys.ts`
 * `questionKeyCommand`). A key that changes there changes its line here.
 */

/** The key that opens and closes the help. */
const KEY_HELP_KEY = '?'

/**
 * Whether a keydown is `?`, which opens and closes the help: not held down, no Ctrl, Alt (AltGr) or
 * Meta. Shift does not matter, because `?` is Shift+, on the Hungarian layout. No decision panel
 * shortcut uses it (`decision-actions.ts` `ACTION_BUTTONS`). App calls it only outside text fields,
 * so a `?` typed into the search field or a deny reason stays a character; the time bar
 * (`UntilBar`) and a question form that has the focus keep every key from App anyway.
 */
export function isKeyHelpKey(event: { key: string; repeat: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean {
  return event.key === KEY_HELP_KEY && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey
}

/** One line of the help: the keys, and what they do. */
interface KeyHelpLine {
  keys: string
  text: string
}

/** A group of lines under a title, with an optional note after them. */
export interface KeyHelpGroup {
  title: string
  lines: KeyHelpLine[]
  note?: string
}

/** The decision panel's key letters, upper case as its buttons show them, each once (`ACTION_BUTTONS`, `OPENED_LINK_BUTTONS`). */
export function panelLetters(): string {
  const letters = [...Object.values(ACTION_BUTTONS), OPENED_LINK_BUTTONS].flatMap((buttons) => buttons.map((button) => button.key.toUpperCase()))
  return [...new Set(letters)].join(' ')
}

const line = (keys: string, text: string): KeyHelpLine => ({ keys, text })

/** The help's groups, in the active language. */
export function keyHelpGroups(): KeyHelpGroup[] {
  return [
    {
      title: t('help.group.list'),
      lines: [
        line(t('help.list.moveKeys'), t('help.list.move')),
        line(t('help.list.jumpKeys'), t('help.list.jump')),
        line(t('help.list.tabKeys'), t('help.list.tab')),
        line(t('help.list.peekKeys'), t('help.list.peek')),
        line(t('help.list.doneKeys'), t('help.list.done', { due: EXCLUDED_TEXT.dueTag })),
        line(t('help.list.timedKeys'), t('help.list.timed')),
        line(TODO_KEY.toUpperCase(), t('help.list.todo')),
        line(MUTE_KEY.toUpperCase(), t('help.list.mute')),
        line(t('help.list.groupKeys'), t('help.list.group')),
        line(t('help.list.tasksKeys'), t('help.list.tasks')),
        line(t('help.list.autoKeys'), t('help.list.auto', { seconds: AUTO_ACCEPT_HOLD_MS / 1000 })),
        line(searchKeysLabel(), t('help.list.search')),
        line(t('help.list.settingsKeys'), t('help.list.settings')),
        line(RULES_KEY.toUpperCase(), t('help.list.rules')),
        line(t('help.list.helpKeys'), t('help.list.help')),
        line(t('help.list.hideKeys'), t('help.list.hide')),
      ],
    },
    {
      title: t('help.group.search'),
      lines: [
        line(t('help.search.moveKeys'), t('help.search.move')),
        line(t('help.search.jumpKeys'), t('help.search.jump')),
        line(t('help.search.closeKeys'), t('help.search.close')),
      ],
    },
    {
      title: t('help.group.peek'),
      lines: [
        line(t('help.peek.backKeys'), t('help.peek.back')),
        line(t('help.peek.jumpKeys'), t('help.peek.jump')),
        line(t('help.peek.scrollKeys'), t('help.peek.scroll')),
        line(t('help.peek.tasksKeys'), t('help.peek.tasks')),
      ],
    },
    {
      title: t('help.group.tasks'),
      lines: [
        line(t('help.tasks.backKeys'), t('help.tasks.back')),
        line(t('help.tasks.moveKeys'), t('help.tasks.move')),
        line(t('help.tasks.scrollKeys'), t('help.tasks.scroll')),
        line(t('help.tasks.jumpKeys'), t('help.tasks.jump')),
        line(t('help.tasks.stopKeys'), t('help.tasks.stop')),
      ],
    },
    {
      title: t('help.group.panel'),
      lines: [line(panelLetters(), t('help.panel.letters')), line(t('help.panel.tabKeys'), t('help.panel.tab')), line(t('help.panel.scrollKeys'), t('help.panel.scroll'))],
      note: t('help.panel.guard'),
    },
    {
      title: t('help.group.question'),
      lines: [
        line(t('help.question.tabKeys'), t('help.question.tab')),
        line(t('help.question.optionsKeys'), t('help.question.options')),
        line(t('help.question.questionsKeys'), t('help.question.questions')),
        line(t('help.question.pickKeys'), t('help.question.pick')),
        line(t('help.question.sendKeys'), t('help.question.send')),
        line(t('help.question.leaveKeys'), t('help.question.leave')),
      ],
    },
  ]
}
