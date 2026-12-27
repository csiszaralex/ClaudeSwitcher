import { describe, expect, it } from 'vitest'
import { INTEGRATION_KINDS } from '../shared/integration.js'
import { SETTINGS, type SettingKey, type SettingValues } from '../shared/settings.js'
import {
  integrationActions,
  integrationLabel,
  readCaptured,
  mergeExternal,
  readFolderReply,
  readInstallReply,
  readSaveReply,
  readSetupState,
  readSetupView,
  statusLineView,
  visibleSettings,
} from './setup-view.js'
import type { SetupState } from '../shared/setup-state.js'

const VALUES: SettingValues = { autostart: true, hideAfterLastDecision: true, jumpToTab: true, notifyOnRequest: true, notifyOnFinish: false, checkForUpdates: true, readPlanUsage: true, planUsageMinutes: 5, hotkey: 'Shift+Alt+Space', language: 'system' }

function state(overrides: Partial<SetupState> = {}): SetupState {
  return {
    values: VALUES,
    ask: ['hotkey'],
    installed: true,
    hotkey: { requested: 'Shift+Alt+Space', status: 'registered' },
    integration: 'current',
    statusLine: 'off',
    showAll: false,
    languages: [{ code: 'hu', name: 'Magyar' }],
    ...overrides,
  }
}

const ALL_KEYS = SETTINGS.map((setting) => setting.key)

describe('visibleSettings', () => {
  it('shows only the unconfirmed settings on a first-run open', () => {
    expect(visibleSettings(state({ ask: ['jumpToTab', 'hotkey'] }), false)).toEqual(['jumpToTab', 'hotkey'])
  })

  it('shows the period of the plan usage beside its switch', () => {
    expect(visibleSettings(state({ ask: ['readPlanUsage'] }), false)).toEqual(['readPlanUsage', 'planUsageMinutes'])
  })

  it('shows every setting with showAll, in window order', () => {
    expect(visibleSettings(state({ ask: ['hotkey'] }), true)).toEqual(ALL_KEYS)
  })

  it('shows every setting when nothing is left to ask', () => {
    expect(visibleSettings(state({ ask: [] }), false)).toEqual(ALL_KEYS)
  })
})

describe('mergeExternal', () => {
  it('keeps the keys the user edited and takes the rest from the incoming values', () => {
    const edited: SettingValues = { ...VALUES, jumpToTab: false, hotkey: 'F9' }
    const incoming: SettingValues = { ...VALUES, jumpToTab: true, hideAfterLastDecision: false, hotkey: 'F8' }
    const dirty: ReadonlySet<SettingKey> = new Set(['hotkey'])
    expect(mergeExternal(edited, dirty, incoming)).toEqual({
      autostart: true,
      hideAfterLastDecision: false,
      jumpToTab: true,
      notifyOnRequest: true,
      notifyOnFinish: false,
      checkForUpdates: true,
      readPlanUsage: true,
      planUsageMinutes: 5,
      hotkey: 'F9',
      language: 'system',
    })
  })

  it('takes everything from the incoming values when nothing was edited', () => {
    const incoming: SettingValues = { ...VALUES, autostart: false }
    expect(mergeExternal({ ...VALUES, jumpToTab: false }, new Set(), incoming)).toEqual(incoming)
  })
})

describe('readSetupState', () => {
  it('accepts a valid state', () => {
    const valid = state({
      hotkey: { requested: 'Spcae', status: 'invalid', fallback: { accelerator: 'Shift+Alt+Space', status: 'registered' } },
      integration: 'stale',
      showAll: true,
    })
    expect(readSetupState(JSON.parse(JSON.stringify(valid)))).toEqual(valid)
  })

  it('rejects a payload missing values', () => {
    const rest: Record<string, unknown> = { ...state() }
    delete rest['values']
    expect(readSetupState(rest)).toBeUndefined()
  })

  it('rejects invalid values, an unknown asked key and an unknown integration kind', () => {
    expect(readSetupState({ ...state(), values: { ...VALUES, extra: true } })).toBeUndefined()
    expect(readSetupState({ ...state(), ask: ['hotkey', 'theme'] })).toBeUndefined()
    expect(readSetupState({ ...state(), integration: 'broken' })).toBeUndefined()
    expect(readSetupState({ ...state(), statusLine: 'maybe' })).toBeUndefined()
    expect(readSetupState({ ...state(), statusLine: undefined })).toBeUndefined()
  })

  it('keeps the advice of a stale integration and rejects one that is not a string', () => {
    const stale = state({ integration: 'stale', integrationAdvice: 'telepítsd újra (1 hiányzó hook)' })
    expect(readSetupState(JSON.parse(JSON.stringify(stale)))).toEqual(stale)
    expect(readSetupState({ ...state(), integrationAdvice: 3 })).toBeUndefined()
  })

  it('rejects a malformed hotkey registration and missing flags', () => {
    expect(readSetupState({ ...state(), hotkey: { requested: 'F9', status: 'busy' } })).toBeUndefined()
    expect(readSetupState({ ...state(), hotkey: { status: 'registered' } })).toBeUndefined()
    expect(
      readSetupState({ ...state(), hotkey: { requested: 'F9', status: 'invalid', fallback: { accelerator: 'F8' } } }),
    ).toBeUndefined()
    expect(readSetupState({ ...state(), showAll: 'yes' })).toBeUndefined()
    expect(readSetupState({ ...state(), languages: [{ code: 'fr' }] })).toBeUndefined()
    expect(readSetupState({ ...state(), languages: 'hu' })).toBeUndefined()
    expect(readSetupState({ ...state(), installed: undefined })).toBeUndefined()
    expect(readSetupState(null)).toBeUndefined()
    expect(readSetupState([])).toBeUndefined()
  })
})

describe('readSaveReply', () => {
  it('reads success and a refusal with its reason', () => {
    expect(readSaveReply({ ok: true })).toEqual({ ok: true })
    expect(readSaveReply({ ok: false, reason: 'Foglalt.' })).toEqual({ ok: false, reason: 'Foglalt.' })
  })

  it('turns a malformed reply into a failure', () => {
    expect(readSaveReply(undefined)).toMatchObject({ ok: false })
    expect(readSaveReply({ ok: false })).toMatchObject({ ok: false })
    expect(readSaveReply({ ok: 'true' })).toMatchObject({ ok: false })
  })
})

describe('readInstallReply', () => {
  it('reads the result and its message', () => {
    expect(readInstallReply({ ok: true, message: 'Kész.' })).toEqual({ ok: true, message: 'Kész.' })
  })

  it('turns a malformed reply into a failure', () => {
    expect(readInstallReply({ ok: true })).toMatchObject({ ok: false })
    expect(readInstallReply(null)).toMatchObject({ ok: false })
  })
})

describe('readFolderReply', () => {
  it('reads an opened folder as no message and passes the reason of a failure through', () => {
    expect(readFolderReply('')).toBeUndefined()
    expect(readFolderReply('Nem található.')).toBe('Nem található.')
  })

  it('turns a malformed reply into the malformed-reply text', () => {
    expect(readFolderReply(undefined)).toBe('A ClaudeSwitcher érvénytelen választ adott.')
    expect(readFolderReply({ ok: true })).toBe('A ClaudeSwitcher érvénytelen választ adott.')
  })
})

describe('integrationLabel', () => {
  it('names every state without a dash inside the text', () => {
    expect(integrationLabel('current')).toBe('Telepítve')
    expect(integrationLabel('stale', 'telepítsd újra (rossz token)')).toBe('Elavult, telepítsd újra (rossz token)')
    expect(integrationLabel('stale')).toBe('Elavult')
    expect(integrationLabel('not-installed')).toBe('Nincs telepítve')
    for (const kind of INTEGRATION_KINDS) expect(integrationLabel(kind)).not.toMatch(/[–—]/)
  })
})

describe('integrationActions', () => {
  it('offers install when missing, removal when current, both when stale or unknown', () => {
    expect(integrationActions('not-installed')).toEqual(['install'])
    expect(integrationActions('current')).toEqual(['uninstall'])
    expect(integrationActions('stale')).toEqual(['install', 'uninstall'])
    expect(integrationActions('unknown')).toEqual(['install', 'uninstall'])
  })
})

describe('readCaptured', () => {
  it('reads a captured accelerator and treats anything else as a cancel', () => {
    expect(readCaptured({ accelerator: 'Shift+Alt+Space' })).toBe('Shift+Alt+Space')
    expect(readCaptured({ cancelled: true })).toBeUndefined()
    expect(readCaptured({ accelerator: '' })).toBeUndefined()
    expect(readCaptured(null)).toBeUndefined()
  })
})

describe('statusLineView', () => {
  it('ticks the box while ours is installed, and always lets it be turned off', () => {
    for (const integration of INTEGRATION_KINDS) {
      expect(statusLineView('on', integration)).toEqual({ checked: true, disabled: false })
    }
  })

  it('lets it be turned on only beside an installed integration, whose token the command uses', () => {
    expect(statusLineView('off', 'current')).toEqual({ checked: false, disabled: false })
    expect(statusLineView('off', 'stale')).toEqual({ checked: false, disabled: false })
    expect(statusLineView('off', 'not-installed')).toEqual({
      checked: false,
      disabled: true,
      note: 'Előbb telepítsd az integrációt: a parancs az ő tokenjével jelent.',
    })
    expect(statusLineView('off', 'unknown').disabled).toBe(true)
  })

  it('says why a foreign status line or an unreadable settings.json keeps it off', () => {
    expect(statusLineView('foreign', 'current')).toEqual({
      checked: false,
      disabled: true,
      note: 'A settings.json fájlban már van egy másik statusLine, ezt az app nem írja felül. Ha itt szeretnéd látni a keretet, előbb töröld kézzel.',
    })
    expect(statusLineView('unknown', 'current')).toEqual({
      checked: false,
      disabled: true,
      note: 'Ismeretlen, a settings.json nem olvasható',
    })
  })
})

describe('readSetupView', () => {
  it('reads a tab and the rules tab folder', () => {
    expect(readSetupView({ tab: 'settings' })).toEqual({ tab: 'settings' })
    expect(readSetupView({ tab: 'rules' })).toEqual({ tab: 'rules' })
    expect(readSetupView({ tab: 'rules', folder: 'P:\\proj\\alpha' })).toEqual({ tab: 'rules', folder: 'P:\\proj\\alpha' })
  })

  it('refuses an unknown tab, a folder that is no text, and no object', () => {
    expect(readSetupView({ tab: 'hooks' })).toBeUndefined()
    expect(readSetupView({ tab: 'rules', folder: 7 })).toBeUndefined()
    expect(readSetupView({ tab: 'rules', folder: '' })).toBeUndefined()
    expect(readSetupView('rules')).toBeUndefined()
  })
})
