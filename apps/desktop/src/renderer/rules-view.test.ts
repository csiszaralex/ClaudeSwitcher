import { describe, expect, it } from 'vitest'
import type { RuleLists, RuleSourceReply } from '../shared/setup-channels.js'
import {
  checkRuleText,
  folderOptions,
  kindsFor,
  readPickFolderReply,
  readRuleFolders,
  readRulesEditReply,
  readRulesLoadReply,
  readOpenRulesFileReply,
  refusalText,
  rulesView,
  type RuleNote,
  type RulesView,
} from './rules-view.js'

const FOLDER = 'P:\\proj\\alpha'

function lists(overrides: Partial<RuleLists> = {}): RuleLists {
  return { allow: [], ask: [], deny: [], additionalDirectories: [], defaultMode: undefined, ...overrides }
}

/** The four sources of an invented project: each `ok` with the lists given, else empty. */
function sources(given: { user?: Partial<RuleLists>; project?: Partial<RuleLists>; local?: Partial<RuleLists>; app?: Partial<RuleLists> }): RuleSourceReply[] {
  return [
    { source: 'user', state: 'ok', lists: lists(given.user) },
    { source: 'project', state: 'ok', lists: lists(given.project) },
    { source: 'local', state: 'ok', lists: lists(given.local) },
    { source: 'app', state: 'ok', lists: lists(given.app) },
  ]
}

/** The notes under one rule of the view. */
function notesOf(view: RulesView, source: string, kind: string, rule: string): RuleNote[] {
  const group = view.groups.find((item) => item.kind === kind)
  const row = group?.sections.find((section) => section.source === source)?.rows.find((item) => item.rule === rule)
  if (row === undefined) throw new Error(`no ${kind} rule ${rule} of ${source}`)
  return row.notes
}

describe('rulesView: why an allow rule still asks', () => {
  it('explains the owner case: a user ask over a project allow, with the app rule offer', () => {
    const view = rulesView({
      folder: FOLDER,
      sources: sources({ user: { ask: ['Bash(git commit *)'] }, project: { allow: ['Bash(git commit *)'] } }),
    })
    expect(notesOf(view, 'project', 'allow', 'Bash(git commit *)')).toEqual([
      {
        tone: 'ask',
        text: 'Hiába engedélyezett: a(z) ~/.claude/settings.json ask szabálya (Bash(git commit *)) előbb kérdez. Claude Code a deny, ask, allow sorrendben dönt, a pontosabb szabály nem nyer.',
        offer: { kind: 'add' },
      },
    ])
  })

  it('names a deny over an allow and offers no app rule', () => {
    const view = rulesView({
      folder: FOLDER,
      sources: sources({ user: { ask: ['Bash(git push *)'] }, local: { deny: ['Bash(git push *)'], allow: ['Bash(git push origin *)'] } }),
    })
    expect(notesOf(view, 'local', 'allow', 'Bash(git push origin *)')).toEqual([
      { tone: 'deny', text: 'Tiltja: Bash(git push *) (.claude/settings.local.json). Ezt app szabály sem oldja fel.' },
    ])
  })

  it('says in part for an ask that covers some of the allow', () => {
    const view = rulesView({ folder: FOLDER, sources: sources({ user: { ask: ['Bash(git commit *)'] }, project: { allow: ['Bash(git *)'] } }) })
    expect(notesOf(view, 'project', 'allow', 'Bash(git *)')).toEqual([
      { tone: 'some', text: 'Részben: a(z) Bash(git commit *) szabályra illő parancsok kérdeznek (~/.claude/settings.json).' },
    ])
  })

  it('says in part for a deny that covers some of the allow, also beside a covering ask', () => {
    const view = rulesView({
      folder: FOLDER,
      sources: sources({ user: { ask: ['Bash(git *)'], deny: ['Bash(git push *)'] }, project: { allow: ['Bash(git *)'] } }),
    })
    expect(notesOf(view, 'project', 'allow', 'Bash(git *)').map((note) => [note.tone, note.text])).toEqual([
      ['ask', expect.stringContaining('Hiába engedélyezett')],
      ['some', 'Részben: a(z) Bash(git push *) szabályra illő parancsok tiltottak (~/.claude/settings.json).'],
    ])
  })

  it('cannot tell for a command rule with a * that is not at the end', () => {
    const view = rulesView({ folder: FOLDER, sources: sources({ project: { ask: ['Bash(git * main)'], allow: ['Bash(git push *)'] } }) })
    expect(notesOf(view, 'project', 'allow', 'Bash(git push *)')).toEqual([
      { tone: 'unknown', text: 'Nem tudom eldönteni (a * nem a végén van): Bash(git * main) (.claude/settings.json).' },
    ])
  })

  it('says nothing about two different Read rules, whose path globs it does not compare', () => {
    const view = rulesView({ folder: FOLDER, sources: sources({ user: { ask: ['Read(./secrets/**)'] }, project: { allow: ['Read(./src/**)'] } }) })
    expect(notesOf(view, 'project', 'allow', 'Read(./src/**)')).toEqual([])
  })

  it('checks an app rule against deny rules only', () => {
    const view = rulesView({
      folder: FOLDER,
      sources: sources({ user: { ask: ['Bash(git commit *)'] }, local: { deny: ['Bash(npm publish)'] }, app: { allow: ['Bash(git commit *)', 'Bash(npm publish)'] } }),
    })
    expect(notesOf(view, 'app', 'allow', 'Bash(git commit *)')).toEqual([])
    expect(notesOf(view, 'app', 'allow', 'Bash(npm publish)')).toEqual([
      { tone: 'deny', text: 'Tiltja: Bash(npm publish) (.claude/settings.local.json), az app szabály hiába illik.' },
    ])
  })

  it('checks the user file allow rules too', () => {
    const view = rulesView({ folder: FOLDER, sources: sources({ project: { ask: ['Bash(npm test)'] }, user: { allow: ['Bash(npm test)'] } }) })
    expect(notesOf(view, 'user', 'allow', 'Bash(npm test)')).toEqual([
      {
        tone: 'ask',
        text: 'Hiába engedélyezett: a(z) .claude/settings.json ask szabálya (Bash(npm test)) előbb kérdez. Claude Code a deny, ask, allow sorrendben dönt, a pontosabb szabály nem nyer.',
        offer: { kind: 'add' },
      },
    ])
  })

  it('reads the rules of a hand-formatted file as rules that apply', () => {
    const view = rulesView({
      folder: FOLDER,
      sources: [
        { source: 'user', state: 'hand-formatted', lists: lists({ ask: ['Bash(git commit *)'] }) },
        { source: 'project', state: 'ok', lists: lists({ allow: ['Bash(git commit -m *)'] }) },
        { source: 'local', state: 'missing' },
        { source: 'app', state: 'ok', lists: lists() },
      ],
    })
    expect(notesOf(view, 'project', 'allow', 'Bash(git commit -m *)').map((note) => note.tone)).toEqual(['ask'])
  })
})

describe('rulesView: the app rule offer', () => {
  function offerFor(rule: string, app: RuleSourceReply, folder = FOLDER): RuleNote['offer'] {
    const view = rulesView({
      folder,
      sources: [
        { source: 'user', state: 'ok', lists: lists({ ask: [rule] }) },
        { source: 'project', state: 'ok', lists: lists({ allow: [rule] }) },
        { source: 'local', state: 'missing' },
        app,
      ],
    })
    return notesOf(view, 'project', 'allow', rule)[0]?.offer
  }
  const emptyApp: RuleSourceReply = { source: 'app', state: 'ok', lists: lists() }

  it('says the project has it already', () => {
    expect(offerFor('Bash(git commit *)', { source: 'app', state: 'ok', lists: lists({ allow: ['Bash(git commit *)'] }) })).toEqual({ kind: 'exists' })
  })

  it('gives the reason a rule cannot be an app rule', () => {
    expect(offerFor('Read(./src/**)', emptyApp)).toEqual({
      kind: 'refused',
      reason: '„Read(./src/**)”: app szabály csak Bash, PowerShell, WebFetch vagy MCP-tool lehet.',
    })
  })

  it('asks a confirmation for a single-word prefix and for a whole drive', () => {
    expect(offerFor('Bash(git *)', emptyApp)).toEqual({ kind: 'confirm' })
    expect(offerFor('Bash(git commit *)', emptyApp, 'P:\\')).toEqual({ kind: 'confirm' })
  })

  it('offers nothing while the app rules file holds a dropped item', () => {
    expect(offerFor('Bash(git commit *)', { source: 'app', state: 'partial', lists: lists() })).toBeUndefined()
  })

  it('offers nothing while the app rules cannot be read', () => {
    expect(offerFor('Bash(git commit *)', { source: 'app', state: 'unreadable', message: 'app-rules.json cannot be used; fix it by hand' })).toBeUndefined()
  })
})

describe('rulesView: sources and order', () => {
  it('groups by kind in Claude Code order and by source within a kind', () => {
    const view = rulesView({
      folder: FOLDER,
      sources: sources({
        user: { allow: ['Bash(ls)'], deny: ['Bash(rm *)'] },
        project: { ask: ['Bash(git push *)'], allow: ['Bash(npm test)'] },
        local: { deny: ['WebFetch'], allow: ['Bash(npm run lint)'] },
        app: { allow: ['Bash(git commit *)'] },
      }),
    })
    expect(view.groups.map((group) => [group.label, group.sections.map((section) => [section.label, section.rows.map((row) => row.rule)])])).toEqual([
      ['Tiltás (deny)', [['Gép (~/.claude/settings.json)', ['Bash(rm *)']], ['Projekt, helyi (.claude/settings.local.json)', ['WebFetch']]]],
      ['Kérdez (ask)', [['Projekt (.claude/settings.json)', ['Bash(git push *)']]]],
      [
        'Engedélyezés (allow)',
        [
          ['Gép (~/.claude/settings.json)', ['Bash(ls)']],
          ['Projekt (.claude/settings.json)', ['Bash(npm test)']],
          ['Projekt, helyi (.claude/settings.local.json)', ['Bash(npm run lint)']],
          ['App', ['Bash(git commit *)']],
        ],
      ],
    ])
  })

  it('tells each state, and which sources take an edit, an add or an open', () => {
    const view = rulesView({
      folder: FOLDER,
      sources: [
        { source: 'user', state: 'missing' },
        { source: 'project', state: 'hand-formatted', lists: lists({ allow: ['Bash(npm test)'], additionalDirectories: ['P:\\proj\\shared'], defaultMode: 'acceptEdits' }) },
        { source: 'local', state: 'missing' },
        { source: 'app', state: 'unreadable', message: 'app-rules.json cannot be used; fix it by hand' },
      ],
    })
    expect(view.sources).toEqual([
      {
        source: 'user',
        label: 'Gép (~/.claude/settings.json)',
        state: 'missing',
        note: 'Nincs meg, így a Claude Code-integráció sincs telepítve. Ide nem veszek fel szabályt.',
        editable: false,
        canAdd: false,
        canOpen: false,
        additionalDirectories: [],
        defaultMode: undefined,
      },
      {
        source: 'project',
        label: 'Projekt (.claude/settings.json)',
        state: 'hand-formatted',
        note: 'Kézzel formázott, szerkeszd a szerkesztőben.',
        editable: false,
        canAdd: false,
        canOpen: true,
        additionalDirectories: ['P:\\proj\\shared'],
        defaultMode: 'acceptEdits',
      },
      {
        source: 'local',
        label: 'Projekt, helyi (.claude/settings.local.json)',
        state: 'missing',
        note: 'Nincs meg. Az első felvett szabály létrehozza. Az app nem veszi fel a git kizárásai közé, ahogy a Claude Code teszi.',
        editable: false,
        canAdd: true,
        canOpen: false,
        additionalDirectories: [],
        defaultMode: undefined,
      },
      {
        source: 'app',
        label: 'App',
        state: 'unreadable',
        note: 'Nem olvasható, nem módosítom: app-rules.json cannot be used; fix it by hand',
        editable: false,
        canAdd: false,
        canOpen: false,
        additionalDirectories: [],
        defaultMode: undefined,
      },
    ])
    // A hand-formatted file's rules are listed, read only; an unreadable source lists none.
    expect(view.groups.flatMap((group) => group.sections.flatMap((section) => section.rows.map((row) => [row.source, row.editable])))).toEqual([['project', false]])
  })

  it('shows a partial app source with its rules, read only, with its note and without an open button', () => {
    const view = rulesView({
      folder: FOLDER,
      sources: [
        ...sources({}).slice(0, 3),
        { source: 'app', state: 'partial', lists: lists({ allow: ['Bash(git commit *)'] }) },
      ],
    })
    expect(view.sources[3]).toEqual({
      source: 'app',
      label: 'App',
      state: 'partial',
      note: 'Az app-rules.json néhány elemét eldobtam (lásd a naplót), ezért az alábbi szabályok csak olvashatók, nem módosítom őket. Javítsd a fájlt kézzel.',
      editable: false,
      canAdd: false,
      canOpen: false,
      additionalDirectories: [],
      defaultMode: undefined,
    })
    expect(view.groups.flatMap((group) => group.sections.flatMap((section) => section.rows.map((row) => [row.source, row.rule, row.editable])))).toEqual([
      ['app', 'Bash(git commit *)', false],
    ])
  })

  it('lets an ok source be edited and added to', () => {
    const [user] = rulesView({ folder: FOLDER, sources: sources({}) }).sources
    expect(user).toMatchObject({ editable: true, canAdd: true, canOpen: false })
    expect(user?.note).toBeUndefined()
  })
})

describe('checkRuleText', () => {
  it('sends a rule in its written form', () => {
    expect(checkRuleText('  Bash(npm test)  ', 'local', FOLDER)).toEqual({ rule: 'Bash(npm test)', confirmations: [] })
  })

  it('waits on an empty text without a problem', () => {
    expect(checkRuleText('   ', 'project', FOLDER)).toEqual({ confirmations: [] })
  })

  it('refuses a text that is no rule', () => {
    expect(checkRuleText('Bash()', 'user', FOLDER)).toEqual({
      problem: '„Bash()”: ez nem egy szabály Eszköz vagy Eszköz(tartalom) alakban.',
      confirmations: [],
    })
  })

  it('takes the MCP server forms for a Claude Code file, never with parentheses, and not as an app rule', () => {
    for (const rule of ['mcp__demo__*', 'mcp__demo', 'mcp__demo__run']) {
      expect(checkRuleText(` ${rule} `, 'local', FOLDER)).toEqual({ rule, confirmations: [] })
    }
    expect(checkRuleText('mcp__demo(x)', 'local', FOLDER)).toEqual({
      problem: '„mcp__demo(x)”: ez nem egy szabály Eszköz vagy Eszköz(tartalom) alakban.',
      confirmations: [],
    })
    expect(checkRuleText('mcp__demo__*', 'app', FOLDER).rule).toBeUndefined()
    expect(checkRuleText('mcp__demo__*', 'app', FOLDER).problem).toBeDefined()
  })

  it('checks an app rule with appRuleProblem and asks its confirmations', () => {
    expect(checkRuleText('Bash', 'app', FOLDER).problem).toBe('„Bash”: az eszköz minden hívását engedné. Adj meg parancsot vagy domaint.')
    expect(checkRuleText('Bash', 'local', FOLDER)).toEqual({ rule: 'Bash', confirmations: [] })
    expect(checkRuleText('Bash(git *)', 'app', 'P:\\')).toEqual({
      rule: 'Bash(git *)',
      confirmations: [
        'Értem, hogy ez a szabály egy program minden hívását vagy egy domain minden aldomainjét engedi: Bash(git *)',
        'Értem, hogy a projekt mappája egy meghajtó vagy megosztás gyökere (P:\\), így a szabály az egészen érvényes',
      ],
    })
  })

  it('offers only allow for an app rule', () => {
    expect(kindsFor('app')).toEqual(['allow'])
    expect(kindsFor('local')).toEqual(['deny', 'ask', 'allow'])
  })
})

describe('the readers of the rules replies', () => {
  it('reads a load reply as the IPC carries it', () => {
    const reply = {
      ok: true,
      folder: FOLDER,
      sources: [
        { source: 'user', state: 'ok', lists: lists({ ask: ['Bash(git commit *)'], defaultMode: 'default' }) },
        { source: 'project', state: 'missing' },
        { source: 'local', state: 'unreadable', message: 'not valid JSON (line 2, column 5)' },
        { source: 'app', state: 'ok', lists: lists() },
      ],
    }
    expect(readRulesLoadReply(structuredClone(reply))).toEqual(reply)
    expect(readRulesLoadReply({ ok: false, code: 'folder-refused' })).toEqual({ ok: false, code: 'folder-refused' })
  })

  it('reads a partial app source with its lists, and refuses one without them or of another source', () => {
    const partial = { source: 'app', state: 'partial', lists: lists({ allow: ['Bash(git commit *)'] }) }
    const reply = (app: unknown): unknown => ({ ok: true, folder: FOLDER, sources: [...sources({}).slice(0, 3), app] })
    expect(readRulesLoadReply(reply(partial))).toEqual(reply(partial))
    expect(readRulesLoadReply(reply({ source: 'app', state: 'partial' }))).toBeUndefined()
    const other = { ...partial, source: 'user' }
    expect(readRulesLoadReply({ ok: true, folder: FOLDER, sources: [other, ...sources({}).slice(1)] })).toBeUndefined()
  })

  it('refuses a malformed load reply', () => {
    const ok = (sources: unknown): unknown => ({ ok: true, folder: FOLDER, sources })
    expect(readRulesLoadReply(ok([]))).toBeUndefined()
    expect(readRulesLoadReply(ok([...sources({}).slice(1), sources({})[0]]))).toBeUndefined()
    expect(readRulesLoadReply(ok([{ source: 'user', state: 'ok', lists: { allow: [1] } }, ...sources({}).slice(1)]))).toBeUndefined()
    expect(readRulesLoadReply(ok([{ source: 'user', state: 'gone' }, ...sources({}).slice(1)]))).toBeUndefined()
    expect(readRulesLoadReply({ ok: false, code: 'write-failed' })).toBeUndefined()
    expect(readRulesLoadReply(null)).toBeUndefined()
  })

  it('reads every edit reply and words its refusal', () => {
    expect(readRulesEditReply({ ok: true })).toEqual({ ok: true })
    const changed = readRulesEditReply({ ok: false, code: 'changed-meanwhile' })
    expect(changed).toEqual({ ok: false, code: 'changed-meanwhile' })
    if (changed?.ok !== false) throw new Error('expected a refusal')
    expect(refusalText(changed, 'Bash(npm test)')).toBe('A fájl megváltozott közben, újratöltöttem. Nézd meg, és próbáld újra.')
    const refused = readRulesEditReply({ ok: false, code: 'app-rule-refused', problem: 'quote' })
    if (refused?.ok !== false) throw new Error('expected a refusal')
    expect(refusalText(refused, 'Bash(echo "x")')).toBe('„Bash(echo "x")”: idézőjel nem lehet benne.')
    expect(readRulesEditReply({ ok: false, code: 'app-rule-refused', problem: 'other' })).toBeUndefined()
    expect(readRulesEditReply({ ok: false, code: 'gone' })).toBeUndefined()
  })

  it('reads the folders, the pick and the open replies', () => {
    expect(readRuleFolders([{ folder: FOLDER, name: 'alpha' }])).toEqual([{ folder: FOLDER, name: 'alpha' }])
    expect(readRuleFolders([{ folder: FOLDER }])).toBeUndefined()
    expect(readPickFolderReply({ ok: true, folder: { folder: FOLDER, name: 'alpha' } })).toEqual({ ok: true, folder: { folder: FOLDER, name: 'alpha' } })
    expect(readPickFolderReply({ ok: false, code: 'cancelled' })).toEqual({ ok: false, code: 'cancelled' })
    expect(readPickFolderReply({ ok: true })).toBeUndefined()
    expect(readOpenRulesFileReply({ ok: false, code: 'open-failed' })).toEqual({ ok: false, code: 'open-failed' })
    expect(readOpenRulesFileReply({ ok: false, code: 'duplicate' })).toBeUndefined()
  })

  it('names two projects with the same base name by their full path', () => {
    expect(
      folderOptions([
        { folder: 'P:\\a\\app', name: 'app' },
        { folder: 'P:\\b\\app', name: 'app' },
        { folder: FOLDER, name: 'alpha' },
      ]).map((option) => option.label),
    ).toEqual(['app (P:\\a\\app)', 'app (P:\\b\\app)', 'alpha'])
  })
})
