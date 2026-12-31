import type { SessionActivity } from '@claudeswitcher/core'
import type { PendingDecisionView, SessionFacts } from '@claudeswitcher/daemon'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import { agentLabel } from './agent-label.js'
import { ACTION_BUTTONS, DENY_BUTTON, offersAppRule, SUBMIT_CHORD_LABEL, shortcutFor } from './decision-actions.js'
import { DecisionPanel } from './DecisionPanel.js'
import { requestSource, sessionHost } from '../shared/request-source.js'
import { RuleEditor } from './RuleEditor.js'

/** The session rule's scope line (decision-actions.ts `ruleScopeText`), spelled out: the test pins the wording. */
const SESSION_SCOPE = 'Sessionszabály: csak ebben a sessionben érvényes, amíg az véget nem ér, és nem kerül fájlba.'
const PROJECT_SCOPE = 'Projektszabály: csak ebben a projektben (.claude/settings.local.json).'
const MACHINE_SCOPE = 'Gépszintű szabály: minden projektre és sessionre érvényes (~/.claude/settings.json).'

/** An invented VS Code session in an invented project, as the registry lists it. */
const ALPHA_SESSION: SessionFacts = { cwd: 'p:\\proj\\alpha', entrypoint: 'claude-vscode' }

function bashDecision(overrides: Partial<PendingDecisionView> = {}): PendingDecisionView {
  return {
    id: 'd1',
    sessionId: '3f1c2a9e-7b4d-4e8a-9c21-5d6e7f8a9b0c',
    cwd: 'p:\\proj\\alpha',
    toolName: 'Bash',
    toolInput: { command: 'node -e "require(\'fs\').writeFileSync(\'a.txt\', \'a\')"', description: 'Writes a.txt' },
    kind: 'tool',
    summary: 'node -e "require(\'fs\').writeFileSync(\'a.txt\', \'a\')"',
    description: 'Writes a.txt',
    suggestedRules: [],
    questions: [],
    readable: true,
    createdAt: 1,
    released: false,
    ...overrides,
  }
}

/**
 * The panel's first render, without effects: what the user sees at the moment it appears. Without
 * `session` the row has no session, as for a request the registry does not list.
 */
function render(
  decision: PendingDecisionView,
  shownArmedAt = 0,
  entrypoint?: string,
  activity?: SessionActivity,
  session?: SessionFacts,
): string {
  return renderToStaticMarkup(
    createElement(DecisionPanel, {
      decision,
      source: requestSource(entrypoint),
      session,
      sourceAgent: agentLabel(activity),
      agentLabel: undefined,
      remoteControl: false,
      keyHistory: { current: { shownArmedAt, lastTypedAt: undefined, lastActedAt: 0 } },
      questionFocus: { current: null },
      linkOpenedAt: undefined,
      formDraft: undefined,
      onFormDraft: () => undefined,
      questionDraft: undefined,
      onQuestionDraft: () => undefined,
      onLinkOpened: () => undefined,
      onDecided: () => undefined,
      onJump: () => undefined,
    }),
  )
}

describe('DecisionPanel layout', () => {
  it('puts the description above the command, so a long command does not push it out of view', () => {
    const html = render(bashDecision())
    const description = html.indexOf('decision-description')
    const command = html.indexOf('decision-summary')
    expect(description).toBeGreaterThan(-1)
    expect(command).toBeGreaterThan(description)
  })

  it('keeps the sandbox warning above the description', () => {
    const html = render(
      bashDecision({ toolInput: { command: 'node -e "1"', description: 'Runs node', dangerouslyDisableSandbox: true } }),
    )
    expect(html.indexOf('decision-warning')).toBeGreaterThan(-1)
    expect(html.indexOf('decision-description')).toBeGreaterThan(html.indexOf('decision-warning'))
  })

  it('shows no description paragraph when the tool gives none', () => {
    expect(render(bashDecision({ description: undefined }))).not.toContain('decision-description')
  })

  it('puts the git lines between the description and the command, a dangerous one as a warning', () => {
    const command = 'git add -A && git push --force'
    const html = render(bashDecision({ toolInput: { command, description: 'Pushes' }, summary: command, description: 'Pushes' }))
    const description = html.indexOf('decision-description')
    const normalLine = html.indexOf('<p class="git-explain"><code class="git-call">git add</code> · ')
    const dangerLine = html.indexOf('<p class="decision-warning">Veszélyes: <code class="git-call">git push --force</code> · ')
    expect(description).toBeGreaterThan(-1)
    expect(normalLine).toBeGreaterThan(description)
    expect(dangerLine).toBeGreaterThan(normalLine)
    expect(html.indexOf('decision-summary')).toBeGreaterThan(dangerLine)
  })

  it('shows no git line for a command without git', () => {
    expect(render(bashDecision())).not.toContain('git-call')
  })

  it('shows the line count of a multi-line command in the header', () => {
    expect(render(bashDecision({ summary: 'node a.js\nnode b.js' }))).toContain('<span class="decision-lines">2 sor</span>')
    useBuiltInLanguage('en')
    expect(render(bashDecision({ summary: 'node a.js\n'.repeat(1200) + 'node b.js' }))).toContain('<span class="decision-lines">1,201 lines</span>')
  })
})

describe('question request', () => {
  const question = (text: string, header: string) => ({
    question: text,
    header,
    multiSelect: false,
    options: [{ label: 'Alpha' }, { label: 'Beta' }],
  })

  it('shows the first question once, in its form, with a tab per question, without the summary block or its line count', () => {
    const first = 'Which build\nshould run first?'
    const html = render(
      bashDecision({
        kind: 'question',
        toolName: 'AskUserQuestion',
        toolInput: {},
        summary: first,
        description: undefined,
        questions: [question(first, 'Build'), question('Which target?', 'Target')],
      }),
    )
    expect(html).not.toContain('decision-summary')
    expect(html).not.toContain('decision-lines')
    // The question text once, besides its tab's tooltip (`title`, escaped by React).
    expect(html.split(`>${first}</p>`)).toHaveLength(2)
    // The second question shows only as its tab until it is opened.
    expect(html).not.toContain('>Which target?</p>')
    expect(html).toContain('Build</button>')
    expect(html).toContain('Target</button>')
    // Nothing else goes into the scrolling area, so it is left out instead of showing an empty band.
    expect(html).not.toContain('decision-scroll')
  })

  it('shows the question in the summary block once the app released it: only the jump row is below', () => {
    const html = render(
      bashDecision({
        kind: 'question',
        toolName: 'AskUserQuestion',
        toolInput: {},
        summary: 'Which one?',
        description: undefined,
        questions: [question('Which one?', 'Pick')],
        released: true,
      }),
    )
    expect(html).toContain('<pre class="decision-summary">Which one?</pre>')
    expect(html).toContain('Itt már nem dönthető el.')
  })

  it('offers the deny button by its full label when the questions cannot be read', () => {
    const html = render(
      bashDecision({ kind: 'question', toolName: 'AskUserQuestion', toolInput: {}, summary: 'AskUserQuestion', questions: [] }),
    )
    expect(html).toContain('itt nem válaszolható meg.')
    expect(html).toContain(`>${DENY_BUTTON.label}</button>`)
  })
})

describe('plan request', () => {
  const planText = '# Rename the build step\n\nThen run it.'
  const plan = (released: boolean) =>
    bashDecision({
      kind: 'plan',
      toolName: 'ExitPlanMode',
      toolInput: { plan: planText },
      plan: planText,
      summary: 'Rename the build step',
      description: undefined,
      released,
    })

  it('shows the plan once, in the plan panel, without the summary block or an empty scrolling area', () => {
    const html = render(plan(false))
    expect(html).not.toContain('decision-summary')
    expect(html).not.toContain('decision-scroll')
    expect(html.split('Rename the build step')).toHaveLength(2)
  })

  it('shows the plan title in the summary block once the app released it', () => {
    const html = render(plan(true))
    expect(html).toContain('<pre class="decision-summary">Rename the build step</pre>')
    expect(html).not.toContain('class="plan"')
  })
})

describe('request source', () => {
  it('shows the label, the full folder and a non-default mode, plain for VS Code', () => {
    const html = render(bashDecision({ permissionMode: 'acceptEdits' }), 0, 'claude-vscode')
    expect(html).toContain('>VS Code</span>')
    expect(html).not.toContain('stands-out')
    expect(html).toContain('p:\\proj\\alpha · mód: acceptEdits')
  })

  it('emphasises a headless run', () => {
    const html = render(bashDecision(), 0, 'sdk-cli')
    expect(html).toContain('source-label stands-out')
    expect(html).toContain('>claude -p</span>')
    expect(html).not.toContain('mód:')
  })

  it('emphasises a request whose session is not in the registry', () => {
    const html = render(bashDecision())
    expect(html).toContain('source-label stands-out')
    expect(html).toContain('>ismeretlen</span>')
  })

  /** The source line's text, tags removed: what the user reads under the request. */
  const sourceLine = (html: string): string => /<p class="decision-source">(.*?)<\/p>/.exec(html)?.[1]?.replace(/<[^>]*>/g, '') ?? ''

  it("names the main agent's model and effort after the source, outside its emphasis", () => {
    const html = render(bashDecision(), 0, 'sdk-cli', { model: 'claude-opus-5-5', effort: 'medium' })
    expect(sourceLine(html)).toBe('claude -p· Opus 5.5 · mediump:\\proj\\alpha')
    expect(html).toContain('<span class="source-label stands-out" title="Nem interaktívan indított session.">claude -p</span>')
    expect(html).toContain('<span class="source-agent" title="A session fő agentjének modellje (claude-opus-5-5) és gondolkodási szintje.">· Opus 5.5 · medium</span>')
  })

  it('names only the model when the transcript gave no effort, and nothing more without a model', () => {
    expect(sourceLine(render(bashDecision(), 0, 'claude-vscode', { model: 'claude-opus-5-5' }))).toBe('VS Code· Opus 5.5p:\\proj\\alpha')
    expect(sourceLine(render(bashDecision(), 0, 'claude-vscode', { effort: 'medium' }))).toBe('VS Codep:\\proj\\alpha')
    expect(render(bashDecision(), 0, 'claude-vscode', {})).not.toContain('source-agent')
  })
})

describe('Ctrl+Enter label', () => {
  const chordKbd = `<kbd>${SUBMIT_CHORD_LABEL}</kbd>`

  it('names Ctrl+Enter on the submit button of the plan feedback, where Enter starts a new line', () => {
    const html = render(bashDecision({ kind: 'plan', toolName: 'ExitPlanMode', plan: '# Plan', summary: 'Plan' }))
    expect(html).toContain('<textarea')
    expect(html).toContain(chordKbd)
  })

  it('names Ctrl+Enter on the submit button of the rule editor', () => {
    const html = renderToStaticMarkup(
      createElement(RuleEditor, {
        initial: 'Bash(node -e *)',
        multilineSuggestions: 0,
        scope: { kind: 'claude', action: 'rule-project' },
        busy: false,
        host: sessionHost(undefined),
        onSubmit: () => undefined,
        onCancel: () => undefined,
      }),
    )
    expect(html).toContain('<textarea')
    expect(html).toContain(chordKbd)
  })

  it('names Ctrl+Enter on the submit button of the question form, where Enter picks or moves on', () => {
    const html = render(
      bashDecision({
        kind: 'question',
        toolName: 'AskUserQuestion',
        summary: 'Which one?',
        questions: [{ question: 'Which one?', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }],
      }),
    )
    expect(html).toContain(chordKbd)
  })
})

describe("the session's host in the texts", () => {
  const plan = bashDecision({ kind: 'plan', toolName: 'ExitPlanMode', plan: '# Plan', summary: 'Plan' })

  it('keeps the VS Code wording for an extension session', () => {
    const released = render(bashDecision({ released: true }), 0, 'claude-vscode')
    expect(released).toContain('A VS Code-ban még dönthetsz.')
    expect(released).toContain('Ugrás a VS Code-ba')
    expect(render(plan, 0, 'claude-vscode')).toContain('Jóváhagyás a VS Code-ban →')
  })

  it('names the terminal for a CLI session and a claude -p run', () => {
    for (const entrypoint of ['cli', 'sdk-cli']) {
      const released = render(bashDecision({ released: true }), 0, entrypoint)
      expect(released).toContain('A terminálban még dönthetsz.')
      expect(released).toContain('Ugrás a terminálhoz')
      expect(released).not.toContain('VS Code')
      expect(render(plan, 0, entrypoint)).toContain('Jóváhagyás a terminálban →')
    }
  })

  it('names the session itself when the source is unknown', () => {
    for (const entrypoint of [undefined, 'sdk-future']) {
      const released = render(bashDecision({ released: true }), 0, entrypoint)
      expect(released).toContain('A sessionben még dönthetsz.')
      expect(released).toContain('Ugrás a sessionhöz')
      expect(render(plan, 0, entrypoint)).toContain('Jóváhagyás a sessionben →')
    }
  })

  it('names the host where a long command is cut and on an unreadable request', () => {
    const long = render(bashDecision({ summary: 'x'.repeat(50_000) }), 0, 'cli')
    expect(long).toContain('A teljes')
    expect(long).toContain('a terminálban látható.')
    expect(render(bashDecision({ readable: false }), 0, 'cli')).toContain('Ugrás a terminálhoz')
  })

  it("names only the session's host on an unreadable request, never VS Code for a terminal session", () => {
    const cli = render(bashDecision({ readable: false }), 0, 'cli')
    expect(cli).toContain('Tilthatod, vagy dönts a terminálban.')
    expect(cli).not.toContain('VS Code')
    const unknown = render(bashDecision({ readable: false }), 0, undefined)
    expect(unknown).toContain('Tilthatod, vagy dönts a sessionben.')
    expect(unknown).not.toContain('VS Code')
  })

  it('names the host in the rule editor when a multi-line suggestion was left out', () => {
    const html = renderToStaticMarkup(
      createElement(RuleEditor, {
        initial: '',
        multilineSuggestions: 1,
        scope: { kind: 'claude', action: 'rule-project' },
        busy: false,
        host: sessionHost('cli'),
        onSubmit: () => undefined,
        onCancel: () => undefined,
      }),
    )
    expect(html).toContain('dönts a terminálban.')
  })
})

describe('rule suggestion mark', () => {
  /** The full markup of the buttons with the given key letters, from the opening tag to `</button>`. */
  function ruleButtons(html: string, letters = 'PG'): string[] {
    const pattern = new RegExp(`<button[^>]*>(?:(?!</button>).)*?<kbd[^>]*>[${letters}]</kbd>(?:(?!</button>).)*</button>`, 'g')
    return [...html.matchAll(pattern)].map((match) => match[0])
  }

  it('marks the project and the machine rule and names the suggested rule in their tooltip after the scope', () => {
    const html = render(bashDecision({ suggestedRules: [{ toolName: 'Bash', ruleContent: 'node -e *' }] }))
    const buttons = ruleButtons(html)
    expect(buttons).toHaveLength(2)
    expect(buttons[0]).toContain(`title="${PROJECT_SCOPE}\nA Claude Code szabályt javasol:\nBash(node -e *)"`)
    expect(buttons[1]).toContain(`title="${MACHINE_SCOPE}\nA Claude Code szabályt javasol:\nBash(node -e *)"`)
    for (const button of buttons) expect(button).toMatch(/<kbd class="suggested">[PG]<\/kbd>/)
  })

  it('marks the session rule too, with the suggested rule after its scope', () => {
    const html = render(bashDecision({ suggestedRules: [{ toolName: 'Bash', ruleContent: 'node -e *' }] }))
    const [session] = ruleButtons(html, 'S')
    expect(session).toContain(`title="${SESSION_SCOPE}\nA Claude Code szabályt javasol:\nBash(node -e *)"`)
    expect(session).toContain('<kbd class="suggested">S</kbd>')
  })

  it('marks nothing without a suggestion, and every rule button still says its scope', () => {
    const html = render(bashDecision())
    const buttons = ruleButtons(html, 'SPG')
    expect(buttons).toHaveLength(3)
    const scopes = [SESSION_SCOPE, PROJECT_SCOPE, MACHINE_SCOPE]
    scopes.forEach((scope, index) => {
      expect(buttons[index]).toContain(`title="${scope}"`)
      expect(buttons[index]).not.toContain('class="suggested"')
    })
  })
})

describe('the rule box', () => {
  it('holds the three rule buttons below its title, after allow and deny, each with its scope only', () => {
    const html = render(bashDecision())
    // The title first, then the buttons in a row of their own: the CSS puts that row under the title.
    const box =
      /<div class="rule-group" role="group" aria-label="Engedélyezés szabállyal"><span class="rule-group-title">Engedélyezés szabállyal<\/span><div class="rule-group-buttons">(.*?)<\/div><\/div>/.exec(
        html,
      )
    expect(box).not.toBeNull()
    const labels = [...(box?.[1] ?? '').matchAll(/<kbd[^>]*>([A-Z])<\/kbd> ([^<]*)<\/button>/g)].map(
      (match) => `${match[1]} ${match[2]}`,
    )
    expect(labels).toEqual(['S Session', 'P Projekt', 'G Gép'])
    expect(html.indexOf('rule-group')).toBeGreaterThan(html.indexOf('</kbd> Tiltás</button>'))
  })
})

describe('the session rule button', () => {
  /** The key letters of the rendered buttons, upper case, in display order. */
  function keysInOrder(html: string): string[] {
    return [...html.matchAll(/<button[^>]*><kbd[^>]*>([A-Z])<\/kbd>/g)].map((match) => match[1]!)
  }

  it('shows on a command between deny and the project rule, with its label', () => {
    const html = render(bashDecision())
    expect(keysInOrder(html)).toEqual(['A', 'D', 'S', 'P', 'G'])
    expect(html).toMatch(/<kbd[^>]*>S<\/kbd> Session<\/button>/)
  })

  it('is disabled on a freshly mounted panel, like every allowing button', () => {
    const html = render(bashDecision(), Date.now() - 60_000)
    expect(/<button[^>]*><kbd[^>]*>S<\/kbd>[^<]*<\/button>/.exec(html)?.[0]).toContain('disabled=""')
  })

  it('opens an editor that names its scope, without the machine-level confirmation', () => {
    const html = renderToStaticMarkup(
      createElement(RuleEditor, {
        initial: 'Bash(node -e *)',
        multilineSuggestions: 0,
        scope: { kind: 'claude', action: 'rule-session' },
        busy: false,
        host: sessionHost(undefined),
        onSubmit: () => undefined,
        onCancel: () => undefined,
      }),
    )
    expect(html).toContain(SESSION_SCOPE)
    expect(html).not.toContain('Értem, hogy ez a gép minden sessionjére érvényes')
  })

  it('is not on a file edit: there E is the session edits button', () => {
    const html = render(
      bashDecision({
        kind: 'edit',
        toolName: 'Write',
        toolInput: { file_path: 'p:\\proj\\alpha\\a.txt', content: 'a' },
        summary: 'p:\\proj\\alpha\\a.txt',
        description: undefined,
      }),
    )
    expect(keysInOrder(html)).toEqual(['A', 'D', 'E'])
    expect(html).toContain('Erre a sessionre automatikusan')
    expect(html).not.toContain('Sessionszabály')
    expect(html).not.toContain('rule-group')
  })
})

describe('arming a newly selected request', () => {
  /** The full markup of the A (allow) button. */
  function allowButton(html: string): string | undefined {
    return /<button[^>]*><kbd>A<\/kbd>[^<]*<\/button>/.exec(html)?.[0]
  }

  it('keeps the allow button disabled on a freshly mounted panel, even long after the overlay was shown', () => {
    // When the selection jumps, the panel mounts with the new request (App's `key={decision.id}`):
    // the old arming from the overlay's appearance does not arm the new request.
    const html = render(bashDecision(), Date.now() - 60_000)
    expect(allowButton(html)).toContain('disabled=""')
  })
})

describe('decision buttons', () => {
  const decisions = [
    bashDecision(),
    bashDecision({
      kind: 'edit',
      toolName: 'Write',
      toolInput: { file_path: 'p:\\proj\\alpha\\a.txt', content: 'a' },
      summary: 'p:\\proj\\alpha\\a.txt',
      description: undefined,
    }),
  ]
  const letters = Array.from({ length: 26 }, (_, index) => String.fromCharCode(97 + index))

  /** The key letters on the rendered buttons, lower case and sorted. */
  function buttonKeys(html: string): string[] {
    return [...html.matchAll(/<button[^>]*><kbd[^>]*>([A-Z])<\/kbd>/g)].map((match) => match[1]!.toLowerCase()).sort()
  }

  it('every shortcut has a button with that key', () => {
    for (const decision of decisions) {
      for (const readable of [true, false]) {
        // Without a session no "Itt mindig"; with an interactive one in a project, wherever `offersAppRule` holds.
        for (const session of [undefined, ALPHA_SESSION]) {
          const appRule = offersAppRule({ ...decision, readable }, requestSource(session?.entrypoint), session?.cwd)
          const shortcuts = letters.filter((letter) => shortcutFor(decision.kind, letter, readable, appRule) !== undefined)
          const html = render({ ...decision, readable }, 0, session?.entrypoint, undefined, session)
          expect(buttonKeys(html), `${decision.kind}, readable: ${String(readable)}, app rule: ${String(appRule)}`).toEqual(shortcuts)
        }
      }
      for (const button of ACTION_BUTTONS[decision.kind]) {
        expect(shortcutFor(decision.kind, button.key, true, true)).toBe(button.action)
      }
    }
  })
})

describe('the "Itt mindig" button', () => {
  const scopeText = 'Itt mindig (app): ebben a projektben (P:\\proj\\alpha) az app engedélyezi, Claude Code szabályfájlja nem változik.'

  it('comes last in the rule box with the letter I and its scope, the folder in its tooltip', () => {
    const html = render(bashDecision(), 0, ALPHA_SESSION.entrypoint, undefined, ALPHA_SESSION)
    const box = /<div class="rule-group-buttons">(.*?)<\/div>/.exec(html)?.[1] ?? ''
    const labels = [...box.matchAll(/<kbd[^>]*>([A-Z])<\/kbd> ([^<]*)<\/button>/g)].map((match) => `${match[1]} ${match[2]}`)
    expect(labels).toEqual(['S Session', 'P Projekt', 'G Gép', 'I Itt mindig'])
    expect(/<button[^>]*><kbd[^>]*>I<\/kbd>[^<]*<\/button>/.exec(html)?.[0]).toContain(`title="${scopeText}"`)
  })

  it('is disabled on a freshly mounted panel, like every allowing button', () => {
    const html = render(bashDecision(), Date.now() - 60_000, ALPHA_SESSION.entrypoint, undefined, ALPHA_SESSION)
    expect(/<button[^>]*><kbd[^>]*>I<\/kbd>[^<]*<\/button>/.exec(html)?.[0]).toContain('disabled=""')
  })

  it('is not offered for a session that stands out, one without a session, or one whose folder names no project', () => {
    const noI = (html: string): void => {
      expect(html).not.toMatch(/<kbd[^>]*>I<\/kbd>/)
    }
    noI(render(bashDecision(), 0, 'sdk-cli', undefined, { cwd: ALPHA_SESSION.cwd, entrypoint: 'sdk-cli' }))
    noI(render(bashDecision(), 0, 'claude-vscode'))
    noI(render(bashDecision(), 0, 'claude-vscode', undefined, { cwd: 'proj\\alpha', entrypoint: 'claude-vscode' }))
  })
})

describe('the "Itt mindig" editor', () => {
  const request = bashDecision({ toolInput: { command: 'git commit -m x' }, summary: 'git commit -m x', description: undefined })

  /** The editor's first render for `initial`, in the session `session`. */
  function editor(initial: string, session: SessionFacts = ALPHA_SESSION): string {
    return renderToStaticMarkup(
      createElement(RuleEditor, {
        initial,
        multilineSuggestions: 0,
        scope: { kind: 'app', request, session },
        busy: false,
        host: sessionHost(session.entrypoint),
        onSubmit: () => undefined,
        onCancel: () => undefined,
      }),
    )
  }
  const submit = (html: string): string | undefined => /<button type="submit"[^>]*>/.exec(html)?.[0]

  it('names the scope with the folder and submits a rule that covers the request at once', () => {
    const html = editor('Bash(git commit *)')
    expect(html).toContain('Itt mindig (app): ebben a projektben (P:\\proj\\alpha) az app engedélyezi')
    expect(submit(html)).not.toContain('disabled')
    expect(html).not.toContain('Ez a szabály erre a kérésre nem illik')
    expect(html).not.toContain('type="checkbox"')
  })

  it('shows the problem of a refused rule and cannot submit', () => {
    const html = editor('Bash(git commit *)\nBash(git * main)')
    expect(html).toContain('„Bash(git * main)”: csillag csak a végén lehet.')
    expect(submit(html)).toContain('disabled=""')
  })

  it('asks a confirmation for a single-word prefix and cannot submit before it', () => {
    const html = editor('Bash(git *)')
    expect(html).toContain('Értem, hogy ez a szabály egy program minden hívását vagy egy domain minden aldomainjét engedi: Bash(git *)')
    expect(submit(html)).toContain('disabled=""')
  })

  it('asks a confirmation for a project that is a whole drive', () => {
    const html = editor('Bash(git commit *)', { cwd: 'p:\\', entrypoint: 'claude-vscode' })
    expect(html).toContain('Értem, hogy a projekt mappája egy meghajtó vagy megosztás gyökere (P:\\)')
    expect(submit(html)).toContain('disabled=""')
  })

  it('warns, but still lets submit, when the rule does not cover the request at hand', () => {
    const html = editor('Bash(git push *)')
    expect(html).toContain('Ez a szabály erre a kérésre nem illik, de a kérést most engedélyezem.')
    expect(submit(html)).not.toContain('disabled')
  })
})
