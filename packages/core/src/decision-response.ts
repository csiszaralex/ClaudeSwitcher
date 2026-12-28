import { isRuleDestination, type PermissionRequestInfo, type PermissionRule, type RuleDestination } from './decision.js'
import { contentProblem, parseFormContent, type FormContent } from './elicitation-form.js'
import { isRecord } from './guards.js'

/**
 * The user's decision on a pending request: it comes from the overlay, over IPC. For a `link` request
 * `allow` is "done", `fill` answers a `form`, and `hand-over`, only for these two kinds, leaves it to
 * Claude Code's own card.
 */
export type UserDecision =
  | { type: 'allow' }
  | { type: 'deny'; message?: string | undefined }
  | { type: 'allow-with-rules'; rules: PermissionRule[]; destination: RuleDestination }
  | { type: 'allow-session-edits' }
  | { type: 'answer'; answers: Record<string, string> }
  | { type: 'fill'; content: FormContent }
  | { type: 'hand-over' }

/** The response of the PermissionRequest or the Elicitation hook, in the shape measured with the VS Code extension. */
export interface HookDecisionBody {
  hookSpecificOutput:
    | { hookEventName: 'PermissionRequest'; decision: Record<string, unknown> }
    | { hookEventName: 'Elicitation'; action: 'accept' | 'decline'; content?: FormContent }
}

/**
 * Why a decision is not valid for its request, each with its English reason for the log. The app
 * shows a refusal in its own words, by the code (the desktop's language files); the core holds no
 * GUI text. A refusal goes back to the app only, never to Claude Code.
 */
const DECISION_REFUSALS = {
  /**
   * An unreadable request (`PermissionRequestInfo.readable`): the panel sees only the tool name, so
   * an allow would go out blind.
   */
  'unreadable-request': 'The request content cannot be read (unknown format), so it cannot be allowed here.',
  'question-needs-answer': 'A question can only go on with an answer.',
  /** Three independent measurements showed that Claude Code ignores a plan approval given by the hook. */
  'plan-approval-unsupported': 'A plan cannot be approved from the hook (a Claude Code limit).',
  'plan-deny-needs-feedback': 'Rejecting a plan needs feedback; the session plans again from it.',
  'rules-need-tool': 'A rule can only be added for a command, WebFetch or an MCP tool.',
  'rules-empty': 'At least one rule is needed.',
  'session-edits-need-edit': 'Automatic edits can only be asked for a file write.',
  'answer-needs-question': 'Only a question can be answered.',
  'questions-unreadable': 'The questions could not be read.',
  /** `subject` is the answer's key, a question text the request does not have. */
  'unknown-question': 'There is no such question.',
  /** `subject` is the question left without an answer. */
  'missing-answer': 'An answer is missing.',
  'link-answer-unsupported': 'A link request can only be done, declined or handed over.',
  'form-answer-unsupported': 'A form can only be filled in, declined or handed over.',
  /** `subject` is the field that does not fit the server's schema. */
  'form-content-invalid': 'A field of the form does not fit what the server asked for.',
  'fill-needs-form': 'Only a form can be filled in.',
  'hand-over-unsupported': 'Only an MCP server\'s link or form can be handed over.',
} as const

type DecisionRefusalCode = keyof typeof DECISION_REFUSALS

/**
 * A refused decision: the code the app shows it by, the English reason for the log, and for some
 * codes the question or the field it is about (`subject`). The reason never names where the session's own prompt
 * is: the core does not know the session's source.
 */
interface DecisionRefusal {
  ok: false
  code: DecisionRefusalCode
  reason: string
  subject?: string
}

/** `body` is `undefined` for a `hand-over`: no decision, so Claude Code shows its own card. */
export type DecisionResult = { ok: true; body: HookDecisionBody | undefined } | DecisionRefusal

function accept(decision: Record<string, unknown>): DecisionResult {
  return { ok: true, body: { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } } }
}

function refuse(code: DecisionRefusalCode, subject?: string): DecisionResult {
  return subject === undefined
    ? { ok: false, code, reason: DECISION_REFUSALS[code] }
    : { ok: false, code, reason: `${DECISION_REFUSALS[code]} ${JSON.stringify(subject)}`, subject }
}

/** A rule without `ruleContent` leaves the key out: it cannot travel on the wire as `undefined`. */
function toWire(rule: PermissionRule): Record<string, string> {
  return rule.ruleContent === undefined
    ? { toolName: rule.toolName }
    : { toolName: rule.toolName, ruleContent: rule.ruleContent }
}

/** The Elicitation hook's response to a `link` request. A deny's message has no place in it. */
function linkResponse(decision: UserDecision): DecisionResult {
  switch (decision.type) {
    case 'allow':
      return { ok: true, body: { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept' } } }
    case 'deny':
      return { ok: true, body: { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } } }
    case 'hand-over':
      return { ok: true, body: undefined }
    case 'allow-with-rules':
    case 'allow-session-edits':
    case 'answer':
      return refuse('link-answer-unsupported')
    case 'fill':
      return refuse('fill-needs-form')
  }
}

/**
 * The Elicitation hook's response to a `form` request. The content is checked here once more: Claude
 * Code passes the hook's content on to the server unchecked (measured, design doc).
 */
function formResponse(request: PermissionRequestInfo, decision: UserDecision): DecisionResult {
  switch (decision.type) {
    case 'fill': {
      const problem = contentProblem(request.fields ?? [], decision.content)
      if (problem !== undefined) return refuse('form-content-invalid', problem)
      return { ok: true, body: { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept', content: decision.content } } }
    }
    case 'deny':
      return { ok: true, body: { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } } }
    case 'hand-over':
      return { ok: true, body: undefined }
    case 'allow':
    case 'allow-with-rules':
    case 'allow-session-edits':
    case 'answer':
      return refuse('form-answer-unsupported')
  }
}

/**
 * The hook response built from the user's decision, or a refusal when the decision is not valid
 * for the request. This is the one place that enforces the design's bans: a question goes through
 * only with an answer, a plan never, and an unreadable request can only be denied.
 */
export function buildHookResponse(request: PermissionRequestInfo, decision: UserDecision): DecisionResult {
  if (!request.readable && decision.type !== 'deny') return refuse('unreadable-request')
  if (request.kind === 'link') return linkResponse(decision)
  if (request.kind === 'form') return formResponse(request, decision)
  switch (decision.type) {
    case 'allow':
      if (request.kind === 'question') return refuse('question-needs-answer')
      if (request.kind === 'plan') return refuse('plan-approval-unsupported')
      return accept({ behavior: 'allow' })

    case 'deny': {
      const message = decision.message?.trim() ?? ''
      if (request.kind === 'plan' && message === '') {
        return refuse('plan-deny-needs-feedback')
      }
      return accept(message === '' ? { behavior: 'deny' } : { behavior: 'deny', message })
    }

    case 'allow-with-rules':
      if (request.kind !== 'tool') return refuse('rules-need-tool')
      if (decision.rules.length === 0) return refuse('rules-empty')
      return accept({
        behavior: 'allow',
        updatedPermissions: [
          { type: 'addRules', rules: decision.rules.map(toWire), behavior: 'allow', destination: decision.destination },
        ],
      })

    case 'allow-session-edits':
      if (request.kind !== 'edit') return refuse('session-edits-need-edit')
      return accept({
        behavior: 'allow',
        updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
      })

    case 'answer': {
      if (request.kind !== 'question') return refuse('answer-needs-question')
      // An empty list means the questions could not be read (a changed `tool_input` shape). The
      // per-question check would then refuse nothing, and an `allow` without answers would go out:
      // exactly what the design forbids. From here only the session's own prompt or a deny leads on.
      if (request.questions.length === 0) {
        return refuse('questions-unreadable')
      }
      // The answer keys are exactly the question texts: a foreign key would be an answer the user
      // did not give to a question shown here.
      const texts = new Set(request.questions.map((question) => question.question))
      for (const key of Object.keys(decision.answers)) {
        if (!texts.has(key)) return refuse('unknown-question', key)
      }
      for (const question of request.questions) {
        if ((decision.answers[question.question] ?? '').trim() === '') {
          return refuse('missing-answer', question.question)
        }
      }
      return accept({ behavior: 'allow', updatedInput: { ...request.toolInput, answers: decision.answers } })
    }

    case 'fill':
      return refuse('fill-needs-form')

    case 'hand-over':
      return refuse('hand-over-unsupported')
  }
}

/** A multiple-choice answer in the documented form (an array showed up as "Other", spike R1a). */
export function joinAnswerLabels(labels: readonly string[]): string {
  return labels.join(', ')
}

function parseRule(raw: unknown): PermissionRule | undefined {
  if (!isRecord(raw)) return undefined
  const toolName = raw['toolName']
  const ruleContent = raw['ruleContent']
  if (typeof toolName !== 'string' || toolName === '') return undefined
  if (ruleContent === undefined) return { toolName }
  return typeof ruleContent === 'string' ? { toolName, ruleContent } : undefined
}

/**
 * Validates a decision that arrived over IPC. The renderer may send anything; whatever is not
 * exactly a `UserDecision` is rejected before it reaches the daemon. Never throws.
 */
export function parseUserDecision(raw: unknown): UserDecision | undefined {
  if (!isRecord(raw)) return undefined
  switch (raw['type']) {
    case 'allow':
      return { type: 'allow' }
    case 'allow-session-edits':
      return { type: 'allow-session-edits' }
    case 'hand-over':
      return { type: 'hand-over' }
    case 'fill': {
      const content = parseFormContent(raw['content'])
      return content && { type: 'fill', content }
    }
    case 'deny': {
      const message = raw['message']
      if (message === undefined) return { type: 'deny' }
      return typeof message === 'string' ? { type: 'deny', message } : undefined
    }
    case 'allow-with-rules': {
      const destination = raw['destination']
      const list = raw['rules']
      if (!isRuleDestination(destination)) return undefined
      if (!Array.isArray(list)) return undefined
      const rules: PermissionRule[] = []
      for (const item of list) {
        const rule = parseRule(item)
        if (rule === undefined) return undefined
        rules.push(rule)
      }
      return { type: 'allow-with-rules', destination, rules }
    }
    case 'answer': {
      const answers = raw['answers']
      if (!isRecord(answers)) return undefined
      const clean: Record<string, string> = {}
      for (const [question, answer] of Object.entries(answers)) {
        if (typeof answer !== 'string') return undefined
        clean[question] = answer
      }
      return { type: 'answer', answers: clean }
    }
    default:
      return undefined
  }
}
