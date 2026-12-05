import type { AppRuleProblem } from '@claudeswitcher/core'
import { appRuleProblem } from '@claudeswitcher/core/browser'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import { appRuleProblemText, type AppRuleRequest } from '../shared/app-rules.js'
import { sessionHost } from '../shared/request-source.js'
import { RuleEditor } from './RuleEditor.js'
import {
  appRuleChecks,
  broadRules,
  editorRows,
  isVolumeRoot,
  RULE_EDITOR_MAX_ROWS,
  RULE_EDITOR_MIN_ROWS,
  ruleEditorSeed,
  suggestionTooltip,
  unparsableLineText,
} from './rule-editor.js'

describe('editorRows', () => {
  it('grows with the line count between the minimum and the cap', () => {
    expect(editorRows('Bash(ls *)')).toBe(RULE_EDITOR_MIN_ROWS)
    expect(editorRows('a\nb\nc\nd\ne')).toBe(5)
    expect(editorRows(Array.from({ length: 50 }, () => 'Bash(x)').join('\n'))).toBe(RULE_EDITOR_MAX_ROWS)
  })
})

describe('suggestionTooltip', () => {
  it('is undefined without a suggestion, so nothing changes on the buttons', () => {
    expect(suggestionTooltip([])).toBeUndefined()
  })

  it('lists the suggested rules exactly as the editor will start with them', () => {
    const rules = [{ toolName: 'Bash', ruleContent: 'node -e *' }, { toolName: 'mcp__x__y' }]
    expect(suggestionTooltip(rules)).toBe(`A Claude Code szabályt javasol:\n${ruleEditorSeed(rules).text}`)
  })

  it('says how many multi-line suggestions the editor leaves out', () => {
    expect(
      suggestionTooltip([
        { toolName: 'Bash', ruleContent: 'cat <<END\nx\nEND' },
        { toolName: 'Bash', ruleContent: 'ls *' },
      ]),
    ).toBe('A Claude Code szabályt javasol:\nBash(ls *)\nEgy javasolt szabály többsoros, a szerkesztő kihagyja.')
    expect(
      suggestionTooltip([
        { toolName: 'Bash', ruleContent: 'a\nb' },
        { toolName: 'Bash', ruleContent: 'c\nd' },
      ]),
    ).toBe('A Claude Code szabályt javasol:\n2 javasolt szabály többsoros, a szerkesztő kihagyja.')
  })
})

describe('ruleEditorSeed', () => {
  it('writes one suggested rule per line', () => {
    expect(ruleEditorSeed([{ toolName: 'Bash', ruleContent: 'ls *' }, { toolName: 'mcp__x__y' }])).toEqual({
      text: 'Bash(ls *)\nmcp__x__y',
      multiline: 0,
    })
  })

  it('leaves out a suggestion with a line break, which the editor would split into several rules', () => {
    expect(
      ruleEditorSeed([
        { toolName: 'Bash', ruleContent: 'cat <<END\nrm -rf x\nEND' },
        { toolName: 'Bash', ruleContent: 'a\r\nb' },
        { toolName: 'Bash', ruleContent: 'ls *' },
      ]),
    ).toEqual({ text: 'Bash(ls *)', multiline: 2 })
  })
})

describe('unparsableLineText', () => {
  it('names the line by its number, and quotes it the Hungarian way', () => {
    expect(unparsableLineText(1, 'Bash(')).toBe('Ez nem szabály (1. sor): „Bash(”')
    expect(unparsableLineText(5, 'x')).toBe('Ez nem szabály (5. sor): „x”')
  })

  it('reads in English, quoted the English way', () => {
    useBuiltInLanguage('en')
    expect(unparsableLineText(2, 'Bash(')).toBe('Line 2 is not a rule: “Bash(”')
  })
})

describe('broadRules', () => {
  it('flags a bare tool rule and a wildcard-only content, both needing confirmation', () => {
    expect(
      broadRules([
        { toolName: 'Bash' },
        { toolName: 'Write' },
        { toolName: 'Bash', ruleContent: '*' },
        { toolName: 'Bash', ruleContent: ':*' },
        { toolName: 'Bash', ruleContent: ' * ' },
      ]),
    ).toEqual([
      { rule: 'Bash', confirm: true },
      { rule: 'Write', confirm: true },
      { rule: 'Bash(*)', confirm: true },
      { rule: 'Bash(:*)', confirm: true },
      { rule: 'Bash( * )', confirm: true },
    ])
  })

  it('notes a bare MCP tool rule without asking for confirmation, since that is its normal form', () => {
    expect(broadRules([{ toolName: 'mcp__github__create_issue' }])).toEqual([
      { rule: 'mcp__github__create_issue', confirm: false },
    ])
  })

  it('leaves a rule with real content alone', () => {
    expect(
      broadRules([
        { toolName: 'Bash', ruleContent: 'ls *' },
        { toolName: 'Bash', ruleContent: 'git:*' },
        { toolName: 'WebFetch', ruleContent: 'domain:example.com' },
      ]),
    ).toEqual([])
  })
})

describe('isVolumeRoot', () => {
  it('is true for a drive root and a share root, false for a folder under them or a relative path', () => {
    expect(['p:/', 'P:\\', '//server/share', 'p:\\proj\\alpha', '//server/share/alpha', 'proj'].map(isVolumeRoot)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ])
  })
})

describe('appRuleChecks', () => {
  const session = { cwd: 'p:/proj/alpha', entrypoint: 'claude-vscode' }
  const request: AppRuleRequest = {
    kind: 'tool',
    readable: true,
    released: false,
    toolName: 'Bash',
    toolInput: { command: 'git commit -m x' },
    cwd: 'p:/proj/alpha',
  }

  it('gives the text of every core refusal, one per refused rule', () => {
    const refused: [string, AppRuleProblem][] = [
      ['Bash(a\nb)', 'line-break'],
      ['Bash(git commit *) x', 'malformed'],
      ['Read(x)', 'tool-not-allowed'],
      ['Bash', 'bare-tool'],
      ['Bash(*)', 'wildcard-only'],
      ['Bash(git commit -m "x")', 'quote'],
      ['Bash(./gradlew *)', 'no-program'],
      ['Bash(git * main)', 'inner-wildcard'],
      ['WebFetch(domain:*)', 'webfetch-form'],
      ['mcp__github', 'mcp-form'],
    ]
    for (const [rule, problem] of refused) {
      expect(appRuleProblem(rule), rule).toBe(problem)
      const checks = appRuleChecks([rule], request, session)
      expect(checks.problems).toEqual([appRuleProblemText(rule, problem)])
      expect(checks.problems[0]).toContain(rule)
      expect(checks.missesRequest).toBe(false)
    }
    expect(appRuleChecks(['Bash(git commit *)', 'Bash', 'Read(x)'], request, session).problems).toHaveLength(2)
  })

  it('gives every problem code its own text, in Hungarian without a dash and in English, and the editor cannot submit it', () => {
    // A `Record`, so a code core adds fails the type check here until it has a rule.
    const example: Record<AppRuleProblem, string> = {
      'line-break': 'Bash(a\nb)',
      malformed: 'Bash(git commit *) x',
      'tool-not-allowed': 'Read(x)',
      'bare-tool': 'Bash',
      'wildcard-only': 'Bash(*)',
      quote: 'Bash(git commit -m "x")',
      'no-program': 'Bash(./gradlew *)',
      'inner-wildcard': 'Bash(git * main)',
      'webfetch-form': 'WebFetch(domain:*)',
      'mcp-form': 'mcp__github',
    }
    const codes = Object.keys(example) as AppRuleProblem[]
    /** The editor's submit button for `initial`, as it first renders. */
    const submitButton = (initial: string): string | undefined =>
      /<button type="submit"[^>]*>/.exec(
        renderToStaticMarkup(
          createElement(RuleEditor, {
            initial,
            multilineSuggestions: 0,
            scope: { kind: 'app', request, session },
            busy: false,
            host: sessionHost(session.entrypoint),
            onSubmit: () => undefined,
            onCancel: () => undefined,
          }),
        ),
      )?.[0]
    for (const language of ['hu', 'en'] as const) {
      useBuiltInLanguage(language)
      const texts = codes.map((code) => {
        const rule = example[code]
        expect(appRuleProblem(rule), rule).toBe(code)
        const text = appRuleProblemText(rule, code)
        expect(text).toContain(rule)
        if (language === 'hu') expect(text).not.toMatch(/[–—]/)
        // The editor reads one rule per line, so the line-break example arrives as two lines that do
        // not parse: the submit stays disabled all the same.
        expect(submitButton(rule), `${language} ${code}`).toContain('disabled=""')
        return text.replace(rule, '')
      })
      expect(new Set(texts).size).toBe(codes.length)
    }
    expect(submitButton('Bash(git commit *)')).not.toContain('disabled')
  })

  it('asks a confirmation for a single-word prefix and a subdomain wildcard, not for a longer prefix', () => {
    expect(appRuleChecks(['Bash(git *)', 'Bash(git commit *)', 'WebFetch(domain:*.example.com)'], request, session).confirm).toEqual([
      'Bash(git *)',
      'WebFetch(domain:*.example.com)',
    ])
  })

  it('warns when the rules would not allow the request at hand, and only then', () => {
    expect(appRuleChecks(['Bash(git commit *)'], request, session).missesRequest).toBe(false)
    expect(appRuleChecks(['Bash(git push *)'], request, session).missesRequest).toBe(true)
    // The request's cwd outside the project: the host would not apply the rule either.
    expect(appRuleChecks(['Bash(git commit *)'], { ...request, cwd: 'p:/proj/beta' }, session).missesRequest).toBe(true)
    expect(appRuleChecks([], request, session).missesRequest).toBe(false)
  })
})
