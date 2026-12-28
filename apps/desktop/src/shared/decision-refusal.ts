import type { Daemon } from '@claudeswitcher/daemon'
import { activeLanguage, formatMessage } from './i18n.js'
import type { MessageKey } from './message-keys.js'

/**
 * A refused decision as it reaches the main process: the daemon's refusals (the core's
 * `buildHookResponse` and the broker's own) and the daemon host's (`HOST_REFUSALS`), each by its
 * code, with an English reason for the log. The GUI shows it in the active language
 * (`refusalText`), by the code: the core and the daemon hold no GUI text.
 */

/**
 * The refusals of the daemon host itself, not of the request, with their English reasons for the
 * log: `host-not-running`, the daemon is not running (not started yet, down, or stopping);
 * `host-no-reply`, the host did not answer in time (`main/daemon-client.ts` `DECIDE_TIMEOUT_MS`);
 * `host-exited`, the host ended before it answered.
 */
const HOST_REFUSALS = {
  'host-not-running': 'The daemon is not running now.',
  'host-no-reply': 'The daemon did not answer in time.',
  'host-exited': 'The daemon stopped before it answered.',
} as const

type HostRefusalCode = keyof typeof HOST_REFUSALS

/** A refusal of the daemon's `decide`. */
type DaemonRefusal = Extract<ReturnType<Daemon['decide']>, { ok: false }>

/** Every code a refused decision can carry. */
export type RefusalCode = DaemonRefusal['code'] | HostRefusalCode

/** The result of a decision on its way from the daemon host to the main process (`HostToMain`). */
export type HostDecideResult = { ok: true } | { ok: false; code: RefusalCode; reason: string; subject?: string }

/** A refusal of the daemon host, with its English reason. */
export function hostRefusal(code: HostRefusalCode): HostDecideResult {
  return { ok: false, code, reason: HOST_REFUSALS[code] }
}

/**
 * The message of each code. A `Record`, so a code the daemon or the core adds fails the type check
 * here until it has its message; the messages with `{subject}` name the question or the field it is about.
 */
const REFUSAL_MESSAGES: Readonly<Record<RefusalCode, MessageKey>> = {
  'unreadable-request': 'refusal.unreadable-request',
  'question-needs-answer': 'refusal.question-needs-answer',
  'plan-approval-unsupported': 'refusal.plan-approval-unsupported',
  'plan-deny-needs-feedback': 'refusal.plan-deny-needs-feedback',
  'rules-need-tool': 'refusal.rules-need-tool',
  'rules-empty': 'refusal.rules-empty',
  'session-edits-need-edit': 'refusal.session-edits-need-edit',
  'answer-needs-question': 'refusal.answer-needs-question',
  'questions-unreadable': 'refusal.questions-unreadable',
  'unknown-question': 'refusal.unknown-question',
  'missing-answer': 'refusal.missing-answer',
  'link-answer-unsupported': 'refusal.link-answer-unsupported',
  'form-answer-unsupported': 'refusal.form-answer-unsupported',
  'form-content-invalid': 'refusal.form-content-invalid',
  'fill-needs-form': 'refusal.fill-needs-form',
  'hand-over-unsupported': 'refusal.hand-over-unsupported',
  'request-closed': 'refusal.request-closed',
  'request-released': 'refusal.request-released',
  'prompt-only': 'refusal.prompt-only',
  'host-not-running': 'refusal.host-not-running',
  'host-no-reply': 'refusal.host-no-reply',
  'host-exited': 'refusal.host-exited',
}

/** True for a code `refusalText` knows; the guard of the host's messages reads it. */
export function isRefusalCode(value: unknown): value is RefusalCode {
  return typeof value === 'string' && Object.hasOwn(REFUSAL_MESSAGES, value)
}

/** A refusal in the active language, the question it is about filled in. */
export function refusalText(refusal: { code: RefusalCode; subject?: string | undefined }): string {
  const { subject } = refusal
  // The code picks the message at run time, so `t`'s per-key check cannot apply; `REFUSAL_MESSAGES`
  // is typed instead, and a message that does not use `subject` leaves it aside.
  return formatMessage(activeLanguage(), REFUSAL_MESSAGES[refusal.code], subject === undefined ? {} : { subject })
}
