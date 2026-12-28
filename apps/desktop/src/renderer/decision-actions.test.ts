import type { DecisionKind } from '@claudeswitcher/core'
import { describe, expect, it } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import { autoAcceptTakes } from '../shared/auto-accept.js'
import {
  ACTION_BUTTONS,
  appRuleScopeText,
  buttonsFor,
  isActivationTarget,
  isSubmitChord,
  isTypingTarget,
  isRuleAction,
  isUnreadableQuestion,
  offersAppRule,
  readDecideResult,
  readOverlaySettings,
  ruleDecision,
  ruleScopeLabel,
  ruleScopeText,
  shortcutFor,
  SUBMIT_CHORD_LABEL,
  type ClaudeRuleAction,
} from './decision-actions.js'

describe('shortcutFor', () => {
  it('maps the command keys, case-insensitively', () => {
    expect(['a', 'd', 's', 'p', 'g', 'i', 'A', 'S', 'I'].map((key) => shortcutFor('tool', key, true, true))).toEqual([
      'allow',
      'deny',
      'rule-session',
      'rule-project',
      'rule-machine',
      'rule-app',
      'allow',
      'rule-session',
      'rule-app',
    ])
    expect(shortcutFor('tool', 'x', true, true)).toBeUndefined()
  })

  it('maps I only where the panel offers "Itt mindig"', () => {
    expect(shortcutFor('tool', 'i', true, false)).toBeUndefined()
    expect(shortcutFor('tool', 'a', true, false)).toBe('allow')
  })

  it('offers session edits for a file write on E, and nothing on the rule letters of a command', () => {
    expect(shortcutFor('edit', 'e', true, true)).toBe('session-edits')
    expect(shortcutFor('tool', 'e', true, true)).toBeUndefined()
    for (const key of ['s', 'p', 'g', 'i']) expect(shortcutFor('edit', key, true, true)).toBeUndefined()
  })

  it('has no key for a question: it can only be answered through the form', () => {
    for (const key of ['a', 'd', 'p', 'g', 's', 'i']) expect(shortcutFor('question', key, true, true)).toBeUndefined()
  })

  it('has no key for a plan: a stray key must not reject it, and approval happens in VS Code', () => {
    for (const key of ['a', 'd', 'p', 'g', 's', 'i']) expect(shortcutFor('plan', key, true, true)).toBeUndefined()
  })
})

describe('"Itt mindig"', () => {
  const tool = { kind: 'tool' as const, readable: true, released: false }
  const interactive = { standsOut: false }
  const ALPHA = 'p:\\proj\\alpha'

  it('is the last rule button, I, armed-gated', () => {
    const last = ACTION_BUTTONS.tool.at(-1)
    expect([last?.action, last?.key, last?.needsArming]).toEqual(['rule-app', 'i', true])
    expect(isRuleAction('rule-app')).toBe(true)
  })

  it('is offered for a readable, held tool request of an interactive session in a project', () => {
    expect(offersAppRule(tool, interactive, ALPHA)).toBe(true)
    expect(buttonsFor('tool', true).map((button) => button.key)).toEqual(['a', 'd', 's', 'p', 'g', 'i'])
  })

  it('is not offered for an edit, a question, a plan, an unreadable or released request', () => {
    for (const kind of ['edit', 'question', 'plan'] as const) expect(offersAppRule({ ...tool, kind }, interactive, ALPHA)).toBe(false)
    expect(offersAppRule({ ...tool, readable: false }, interactive, ALPHA)).toBe(false)
    expect(offersAppRule({ ...tool, released: true }, interactive, ALPHA)).toBe(false)
  })

  it('is not offered for a session that stands out, an unknown session, or a folder without a project key', () => {
    expect(offersAppRule(tool, { standsOut: true }, ALPHA)).toBe(false)
    expect(offersAppRule(tool, interactive, undefined)).toBe(false)
    expect(offersAppRule(tool, interactive, 'proj\\alpha')).toBe(false)
    expect(buttonsFor('tool', false).map((button) => button.key)).toEqual(['a', 'd', 's', 'p', 'g'])
  })

  it('names the project folder in its scope text, in its display form', () => {
    expect(appRuleScopeText(ALPHA)).toBe(
      'Itt mindig (app): ebben a projektben (P:\\proj\\alpha) az app engedélyezi, Claude Code szabályfájlja nem változik.',
    )
    expect(appRuleScopeText(ALPHA)).not.toMatch(/[–—]/)
    expect(ruleScopeLabel('rule-app')).toBe('Itt mindig')
  })
})

describe('ACTION_BUTTONS labels', () => {
  it('names every button in full words: an ellipsis would read as a cut-off label', () => {
    const labels = Object.values(ACTION_BUTTONS).flatMap((buttons) => buttons.map((button) => button.label))
    for (const label of labels) expect(label).not.toContain('…')
    expect(ACTION_BUTTONS.tool.map((button) => button.label)).toEqual([
      'Engedélyezés',
      'Tiltás',
      'Sessionszabály',
      'Projektszabály',
      'Gépszintű szabály',
      'Itt mindig (app)',
    ])
  })

  it('reads its labels in the language active when they are shown', () => {
    useBuiltInLanguage('en')
    expect(ACTION_BUTTONS.tool.map((button) => button.label)).toEqual([
      'Allow',
      'Deny',
      'Session rule',
      'Project rule',
      'Machine rule',
      'Always here (app)',
    ])
  })
})

describe('the rule buttons', () => {
  const actions: ClaudeRuleAction[] = ['rule-session', 'rule-project', 'rule-machine']

  it('come in the tool row narrowest scope first, the app rule last, each one armed-gated', () => {
    const rules = ACTION_BUTTONS.tool.filter((button) => isRuleAction(button.action))
    expect(rules.map((button) => [button.action, button.key])).toEqual([
      ['rule-session', 's'],
      ['rule-project', 'p'],
      ['rule-machine', 'g'],
      ['rule-app', 'i'],
    ])
    for (const button of rules) expect(button.needsArming).toBe(true)
  })

  it('send the rules to the destination of their scope', () => {
    const rules = [{ toolName: 'Bash', ruleContent: 'node -e *' }]
    expect(actions.map((action) => ruleDecision(action, rules))).toEqual([
      { type: 'allow-with-rules', rules, destination: 'session' },
      { type: 'allow-with-rules', rules, destination: 'localSettings' },
      { type: 'allow-with-rules', rules, destination: 'userSettings' },
    ])
  })

  it('are the only rule actions', () => {
    expect(isRuleAction('allow')).toBe(false)
    expect(isRuleAction('deny')).toBe(false)
    expect(isRuleAction('session-edits')).toBe(false)
  })

  it('say their scope after their label, the session rule that it ends with the session and goes into no file', () => {
    expect(ruleScopeText('rule-session')).toBe(
      'Sessionszabály: csak ebben a sessionben érvényes, amíg az véget nem ér, és nem kerül fájlba.',
    )
    for (const action of actions) {
      expect(ruleScopeText(action)).not.toMatch(/[–—]/)
    }
  })
})

describe('the auto-accept mode and the allow button', () => {
  it('takes exactly the kinds whose button row has the plain allow button', () => {
    const kinds = Object.keys(ACTION_BUTTONS) as DecisionKind[]
    const withAllow = kinds.filter((kind) => ACTION_BUTTONS[kind].some((button) => button.action === 'allow'))
    const taken = kinds.filter((kind) => autoAcceptTakes({ kind, readable: true, released: false, toolInput: {} }))
    expect(taken).toEqual(withAllow)
    expect(taken).toEqual(['tool', 'edit'])
  })
})

describe('isTypingTarget', () => {
  it('is true for text fields, so keys there belong to the field', () => {
    expect(isTypingTarget({ tagName: 'INPUT' })).toBe(true)
    expect(isTypingTarget({ tagName: 'TEXTAREA' })).toBe(true)
    expect(isTypingTarget({ tagName: 'SELECT' })).toBe(true)
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true)
  })

  it('is false for everything else', () => {
    expect(isTypingTarget({ tagName: 'BUTTON' })).toBe(false)
    expect(isTypingTarget(null)).toBe(false)
    expect(isTypingTarget('INPUT')).toBe(false)
  })
})

describe('isActivationTarget', () => {
  // The DOM element's shape the function reads: tagName, role (ARIA reflection) and the parent.
  function element(tagName: string, parentElement: unknown = null, role: string | null = null): unknown {
    return { tagName, role, parentElement }
  }

  it('is true for a button, a summary and a link, so Enter activates them', () => {
    expect(isActivationTarget(element('BUTTON'))).toBe(true)
    expect(isActivationTarget(element('SUMMARY'))).toBe(true)
    expect(isActivationTarget(element('A'))).toBe(true)
    expect(isActivationTarget(element('DIV', null, 'button'))).toBe(true)
  })

  it('is true inside one, e.g. the <kbd> in a button', () => {
    expect(isActivationTarget(element('KBD', element('BUTTON', element('DIV'))))).toBe(true)
    expect(isActivationTarget(element('SPAN', element('SPAN', element('SUMMARY'))))).toBe(true)
  })

  it('is false for the body and other elements, so Enter still jumps to VS Code there', () => {
    expect(isActivationTarget(element('BODY', element('HTML')))).toBe(false)
    expect(isActivationTarget(element('LI', element('UL', element('BODY'))))).toBe(false)
    expect(isActivationTarget(element('DIV', null, 'list'))).toBe(false)
    expect(isActivationTarget(null)).toBe(false)
    expect(isActivationTarget('BUTTON')).toBe(false)
  })
})

describe('isSubmitChord', () => {
  it('is Ctrl+Enter, the submit key of the multi-line fields', () => {
    expect(isSubmitChord({ key: 'Enter', ctrlKey: true })).toBe(true)
  })

  it('leaves a plain Enter to the textarea (a new line) and ignores other Ctrl keys', () => {
    expect(isSubmitChord({ key: 'Enter', ctrlKey: false })).toBe(false)
    expect(isSubmitChord({ key: 'a', ctrlKey: true })).toBe(false)
  })

  it('has a label that names the same chord', () => {
    expect(SUBMIT_CHORD_LABEL).toBe('Ctrl+Enter')
  })
})

describe('readDecideResult', () => {
  it('reads the main process\'s answer, and turns anything else into a readable failure', () => {
    expect(readDecideResult({ ok: true })).toEqual({ ok: true })
    expect(readDecideResult({ ok: false, reason: 'lezárult' })).toEqual({ ok: false, reason: 'lezárult' })
    expect(readDecideResult(undefined).ok).toBe(false)
    expect(readDecideResult({ ok: false }).ok).toBe(false)
  })
})

describe('readOverlaySettings', () => {
  it('reads the auto-hide setting from main', () => {
    expect(readOverlaySettings({ hideAfterLastDecision: false })).toEqual({ hideAfterLastDecision: false })
    expect(readOverlaySettings({ hideAfterLastDecision: true })).toEqual({ hideAfterLastDecision: true })
  })

  it('falls back to the default (hide) for anything else: the IPC can carry anything', () => {
    for (const raw of [undefined, null, 'x', {}, { hideAfterLastDecision: 'false' }]) {
      expect(readOverlaySettings(raw)).toEqual({ hideAfterLastDecision: true })
    }
  })
})

describe('isUnreadableQuestion', () => {
  it('flags a question whose list could not be read, so the panel offers jump and deny instead', () => {
    expect(isUnreadableQuestion({ kind: 'question', questions: [] })).toBe(true)
  })

  it('leaves a readable question and every other kind alone', () => {
    const question = { question: 'Mi a kedvenc színed?', multiSelect: false, options: [] }
    expect(isUnreadableQuestion({ kind: 'question', questions: [question] })).toBe(false)
    expect(isUnreadableQuestion({ kind: 'tool', questions: [] })).toBe(false)
    expect(isUnreadableQuestion({ kind: 'plan', questions: [] })).toBe(false)
  })
})

describe('shortcutFor: unreadable request', () => {
  it('leaves only deny on the keyboard, since no allow can go out for it', () => {
    expect(['a', 'd', 's', 'p', 'g', 'i'].map((key) => shortcutFor('tool', key, false, true))).toEqual([
      undefined,
      'deny',
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    expect(['a', 'd', 'e'].map((key) => shortcutFor('edit', key, false, false))).toEqual([undefined, 'deny', undefined])
  })
})
