import { describe, expect, it } from 'vitest'
import { createProcessTracker, mayConcernProcess } from './process-records.js'

// Invented records in the measured shapes (design doc "Cross-session messages", "The conversation"):
// the pipes, ids, names and texts are made up.
const WORKER = String.raw`\\.\pipe\LOCAL\cc-msg-0a1b2c3d4e5f60718293a4b5c6d7e8f9`
const OTHER = String.raw`\\.\pipe\LOCAL\cc-msg-f9e8d7c6b5a4938271605f4e3d2c1b0a`
const SINCE = Date.parse('2026-12-27T08:00:00.000Z')
const time = (minute: number): number => SINCE + minute * 60_000
const line = (minute: number, rec: Record<string, unknown>): string =>
  JSON.stringify({ sessionId: '5b8c1e2a-7d4f-4a3b-9c6e-1f2a3b4c5d6e', timestamp: new Date(time(minute)).toISOString(), ...rec })
const human = { kind: 'human' }
const peer = (pipe: string, name: string) => ({ kind: 'peer', from: `uds:${pipe}`, name, body: 'Nézd meg a hibát.' })

const prompt = (minute: number): string => line(minute, { type: 'user', message: { role: 'user', content: 'Futtasd a teszteket.' }, origin: human })
const queuedPrompt = (minute: number): string =>
  line(minute, { type: 'attachment', attachment: { type: 'queued_command', prompt: 'és a lintet is', origin: human } })
const message = (minute: number, pipe = OTHER, name = 'Irányító'): string =>
  line(minute, { type: 'user', isMeta: true, message: { role: 'user', content: 'x' }, origin: peer(pipe, name) })
const absorbed = (minute: number): string =>
  line(minute, { type: 'attachment', attachment: { type: 'queued_command', prompt: 'x', origin: peer(OTHER, 'Irányító') } })
const notice = (minute: number): string =>
  line(minute, { type: 'user', message: { role: 'user', content: 'x' }, origin: { kind: 'task-notification' } })
const answer = (minute: number, extra: Record<string, unknown> = {}): string =>
  line(minute, { type: 'assistant', message: { model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Kész.' }] }, ...extra })
const send = (minute: number, to: string): string =>
  line(minute, {
    type: 'assistant',
    message: { model: 'claude-x', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'SendMessage', input: { to, message: 'Kérlek, nézd meg.' } }] },
  })

/** The buried answer after the lines, read as the transcript reader does: pre-filtered. */
function buried(...lines: string[]): number | undefined {
  const tracker = createProcessTracker(SINCE)
  for (const raw of lines.filter(mayConcernProcess)) tracker.seeLine(raw)
  return tracker.buriedAnswerAt()
}

describe('the buried answer', () => {
  it('is the answer to the user once another session\'s message starts a turn', () => {
    expect(buried(prompt(1), answer(2))).toBeUndefined()
    expect(buried(prompt(1), answer(2), message(3))).toBe(time(2))
  })

  it('stays while the session answers the other one, through any number of its messages', () => {
    expect(buried(prompt(1), answer(2), message(3), answer(4), message(5), answer(6))).toBe(time(2))
  })

  it('ends at the user\'s next own prompt, also one that joins the running turn', () => {
    expect(buried(prompt(1), answer(2), message(3), prompt(4))).toBeUndefined()
    expect(buried(prompt(1), answer(2), message(3), queuedPrompt(4))).toBeUndefined()
    // The joined prompt makes the turn's end an answer to the user, which the next message buries.
    expect(buried(prompt(1), answer(2), message(3), queuedPrompt(4), answer(5), message(6))).toBe(time(5))
  })

  it('never comes from a session that only gets messages of others', () => {
    expect(buried(message(1), answer(2), message(3), answer(4))).toBeUndefined()
  })

  it('is not buried by the reply of a session messaged for the user\'s prompt, by name or by pipe', () => {
    for (const to of ['Segéd', `uds:${WORKER}`]) {
      const handedOver = [prompt(1), send(2, to), answer(3), message(4, WORKER, 'Segéd')]
      expect(buried(...handedOver)).toBeUndefined()
      // The turn on that reply still answers the user, so another session's message buries its end.
      expect(buried(...handedOver, answer(5), message(6))).toBe(time(5))
    }
  })

  it('forgets whom the session messaged at the user\'s next prompt', () => {
    expect(buried(prompt(1), send(2, 'Segéd'), answer(3), prompt(4), answer(5), message(6, WORKER, 'Segéd'))).toBe(time(5))
  })

  it('is not buried by a message that joins the running turn', () => {
    expect(buried(prompt(1), absorbed(2), answer(3))).toBeUndefined()
    expect(buried(prompt(1), absorbed(2), answer(3), message(4))).toBe(time(3))
  })

  it('is the answer after a background task\'s notice, which goes on with the user\'s work', () => {
    expect(buried(prompt(1), answer(2), notice(3), answer(4), message(5))).toBe(time(4))
  })

  it('is none for a turn that an error ended, that never ended, or from before the process started', () => {
    const failed = answer(2, { message: { model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error' }] } })
    expect(buried(prompt(1), failed, message(3))).toBeUndefined()
    expect(buried(prompt(1), message(3))).toBeUndefined()
    expect(buried(prompt(-3), answer(-2), message(1))).toBeUndefined()
  })

  it('takes nothing from a subagent\'s side chain', () => {
    expect(buried(prompt(1), answer(2, { isSidechain: true }), message(3))).toBeUndefined()
  })
})
