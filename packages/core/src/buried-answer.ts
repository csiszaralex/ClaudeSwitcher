import { isSidechainRecord, SYNTHETIC_MODEL } from './agent-settings.js'
import { isOwnPrompt } from './conversation.js'
import { deliveryOf, isTurnEnd, mayConcernPrompts, peerMessageOf } from './cross-session.js'
import { isRecord } from './guards.js'
import type { PromptSender } from './types.js'

/**
 * The buried answer: the session answered the user's own prompt, then a message of another session
 * started its next turn, so the finish is gone from the list before the user may have read it.
 *
 * Measured 2026-12-27 on the owner's transcripts of the last 10 days (29 files): in 423 cases a turn
 * of a cross-session message followed an answer to the user, and in 272 of them the sender was a
 * session this one had itself messaged while it worked on the user's prompt. That is the user's work
 * going on (the answer only said "handed over"), so it buries nothing (`answersUser`). With this rule
 * 171 answers were buried, all but 2 of them followed by the user's next prompt since. After a buried
 * answer came 2 turns of messages at the median, 13 at p97, 40 at most.
 */
const RECORD = {
  sendMessage: 'SendMessage',
  /** The recipient of a `SendMessage`: a session's name (1 169 of 2 038), `uds:<pipe>` (628), or a subagent's id (241). */
  to: 'to',
  pipePrefix: 'uds:',
} as const

/**
 * Whether a raw line may matter to `createAnswerTracker`; a cheap pre-filter. Beside the cross-session
 * records and the turn ends, the user's own prompts (`origin.kind: "human"`) and the `SendMessage` calls.
 */
export function mayConcernAnswers(line: string): boolean {
  return mayConcernPrompts(line) || line.includes('"human"') || line.includes(`"${RECORD.sendMessage}"`)
}

/** The recipients an `assistant` record's `SendMessage` calls name. */
function recipientsIn(rec: Record<string, unknown>): string[] {
  const message = rec['message']
  const content = rec['type'] === 'assistant' && isRecord(message) ? message['content'] : undefined
  if (!Array.isArray(content)) return []
  return content.flatMap((block: unknown) => {
    if (!isRecord(block) || block['name'] !== RECORD.sendMessage || !isRecord(block['input'])) return []
    const to = block['input'][RECORD.to]
    return typeof to === 'string' ? [to] : []
  })
}

/** Whether an error, not the model, wrote the record (an API error, the usage limit): no answer to read. */
function isSynthetic(rec: Record<string, unknown>): boolean {
  return isRecord(rec['message']) && rec['message']['model'] === SYNTHETIC_MODEL
}

/** Follows a transcript's records in file order and tells the buried answer after them. */
export interface AnswerTracker {
  see(rec: Record<string, unknown>): void
  /** When the buried answer was written (epoch ms, its record's `timestamp`), else `undefined`. */
  buriedAt(): number | undefined
}

/**
 * Follows the turns: whom the session answers (`answersUser`), and the answer a turn of another
 * session's message buried. The user's own prompt makes it answer the user, also when it joins a
 * running turn, and ends an earlier buried answer: the user is back at the session. A cross-session
 * message that starts a turn (not one that joins the running turn, `deliveryOf` `queued`) makes it
 * answer that session, unless it replies to a message sent for the user's prompt. Every other turn
 * start (a background task's notice, a subagent handing back) goes on for whom the session answered
 * before. An answer from before `since` (the start of the session's process) does not count: a
 * resumed session was opened by the user since.
 */
export function createAnswerTracker(since: number): AnswerTracker {
  let answersUser = false
  let answeredAt: number | undefined
  let buried: number | undefined
  let messaged = new Set<string>()

  const wasMessaged = (sender: PromptSender): boolean =>
    messaged.has(`${RECORD.pipePrefix}${sender.pipe}`) || (sender.name !== undefined && messaged.has(sender.name))

  return {
    see(rec) {
      if (isSidechainRecord(rec)) return
      if (isOwnPrompt(rec)) {
        answersUser = true
        answeredAt = undefined
        buried = undefined
        messaged = new Set()
        return
      }
      const message = peerMessageOf(rec)
      if (message !== undefined) {
        if (!answersUser || deliveryOf(rec)?.queued === true || wasMessaged(message.sender)) return
        answersUser = false
        buried = answeredAt
        return
      }
      if (!answersUser) return
      for (const to of recipientsIn(rec)) messaged.add(to)
      if (!isTurnEnd(rec)) return
      const at = typeof rec['timestamp'] === 'string' ? Date.parse(rec['timestamp']) : NaN
      answeredAt = isSynthetic(rec) || Number.isNaN(at) || at < since ? undefined : at
    },
    buriedAt: () => buried,
  }
}
