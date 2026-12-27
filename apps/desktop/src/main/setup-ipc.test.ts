import { pathToFileURL } from 'node:url'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { DEFAULT_SETTINGS, type SettingKey, type SettingValues } from '../shared/settings.js'
import type { HotkeyRegistration } from '../shared/hotkey-status.js'
import { SETUP_CHANNELS } from '../shared/setup-channels.js'
import type { HotkeySwitch } from './hotkey.js'
import type { SettingsSnapshot } from './settings-service.js'
import type { HookInstallState } from './claude-integration.js'
import { createHandleFrom, type InvokeEvent, type InvokeListener } from './ipc-handle.js'
import { rendererLocation } from './ipc-sender.js'
import type { RulesService } from './rules-service.js'
import {
  parseSaveRequest,
  readOpenRulesFile,
  readRuleEdit,
  readRulesFolder,
  registerRulesIpc,
  saveSetup,
  setupState,
  type SaveRequest,
} from './setup-ipc.js'

const VALUES: SettingValues = { autostart: true, hideAfterLastDecision: true, jumpToTab: true, notifyOnRequest: true, notifyOnFinish: false, checkForUpdates: true, readPlanUsage: true, planUsageMinutes: 5, hotkey: 'Shift+Alt+Space', language: 'system' }

describe('parseSaveRequest', () => {
  it('accepts a valid request', () => {
    const request: SaveRequest = { values: { ...VALUES, jumpToTab: false }, shown: ['jumpToTab', 'hotkey'] }
    expect(parseSaveRequest(JSON.parse(JSON.stringify(request)))).toEqual(request)
  })

  it('drops repeated keys from shown', () => {
    expect(parseSaveRequest({ values: VALUES, shown: ['hotkey', 'hotkey'] })?.shown).toEqual(['hotkey'])
  })

  it('rejects an unknown key in shown', () => {
    expect(parseSaveRequest({ values: VALUES, shown: ['hotkey', 'theme'] })).toBeUndefined()
    expect(parseSaveRequest({ values: VALUES, shown: [1] })).toBeUndefined()
  })

  it('rejects invalid values', () => {
    expect(parseSaveRequest({ values: { ...VALUES, hotkey: ' ' }, shown: [] })).toBeUndefined()
    expect(parseSaveRequest({ values: { ...VALUES, jumpToTab: 'yes' }, shown: [] })).toBeUndefined()
    expect(parseSaveRequest({ shown: [] })).toBeUndefined()
  })

  it('rejects a non-array shown and a non-object request', () => {
    expect(parseSaveRequest({ values: VALUES, shown: 'hotkey' })).toBeUndefined()
    expect(parseSaveRequest({ values: VALUES })).toBeUndefined()
    expect(parseSaveRequest(null)).toBeUndefined()
    expect(parseSaveRequest([VALUES])).toBeUndefined()
  })
})

interface ApplyCall {
  patch: Partial<SettingValues>
  confirm: readonly SettingKey[]
}

/** Records every `apply`; `switchHotkey` answers with `outcome` and records what it was asked. */
function fakes(
  outcome: HotkeySwitch,
  current: HotkeyRegistration = { requested: 'Shift+Alt+Space', status: 'registered' },
): {
  deps: Parameters<typeof saveSetup>[1]
  applied: ApplyCall[]
  switched: string[]
} {
  const applied: ApplyCall[] = []
  const switched: string[] = []
  const snapshot: SettingsSnapshot = { values: VALUES, confirmed: new Set(), installed: true }
  return {
    deps: {
      settings: {
        snapshot: () => snapshot,
        apply: (patch, confirm) => {
          applied.push({ patch, confirm })
          return Promise.resolve(snapshot)
        },
      },
      currentHotkey: () => current,
      switchHotkey: (next) => {
        switched.push(next)
        return outcome
      },
    },
    applied,
    switched,
  }
}

const SWITCHED: HotkeySwitch = { switched: true, registration: { requested: 'F9', status: 'registered' } }

describe('saveSetup', () => {
  it('applies and confirms only the shown settings', async () => {
    const { deps, applied, switched } = fakes(SWITCHED)
    const result = await saveSetup({ values: { ...VALUES, jumpToTab: false, autostart: false }, shown: ['jumpToTab'] }, deps)
    expect(result).toEqual({ ok: true })
    expect(applied).toEqual([{ patch: { jumpToTab: false }, confirm: ['jumpToTab'] }])
    expect(switched).toEqual([])
  })

  it('confirms an unchanged hotkey without switching it', async () => {
    const { deps, applied, switched } = fakes(SWITCHED)
    await saveSetup({ values: VALUES, shown: ['hotkey'] }, deps)
    expect(switched).toEqual([])
    expect(applied).toEqual([{ patch: { hotkey: 'Shift+Alt+Space' }, confirm: ['hotkey'] }])
  })

  it('switches a changed hotkey first, then applies and confirms it', async () => {
    const { deps, applied, switched } = fakes(SWITCHED)
    const result = await saveSetup({ values: { ...VALUES, hotkey: 'F9' }, shown: ['jumpToTab', 'hotkey'] }, deps)
    expect(result).toEqual({ ok: true })
    expect(switched).toEqual(['F9'])
    expect(applied).toEqual([{ patch: { jumpToTab: true, hotkey: 'F9' }, confirm: ['jumpToTab', 'hotkey'] }])
  })

  it('applies nothing at all when the new hotkey is refused, and says why', async () => {
    const { deps, applied } = fakes({
      switched: false,
      attempted: 'taken',
      registration: { requested: 'Shift+Alt+Space', status: 'registered' },
    })
    const result = await saveSetup({ values: { ...VALUES, hotkey: 'F9', jumpToTab: false }, shown: ['jumpToTab', 'hotkey'] }, deps)
    expect(applied).toEqual([])
    expect(result).toEqual({
      ok: false,
      reason: 'Ez a gyorsbillentyű foglalt, egy másik alkalmazás használja: F9. Marad a régi: Shift+Alt+Space.',
    })
  })

  it('does not confirm an unchanged hotkey that does not hold, so the window keeps asking', async () => {
    for (const current of [
      { requested: 'Shift+Alt+Space', status: 'taken' },
      { requested: 'Shift+Alt+Space', status: 'invalid', fallback: { accelerator: 'Shift+Alt+Space', status: 'registered' } },
    ] satisfies HotkeyRegistration[]) {
      const { deps, applied, switched } = fakes(SWITCHED, current)
      const result = await saveSetup({ values: { ...VALUES, jumpToTab: false }, shown: ['jumpToTab', 'hotkey'] }, deps)
      expect(result).toEqual({ ok: true })
      expect(switched).toEqual([])
      expect(applied).toEqual([{ patch: { jumpToTab: false }, confirm: ['jumpToTab'] }])
    }
  })

  it('does not switch a hotkey the window did not show', async () => {
    const { deps, applied, switched } = fakes(SWITCHED)
    await saveSetup({ values: { ...VALUES, hotkey: 'F9' }, shown: ['autostart'] }, deps)
    expect(switched).toEqual([])
    expect(applied).toEqual([{ patch: { autostart: true }, confirm: ['autostart'] }])
  })
})

describe('setupState', () => {
  const hotkey = { requested: 'Shift+Alt+Space', status: 'registered' } as const
  const LANGUAGES = [{ code: 'hu', name: 'Magyar' }, { code: 'fr', name: 'Français' }]

  it('asks for the unconfirmed settings and passes the rest through', () => {
    const snapshot: SettingsSnapshot = { values: VALUES, confirmed: new Set(['jumpToTab']), installed: true }
    const integration: HookInstallState = { kind: 'stale', missing: ['Stop'], tokenMismatch: false, envMalformed: false }
    expect(setupState(snapshot, { hotkey, statusLine: 'on', integration, showAll: true, languages: LANGUAGES })).toEqual({
      values: VALUES,
      ask: ['autostart', 'hideAfterLastDecision', 'notifyOnRequest', 'notifyOnFinish', 'checkForUpdates', 'readPlanUsage', 'hotkey'],
      installed: true,
      hotkey,
      integration: 'stale',
      integrationAdvice: 'telepítsd újra (1 hiányzó hook)',
      statusLine: 'on',
      showAll: true,
      languages: LANGUAGES,
    })
  })

  it('sends no advice for an integration that is not stale', () => {
    const snapshot: SettingsSnapshot = { values: VALUES, confirmed: new Set(), installed: true }
    const state = setupState(snapshot, { hotkey, statusLine: 'on', integration: { kind: 'current' }, showAll: true, languages: LANGUAGES })
    expect('integrationAdvice' in state).toBe(false)
  })

  it('pre-ticks the default autostart while it is unconfirmed, whatever the OS says', () => {
    const snapshot: SettingsSnapshot = {
      values: { ...VALUES, autostart: false },
      confirmed: new Set(['jumpToTab']),
      installed: true,
    }
    const state = setupState(snapshot, { hotkey, statusLine: 'on', integration: { kind: 'not-installed' }, showAll: false, languages: LANGUAGES })
    expect(state.values.autostart).toBe(DEFAULT_SETTINGS.autostart)
    expect(state.values.autostart).toBe(true)
  })

  it('shows the real OS autostart once it is confirmed', () => {
    const snapshot: SettingsSnapshot = {
      values: { ...VALUES, autostart: false },
      confirmed: new Set(['autostart']),
      installed: true,
    }
    const state = setupState(snapshot, { hotkey, statusLine: 'on', integration: { kind: 'not-installed' }, showAll: true, languages: LANGUAGES })
    expect(state.values.autostart).toBe(false)
  })

  it('shows the snapshot value where autostart is unavailable', () => {
    const snapshot: SettingsSnapshot = {
      values: { ...VALUES, autostart: false },
      confirmed: new Set(),
      installed: false,
    }
    const state = setupState(snapshot, { hotkey, statusLine: 'on', integration: { kind: 'not-installed' }, showAll: true, languages: LANGUAGES })
    expect(state.values.autostart).toBe(false)
  })

  it('never asks for an installed-only setting in a repo build, and never for the integration', () => {
    const snapshot: SettingsSnapshot = {
      values: VALUES,
      confirmed: new Set(['hideAfterLastDecision', 'jumpToTab', 'notifyOnRequest', 'notifyOnFinish', 'readPlanUsage', 'hotkey']),
      installed: false,
    }
    const state = setupState(snapshot, { hotkey, statusLine: 'on', integration: { kind: 'not-installed' }, showAll: false, languages: LANGUAGES })
    expect(state.ask).toEqual([])
    expect(state.integration).toBe('not-installed')
  })
})

describe('the rules IPC readers', () => {
  const add = { source: 'project', kind: 'allow', op: 'add', rule: 'Bash(git commit *)' }

  it('reads a folder: a non-empty string of a bounded length', () => {
    expect(readRulesFolder('p:\\proj\\alpha')).toBe('p:\\proj\\alpha')
    for (const raw of ['', 1, undefined, null, ['p:\\proj\\alpha'], { folder: 'p:\\proj\\alpha' }, 'p:\\'.padEnd(40_000, 'x')]) {
      expect(readRulesFolder(raw)).toBeUndefined()
    }
  })

  it('reads an edit with exactly its keys, next only for replace', () => {
    expect(readRuleEdit(add)).toEqual(add)
    expect(readRuleEdit({ ...add, op: 'remove', source: 'app' })).toEqual({ ...add, op: 'remove', source: 'app' })
    const replace = { ...add, op: 'replace', next: 'Bash(git commit -m *)' }
    expect(readRuleEdit(replace)).toEqual(replace)
  })

  it('refuses every other shape', () => {
    const noRule = { source: 'project', kind: 'allow', op: 'add' }
    for (const raw of [
      undefined,
      null,
      'add',
      [add],
      noRule,
      { ...add, folder: 'p:\\proj\\other' },
      { ...add, next: 'Bash(git log)' },
      { ...add, op: 'replace' },
      { ...add, op: 'replace', next: '' },
      { ...add, op: 'replace', next: 1 },
      { ...add, source: 'managed' },
      { ...add, source: 'User' },
      { ...add, kind: 'additionalDirectories' },
      { ...add, kind: 'defaultMode' },
      { ...add, op: 'set' },
      { ...add, rule: '' },
      { ...add, rule: 1 },
      { ...add, rule: 'x'.repeat(10_001) },
    ]) {
      expect(readRuleEdit(raw)).toBeUndefined()
    }
  })

  it('reads an open request for a Claude Code file only', () => {
    expect(readOpenRulesFile({ folder: 'p:\\proj\\alpha', source: 'local' })).toEqual({ folder: 'p:\\proj\\alpha', source: 'local' })
    for (const raw of [
      { folder: 'p:\\proj\\alpha', source: 'app' },
      { folder: 'p:\\proj\\alpha', source: 'local', path: 'c:\\x.json' },
      { folder: 'p:\\proj\\alpha' },
      { folder: '', source: 'user' },
      { path: 'c:\\x.json', source: 'user' },
      'p:\\proj\\alpha',
    ]) {
      expect(readOpenRulesFile(raw)).toBeUndefined()
    }
  })
})

describe('registerRulesIpc', () => {
  const PAGE = rendererLocation(undefined, 'C:\\app\\out\\renderer', 'setup.html')
  const own: InvokeEvent = { senderFrame: { url: pathToFileURL('C:\\app\\out\\renderer\\setup.html').href } }
  const overlay: InvokeEvent = { senderFrame: { url: pathToFileURL('C:\\app\\out\\renderer\\index.html').href } }
  const edit = { source: 'local', kind: 'deny', op: 'add', rule: 'WebFetch' }

  function setup() {
    const listeners = new Map<string, InvokeListener>()
    const service = {
      folders: vi.fn(() => [{ folder: 'P:\\proj\\alpha', name: 'alpha' }]),
      pickFolder: vi.fn(() => Promise.resolve({ ok: false, code: 'cancelled' } as const)),
      load: vi.fn(() => Promise.resolve({ ok: false, code: 'folder-refused' } as const)),
      edit: vi.fn(() => Promise.resolve({ ok: true } as const)),
      openFile: vi.fn(() => Promise.resolve({ ok: true } as const)),
    } satisfies RulesService
    const handleFrom = createHandleFrom({
      handle: (channel, listener) => {
        listeners.set(channel, listener)
      },
    })
    registerRulesIpc(handleFrom, PAGE, service)
    const invoke = (channel: string, event: InvokeEvent, ...args: unknown[]): unknown => {
      const listener = listeners.get(channel)
      if (listener === undefined) throw new Error(`no handler for ${channel}`)
      return listener(event, ...args)
    }
    return { service, invoke, channels: [...listeners.keys()] }
  }

  it('registers the five rules channels', () => {
    expect(setup().channels).toEqual([
      SETUP_CHANNELS.rulesFolders,
      SETUP_CHANNELS.rulesPickFolder,
      SETUP_CHANNELS.rulesLoad,
      SETUP_CHANNELS.rulesEdit,
      SETUP_CHANNELS.rulesOpenFile,
    ])
  })

  it('hands well-formed requests of the setup page to the service', async () => {
    const { service, invoke } = setup()
    expect(await invoke(SETUP_CHANNELS.rulesFolders, own)).toEqual([{ folder: 'P:\\proj\\alpha', name: 'alpha' }])
    await invoke(SETUP_CHANNELS.rulesPickFolder, own)
    await invoke(SETUP_CHANNELS.rulesLoad, own, 'p:\\proj\\alpha')
    expect(await invoke(SETUP_CHANNELS.rulesEdit, own, 'p:\\proj\\alpha', edit)).toEqual({ ok: true })
    await invoke(SETUP_CHANNELS.rulesOpenFile, own, { folder: 'p:\\proj\\alpha', source: 'project' })
    expect(service.pickFolder).toHaveBeenCalledTimes(1)
    expect(service.load.mock.calls).toEqual([['p:\\proj\\alpha']])
    expect(service.edit.mock.calls).toEqual([['p:\\proj\\alpha', edit]])
    expect(service.openFile.mock.calls).toEqual([['p:\\proj\\alpha', 'project']])
  })

  it('refuses malformed payloads without calling the service', async () => {
    const { service, invoke } = setup()
    const refused = { ok: false, code: 'invalid-request' }
    expect(await invoke(SETUP_CHANNELS.rulesLoad, own, 7)).toEqual(refused)
    expect(await invoke(SETUP_CHANNELS.rulesLoad, own)).toEqual(refused)
    expect(await invoke(SETUP_CHANNELS.rulesEdit, own, 'p:\\proj\\alpha', { source: 'project' })).toEqual(refused)
    expect(await invoke(SETUP_CHANNELS.rulesEdit, own, { folder: 'p:\\proj\\alpha' }, edit)).toEqual(refused)
    expect(await invoke(SETUP_CHANNELS.rulesOpenFile, own, 'c:\\x.json')).toEqual(refused)
    expect(service.load).not.toHaveBeenCalled()
    expect(service.edit).not.toHaveBeenCalled()
    expect(service.openFile).not.toHaveBeenCalled()
  })

  it('answers another page with a refusal, and opens no dialog for it', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    onTestFinished(() => {
      quiet.mockRestore()
    })
    const { service, invoke } = setup()
    expect(await invoke(SETUP_CHANNELS.rulesFolders, overlay)).toEqual([])
    expect(await invoke(SETUP_CHANNELS.rulesPickFolder, overlay)).toEqual({ ok: false, code: 'cancelled' })
    expect(await invoke(SETUP_CHANNELS.rulesLoad, overlay, 'p:\\proj\\alpha')).toEqual({ ok: false, code: 'invalid-request' })
    expect(await invoke(SETUP_CHANNELS.rulesEdit, overlay, 'p:\\proj\\alpha', edit)).toEqual({ ok: false, code: 'invalid-request' })
    expect(await invoke(SETUP_CHANNELS.rulesOpenFile, overlay, { folder: 'p:\\proj\\alpha', source: 'project' })).toEqual({
      ok: false,
      code: 'invalid-request',
    })
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled()
  })
})
