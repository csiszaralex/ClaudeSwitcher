import { describe, expect, it } from 'vitest'
import { DEFAULT_HOTKEY, DEFAULT_SETTINGS, SETTINGS, SYSTEM_LANGUAGE, PLAN_USAGE_MINUTES, isInstalledOnly, isLanguageValue, isSettingKey, parseSettingValues, pickSettings, settingLabel, settingsToAsk, usagePollMsOf } from './settings.js'
import type { BooleanSettingKey, SettingKey, SettingValues } from './settings.js'

describe('SETTINGS', () => {
  it('lists the settings in window order with the tray labels', () => {
    expect(SETTINGS.map((setting) => setting.key)).toEqual(['autostart', 'hideAfterLastDecision', 'jumpToTab', 'notifyOnRequest', 'notifyOnFinish', 'checkForUpdates', 'readPlanUsage', 'planUsageMinutes', 'hotkey', 'language'])
    expect(SETTINGS.map((setting) => settingLabel(setting.key))).toEqual([
      'Induljon el bejelentkezéskor',
      'Elrejtés az utolsó döntés után',
      'Ugrás a pontos Claude-tabra',
      'Értesítés engedélykérésnél',
      'Értesítés, ha egy session végzett',
      'Frissítések keresése',
      'A csomag keretének lekérése',
      'A lekérés gyakorisága',
      'Gyorsbillentyű',
      'Nyelv',
    ])
  })

  it('has a default for every listed setting', () => {
    expect(Object.keys(DEFAULT_SETTINGS).sort()).toEqual(SETTINGS.map((setting) => setting.key).sort())
    expect(DEFAULT_SETTINGS.hotkey).toBe(DEFAULT_HOTKEY)
  })

  it('notifies on a request by default and on a finished session only when asked', () => {
    expect(DEFAULT_SETTINGS.notifyOnRequest).toBe(true)
    expect(DEFAULT_SETTINGS.notifyOnFinish).toBe(false)
  })

  it('follows the system language by default', () => {
    expect(DEFAULT_SETTINGS.language).toBe(SYSTEM_LANGUAGE)
  })
})

describe('isLanguageValue', () => {
  it('takes system and a language code, the name of a language file', () => {
    for (const value of ['system', 'hu', 'en', 'fr', 'pt-BR', 'zh-Hant', 'fil']) expect(isLanguageValue(value), value).toBe(true)
  })

  it('refuses anything else', () => {
    for (const value of ['', 'System', 'x', 'abcd', 'fr_FR', 'fr-', '../fr', 'fr.yml', 3, undefined, null]) {
      expect(isLanguageValue(value), String(value)).toBe(false)
    }
  })
})

describe('boolean settings', () => {
  it('are exactly the ones whose default is a boolean', () => {
    const flags: BooleanSettingKey[] = ['autostart', 'hideAfterLastDecision', 'jumpToTab', 'notifyOnRequest', 'notifyOnFinish', 'checkForUpdates', 'readPlanUsage']
    expect(SETTINGS.filter((setting) => setting.kind === 'boolean').map((setting) => setting.key)).toEqual(flags)
    for (const key of flags) expect(typeof DEFAULT_SETTINGS[key]).toBe('boolean')
  })
})

describe('isSettingKey', () => {
  it('accepts the listed keys only', () => {
    expect(isSettingKey('jumpToTab')).toBe(true)
    expect(isSettingKey('bogus')).toBe(false)
    expect(isSettingKey(3)).toBe(false)
    expect(isSettingKey(undefined)).toBe(false)
  })
})

describe('settingsToAsk', () => {
  it('asks everything but the language and the usage period on a first start', () => {
    expect(settingsToAsk(new Set(), { installed: true })).toEqual([
      'autostart',
      'hideAfterLastDecision',
      'jumpToTab',
      'notifyOnRequest',
      'notifyOnFinish',
      'checkForUpdates',
      'readPlanUsage',
      'hotkey',
    ])
  })

  it('never asks the language, so an update that adds it opens no window', () => {
    const confirmed = new Set<SettingKey>(['autostart', 'hideAfterLastDecision', 'jumpToTab', 'notifyOnRequest', 'notifyOnFinish', 'checkForUpdates', 'readPlanUsage', 'hotkey'])
    expect(settingsToAsk(confirmed, { installed: true })).toEqual([])
  })

  it('asks only the new setting after an update', () => {
    const confirmed = new Set<SettingKey>(['hideAfterLastDecision', 'jumpToTab', 'notifyOnRequest', 'notifyOnFinish', 'checkForUpdates', 'readPlanUsage', 'hotkey'])
    expect(settingsToAsk(confirmed, { installed: true })).toEqual(['autostart'])
  })

  it('never asks autostart where it cannot be set', () => {
    expect(settingsToAsk(new Set(), { installed: false })).not.toContain('autostart')
    const rest = new Set<SettingKey>(['hideAfterLastDecision', 'jumpToTab', 'notifyOnRequest', 'notifyOnFinish', 'checkForUpdates', 'readPlanUsage', 'hotkey'])
    expect(settingsToAsk(rest, { installed: false })).toEqual([])
  })

  it('skips checkForUpdates in a repo build and asks it in the installed app', () => {
    const rest = new Set<SettingKey>(['autostart', 'hideAfterLastDecision', 'jumpToTab', 'notifyOnRequest', 'notifyOnFinish', 'readPlanUsage', 'hotkey'])
    expect(settingsToAsk(rest, { installed: false })).toEqual([])
    expect(settingsToAsk(rest, { installed: true })).toEqual(['checkForUpdates'])
    expect(settingsToAsk(new Set(), { installed: false })).toEqual(['hideAfterLastDecision', 'jumpToTab', 'notifyOnRequest', 'notifyOnFinish', 'readPlanUsage', 'hotkey'])
  })
})

describe('isInstalledOnly', () => {
  it('is true for exactly autostart and checkForUpdates', () => {
    expect(SETTINGS.map((setting) => setting.key).filter(isInstalledOnly)).toEqual(['autostart', 'checkForUpdates'])
  })
})

describe('parseSettingValues', () => {
  it('accepts the defaults', () => {
    expect(parseSettingValues(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS)
  })

  it('rejects a missing key', () => {
    const rest: Partial<SettingValues> = { ...DEFAULT_SETTINGS }
    delete rest.jumpToTab
    expect(parseSettingValues(rest)).toBeUndefined()
    const withoutUpdates: Partial<SettingValues> = { ...DEFAULT_SETTINGS }
    delete withoutUpdates.checkForUpdates
    expect(parseSettingValues(withoutUpdates)).toBeUndefined()
    const withoutNotify: Partial<SettingValues> = { ...DEFAULT_SETTINGS }
    delete withoutNotify.notifyOnFinish
    expect(parseSettingValues(withoutNotify)).toBeUndefined()
  })

  it('rejects a non-boolean flag', () => {
    expect(parseSettingValues({ ...DEFAULT_SETTINGS, autostart: 'true' })).toBeUndefined()
    expect(parseSettingValues({ ...DEFAULT_SETTINGS, checkForUpdates: 1 })).toBeUndefined()
    expect(parseSettingValues({ ...DEFAULT_SETTINGS, notifyOnRequest: 'yes' })).toBeUndefined()
  })

  it('rejects a blank or non-string hotkey', () => {
    expect(parseSettingValues({ ...DEFAULT_SETTINGS, hotkey: '   ' })).toBeUndefined()
    expect(parseSettingValues({ ...DEFAULT_SETTINGS, hotkey: 7 })).toBeUndefined()
  })

  it('takes a language code and rejects a value that is none', () => {
    expect(parseSettingValues({ ...DEFAULT_SETTINGS, language: 'fr' })?.language).toBe('fr')
    expect(parseSettingValues({ ...DEFAULT_SETTINGS, language: 'fr.yml' })).toBeUndefined()
    const withoutLanguage: Partial<SettingValues> = { ...DEFAULT_SETTINGS }
    delete withoutLanguage.language
    expect(parseSettingValues(withoutLanguage)).toBeUndefined()
  })

  it('rejects extra keys and inputs that are not objects', () => {
    expect(parseSettingValues({ ...DEFAULT_SETTINGS, extra: 1 })).toBeUndefined()
    for (const bad of [null, undefined, 'x', 3, [], true]) expect(parseSettingValues(bad)).toBeUndefined()
  })
})

describe('the plan usage settings', () => {
  it('ask every planUsageMinutes, 5 by default, and never while readPlanUsage is off', () => {
    expect(usagePollMsOf(DEFAULT_SETTINGS)).toBe(300_000)
    expect(usagePollMsOf({ readPlanUsage: true, planUsageMinutes: 30 })).toBe(1_800_000)
    expect(usagePollMsOf({ readPlanUsage: false, planUsageMinutes: 30 })).toBe(0)
  })

  it('take only an offered period', () => {
    for (const planUsageMinutes of PLAN_USAGE_MINUTES) {
      expect(parseSettingValues({ ...DEFAULT_SETTINGS, planUsageMinutes })?.planUsageMinutes).toBe(planUsageMinutes)
    }
    for (const bad of [0, 1, 7, -5, '5', Number.NaN, undefined]) expect(parseSettingValues({ ...DEFAULT_SETTINGS, planUsageMinutes: bad })).toBeUndefined()
    expect(parseSettingValues({ ...DEFAULT_SETTINGS, readPlanUsage: 1 })).toBeUndefined()
  })
})

describe('pickSettings', () => {
  it('copies exactly the given keys', () => {
    const values: SettingValues = { ...DEFAULT_SETTINGS, jumpToTab: false, hotkey: 'F9' }
    expect(pickSettings(values, ['jumpToTab', 'hotkey'])).toEqual({ jumpToTab: false, hotkey: 'F9' })
    expect(pickSettings(values, [])).toEqual({})
    expect(pickSettings({ ...values, checkForUpdates: false }, ['checkForUpdates'])).toEqual({ checkForUpdates: false })
    expect(pickSettings({ ...values, notifyOnFinish: true }, ['notifyOnFinish'])).toEqual({ notifyOnFinish: true })
    expect(pickSettings({ ...values, language: 'fr' }, ['language'])).toEqual({ language: 'fr' })
    expect(pickSettings({ ...values, readPlanUsage: false, planUsageMinutes: 30 }, ['readPlanUsage', 'planUsageMinutes'])).toEqual({ readPlanUsage: false, planUsageMinutes: 30 })
  })
})
