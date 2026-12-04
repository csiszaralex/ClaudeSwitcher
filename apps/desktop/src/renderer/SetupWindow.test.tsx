// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import type { SetupApi } from '../preload/setup-api.js'
import { DEFAULT_SETTINGS } from '../shared/settings.js'
import type { SetupState } from '../shared/setup-state.js'
import { SetupWindow } from './SetupWindow.js'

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

/** Draws the window on a fake preload API that answers `load` with the state. */
async function renderSetup(state: SetupState): Promise<void> {
  const unsubscribe = (): (() => void) => () => undefined
  const api: SetupApi = {
    load: vi.fn(() => Promise.resolve(state)),
    save: vi.fn(() => Promise.resolve({ ok: true })),
    installIntegration: vi.fn(() => Promise.resolve({ ok: true, message: '' })),
    uninstallIntegration: vi.fn(() => Promise.resolve({ ok: true, message: '' })),
    setStatusLine: vi.fn(() => Promise.resolve({ ok: true, message: '' })),
    setCapture: vi.fn(() => Promise.resolve(undefined)),
    onCaptured: unsubscribe,
    onChanged: unsubscribe,
    language: vi.fn(() => Promise.resolve(undefined)),
    onLanguageChanged: unsubscribe,
    openLanguagesFolder: vi.fn(() => Promise.resolve('')),
    rulesFolders: vi.fn(() => Promise.resolve([])),
    pickRulesFolder: vi.fn(() => Promise.resolve({ ok: false, code: 'cancelled' })),
    loadRules: vi.fn(() => Promise.resolve({ ok: false, code: 'folder-refused' })),
    editRule: vi.fn(() => Promise.resolve({ ok: false, code: 'folder-refused' })),
    openRulesFile: vi.fn(() => Promise.resolve({ ok: false, code: 'folder-refused' })),
  }
  onTestFinished(cleanup)
  render(<SetupWindow api={api} />)
  // The window draws its settings once `load` answered.
  await waitFor(() => {
    expect(document.querySelector('.hotkey-capture')).not.toBeNull()
  })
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
