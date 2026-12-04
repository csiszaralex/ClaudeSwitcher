import { appRuleProblem, isRecord, projectFolder, type AppRuleProblem, type UserDecision } from '@claudeswitcher/core'
import type { DaemonState } from '@claudeswitcher/daemon'
import { appRuleProblemText } from '../shared/app-rules.js'
import { ALLOW_DECISION } from '../shared/auto-accept.js'
import { refusalText, type HostDecideResult } from '../shared/decision-refusal.js'
import { activeLanguage, formatMessage, t } from '../shared/i18n.js'
import type { MessageKey } from '../shared/message-keys.js'
import type { AllowWithAppRulePayload, DecideOutcome } from '../shared/overlay-channels.js'
import { requestSource } from '../shared/request-source.js'
import { appRulesRefusalText, type AppRules, type AppRulesRefusal } from './app-rules.js'

/**
 * The main side of the decision panel's "Itt mindig" (`OVERLAY_CHANNELS.allowWithAppRule`, design
 * docs/superpowers/specs/2026-12-03-rules-design.md §2.4): save app rules for the project of the
 * request's session, then allow the request. The renderer sends the request id and the rules only;
 * the folder is the session's registry `cwd`, read here from the daemon's state mirror.
 */

/** At most this many rules in one call: far more than an editor's lines, so only a broken or hostile sender hits it. */
export const MAX_APP_RULES_PER_CALL = 50

/**
 * At most this many characters per rule. An app rule is a command prefix, a domain or an MCP tool's
 * name; even an exact command rule this long is far past what one would type.
 */
export const MAX_APP_RULE_LENGTH = 2000

/** At most this many characters in the request id (the broker's ids are UUIDs). */
const MAX_REQUEST_ID_LENGTH = 200

/**
 * The IPC argument, read strictly: a plain object with exactly `requestId` (a non-empty string of at
 * most `MAX_REQUEST_ID_LENGTH`) and `rules` (a non-empty array of at most `MAX_APP_RULES_PER_CALL`
 * non-empty strings of at most `MAX_APP_RULE_LENGTH`). Anything else, a `folder` key included, is
 * `undefined`, and the handler touches nothing.
 */
export function readAllowWithAppRule(raw: unknown): AllowWithAppRulePayload | undefined {
  if (!isRecord(raw)) return undefined
  const keys = Object.keys(raw)
  if (keys.length !== 2 || !keys.includes('requestId') || !keys.includes('rules')) return undefined
  const requestId = raw['requestId']
  const rules = raw['rules']
  if (typeof requestId !== 'string' || requestId === '' || requestId.length > MAX_REQUEST_ID_LENGTH) return undefined
  if (!Array.isArray(rules) || rules.length === 0 || rules.length > MAX_APP_RULES_PER_CALL) return undefined
  const read: string[] = []
  // `for of` visits the holes of a sparse array as `undefined`, which is refused.
  for (const rule of rules as unknown[]) {
    if (typeof rule !== 'string' || rule === '' || rule.length > MAX_APP_RULE_LENGTH) return undefined
    read.push(rule)
  }
  return { requestId, rules: read }
}

/**
 * Why the handler refused before it saved anything:
 * - `request-gone`: the daemon's state holds no pending request with the id;
 * - `request-not-tool`, `request-unreadable`, `request-released`: not a readable `tool` request the
 *   app still holds (an app rule is only for those, `shared/app-rules.ts` `appRuleDecision`);
 * - `session-unknown`: the daemon's state lists no session with the request's session id (the
 *   registry does not list it), so its project is unknown;
 * - `session-stands-out`: the session's source stands out (`shared/request-source.ts`
 *   `requestSource`: not VS Code or the CLI), so the daemon host would never apply its app rules;
 * - `session-folder-invalid`: the session's registry `cwd` names no project (core `projectFolder`).
 */
type HandlerRefusal =
  | 'request-gone'
  | 'request-not-tool'
  | 'request-unreadable'
  | 'request-released'
  | 'session-unknown'
  | 'session-stands-out'
  | 'session-folder-invalid'

/**
 * The outcome: saved and allowed, or refused. `rule-refused` and `save-refused` saved nothing and
 * allowed nothing; `decide-refused` saved the rules (on purpose: the user asked for them) and
 * carries the decision's refusal as for any decide.
 */
export type AppRuleAllowResult =
  | { ok: true }
  | { ok: false; code: HandlerRefusal }
  | { ok: false; code: 'rule-refused'; rule: string; problem: AppRuleProblem }
  | { ok: false; code: 'save-refused'; save: Exclude<AppRulesRefusal, 'rule-refused'> }
  | { ok: false; code: 'decide-refused'; refusal: Extract<HostDecideResult, { ok: false }> }

export interface AppRuleAllowDeps {
  /** The daemon's state mirror (`DaemonClient.state`), read synchronously. */
  state: () => DaemonState
  /**
   * The app rules store's `add` (`AppRules.add`). Its `onChange`, which posts the new set to the
   * daemon host (`DaemonClient.setAppRules`), runs synchronously inside it, before it resolves.
   */
  add: AppRules['add']
  /** The decision on its way to the daemon host (`DaemonClient.decide`), posted synchronously when called. */
  decide: (requestId: string, decision: UserDecision) => Promise<HostDecideResult>
}

/**
 * Saves `payload.rules` for the project of the request's session and then allows the request, in
 * this order, each step refusing on its own: the pending request (gone, not a readable `tool`
 * request, released), its session and the session's registry `cwd` and `entrypoint` (unknown,
 * standing out, no project), every rule (core `appRuleProblem`; the store checks again), the save
 * (`add`: a refusal allows nothing), then the decide with `ALLOW_DECISION`.
 *
 * The order of the two posts to the daemon host: `add` resolves only after the store's `adopt` has
 * called `onChange`, which posts the set at once (`DaemonClient.setAppRules`); `decide` is called
 * after that resolution and posts its message at once too. The host's parent port delivers in
 * order, so the host has the new rules before it decides. When the rules already were in the file,
 * `add` calls `onChange` only if the store's kept set differed from the file (a hand edit its watch
 * had not read yet), so the host holds them either way. With the host down, `setAppRules` keeps the
 * set for the next start and `decide` refuses (`host-not-running`): the rule stays saved.
 */
export async function allowWithAppRule(deps: AppRuleAllowDeps, payload: AllowWithAppRulePayload): Promise<AppRuleAllowResult> {
  const { requestId, rules } = payload
  const state = deps.state()
  const request = state.decisions.find((decision) => decision.id === requestId)
  if (request === undefined) return { ok: false, code: 'request-gone' }
  if (request.kind !== 'tool') return { ok: false, code: 'request-not-tool' }
  if (!request.readable) return { ok: false, code: 'request-unreadable' }
  if (request.released) return { ok: false, code: 'request-released' }
  const session = state.sessions.find((candidate) => candidate.sessionId === request.sessionId)
  if (session === undefined) return { ok: false, code: 'session-unknown' }
  if (requestSource(session.entrypoint).standsOut) return { ok: false, code: 'session-stands-out' }
  if (projectFolder(session.cwd) === undefined) return { ok: false, code: 'session-folder-invalid' }
  for (const rule of rules) {
    const problem = appRuleProblem(rule)
    if (problem !== undefined) return { ok: false, code: 'rule-refused', rule, problem }
  }
  const saved = await deps.add(session.cwd, rules)
  if (!saved.ok) {
    return saved.code === 'rule-refused'
      ? { ok: false, code: 'rule-refused', rule: saved.rule, problem: saved.problem }
      : { ok: false, code: 'save-refused', save: saved.code }
  }
  const decided = await deps.decide(requestId, ALLOW_DECISION)
  return decided.ok ? { ok: true } : { ok: false, code: 'decide-refused', refusal: decided }
}

/** The message of each of the handler's own refusals; a `Record`, so a new code fails the type check until it has one. */
const HANDLER_MESSAGES: Readonly<Record<HandlerRefusal, MessageKey>> = {
  'request-gone': 'appRule.refusal.request-gone',
  'request-not-tool': 'appRule.refusal.request-not-tool',
  'request-unreadable': 'appRule.refusal.request-unreadable',
  'request-released': 'appRule.refusal.request-released',
  'session-unknown': 'appRule.refusal.session-unknown',
  'session-stands-out': 'appRule.refusal.session-stands-out',
  'session-folder-invalid': 'appRule.refusal.session-folder-invalid',
}

/** A refusal in the active language, for the decision panel. */
function appRuleAllowText(result: Extract<AppRuleAllowResult, { ok: false }>): string {
  switch (result.code) {
    case 'rule-refused':
      return appRuleProblemText(result.rule, result.problem)
    case 'save-refused':
      return appRulesRefusalText(result.save)
    case 'decide-refused':
      return refusalText(result.refusal)
    case 'request-gone':
    case 'request-not-tool':
    case 'request-unreadable':
    case 'request-released':
    case 'session-unknown':
    case 'session-stands-out':
    case 'session-folder-invalid':
      return formatMessage(activeLanguage(), HANDLER_MESSAGES[result.code])
  }
}

/**
 * The IPC handler of `OVERLAY_CHANNELS.allowWithAppRule`, for main's `handleFrom` (which checks the
 * sender first): the argument read strictly (`readAllowWithAppRule`), then `allowWithAppRule`, the
 * reply a `DecideOutcome` as `decide`'s.
 */
export function appRuleAllowHandler(deps: AppRuleAllowDeps): (raw: unknown) => Promise<DecideOutcome> {
  return async (raw) => {
    const payload = readAllowWithAppRule(raw)
    if (payload === undefined) return { ok: false, reason: t('appRule.refusal.invalid') }
    const result = await allowWithAppRule(deps, payload)
    return result.ok ? result : { ok: false, reason: appRuleAllowText(result) }
  }
}
