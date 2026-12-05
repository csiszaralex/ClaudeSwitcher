// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { SetupApi } from '../preload/setup-api.js'
import type { RuleLists, RulesEditReply, RuleSourceReply } from '../shared/setup-channels.js'
import { RulesTab, type RulesRequest } from './RulesTab.js'
import { fakeSetupApi } from './test-helpers.js'

const ALPHA = 'P:\\proj\\alpha'
const BETA = 'P:\\proj\\beta'
const GAMMA = 'P:\\proj\\gamma'

function lists(overrides: Partial<RuleLists> = {}): RuleLists {
  return { allow: [], ask: [], deny: [], additionalDirectories: [], defaultMode: undefined, ...overrides }
}

/** The owner's case with invented data: the user file asks for `git commit`, the project allows it. */
const OWNER_CASE: RuleSourceReply[] = [
  { source: 'user', state: 'ok', lists: lists({ ask: ['Bash(git commit *)'] }) },
  { source: 'project', state: 'ok', lists: lists({ allow: ['Bash(git commit *)', 'Bash(npm test)'] }) },
  { source: 'local', state: 'missing' },
  { source: 'app', state: 'ok', lists: lists() },
]

/**
 * Draws the tab for two invented projects; `loadRules` answers each folder's sources from `projects`
 * (as main does, the folder in its display form), `editRule` with `edit`.
 */
async function renderTab(
  projects: Record<string, RuleSourceReply[]>,
  answers: Partial<SetupApi> = {},
  request: RulesRequest = { seq: 0 },
): Promise<ReturnType<typeof fakeSetupApi>['api']> {
  const { api } = fakeSetupApi({
    rulesFolders: () =>
      Promise.resolve([
        { folder: ALPHA, name: 'alpha' },
        { folder: BETA, name: 'beta' },
      ]),
    loadRules: (folder) => {
      const found = projects[folder]
      return Promise.resolve(found === undefined ? { ok: false, code: 'folder-refused' } : { ok: true, folder, sources: found })
    },
    ...answers,
  })
  onTestFinished(cleanup)
  render(<RulesTab api={api} request={request} active />)
  await waitFor(() => {
    expect(document.querySelector('.rules-source, .setup-error')).not.toBeNull()
  })
  return api
}

/** The list item of `rule` in the section of the source labelled `source`. */
function ruleRow(source: string, rule: string, kind = 'Engedélyezés (allow)'): HTMLElement {
  const group = screen.getByRole('heading', { level: 2, name: kind }).closest('section')
  const section = [...(group?.querySelectorAll('.rules-group') ?? [])].find((item) => item.querySelector('h3')?.textContent === source)
  const row = [...(section?.querySelectorAll<HTMLElement>('.rules-rule') ?? [])].find((item) => item.querySelector('code')?.textContent === rule)
  if (row === undefined) throw new Error(`no ${rule} in ${source}`)
  return row
}

const PROJECT = 'Projekt (.claude/settings.json)'

/** The window getting the focus, as the renderer's `window` sees it. */
async function focusWindow(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
    await Promise.resolve()
  })
}

describe('the rules tab', () => {
  it('loads the first project and switches to another one', async () => {
    const api = await renderTab({ [ALPHA]: OWNER_CASE, [BETA]: OWNER_CASE })
    expect(api.loadRules.mock.calls).toEqual([[ALPHA]])
    await userEvent.setup().selectOptions(screen.getByRole('combobox', { name: 'Projekt' }), 'beta')
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [BETA]])
    })
  })

  it('loads a folder chosen in main dialog', async () => {
    const api = await renderTab(
      { [ALPHA]: OWNER_CASE, [GAMMA]: OWNER_CASE },
      { pickRulesFolder: () => Promise.resolve({ ok: true, folder: { folder: GAMMA, name: 'gamma' } }) },
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'Mappa választása…' }))
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [GAMMA]])
    })
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Projekt' }).value).toBe(GAMMA)
  })

  it('opens on the folder main asked for, and keeps a folder chosen after it', async () => {
    const api = await renderTab(
      { [BETA]: OWNER_CASE, [GAMMA]: OWNER_CASE },
      { pickRulesFolder: () => Promise.resolve({ ok: true, folder: { folder: GAMMA, name: 'gamma' } }) },
      { folder: 'p:\\proj\\beta', seq: 1 },
    )
    // The request is matched to the picker's folder by its project key.
    expect(api.loadRules.mock.calls).toEqual([[BETA]])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Mappa választása…' }))
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[BETA], [GAMMA]])
    })
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Projekt' }).value).toBe(GAMMA)
  })

  it('explains the owner case and adds the app rule it offers', async () => {
    const api = await renderTab({ [ALPHA]: OWNER_CASE })
    const row = ruleRow(PROJECT, 'Bash(git commit *)')
    expect(row.textContent).toContain('Hiába engedélyezett: a(z) ~/.claude/settings.json ask szabálya (Bash(git commit *)) előbb kérdez.')
    await userEvent.setup().click(within(row).getByRole('button', { name: 'Legyen app szabály' }))
    await waitFor(() => {
      expect(api.editRule.mock.calls).toEqual([[ALPHA, { source: 'app', kind: 'allow', op: 'add', rule: 'Bash(git commit *)' }]])
    })
    // Every edit reloads the project.
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
    })
  })

  it('adds a rule to the local file by default', async () => {
    const api = await renderTab({ [ALPHA]: OWNER_CASE })
    const user = userEvent.setup()
    const submit = screen.getByRole('button', { name: 'Felvétel' })
    expect(submit).toHaveProperty('disabled', true)
    await user.type(screen.getByRole('textbox', { name: 'Új szabály' }), 'Bash(npm run lint)')
    await user.click(submit)
    await waitFor(() => {
      expect(api.editRule.mock.calls).toEqual([[ALPHA, { source: 'local', kind: 'allow', op: 'add', rule: 'Bash(npm run lint)' }]])
    })
    await waitFor(() => {
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Új szabály' }).value).toBe('')
    })
  })

  it('checks an app rule as it is typed and asks the confirmation of a broad one', async () => {
    const api = await renderTab({ [ALPHA]: OWNER_CASE })
    const user = userEvent.setup()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Hová' }), 'App')
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Fajta' }).disabled).toBe(true)
    await user.type(screen.getByRole('textbox', { name: 'Új szabály' }), 'Bash')
    expect(screen.getByText('„Bash”: az eszköz minden hívását engedné. Adj meg parancsot vagy domaint.')).not.toBeNull()
    await user.type(screen.getByRole('textbox', { name: 'Új szabály' }), '(git *)')
    const submit = screen.getByRole('button', { name: 'Felvétel' })
    expect(submit).toHaveProperty('disabled', true)
    await user.click(screen.getByRole('checkbox'))
    await user.click(submit)
    await waitFor(() => {
      expect(api.editRule.mock.calls).toEqual([[ALPHA, { source: 'app', kind: 'allow', op: 'add', rule: 'Bash(git *)' }]])
    })
  })

  it('removes a rule', async () => {
    const api = await renderTab({ [ALPHA]: OWNER_CASE })
    await userEvent.setup().click(within(ruleRow(PROJECT, 'Bash(npm test)')).getByRole('button', { name: 'Törlés' }))
    await waitFor(() => {
      expect(api.editRule.mock.calls).toEqual([[ALPHA, { source: 'project', kind: 'allow', op: 'remove', rule: 'Bash(npm test)' }]])
    })
  })

  it('removes a malformed rule written by hand, and corrects one from its text', async () => {
    const sources: RuleSourceReply[] = [
      { source: 'user', state: 'ok', lists: lists() },
      { source: 'project', state: 'ok', lists: lists({ deny: ['Bash()', 'Bash(rm -rf x) ', 'mcp__demo__*'] }) },
      { source: 'local', state: 'missing' },
      { source: 'app', state: 'ok', lists: lists() },
    ]
    const api = await renderTab({ [ALPHA]: sources })
    const user = userEvent.setup()
    const deny = 'Tiltás (deny)'
    await user.click(within(ruleRow(PROJECT, 'Bash()', deny)).getByRole('button', { name: 'Törlés' }))
    await waitFor(() => {
      expect(api.editRule.mock.calls).toEqual([[ALPHA, { source: 'project', kind: 'deny', op: 'remove', rule: 'Bash()' }]])
    })
    await user.click(within(ruleRow(PROJECT, 'Bash(rm -rf x) ', deny)).getByRole('button', { name: 'Módosítás' }))
    expect(screen.getByRole('textbox', { name: 'Módosítás' })).toHaveProperty('value', 'Bash(rm -rf x) ')
    await user.click(screen.getByRole('button', { name: 'Mentés' }))
    await waitFor(() => {
      expect(api.editRule.mock.calls[1]).toEqual([
        ALPHA,
        { source: 'project', kind: 'deny', op: 'replace', rule: 'Bash(rm -rf x) ', next: 'Bash(rm -rf x)' },
      ])
    })
    await user.click(within(ruleRow(PROJECT, 'mcp__demo__*', deny)).getByRole('button', { name: 'Törlés' }))
    await waitFor(() => {
      expect(api.editRule.mock.calls[2]).toEqual([ALPHA, { source: 'project', kind: 'deny', op: 'remove', rule: 'mcp__demo__*' }])
    })
  })

  it('changes a rule in place', async () => {
    const api = await renderTab({ [ALPHA]: OWNER_CASE })
    const user = userEvent.setup()
    await user.click(within(ruleRow(PROJECT, 'Bash(npm test)')).getByRole('button', { name: 'Módosítás' }))
    const field = screen.getByRole('textbox', { name: 'Módosítás' })
    await user.clear(field)
    await user.type(field, 'Bash(npm test *)')
    await user.click(screen.getByRole('button', { name: 'Mentés' }))
    await waitFor(() => {
      expect(api.editRule.mock.calls).toEqual([
        [ALPHA, { source: 'project', kind: 'allow', op: 'replace', rule: 'Bash(npm test)', next: 'Bash(npm test *)' }],
      ])
    })
  })

  it('reloads and says so when the file changed meanwhile', async () => {
    const refused: RulesEditReply = { ok: false, code: 'changed-meanwhile' }
    const api = await renderTab({ [ALPHA]: OWNER_CASE }, { editRule: () => Promise.resolve(refused) })
    await userEvent.setup().click(within(ruleRow(PROJECT, 'Bash(npm test)')).getByRole('button', { name: 'Törlés' }))
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
    })
    expect(document.querySelector('.setup-error')?.textContent).toBe('A fájl megváltozott közben, újratöltöttem. Nézd meg, és próbáld újra.')
  })

  /** Opens the in-place editor on `Bash(npm test)` of the project file, with the text changed unless `change` is false. */
  async function openEditor(change: boolean): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup()
    await user.click(within(ruleRow(PROJECT, 'Bash(npm test)')).getByRole('button', { name: 'Módosítás' }))
    if (change) {
      const field = screen.getByRole('textbox', { name: 'Módosítás' })
      await user.clear(field)
      await user.type(field, 'Bash(npm test *)')
    }
    return user
  }

  it('keeps reloading on the focus when a refused change leaves no row to edit', async () => {
    const projects = { [ALPHA]: OWNER_CASE }
    const refused: RulesEditReply = { ok: false, code: 'changed-meanwhile' }
    const api = await renderTab(projects, {
      editRule: () => {
        // The file loses the rule by hand before the reload that follows the refusal.
        projects[ALPHA] = OWNER_CASE.map(
          (source): RuleSourceReply =>
            source.source === 'project' ? { source: 'project', state: 'ok', lists: lists({ allow: ['Bash(git commit *)'] }) } : source,
        )
        return Promise.resolve(refused)
      },
    })
    const user = await openEditor(true)
    await user.click(screen.getByRole('button', { name: 'Mentés' }))
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
    })
    await waitFor(() => {
      expect(screen.queryByRole('textbox', { name: 'Módosítás' })).toBeNull()
    })
    await focusWindow()
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA], [ALPHA]])
    })
  })

  it('reloads the rules when Mentés closes the editor with the text unchanged', async () => {
    const api = await renderTab({ [ALPHA]: OWNER_CASE })
    const user = await openEditor(false)
    await user.click(screen.getByRole('button', { name: 'Mentés' }))
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
    })
    expect(api.editRule.mock.calls).toEqual([])
    expect(screen.queryByRole('textbox', { name: 'Módosítás' })).toBeNull()
  })

  it('reloads the rules when Mégse closes the editor', async () => {
    const api = await renderTab({ [ALPHA]: OWNER_CASE })
    const user = await openEditor(true)
    await user.click(screen.getByRole('button', { name: 'Mégse' }))
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
    })
    expect(screen.queryByRole('textbox', { name: 'Módosítás' })).toBeNull()
  })

  it('loads once, not twice, after a successful change in place', async () => {
    const projects = { [ALPHA]: OWNER_CASE }
    const api = await renderTab(projects, {
      editRule: () => {
        projects[ALPHA] = OWNER_CASE.map(
          (source): RuleSourceReply =>
            source.source === 'project'
              ? { source: 'project', state: 'ok', lists: lists({ allow: ['Bash(git commit *)', 'Bash(npm test *)'] }) }
              : source,
        )
        return Promise.resolve({ ok: true })
      },
    })
    const user = await openEditor(true)
    await user.click(screen.getByRole('button', { name: 'Mentés' }))
    await waitFor(() => {
      expect(screen.queryByRole('textbox', { name: 'Módosítás' })).toBeNull()
    })
    expect(ruleRow(PROJECT, 'Bash(npm test *)')).not.toBeNull()
    expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
  })

  it('keeps the project picker still while an edit is under way', async () => {
    const replies: ((value: RulesEditReply) => void)[] = []
    const api = await renderTab(
      { [ALPHA]: OWNER_CASE, [BETA]: OWNER_CASE },
      { editRule: () => new Promise<RulesEditReply>((resolve) => replies.push(resolve)) },
    )
    await userEvent.setup().click(within(ruleRow(PROJECT, 'Bash(npm test)')).getByRole('button', { name: 'Törlés' }))
    await waitFor(() => {
      expect(replies).toHaveLength(1)
    })
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Projekt' }).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Mappa választása…' }).disabled).toBe(true)
    await act(async () => {
      replies[0]?.({ ok: true })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Projekt' }).disabled).toBe(false)
    })
    expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
  })

  it('reloads the folder main switched to while an edit was under way, not the edited one', async () => {
    const replies: ((value: RulesEditReply) => void)[] = []
    const { api } = fakeSetupApi({
      rulesFolders: () =>
        Promise.resolve([
          { folder: ALPHA, name: 'alpha' },
          { folder: BETA, name: 'beta' },
        ]),
      loadRules: (folder) => Promise.resolve({ ok: true, folder, sources: OWNER_CASE }),
      editRule: () => new Promise<RulesEditReply>((resolve) => replies.push(resolve)),
    })
    onTestFinished(cleanup)
    const { rerender } = render(<RulesTab api={api} request={{ seq: 0 }} active />)
    await waitFor(() => {
      expect(document.querySelector('.rules-source')).not.toBeNull()
    })
    await userEvent.setup().click(within(ruleRow(PROJECT, 'Bash(npm test)')).getByRole('button', { name: 'Törlés' }))
    await waitFor(() => {
      expect(replies).toHaveLength(1)
    })
    rerender(<RulesTab api={api} request={{ folder: BETA, seq: 1 }} active />)
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [BETA]])
    })
    await act(async () => {
      replies[0]?.({ ok: true })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [BETA], [BETA]])
    })
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Projekt' }).value).toBe(BETA)
  })

  it('shows a hand-formatted file read only, with a button that opens it', async () => {
    const api = await renderTab({
      [ALPHA]: [
        { source: 'user', state: 'ok', lists: lists() },
        { source: 'project', state: 'hand-formatted', lists: lists({ allow: ['Bash(npm test)'] }) },
        { source: 'local', state: 'ok', lists: lists() },
        { source: 'app', state: 'ok', lists: lists() },
      ],
    })
    const row = ruleRow(PROJECT, 'Bash(npm test)')
    expect(within(row).queryAllByRole('button')).toEqual([])
    expect(screen.getByText('Kézzel formázott, szerkeszd a szerkesztőben.')).not.toBeNull()
    expect([...screen.getByRole<HTMLSelectElement>('combobox', { name: 'Hová' }).options].map((option) => option.value)).toEqual(['user', 'local', 'app'])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Megnyitás' }))
    await waitFor(() => {
      expect(api.openRulesFile.mock.calls).toEqual([[{ folder: ALPHA, source: 'project' }]])
    })
  })

  it('shows an app source with a dropped item read only, with its note and without an offer', async () => {
    await renderTab({
      [ALPHA]: [
        { source: 'user', state: 'ok', lists: lists({ ask: ['Bash(git commit *)'] }) },
        { source: 'project', state: 'ok', lists: lists({ allow: ['Bash(git commit *)'] }) },
        { source: 'local', state: 'missing' },
        { source: 'app', state: 'partial', lists: lists({ allow: ['Bash(git push *)'] }) },
      ],
    })
    const row = ruleRow('App', 'Bash(git push *)')
    expect(within(row).queryAllByRole('button')).toEqual([])
    expect(screen.getByText(/^Az app-rules\.json néhány elemét eldobtam/)).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Legyen app szabály' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Megnyitás' })).toBeNull()
    expect([...screen.getByRole<HTMLSelectElement>('combobox', { name: 'Hová' }).options].map((option) => option.value)).toEqual(['user', 'project', 'local'])
  })

  it('says the integration is not installed while the user file is missing, and adds nothing there', async () => {
    await renderTab({
      [ALPHA]: [
        { source: 'user', state: 'missing' },
        { source: 'project', state: 'missing' },
        { source: 'local', state: 'missing' },
        { source: 'app', state: 'ok', lists: lists() },
      ],
    })
    expect(screen.getByText('Nincs meg, így a Claude Code-integráció sincs telepítve. Ide nem veszek fel szabályt.')).not.toBeNull()
    expect(
      screen.getByText('Nincs meg. Az első felvett szabály létrehozza. Az app nem veszi fel a git kizárásai közé, ahogy a Claude Code teszi.'),
    ).not.toBeNull()
    expect([...screen.getByRole<HTMLSelectElement>('combobox', { name: 'Hová' }).options].map((option) => option.value)).toEqual(['project', 'local', 'app'])
  })

  it('reloads the rules when the window gets the focus, and shows a rule added meanwhile', async () => {
    const projects = { [ALPHA]: OWNER_CASE }
    const api = await renderTab(projects)
    expect(screen.queryByText('Bash(npm run build)')).toBeNull()
    projects[ALPHA] = OWNER_CASE.map(
      (source): RuleSourceReply =>
        source.source === 'project'
          ? { source: 'project', state: 'ok', lists: lists({ allow: ['Bash(git commit *)', 'Bash(npm test)', 'Bash(npm run build)'] }) }
          : source,
    )
    await focusWindow()
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
    })
    expect(ruleRow(PROJECT, 'Bash(npm run build)')).not.toBeNull()
  })

  it('reloads the folder list when the window gets the focus, and keeps the chosen folder', async () => {
    let folders = [{ folder: ALPHA, name: 'alpha' }]
    const api = await renderTab({ [ALPHA]: OWNER_CASE, [GAMMA]: OWNER_CASE }, { rulesFolders: () => Promise.resolve(folders) })
    expect([...screen.getByRole<HTMLSelectElement>('combobox', { name: 'Projekt' }).options].map((option) => option.value)).toEqual([ALPHA])
    folders = [
      { folder: GAMMA, name: 'gamma' },
      { folder: ALPHA, name: 'alpha' },
    ]
    await focusWindow()
    await waitFor(() => {
      expect(api.rulesFolders.mock.calls).toHaveLength(2)
    })
    await waitFor(() => {
      expect([...screen.getByRole<HTMLSelectElement>('combobox', { name: 'Projekt' }).options].map((option) => option.value)).toEqual([GAMMA, ALPHA])
    })
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Projekt' }).value).toBe(ALPHA)
  })

  it('keeps a rule being changed in place when the window gets the focus', async () => {
    const api = await renderTab({ [ALPHA]: OWNER_CASE })
    const user = userEvent.setup()
    await user.click(within(ruleRow(PROJECT, 'Bash(npm test)')).getByRole('button', { name: 'Módosítás' }))
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Módosítás' })
    await user.clear(field)
    await user.type(field, 'Bash(npm test *)')
    await focusWindow()
    // The folders are read again, the rules are not: the open edit stays as typed.
    await waitFor(() => {
      expect(api.rulesFolders.mock.calls).toHaveLength(2)
    })
    expect(api.loadRules.mock.calls).toEqual([[ALPHA]])
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Módosítás' }).value).toBe('Bash(npm test *)')
  })

  it('keeps what is typed in the add form when the window gets the focus', async () => {
    const api = await renderTab({ [ALPHA]: OWNER_CASE })
    await userEvent.setup().type(screen.getByRole('textbox', { name: 'Új szabály' }), 'Bash(npm run lint)')
    await focusWindow()
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
    })
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Új szabály' }).value).toBe('Bash(npm run lint)')
  })

  it('does not start a second load of the rules while one is in flight', async () => {
    const replies: ((value: unknown) => void)[] = []
    const { api } = fakeSetupApi({
      rulesFolders: () => Promise.resolve([{ folder: ALPHA, name: 'alpha' }]),
      loadRules: () => new Promise((resolve) => replies.push(resolve)),
    })
    onTestFinished(cleanup)
    render(<RulesTab api={api} request={{ seq: 0 }} active />)
    await waitFor(() => {
      expect(replies).toHaveLength(1)
    })
    await focusWindow()
    expect(api.loadRules.mock.calls).toEqual([[ALPHA]])
    await act(async () => {
      replies[0]?.({ ok: true, folder: ALPHA, sources: OWNER_CASE })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(document.querySelector('.rules-source')).not.toBeNull()
    })
  })

  it('reloads when it turns active, but not on its first draw, and keeps a rule being changed in place', async () => {
    const { api } = fakeSetupApi({
      rulesFolders: () => Promise.resolve([{ folder: ALPHA, name: 'alpha' }]),
      loadRules: (folder) => Promise.resolve({ ok: true, folder, sources: OWNER_CASE }),
    })
    onTestFinished(cleanup)
    const { rerender } = render(<RulesTab api={api} request={{ seq: 0 }} active />)
    await waitFor(() => {
      expect(document.querySelector('.rules-source')).not.toBeNull()
    })
    expect(api.loadRules.mock.calls).toEqual([[ALPHA]])
    rerender(<RulesTab api={api} request={{ seq: 0 }} active={false} />)
    rerender(<RulesTab api={api} request={{ seq: 0 }} active />)
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
    })
    expect(api.rulesFolders.mock.calls).toHaveLength(2)
    // An open edit blocks the rules reload of the next activation.
    await userEvent.setup().click(within(ruleRow(PROJECT, 'Bash(npm test)')).getByRole('button', { name: 'Módosítás' }))
    rerender(<RulesTab api={api} request={{ seq: 0 }} active={false} />)
    rerender(<RulesTab api={api} request={{ seq: 0 }} active />)
    await waitFor(() => {
      expect(api.rulesFolders.mock.calls).toHaveLength(3)
    })
    expect(api.loadRules.mock.calls).toHaveLength(2)
  })

  it('words a refused load', async () => {
    await renderTab({})
    expect(document.querySelector('.setup-error')?.textContent).toBe(
      'Ezt a mappát az app nem ismeri: nem futó session mappája, nem app szabály projektje, és nem itt választottad. Semmit nem írtam.',
    )
  })
})
