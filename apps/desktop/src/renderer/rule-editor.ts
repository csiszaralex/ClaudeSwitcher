import type { PermissionRule } from '@claudeswitcher/core'
import type { SessionFacts } from '@claudeswitcher/daemon'
import { appRuleProblem, formatRule, isWildcardOnly, MCP_TOOL_PREFIX, needsConfirmation, projectFolder } from '@claudeswitcher/core/browser'
import { appRuleDecision, appRuleProblemText, type AppRuleRequest } from '../shared/app-rules.js'
import { t } from '../shared/i18n.js'

/** The rule editor has at least this many rows. */
export const RULE_EDITOR_MIN_ROWS = 3
/** It grows to at most this many rows; above that the field scrolls, so the buttons stay on the panel. */
export const RULE_EDITOR_MAX_ROWS = 12

/** The editor height fitted to the text's line count: a rule slipping below must not hide either. */
export function editorRows(text: string): number {
  const lines = text.split('\n').length
  return Math.min(RULE_EDITOR_MAX_ROWS, Math.max(RULE_EDITOR_MIN_ROWS, lines))
}

export interface RuleSeed {
  /** The editor's initial text, one rule per line. */
  text: string
  /** How many suggestions were left out because they contain a line break. */
  multiline: number
}

const LINE_BREAK = /[\r\n]/

/**
 * The editor's initial text from Claude Code's suggestions. The editor reads one rule per line
 * (`parseRules`), so a suggestion containing a line break (e.g. the rule of a heredoc command)
 * would fall apart into several rules that allow something else. Such a suggestion is left out,
 * and the editor says so.
 */
export function ruleEditorSeed(rules: readonly PermissionRule[]): RuleSeed {
  const kept = rules.filter(
    (rule) => !LINE_BREAK.test(rule.toolName) && (rule.ruleContent === undefined || !LINE_BREAK.test(rule.ruleContent)),
  )
  return { text: kept.map(formatRule).join('\n'), multiline: rules.length - kept.length }
}

/**
 * The rule buttons' tooltip when Claude Code suggests a rule (`permission_suggestions`): the
 * suggestion exactly as the editor's initial text will be (`ruleEditorSeed`), and how many
 * multi-line suggestions are left out of it. `undefined` if there is no suggestion: then the
 * buttons do not change.
 */
export function suggestionTooltip(rules: readonly PermissionRule[]): string | undefined {
  if (rules.length === 0) return undefined
  const seed = ruleEditorSeed(rules)
  const lines = [t('rule.suggests')]
  if (seed.text !== '') lines.push(seed.text)
  if (seed.multiline > 0) lines.push(t('rule.multilineInTooltip', { count: seed.multiline }))
  return lines.join('\n')
}

/** The editor's error for a line `parseRules` cannot read: its number and its text. */
export function unparsableLineText(line: number, text: string): string {
  return t('rule.unparsable', { line, text })
}

export interface BroadRule {
  /** The rule in the editor's notation. */
  rule: string
  /** Whether it needs a separate confirmation. Not for an MCP tool: there the bare name is the usual rule form. */
  confirm: boolean
}

/**
 * The rules that allow EVERY call of the tool: the bare tool name (`Bash`, `Write`) and content made
 * of wildcards only (`Bash(*)`, `Bash(:*)`, core `isWildcardOnly`). The editor gives a red warning
 * for these and, except for MCP tools (core `MCP_TOOL_PREFIX`), asks for a confirmation.
 */
export function broadRules(rules: readonly PermissionRule[]): BroadRule[] {
  return rules
    .filter((rule) => rule.ruleContent === undefined || isWildcardOnly(rule.ruleContent))
    .map((rule) => ({ rule: formatRule(rule), confirm: !rule.toolName.startsWith(MCP_TOOL_PREFIX) }))
}

/**
 * True when the project folder is a whole drive (`P:\`) or a whole network share (`\\server\share`),
 * in core `projectFolder`'s form: an app rule there covers every folder on it, so the "Itt mindig"
 * editor asks for an explicit confirmation.
 */
export function isVolumeRoot(folder: string): boolean {
  const display = projectFolder(folder)
  return display !== undefined && (/^[A-Z]:\\$/.test(display) || /^\\\\[^\\]+\\[^\\]+$/.test(display))
}

/** The live checks of the "Itt mindig" editor (`decision-actions.ts` `'rule-app'`) over its rules, each in `formatRule` form. */
export interface AppRuleChecks {
  /** One error text per rule core `appRuleProblem` refuses (`appRuleProblemText`): the editor cannot submit while any. */
  problems: string[]
  /** The accepted rules that need an explicit confirmation (core `needsConfirmation`), in the editor's order. */
  confirm: string[]
  /**
   * True when the rules, all accepted, would not allow this very request by themselves
   * (`shared/app-rules.ts` `appRuleDecision`, the daemon host's own decision): a warning only, since
   * the user pressed allow, and the request is allowed all the same.
   */
  missesRequest: boolean
}

export function appRuleChecks(rules: readonly string[], request: AppRuleRequest, session: SessionFacts): AppRuleChecks {
  const problems = rules.flatMap((rule) => {
    const problem = appRuleProblem(rule)
    return problem === undefined ? [] : [appRuleProblemText(rule, problem)]
  })
  const missesRequest =
    problems.length === 0 &&
    rules.length > 0 &&
    appRuleDecision(request, session, [{ folder: session.cwd, rules: [...rules] }]) === undefined
  return { problems, confirm: rules.filter((rule) => needsConfirmation(rule)), missesRequest }
}
