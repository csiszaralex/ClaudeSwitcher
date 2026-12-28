import type { DecisionKind, PermissionRule, RuleDestination, UserDecision } from '@claudeswitcher/core'
import { isRecord, projectFolder, projectKey } from '@claudeswitcher/core/browser'
import { t } from '../shared/i18n.js'
import type { DecideOutcome } from '../shared/overlay-channels.js'
import { DEFAULT_SETTINGS } from '../shared/settings.js'

/** The three rule buttons whose rule Claude Code writes, the narrowest scope first. */
export type ClaudeRuleAction = 'rule-session' | 'rule-project' | 'rule-machine'

/**
 * Every button of the rule box: Claude Code's three, and the app's own "Itt mindig" (`'rule-app'`),
 * which saves an app rule of the session's project (main `app-rule-allow.ts`) and has no Claude Code
 * destination, so it is no `ClaudeRuleAction`.
 */
export type RuleAction = ClaudeRuleAction | 'rule-app'

/** The buttons of an MCP server's link (the kind `link`): open it, then done, open it again, or decline. */
type LinkAction = 'link-open' | 'link-done' | 'link-again' | 'link-decline'

export type DecisionAction = 'allow' | 'deny' | RuleAction | 'session-edits' | LinkAction

/** One button of a decision's button row, with its key letter. */
export interface ActionButton {
  action: DecisionAction
  /** The key letter, lower case. The button shows it upper case. */
  key: string
  /** The label, in the active language (`action.<action>`). */
  readonly label: string
  /** Disabled until the panel is armed (key-guard.ts `isArmed`): the buttons that allow something. */
  needsArming: boolean
}

/** A button whose label reads the active language when it is used. */
function actionButton(action: DecisionAction, key: string, needsArming: boolean): ActionButton {
  return {
    action,
    key,
    get label() {
      return t(`action.${action}`)
    },
    needsArming,
  }
}

/**
 * Deny is never armed-gated, and it is also the only button an unreadable request keeps. Its label
 * also names the deny form's submit button and an unreadable question's deny button.
 */
export const DENY_BUTTON = actionButton('deny', 'd', false)

/** Allow: in the button row of a command and of a file edit. */
const ALLOW_BUTTON = actionButton('allow', 'a', true)

/** The three rule buttons. Their labels also name the rule editor each one opens (`ruleScopeText`). */
const SESSION_RULE_BUTTON = actionButton('rule-session', 's', true)
const PROJECT_RULE_BUTTON = actionButton('rule-project', 'p', true)
const MACHINE_RULE_BUTTON = actionButton('rule-machine', 'g', true)

/**
 * "Itt mindig": allows the request and saves an app rule for the session's project. Offered only
 * where `offersAppRule` says so; its label also names the editor it opens (`appRuleScopeText`).
 */
const APP_RULE_BUTTON = actionButton('rule-app', 'i', true)

/**
 * The rule buttons sit in one box with this title, so each button shows only its scope
 * (`ruleScopeLabel`) and the tool row fits on one line. Its full name (`label`) stays for the rule
 * editor and the tooltip (`ruleScopeText`).
 */
export function ruleGroupTitle(): string {
  return t('action.ruleGroup')
}

/** A rule button's label inside the rule box. */
export function ruleScopeLabel(action: RuleAction): string {
  return t(`action.scope.${action}`)
}

/** Where each Claude Code rule button's rule goes (core `decision.ts` `RuleDestination`). */
const RULE_DESTINATION: Readonly<Record<ClaudeRuleAction, RuleDestination>> = {
  'rule-session': 'session',
  'rule-project': 'localSettings',
  'rule-machine': 'userSettings',
}

/** The buttons of the rule box, its own table: `'rule-app'` is in the box but has no destination. */
const RULE_BOX: ReadonlySet<DecisionAction> = new Set<RuleAction>(['rule-session', 'rule-project', 'rule-machine', 'rule-app'])

/** True for a button of the rule box (`RuleAction`), the app's own `'rule-app'` included. */
export function isRuleAction(action: DecisionAction): action is RuleAction {
  return RULE_BOX.has(action)
}

/** The decision a Claude Code rule editor sends: allow, and add the rules at the button's destination. */
export function ruleDecision(action: ClaudeRuleAction, rules: PermissionRule[]): UserDecision {
  return { type: 'allow-with-rules', rules, destination: RULE_DESTINATION[action] }
}

/**
 * Whether the decision panel offers "Itt mindig" (`'rule-app'`) for a request: a readable `tool`
 * request, not released, of a session the registry lists whose source does not stand out
 * (`shared/request-source.ts` `requestSource`: VS Code or the CLI), and whose registry `cwd` names a
 * project (core `projectKey`). Main checks all of it again (`main/app-rule-allow.ts`); the daemon
 * host's decision needs the same (`shared/app-rules.ts` `appRuleDecision`).
 */
export function offersAppRule(
  request: { kind: DecisionKind; readable: boolean; released: boolean },
  source: { standsOut: boolean },
  sessionCwd: string | undefined,
): boolean {
  return (
    request.kind === 'tool' &&
    request.readable &&
    !request.released &&
    !source.standsOut &&
    sessionCwd !== undefined &&
    projectKey(sessionCwd) !== undefined
  )
}

/**
 * The buttons a request's row shows: `ACTION_BUTTONS` of its kind, without "Itt mindig" unless
 * `offersAppRule`; for a link the user has opened from here (`linkOpened`), `OPENED_LINK_BUTTONS`.
 */
export function buttonsFor(kind: DecisionKind, appRule: boolean, linkOpened = false): readonly ActionButton[] {
  if (kind === 'link' && linkOpened) return OPENED_LINK_BUTTONS
  return ACTION_BUTTONS[kind].filter((button) => appRule || button.action !== 'rule-app')
}

/**
 * "Itt mindig"'s scope after its full name, with the project folder in core `projectFolder`'s form:
 * the app rule editor's first line, and the first line of its button's tooltip.
 */
export function appRuleScopeText(folder: string): string {
  return t('action.scopeText.rule-app', { label: APP_RULE_BUTTON.label, folder: projectFolder(folder) ?? folder })
}

/**
 * What a rule applies to and where it is kept, after the button's full name: the rule editor's
 * first line, and the first line of every rule button's tooltip (the box shows only the scope).
 */
export function ruleScopeText(action: ClaudeRuleAction): string {
  switch (action) {
    case 'rule-session':
      return t('action.scopeText.rule-session', { label: SESSION_RULE_BUTTON.label })
    case 'rule-project':
      return t('action.scopeText.rule-project', { label: PROJECT_RULE_BUTTON.label })
    case 'rule-machine':
      return t('action.scopeText.rule-machine', { label: MACHINE_RULE_BUTTON.label })
  }
}

const LINK_DECLINE_BUTTON = actionButton('link-decline', 'd', true)

/**
 * A link's row once the user has opened it: A is now "done", so opening and closing it take the same
 * key. Every button of a link is armed, the decline too: it goes out at once, without a form.
 */
export const OPENED_LINK_BUTTONS: readonly ActionButton[] = [
  actionButton('link-done', 'a', true),
  actionButton('link-again', 'o', true),
  LINK_DECLINE_BUTTON,
]

/**
 * The button row per kind, in display order; the keyboard shortcuts are the same table. A question
 * has none: only its form can answer it (it may not pass unanswered). A plan has none either: the
 * hook cannot approve it, rejecting it needs feedback, and a mistyped letter must not reject a plan. Nor
 * has a form: its fields are its own keys, and a mistyped letter must not throw away what is typed.
 */
export const ACTION_BUTTONS: Readonly<Record<DecisionKind, readonly ActionButton[]>> = {
  tool: [ALLOW_BUTTON, DENY_BUTTON, SESSION_RULE_BUTTON, PROJECT_RULE_BUTTON, MACHINE_RULE_BUTTON, APP_RULE_BUTTON],
  edit: [
    ALLOW_BUTTON,
    DENY_BUTTON,
    // Not S: on a command S only opens the rule editor, while this allows at once, for the whole session.
    actionButton('session-edits', 'e', true),
  ],
  question: [],
  plan: [],
  form: [],
  link: [actionButton('link-open', 'a', true), LINK_DECLINE_BUTTON],
}

/**
 * The action of a key letter, from the buttons the row shows (`buttonsFor`, so I only where
 * `appRule`, `offersAppRule`). For an unreadable request (`readable === false`) only deny remains:
 * the core's `buildHookResponse` would reject allowing anyway.
 */
export function shortcutFor(
  kind: DecisionKind,
  key: string,
  readable: boolean,
  appRule: boolean,
  linkOpened = false,
): DecisionAction | undefined {
  const lower = key.toLowerCase()
  const action = buttonsFor(kind, appRule, linkOpened).find((button) => button.key === lower)?.action
  return readable || action === 'deny' ? action : undefined
}

/**
 * A question whose questions could not be read (a changed `tool_input` shape). It cannot be
 * answered from here. The panel then offers the way out: the jump to VS Code, or a deny with a message.
 */
export function isUnreadableQuestion(decision: { kind: DecisionKind; questions: readonly unknown[] }): boolean {
  return decision.kind === 'question' && decision.questions.length === 0
}

/** True if the key belongs to a text field: the typing there is the field's, not the list's or the panel's. */
export function isTypingTarget(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false
  const element = target as { tagName?: unknown; isContentEditable?: unknown }
  return (
    element.tagName === 'INPUT' ||
    element.tagName === 'TEXTAREA' ||
    element.tagName === 'SELECT' ||
    element.isContentEditable === true
  )
}

/**
 * True if the target is a button, a `<summary>`, a link or a `role="button"` element, or is inside
 * one of them (e.g. the button's `<kbd>`). There Enter belongs to the element: it presses or opens
 * it. It walks the parent chain along `parentElement` and reads the role from the ARIA-reflecting
 * `role` property, so it can be tested without a DOM.
 */
export function isActivationTarget(target: unknown): boolean {
  let current: unknown = target
  while (typeof current === 'object' && current !== null) {
    const element = current as { tagName?: unknown; role?: unknown; parentElement?: unknown }
    if (element.tagName === 'BUTTON' || element.tagName === 'SUMMARY' || element.tagName === 'A') return true
    if (element.role === 'button') return true
    current = element.parentElement
  }
  return false
}

/**
 * The submit key of the multi-line fields, where a plain Enter starts a new line, and of the
 * question form, where a plain Enter picks an option or moves on, and sends only on the last open
 * question (question-keys.ts): Ctrl+Enter.
 */
export function isSubmitChord(event: { key: string; ctrlKey: boolean }): boolean {
  return event.key === 'Enter' && event.ctrlKey
}

/**
 * The `isSubmitChord` label on the submit button of the multi-line fields and of the question form.
 * Where the field is single-line and Enter submits (the deny reason), there is no label.
 */
export const SUBMIT_CHORD_LABEL = 'Ctrl+Enter'

/** The main process's `DecideResult`, checked, because anything can come over the IPC. */
export function readDecideResult(raw: unknown): DecideOutcome {
  if (isRecord(raw)) {
    if (raw['ok'] === true) return { ok: true }
    const reason = raw['reason']
    if (raw['ok'] === false && typeof reason === 'string') return { ok: false, reason }
  }
  return { ok: false, reason: t('decision.malformedReply') }
}

export interface OverlaySettings {
  /** Whether the overlay hides after the last waiting request is decided in the app. */
  hideAfterLastDecision: boolean
}

/**
 * The main process settings, checked. Anything else gets the default from `DEFAULT_SETTINGS`, the
 * same value the main config uses when the key is missing.
 */
export function readOverlaySettings(raw: unknown): OverlaySettings {
  if (isRecord(raw)) {
    const hideAfterLastDecision = raw['hideAfterLastDecision']
    if (typeof hideAfterLastDecision === 'boolean') return { hideAfterLastDecision }
  }
  return { hideAfterLastDecision: DEFAULT_SETTINGS.hideAfterLastDecision }
}
