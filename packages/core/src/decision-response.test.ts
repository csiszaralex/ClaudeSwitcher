import { describe, expect, it } from 'vitest'
import { parsePermissionRequest } from './decision.js'
import {
  buildHookResponse,
  joinAnswerLabels,
  parseUserDecision,
  type DecisionResult,
  type UserDecision,
} from './decision-response.js'
import { hookPayload, parsedForm, parsedLink, parsedPayload } from './testing.js'

function decisionOf(result: DecisionResult): Record<string, unknown> {
  if (!result.ok) throw new Error(`expected ok, got: ${result.reason}`)
  const output = result.body?.hookSpecificOutput
  if (output?.hookEventName !== 'PermissionRequest') throw new Error('expected a PermissionRequest answer')
  return output.decision
}

const bash = parsedPayload('permissionRequest_bash')
const write = parsedPayload('permissionRequest_write')
const mcp = parsedPayload('permissionRequest_mcp')
const askMulti = parsedPayload('permissionRequest_askMulti')
const plan = parsedPayload('permissionRequest_plan')

describe('buildHookResponse: a link', () => {
  const link = parsedLink()

  it('answers done and decline in the measured Elicitation envelope, and a hand-over without a body', () => {
    expect(buildHookResponse(link, { type: 'allow' })).toEqual({
      ok: true,
      body: { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept' } },
    })
    expect(buildHookResponse(link, { type: 'deny', message: '' })).toEqual({
      ok: true,
      body: { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } },
    })
    expect(buildHookResponse(link, { type: 'hand-over' })).toEqual({ ok: true, body: undefined })
  })

  it('refuses every other answer to a link, and a hand-over of anything else', () => {
    const others: UserDecision[] = [
      { type: 'allow-session-edits' },
      { type: 'answer', answers: {} },
      { type: 'allow-with-rules', rules: [{ toolName: 'Bash' }], destination: 'session' },
    ]
    for (const decision of others) {
      expect(buildHookResponse(link, decision), decision.type).toMatchObject({ ok: false, code: 'link-answer-unsupported' })
    }
    for (const request of [bash, write, askMulti, plan]) {
      expect(buildHookResponse(request, { type: 'hand-over' })).toMatchObject({ ok: false, code: 'hand-over-unsupported' })
    }
  })

  it('does not take a filled-in form for the answer to anything else', () => {
    for (const request of [link, bash, write, askMulti, plan]) {
      expect(buildHookResponse(request, { type: 'fill', content: {} })).toMatchObject({ ok: false, code: 'fill-needs-form' })
    }
  })

  it('reads a hand-over from the IPC', () => {
    expect(parseUserDecision({ type: 'hand-over', extra: 1 })).toEqual({ type: 'hand-over' })
  })
})

describe('buildHookResponse: a form', () => {
  const form = parsedForm()
  const content = { name: 'Spring', budget: 200, platform: 'g', days: ['mon'], live: false }

  it('answers the filled-in form with its content, a decline without one, and a hand-over without a body', () => {
    expect(buildHookResponse(form, { type: 'fill', content })).toEqual({
      ok: true,
      body: { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept', content } },
    })
    expect(buildHookResponse(form, { type: 'deny', message: '' })).toEqual({
      ok: true,
      body: { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } },
    })
    expect(buildHookResponse(form, { type: 'hand-over' })).toEqual({ ok: true, body: undefined })
  })

  it('refuses a content the server did not ask for, naming the field', () => {
    expect(buildHookResponse(form, { type: 'fill', content: { ...content, budget: 1 } })).toMatchObject({
      ok: false,
      code: 'form-content-invalid',
      subject: 'Budget',
    })
  })

  it('refuses every other answer: an allow would send no content', () => {
    const others: UserDecision[] = [
      { type: 'allow' },
      { type: 'allow-session-edits' },
      { type: 'answer', answers: {} },
      { type: 'allow-with-rules', rules: [{ toolName: 'Bash' }], destination: 'session' },
    ]
    for (const decision of others) {
      expect(buildHookResponse(form, decision), decision.type).toMatchObject({ ok: false, code: 'form-answer-unsupported' })
    }
  })

  it('reads a filled-in form from the IPC, and not one with an unusable content', () => {
    expect(parseUserDecision({ type: 'fill', content, extra: 1 })).toEqual({ type: 'fill', content })
    expect(parseUserDecision({ type: 'fill' })).toBeUndefined()
    expect(parseUserDecision({ type: 'fill', content: { a: null } })).toBeUndefined()
  })
})

describe('buildHookResponse', () => {
  it('wraps every decision in the measured PermissionRequest envelope', () => {
    const result = buildHookResponse(bash, { type: 'allow' })
    expect(result).toEqual({
      ok: true,
      body: { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } },
    })
  })

  it('refuses a bare allow for a question: it would continue without an answer', () => {
    expect(buildHookResponse(askMulti, { type: 'allow' }).ok).toBe(false)
  })

  it('refuses to approve a plan, which Claude Code ignores from a hook', () => {
    expect(buildHookResponse(plan, { type: 'allow' })).toEqual({
      ok: false,
      code: 'plan-approval-unsupported',
      reason: 'A plan cannot be approved from the hook (a Claude Code limit).',
    })
  })

  it('names each refusal by its code, with an English reason and no host: the app words it, by the code', () => {
    const refusals = [
      buildHookResponse(askMulti, { type: 'allow' }),
      buildHookResponse(plan, { type: 'deny' }),
      buildHookResponse(bash, { type: 'allow-with-rules', rules: [], destination: 'localSettings' }),
      buildHookResponse(bash, { type: 'allow-session-edits' }),
      buildHookResponse(bash, { type: 'answer', answers: {} }),
    ]
    expect(refusals.map((result) => (result.ok ? 'ok' : result.code))).toEqual([
      'question-needs-answer',
      'plan-deny-needs-feedback',
      'rules-empty',
      'session-edits-need-edit',
      'answer-needs-question',
    ])
    for (const result of refusals) {
      if (result.ok) continue
      expect(result.reason).toMatch(/^[A-Z][\x20-\x7e]+\.$/)
      expect(result.reason).not.toMatch(/VS ?Code|terminal/)
    }
  })

  it('denies with the trimmed message the model will read, or without one', () => {
    expect(decisionOf(buildHookResponse(bash, { type: 'deny', message: '  ne töröld  ' }))).toEqual({
      behavior: 'deny',
      message: 'ne töröld',
    })
    expect(decisionOf(buildHookResponse(bash, { type: 'deny' }))).toEqual({ behavior: 'deny' })
    expect(decisionOf(buildHookResponse(bash, { type: 'deny', message: '   ' }))).toEqual({ behavior: 'deny' })
  })

  it('rejects a plan only with feedback, because the session replans from it', () => {
    expect(buildHookResponse(plan, { type: 'deny' }).ok).toBe(false)
    expect(decisionOf(buildHookResponse(plan, { type: 'deny', message: 'a fájl neve más legyen' }))).toEqual({
      behavior: 'deny',
      message: 'a fájl neve más legyen',
    })
  })

  it('adds an edited rule at machine level, exactly as given', () => {
    // Measured (spike K4, K5): Claude Code writes even a rule we made up, to the given destination.
    const decision = decisionOf(
      buildHookResponse(bash, {
        type: 'allow-with-rules',
        rules: [{ toolName: 'Bash', ruleContent: 'echo spike-a > a.txt' }],
        destination: 'userSettings',
      }),
    )
    expect(decision).toEqual({
      behavior: 'allow',
      updatedPermissions: [
        {
          type: 'addRules',
          rules: [{ toolName: 'Bash', ruleContent: 'echo spike-a > a.txt' }],
          behavior: 'allow',
          destination: 'userSettings',
        },
      ],
    })
  })

  it('adds a rule for the session only: Claude Code keeps it in memory and writes no file', () => {
    const decision = decisionOf(
      buildHookResponse(bash, {
        type: 'allow-with-rules',
        rules: [{ toolName: 'Bash', ruleContent: 'echo spike-a *' }],
        destination: 'session',
      }),
    )
    expect(decision).toEqual({
      behavior: 'allow',
      updatedPermissions: [
        { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'echo spike-a *' }], behavior: 'allow', destination: 'session' },
      ],
    })
  })

  it('omits ruleContent for an MCP rule instead of sending it as undefined', () => {
    const result = buildHookResponse(mcp, {
      type: 'allow-with-rules',
      rules: [{ toolName: 'mcp__claude-vscode__getDiagnostics' }],
      destination: 'localSettings',
    })
    expect(result.ok).toBe(true)
    expect(JSON.stringify(result)).not.toContain('ruleContent')
  })

  it('refuses rules for a file write, and an empty rule list for anything', () => {
    expect(
      buildHookResponse(write, { type: 'allow-with-rules', rules: [{ toolName: 'Write' }], destination: 'localSettings' }).ok,
    ).toBe(false)
    expect(buildHookResponse(bash, { type: 'allow-with-rules', rules: [], destination: 'localSettings' }).ok).toBe(false)
  })

  it('switches the session to accept edits only for a file write', () => {
    expect(decisionOf(buildHookResponse(write, { type: 'allow-session-edits' }))).toEqual({
      behavior: 'allow',
      updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
    })
    expect(buildHookResponse(bash, { type: 'allow-session-edits' }).ok).toBe(false)
  })

  it('answers every question, keeping the original questions in updatedInput', () => {
    const answers = { 'Milyen gyümölcsöket szeretsz?': 'Alma, Banán', 'Mi a kedvenc színed?': 'levendula' }
    const decision = decisionOf(buildHookResponse(askMulti, { type: 'answer', answers }))
    expect(decision['behavior']).toBe('allow')
    expect(decision['updatedInput']).toEqual({ ...askMulti.toolInput, answers })
  })

  it('refuses an answer that leaves a question blank, or an answer to a non-question', () => {
    expect(
      buildHookResponse(askMulti, { type: 'answer', answers: { 'Milyen gyümölcsöket szeretsz?': 'Alma' } }).ok,
    ).toBe(false)
    expect(buildHookResponse(bash, { type: 'answer', answers: {} }).ok).toBe(false)
  })

  it('refuses any answer when the questions could not be read: never an allow with no answers', () => {
    // If the shape of `tool_input.questions` changes, the parser drops everything and the list is
    // empty. The per-question check would then refuse nothing.
    const raw = hookPayload('permissionRequest_askMulti')
    const unknownShape = parsePermissionRequest({
      ...raw,
      tool_input: { questions: [{ prompt: 'Milyen gyümölcsöket szeretsz?', choices: ['Alma'] }] },
    })
    if (unknownShape === undefined) throw new Error('payload did not parse')
    expect(unknownShape.kind).toBe('question')
    expect(unknownShape.questions).toEqual([])

    expect(buildHookResponse(unknownShape, { type: 'answer', answers: {} })).toEqual({
      ok: false,
      code: 'questions-unreadable',
      reason: 'The questions could not be read.',
    })
    expect(
      buildHookResponse(unknownShape, { type: 'answer', answers: { 'Milyen gyümölcsöket szeretsz?': 'Alma' } }).ok,
    ).toBe(false)
    // The way out: a deny with a message still goes through.
    expect(decisionOf(buildHookResponse(unknownShape, { type: 'deny', message: 'a VS Code-ban válaszolok' }))).toEqual({
      behavior: 'deny',
      message: 'a VS Code-ban válaszolok',
    })
  })

  it('refuses an answer with a key that is not one of the questions', () => {
    const answers = {
      'Milyen gyümölcsöket szeretsz?': 'Alma',
      'Mi a kedvenc színed?': 'kék',
      'Ilyen kérdés nincs': 'mégis',
    }
    expect(buildHookResponse(askMulti, { type: 'answer', answers })).toEqual({
      ok: false,
      code: 'unknown-question',
      reason: 'There is no such question. "Ilyen kérdés nincs"',
      subject: 'Ilyen kérdés nincs',
    })
  })

  it('names the question left without an answer', () => {
    const missing = buildHookResponse(askMulti, { type: 'answer', answers: { 'Milyen gyümölcsöket szeretsz?': 'Alma' } })
    expect(missing).toMatchObject({ ok: false, code: 'missing-answer', subject: 'Mi a kedvenc színed?' })
  })
})

describe('joinAnswerLabels', () => {
  it('joins with comma and space, the documented multi-select form', () => {
    expect(joinAnswerLabels(['Alma', 'Banán'])).toBe('Alma, Banán')
  })
})

describe('parseUserDecision: the IPC boundary', () => {
  it('accepts each well-formed decision', () => {
    expect(parseUserDecision({ type: 'allow' })).toEqual({ type: 'allow' })
    expect(parseUserDecision({ type: 'deny', message: 'x' })).toEqual({ type: 'deny', message: 'x' })
    expect(parseUserDecision({ type: 'deny' })).toEqual({ type: 'deny' })
    expect(parseUserDecision({ type: 'allow-session-edits' })).toEqual({ type: 'allow-session-edits' })
    expect(
      parseUserDecision({ type: 'allow-with-rules', destination: 'userSettings', rules: [{ toolName: 'Bash', ruleContent: 'ls *' }] }),
    ).toEqual({ type: 'allow-with-rules', destination: 'userSettings', rules: [{ toolName: 'Bash', ruleContent: 'ls *' }] })
    expect(parseUserDecision({ type: 'answer', answers: { q: 'a' } })).toEqual({ type: 'answer', answers: { q: 'a' } })
  })

  it('accepts each rule destination the panel offers', () => {
    for (const destination of ['session', 'localSettings', 'userSettings']) {
      expect(parseUserDecision({ type: 'allow-with-rules', destination, rules: [{ toolName: 'Bash', ruleContent: 'ls *' }] })).toEqual({
        type: 'allow-with-rules',
        destination,
        rules: [{ toolName: 'Bash', ruleContent: 'ls *' }],
      })
    }
  })

  it('rejects anything malformed, and never throws', () => {
    for (const garbage of [
      null,
      'allow',
      { type: 'approve' },
      { type: 'deny', message: 7 },
      { type: 'allow-with-rules', destination: 'projectSettings', rules: [] },
      { type: 'allow-with-rules', destination: 'Session', rules: [{ toolName: 'Bash' }] },
      { type: 'allow-with-rules', rules: [{ toolName: 'Bash' }] },
      { type: 'allow-with-rules', destination: 'userSettings', rules: [{ ruleContent: 'x' }] },
      { type: 'answer', answers: { q: 1 } },
      { type: 'answer', answers: [] },
    ]) {
      expect(() => parseUserDecision(garbage)).not.toThrow()
      expect(parseUserDecision(garbage)).toBeUndefined()
    }
  })
})

describe('buildHookResponse: unreadable request', () => {
  const blindBash = parsePermissionRequest({ session_id: 's', tool_name: 'Bash', tool_input: { cmd: 'rm -rf /' } })
  const blindEdit = parsePermissionRequest({ session_id: 's', tool_name: 'Edit', tool_input: { path: 'x' } })
  if (blindBash === undefined || blindEdit === undefined) throw new Error('payload did not parse')

  it('refuses every allow variant, since the panel cannot show what would be approved', () => {
    const rules: UserDecision = { type: 'allow-with-rules', rules: [{ toolName: 'Bash' }], destination: 'localSettings' }
    for (const result of [
      buildHookResponse(blindBash, { type: 'allow' }),
      buildHookResponse(blindBash, rules),
      buildHookResponse(blindEdit, { type: 'allow' }),
      buildHookResponse(blindEdit, { type: 'allow-session-edits' }),
    ]) {
      expect(result).toMatchObject({ ok: false, code: 'unreadable-request' })
    }
  })

  it('still lets the user deny it', () => {
    expect(decisionOf(buildHookResponse(blindBash, { type: 'deny' }))).toEqual({ behavior: 'deny' })
    expect(decisionOf(buildHookResponse(blindEdit, { type: 'deny', message: 'nem' }))).toEqual({
      behavior: 'deny',
      message: 'nem',
    })
  })
})
