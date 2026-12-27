import { isRecord } from '@claudeswitcher/core/browser'
import { t, type LanguageChoice } from '../shared/i18n.js'
import type { HotkeyRegistration, HotkeyStatus } from '../shared/hotkey-status.js'
import { isIntegrationKind, isStatusLineKind, type IntegrationKind, type StatusLineKind } from '../shared/integration.js'
import {
  SETTINGS,
  isSettingKey,
  parseSettingValues,
  pickSettings,
  type SettingKey,
  type SettingValues,
} from '../shared/settings.js'
import { isSetupTab, type InstallReply, type SetupView } from '../shared/setup-channels.js'
import type { SetupState } from '../shared/setup-state.js'

const HOTKEY_STATUSES: readonly HotkeyStatus[] = ['registered', 'taken', 'invalid']

function readHotkeyStatus(raw: unknown): HotkeyStatus | undefined {
  return HOTKEY_STATUSES.find((status) => status === raw)
}

function readHotkeyRegistration(raw: unknown): HotkeyRegistration | undefined {
  if (!isRecord(raw)) return undefined
  const { requested, fallback } = raw
  const status = readHotkeyStatus(raw['status'])
  if (typeof requested !== 'string' || status === undefined) return undefined
  if (fallback === undefined) return { requested, status }
  if (!isRecord(fallback)) return undefined
  const { accelerator } = fallback
  const fallbackStatus = readHotkeyStatus(fallback['status'])
  if (typeof accelerator !== 'string' || fallbackStatus === undefined) return undefined
  return { requested, status, fallback: { accelerator, status: fallbackStatus } }
}

function readKeys(raw: unknown): SettingKey[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const keys = raw.filter(isSettingKey)
  return keys.length === raw.length ? keys : undefined
}

function readLanguageChoices(raw: unknown): LanguageChoice[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const choices: LanguageChoice[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item['code'] !== 'string' || typeof item['name'] !== 'string') return undefined
    choices.push({ code: item['code'], name: item['name'] })
  }
  return choices
}

/** The setup state from IPC, or `undefined` if any part of it is malformed. */
export function readSetupState(raw: unknown): SetupState | undefined {
  if (!isRecord(raw)) return undefined
  const values = parseSettingValues(raw['values'])
  const ask = readKeys(raw['ask'])
  const hotkey = readHotkeyRegistration(raw['hotkey'])
  const languages = readLanguageChoices(raw['languages'])
  const { installed, integration, integrationAdvice, showAll, statusLine } = raw
  if (values === undefined || ask === undefined || hotkey === undefined || languages === undefined) return undefined
  if (typeof installed !== 'boolean' || typeof showAll !== 'boolean' || !isIntegrationKind(integration)) {
    return undefined
  }
  if (!isStatusLineKind(statusLine)) return undefined
  if (integrationAdvice !== undefined && typeof integrationAdvice !== 'string') return undefined
  return {
    values,
    ask,
    installed,
    hotkey,
    integration,
    ...(integrationAdvice === undefined ? {} : { integrationAdvice }),
    statusLine,
    showAll,
    languages,
  }
}

/**
 * The settings the window shows, in window order: only the unconfirmed ones on a first-run open,
 * with the plan usage's period beside its switch (it is never asked by itself, `NEVER_ASKED`), and
 * all of them with `showAll` (the tray, or the "Minden beállítás" link) or when nothing is left to ask.
 */
export function visibleSettings(state: SetupState, showAll: boolean): SettingKey[] {
  const all = SETTINGS.map((setting) => setting.key)
  if (showAll || state.ask.length === 0) return all
  return all.filter((key) => state.ask.includes(key) || (key === 'planUsageMinutes' && state.ask.includes('readPlanUsage')))
}

/**
 * The values after a change from outside the window (the tray): what the user changed in the
 * window stays, everything else follows the app.
 */
export function mergeExternal(
  edited: SettingValues,
  dirty: ReadonlySet<SettingKey>,
  incoming: SettingValues,
): SettingValues {
  return { ...incoming, ...pickSettings(edited, dirty) }
}

/** The answer to `setup:save` (the main process's `SaveResult`); anything malformed is a failure. */
export function readSaveReply(raw: unknown): { ok: true } | { ok: false; reason: string } {
  if (isRecord(raw) && raw['ok'] === true) return { ok: true }
  if (isRecord(raw) && raw['ok'] === false && typeof raw['reason'] === 'string') return { ok: false, reason: raw['reason'] }
  return { ok: false, reason: t('setup.malformedReply') }
}

/** The answer to `setup:install`; anything malformed is a failure. */
export function readInstallReply(raw: unknown): InstallReply {
  if (isRecord(raw) && typeof raw['ok'] === 'boolean' && typeof raw['message'] === 'string') {
    return { ok: raw['ok'], message: raw['message'] }
  }
  return { ok: false, message: t('setup.malformedReply') }
}

/**
 * The integration row's text. A missing integration never adds to `ask`: it is an action. A stale
 * one shows what to do and why (`SetupState.integrationAdvice`, the tray notice's text); without it
 * only the bare state, beside the install button.
 */
export function integrationLabel(kind: IntegrationKind, advice?: string): string {
  switch (kind) {
    case 'current':
      return t('setup.integration.current')
    case 'stale':
      return advice === undefined ? t('setup.integration.stale') : t('setup.integration.staleAdvice', { advice })
    case 'not-installed':
      return t('setup.integration.notInstalled')
    case 'unknown':
      return t('setup.integration.unknown')
  }
}

export type IntegrationAction = 'install' | 'uninstall'

/**
 * The integration buttons for a state. An unreadable settings.json (`unknown`) offers both: the
 * attempt then shows what is wrong.
 */
export function integrationActions(kind: IntegrationKind): IntegrationAction[] {
  switch (kind) {
    case 'not-installed':
      return ['install']
    case 'current':
      return ['uninstall']
    case 'stale':
    case 'unknown':
      return ['install', 'uninstall']
  }
}

/** The statusLine checkbox: ticked, usable, and the note beside it when it cannot be used. */
export interface StatusLineView {
  checked: boolean
  disabled: boolean
  /** Why it cannot be used; absent while it can. */
  note?: string | undefined
}

/**
 * The statusLine checkbox for a state. A foreign status line or an unreadable settings.json keeps it
 * off and unusable, with the reason. Turning it on also needs the integration (current or stale):
 * the command reports with its token. Turning it off is always possible.
 */
export function statusLineView(statusLine: StatusLineKind, integration: IntegrationKind): StatusLineView {
  switch (statusLine) {
    case 'on':
      return { checked: true, disabled: false }
    case 'foreign':
      return { checked: false, disabled: true, note: t('statusLine.foreign') }
    case 'unknown':
      return { checked: false, disabled: true, note: t('setup.integration.unknown') }
    case 'off':
      return integration === 'current' || integration === 'stale'
        ? { checked: false, disabled: false }
        : { checked: false, disabled: true, note: t('statusLine.needsIntegration') }
  }
}

/**
 * The answer to `setup:open-languages`: `undefined` when the folder opened, else the text to show
 * (the main process's reason, or the malformed reply's).
 */
export function readFolderReply(raw: unknown): string | undefined {
  if (raw === '') return undefined
  return typeof raw === 'string' ? raw : t('setup.malformedReply')
}

/** The `setup:captured` payload: the captured accelerator, or `undefined` for a cancelled capture. */
export function readCaptured(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined
  const { accelerator } = raw
  return typeof accelerator === 'string' && accelerator !== '' ? accelerator : undefined
}

/**
 * The view main opened the window on (`setup:view`, and the `setup:show-view` push): a tab, and for
 * the rules tab maybe a folder. `undefined` when malformed.
 */
export function readSetupView(raw: unknown): SetupView | undefined {
  if (!isRecord(raw) || !isSetupTab(raw['tab'])) return undefined
  if (raw['tab'] === 'settings') return { tab: 'settings' }
  const { folder } = raw
  if (folder === undefined) return { tab: 'rules' }
  return typeof folder === 'string' && folder !== '' ? { tab: 'rules', folder } : undefined
}
