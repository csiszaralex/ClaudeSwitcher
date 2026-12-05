import type { PermissionRule } from '@claudeswitcher/core'
import type { SessionFacts } from '@claudeswitcher/daemon'
import { formatNumber, t } from '../shared/i18n.js'
import { formatRule, parseRules, projectFolder } from '@claudeswitcher/core/browser'
import { useState, type JSX } from 'react'
import type { AppRuleRequest } from '../shared/app-rules.js'
import { appRuleScopeText, isSubmitChord, ruleScopeText, SUBMIT_CHORD_LABEL, type ClaudeRuleAction } from './decision-actions.js'
import { appRuleChecks, broadRules, editorRows, isVolumeRoot, unparsableLineText } from './rule-editor.js'
import type { SessionHost } from '../shared/request-source.js'

/**
 * Where the rules go: a Claude Code rule button's destination (`action`), or the app's own rules of
 * the session's project ("Itt mindig"), checked live against the request at hand and the session's
 * registry facts (`rule-editor.ts` `appRuleChecks`).
 */
type RuleEditorScope =
  | { kind: 'claude'; action: ClaudeRuleAction }
  | { kind: 'app'; request: AppRuleRequest; session: SessionFacts }

interface Props {
  /** Claude Code's suggestion, one rule per line; the user can rewrite it. */
  initial: string
  /** How many suggestions were left out of the initial text because they contain a line break (rule-editor.ts `ruleEditorSeed`). */
  multilineSuggestions: number
  /** The rule button that opened the editor: it names the scope. The machine level affects every project and session, so it needs a separate confirmation. */
  scope: RuleEditorScope
  busy: boolean
  /** Where the session's own prompt is, for the text that sends a multi-line rule there. */
  host: SessionHost
  onSubmit: (rules: PermissionRule[]) => void
  onCancel: () => void
}

/**
 * The editable preview of the rule. While a line cannot be parsed it cannot be submitted: a
 * silently "fixed" rule would grant a different permission than the one the user sees. For an app
 * rule, a line core `appRuleProblem` refuses cannot be submitted either.
 */
export function RuleEditor({ initial, multilineSuggestions, scope, busy, host, onSubmit, onCancel }: Props): JSX.Element {
  const machine = scope.kind === 'claude' && scope.action === 'rule-machine'
  const volumeRoot = scope.kind === 'app' && isVolumeRoot(scope.session.cwd)
  const [text, setText] = useState(initial)
  const [machineConfirmed, setMachineConfirmed] = useState(false)
  const [rootConfirmed, setRootConfirmed] = useState(false)
  // Which list of rules needing a confirmation the user confirmed. If the list changes, the checkbox
  // must not carry the confirmation over to another rule the user has not seen yet.
  const [confirmedFor, setConfirmedFor] = useState<string | undefined>()

  const parsed = parseRules(text)
  const rules = parsed.ok ? parsed.rules : []
  const problem = !parsed.ok
    ? unparsableLineText(parsed.line, parsed.text)
    : rules.length === 0
      ? t('rule.atLeastOne')
      : undefined

  // A Claude Code rule: the broad rules' warning. An app rule: core's own checks, which refuse the
  // broad forms outright and ask a confirmation for a single-word prefix or a `domain:*.` rule.
  const broad = scope.kind === 'claude' ? broadRules(rules) : []
  const app = scope.kind === 'app' ? appRuleChecks(rules.map(formatRule), scope.request, scope.session) : undefined
  const confirmList = app === undefined ? broad.filter((warning) => warning.confirm).map((warning) => warning.rule) : app.confirm
  const confirmKey = confirmList.join('\n')
  const confirmed = confirmKey === '' || confirmedFor === confirmKey
  const appProblems = app?.problems ?? []
  const canSubmit =
    problem === undefined &&
    appProblems.length === 0 &&
    !busy &&
    (!machine || machineConfirmed) &&
    (!volumeRoot || rootConfirmed) &&
    confirmed

  return (
    <form
      className="rule-editor"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSubmit) onSubmit(rules)
      }}
    >
      <p className="muted">
        {/* Named as the button that opened the editor. */}
        {scope.kind === 'claude' ? ruleScopeText(scope.action) : appRuleScopeText(scope.session.cwd)}
      </p>
      {multilineSuggestions > 0 && (
        <p className="decision-error">
          {t('rule.multilineSkipped', { count: multilineSuggestions, where: host.inside })}
        </p>
      )}
      <textarea
        autoFocus
        rows={editorRows(text)}
        spellCheck={false}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onCancel()
          }
          if (isSubmitChord(event) && canSubmit) {
            event.preventDefault()
            onSubmit(rules)
          }
        }}
      />
      {problem !== undefined && <p className="decision-error">{problem}</p>}
      {appProblems.map((line, index) => (
        // The same rule may stand on two lines, so its text is no unique key.
        <p key={index} className="decision-error">
          {line}
        </p>
      ))}
      {app?.missesRequest === true && <p className="muted">{t('appRule.notThisRequest')}</p>}
      {broad.length > 0 && (
        <p className="decision-error">
          {t('rule.broad', { rules: broad.map((warning) => warning.rule).join(', ') })}
        </p>
      )}
      {confirmKey !== '' && (
        <label className="confirm">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => {
              setConfirmedFor(event.target.checked ? confirmKey : undefined)
            }}
          />{' '}
          {app === undefined ? t('rule.confirmBroad') : t('appRule.confirmShort', { rules: confirmList.join(', ') })}
        </label>
      )}
      {scope.kind === 'app' && volumeRoot && (
        <label className="confirm">
          <input
            type="checkbox"
            checked={rootConfirmed}
            onChange={(event) => {
              setRootConfirmed(event.target.checked)
            }}
          />{' '}
          {t('appRule.confirmDriveRoot', { folder: projectFolder(scope.session.cwd) ?? scope.session.cwd })}
        </label>
      )}
      {machine && (
        <label className="confirm">
          <input
            type="checkbox"
            checked={machineConfirmed}
            onChange={(event) => {
              setMachineConfirmed(event.target.checked)
            }}
          />{' '}
          {t('rule.confirmMachine')}
        </label>
      )}
      <div className="decision-row">
        <button type="submit" disabled={!canSubmit}>
          <kbd>{SUBMIT_CHORD_LABEL}</kbd> {t('rule.submit')}
        </button>
        <span className="muted">{t('rule.count', { count: rules.length, shown: formatNumber(rules.length) })}</span>
        <button type="button" onClick={onCancel}>
          {t('decision.cancel')}
        </button>
      </div>
    </form>
  )
}
