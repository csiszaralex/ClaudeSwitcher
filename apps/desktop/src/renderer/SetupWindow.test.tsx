// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { describe, expect, it, onTestFinished } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import type { SetupApi } from '../preload/setup-api.js'
import { DEFAULT_SETTINGS } from '../shared/settings.js'
import type { SetupState } from '../shared/setup-state.js'
import { SetupWindow } from './SetupWindow.js'
import { fakeSetupApi } from './test-helpers.js'

/** An invented setup state: the hotkey holds, the integration is installed. */
function setupState(overrides: Partial<SetupState> = {}): SetupState {
  return {
    values: DEFAULT_SETTINGS,
    ask: [],
    installed: true,
    hotkey: { requested: DEFAULT_SETTINGS.hotkey, status: 'registered' },
    integration: 'current',
    statusLine: 'off',
    showAll: true,
    languages: [{ code: 'hu', name: 'Magyar' }],
    ...overrides,
  }
}

/** Draws the window on a fake preload API that answers `load` with the state, and waits until it shows. */
async function renderSetup(state: SetupState, answers: Partial<SetupApi> = {}): Promise<ReturnType<typeof fakeSetupApi>> {
  const fake = fakeSetupApi({ load: () => Promise.resolve(state), ...answers })
  onTestFinished(cleanup)
  render(<SetupWindow api={fake.api} />)
  // The window draws once `load` and `view` answered: the settings tab, or the rules tab's picker.
  await waitFor(() => {
    expect(document.querySelector('.hotkey-capture, #rules-project, .rules')).not.toBeNull()
  })
  return fake
}

/** The note under the hotkey setting, in its row. */
function hotkeyRowNotes(): string[] {
  const capture = document.querySelector('.hotkey-capture')
  return [...(capture?.closest('.setup-row')?.querySelectorAll('.setup-note') ?? [])].map((note) => note.textContent)
}

describe('the setup window', () => {
  it('tells under the hotkey that ? shows the keys in the list', async () => {
    await renderSetup(setupState())
    expect(hotkeyRowNotes()).toEqual(['A listában a ? megmutatja a billentyűket.'])
  })

  it('tells it in English too', async () => {
    useBuiltInLanguage('en')
    await renderSetup(setupState())
    expect(hotkeyRowNotes()).toEqual(['In the list, ? shows the keys.'])
  })

  it('tells it on the first run too, where the hotkey is asked', async () => {
    await renderSetup(setupState({ showAll: false, ask: ['hotkey'] }))
    expect(hotkeyRowNotes()).toEqual(['A listában a ? megmutatja a billentyűket.'])
  })
})

describe('how often the plan usage is read', () => {
  it('is chosen from a list and saved, and cannot be changed while the reading is off', async () => {
    const saved: unknown[] = []
    await renderSetup(setupState(), {
      save: (request) => {
        saved.push(request)
        return Promise.resolve({ ok: false, reason: 'invented' })
      },
    })
    const select = screen.getByLabelText<HTMLSelectElement>('A lekérés gyakorisága')
    expect([...select.options].map((option) => option.textContent)).toEqual([2, 5, 10, 15, 30, 60].map((minutes) => `${String(minutes)} percenként`))
    expect(select.value).toBe('5')
    await userEvent.selectOptions(select, '30')
    await userEvent.click(screen.getByLabelText('A csomag keretének lekérése'))
    expect(select.disabled).toBe(true)
    await userEvent.click(screen.getByText('Mentés'))
    expect(saved).toMatchObject([{ values: { readPlanUsage: false, planUsageMinutes: 30 } }])
  })
})

/** The tab buttons' names, and which one is selected. */
function tabs(): { names: string[]; selected: string | undefined } {
  const buttons = screen.queryAllByRole('tab')
  return {
    names: buttons.map((button) => button.textContent),
    selected: buttons.find((button) => button.getAttribute('aria-selected') === 'true')?.textContent,
  }
}

const ALPHA = 'P:\\proj\\alpha'
const BETA = 'P:\\proj\\beta'

/** Two invented projects for the rules tab's picker. */
const FOLDERS = [
  { folder: ALPHA, name: 'alpha' },
  { folder: BETA, name: 'beta' },
]

describe('the setup window tabs', () => {
  it('shows the settings and the rules tab in the settings window, the settings first', async () => {
    const { api } = await renderSetup(setupState())
    expect(tabs()).toEqual({ names: ['Beállítások', 'Szabályok'], selected: 'Beállítások' })
    await waitFor(() => {
      expect(api.showTab.mock.calls).toEqual([['settings']])
    })
  })

  it('has no tabs on the first-run page', async () => {
    await renderSetup(setupState({ showAll: false, ask: ['hotkey'] }))
    expect(tabs().names).toEqual([])
  })

  it('switches to the rules tab and back, and tells main each tab for the width', async () => {
    const { api } = await renderSetup(setupState(), { rulesFolders: () => Promise.resolve(FOLDERS) })
    const user = userEvent.setup()
    await user.click(screen.getByRole('tab', { name: 'Szabályok' }))
    expect(tabs().selected).toBe('Szabályok')
    expect(document.querySelector('.hotkey-capture')).toBeNull()
    // The rules tab loads the first project of the picker.
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA]])
    })
    await user.click(screen.getByRole('tab', { name: 'Beállítások' }))
    expect(document.querySelector('.hotkey-capture')).not.toBeNull()
    await waitFor(() => {
      expect(api.showTab.mock.calls).toEqual([['settings'], ['rules'], ['settings']])
    })
  })

  it('reloads the rules on a window focus only while the rules tab shows', async () => {
    const { api } = await renderSetup(setupState(), { rulesFolders: () => Promise.resolve(FOLDERS) })
    const user = userEvent.setup()
    // The settings tab: the rules tab is not even mounted yet.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
    })
    expect(api.loadRules.mock.calls).toEqual([])
    await user.click(screen.getByRole('tab', { name: 'Szabályok' }))
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA]])
    })
    // Back on the settings tab the rules tab stays mounted, but hidden: it loads nothing.
    await user.click(screen.getByRole('tab', { name: 'Beállítások' }))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
    })
    expect(api.loadRules.mock.calls).toEqual([[ALPHA]])
    expect(api.rulesFolders.mock.calls).toHaveLength(1)
    // Switching to the rules tab again reloads the folders and the rules.
    await user.click(screen.getByRole('tab', { name: 'Szabályok' }))
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA]])
    })
    await waitFor(() => {
      expect(api.rulesFolders.mock.calls).toHaveLength(2)
    })
    // And on the rules tab a window focus reloads.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[ALPHA], [ALPHA], [ALPHA]])
    })
  })

  it('opens on the rules tab and the folder main asked for', async () => {
    const { api } = await renderSetup(setupState(), {
      rulesFolders: () => Promise.resolve(FOLDERS),
      view: () => Promise.resolve({ tab: 'rules', folder: BETA }),
    })
    expect(tabs().selected).toBe('Szabályok')
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[BETA]])
    })
    expect(api.showTab.mock.calls).toEqual([['rules']])
  })

  it('shows the rules tab on the folder a show-view push names, in an open window', async () => {
    const { api, showView } = await renderSetup(setupState(), { rulesFolders: () => Promise.resolve(FOLDERS) })
    expect(tabs().selected).toBe('Beállítások')
    showView({ tab: 'rules', folder: BETA })
    expect(tabs().selected).toBe('Szabályok')
    await waitFor(() => {
      expect(api.loadRules.mock.calls).toEqual([[BETA]])
    })
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Projekt' }).value).toBe(BETA)
    // Back to the settings tab, as the tray's settings item asks.
    showView({ tab: 'settings' })
    expect(tabs().selected).toBe('Beállítások')
  })
})
