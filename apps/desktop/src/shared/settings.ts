/**
 * The one list of user settings. The config file, the tray and the setup window all read it;
 * a new setting is complete only once it is listed here and shown in the setup window.
 * Compiled by both the main and the renderer projects, so it imports no `node:` module.
 */

import { isRecord } from '@claudeswitcher/core/browser'
import { t } from './i18n.js'

/**
 * The default of the overlay hotkey.
 *
 * Deliberately NOT `Control+Alt+Space`: the Claude desktop app holds it (measured live: the
 * registration failed every time), and on Windows `Control+Alt` is the same as `AltGr` anyway,
 * which on the Hungarian layout would swallow `AltGr+Space`: while typing `@` (`AltGr+V`) a space
 * would bring up the overlay. `Shift+Alt` avoids both.
 */
export const DEFAULT_HOTKEY = 'Shift+Alt+Space'

export type SettingKey =
  | 'autostart'
  | 'hideAfterLastDecision'
  | 'jumpToTab'
  | 'notifyOnRequest'
  | 'notifyOnFinish'
  | 'checkForUpdates'
  | 'readPlanUsage'
  | 'planUsageMinutes'
  | 'hotkey'
  | 'language'

export interface SettingValues {
  /** Start at login. The OS login item is the source of truth; the config only records the answer. */
  autostart: boolean
  /** Hide the overlay once nobody is waiting after a decision made in the app. */
  hideAfterLastDecision: boolean
  /** Focusing a session also brings up its exact Claude Code tab, not only the window. */
  jumpToTab: boolean
  /** A toast when a session asks for permission (`main/notifier.ts`). */
  notifyOnRequest: boolean
  /** A toast when a session has finished its turn (`main/notifier.ts`). Off by default: every turn ends with a Stop. */
  notifyOnFinish: boolean
  /** The installed app looks for a new release and downloads it (`main/updater.ts`). */
  checkForUpdates: boolean
  /** The app asks Claude Code for the plan's usage in the background (daemon `usage-poll.ts`). */
  readPlanUsage: boolean
  /** How often it asks, in minutes, one of `PLAN_USAGE_MINUTES`; kept while `readPlanUsage` is off. */
  planUsageMinutes: number
  /** Electron accelerator, e.g. `Shift+Alt+Space`. */
  hotkey: string
  /**
   * The GUI's language: `system` (`SYSTEM_LANGUAGE`) or a language code, the name of its file
   * (`hu`, or `fr` for the user's own `fr.yml`). Which language it means: `main/languages.ts`
   * `resolveLanguageCode`.
   */
  language: string
}

export type BooleanSettingKey = Exclude<SettingKey, 'planUsageMinutes' | 'hotkey' | 'language'>

export interface SettingDefinition {
  key: SettingKey
  kind: 'boolean' | 'minutes' | 'hotkey' | 'language'
}

/** Window order. A setting's label is its `setting.<key>` message (`settingLabel`). */
export const SETTINGS: readonly SettingDefinition[] = [
  { key: 'autostart', kind: 'boolean' },
  { key: 'hideAfterLastDecision', kind: 'boolean' },
  { key: 'jumpToTab', kind: 'boolean' },
  { key: 'notifyOnRequest', kind: 'boolean' },
  { key: 'notifyOnFinish', kind: 'boolean' },
  { key: 'checkForUpdates', kind: 'boolean' },
  { key: 'readPlanUsage', kind: 'boolean' },
  { key: 'planUsageMinutes', kind: 'minutes' },
  { key: 'hotkey', kind: 'hotkey' },
  { key: 'language', kind: 'language' },
]

/** A setting's label in the active language; the tray and the setup window both show it. */
export function settingLabel(key: SettingKey): string {
  return t(`setting.${key}`)
}

/**
 * The periods the setup window offers for the plan usage. One run takes about 4.7 s of processor
 * time (design doc, "The plan usage from `claude -p "/usage"`"), so there is none below 2 minutes.
 */
export const PLAN_USAGE_MINUTES: readonly number[] = [2, 5, 10, 15, 30, 60]

/** A usable `planUsageMinutes` value: one of `PLAN_USAGE_MINUTES`. */
export function isPlanUsageMinutes(value: unknown): value is number {
  return typeof value === 'number' && PLAN_USAGE_MINUTES.includes(value)
}

/** How often the daemon asks for the plan usage with these settings, in ms; 0 is never. */
export function usagePollMsOf(values: Pick<SettingValues, 'readPlanUsage' | 'planUsageMinutes'>): number {
  return values.readPlanUsage ? values.planUsageMinutes * 60_000 : 0
}

/** The `language` value that follows the system's preferred languages. */
export const SYSTEM_LANGUAGE = 'system'

/**
 * A language code as the name of a language file gives it (`main/languages.ts`): a language of 2 or 3
 * letters, then optional subtags (`fr`, `pt-BR`).
 */
export function isLanguageCode(value: string): boolean {
  return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(value)
}

/**
 * A usable `language` value: `system` or a language code. A code whose file is gone still counts: it
 * then reads as `system` (`resolveLanguageCode`), and comes back with its file.
 */
export function isLanguageValue(value: unknown): value is string {
  return typeof value === 'string' && (value === SYSTEM_LANGUAGE || isLanguageCode(value))
}

export const DEFAULT_SETTINGS: SettingValues = {
  autostart: true,
  hideAfterLastDecision: true,
  jumpToTab: true,
  notifyOnRequest: true,
  notifyOnFinish: false,
  checkForUpdates: true,
  readPlanUsage: true,
  planUsageMinutes: 5,
  hotkey: DEFAULT_HOTKEY,
  language: SYSTEM_LANGUAGE,
}

/**
 * The settings that only work in the installed app, not in a repo build: autostart would register
 * `electron.exe` as the login item (`main/autostart.ts`), and the updater exists only when the app is
 * packaged (`main/index.ts`). In a repo build they are read-only, never asked and never confirmed.
 */
const INSTALLED_ONLY_SETTINGS: ReadonlySet<SettingKey> = new Set<SettingKey>(['autostart', 'checkForUpdates'])

/**
 * The settings the setup window never asks by itself: the language follows the system until the user
 * picks one, and the plan usage's period only details `readPlanUsage`, so an update that adds one
 * does not open the window.
 */
const NEVER_ASKED: ReadonlySet<SettingKey> = new Set<SettingKey>(['language', 'planUsageMinutes'])

/** True when `key` is read-only unless the app runs as the installed app. */
export function isInstalledOnly(key: SettingKey): boolean {
  return INSTALLED_ONLY_SETTINGS.has(key)
}

const KEYS: ReadonlySet<string> = new Set(SETTINGS.map((setting) => setting.key))

export function isSettingKey(value: unknown): value is SettingKey {
  return typeof value === 'string' && KEYS.has(value)
}

/** A usable hotkey value: a non-blank string. The config file and the setup window both apply it. */
export function isHotkeyValue(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** Exactly the setting values: no missing key, no extra key, each value usable. */
export function parseSettingValues(raw: unknown): SettingValues | undefined {
  if (!isRecord(raw)) return undefined
  if (Object.keys(raw).length !== SETTINGS.length) return undefined
  const {
    autostart,
    hideAfterLastDecision,
    jumpToTab,
    notifyOnRequest,
    notifyOnFinish,
    checkForUpdates,
    readPlanUsage,
    planUsageMinutes,
    hotkey,
    language,
  } = raw
  if (
    typeof autostart !== 'boolean' ||
    typeof hideAfterLastDecision !== 'boolean' ||
    typeof jumpToTab !== 'boolean' ||
    typeof notifyOnRequest !== 'boolean' ||
    typeof notifyOnFinish !== 'boolean' ||
    typeof checkForUpdates !== 'boolean' ||
    typeof readPlanUsage !== 'boolean'
  ) {
    return undefined
  }
  if (!isPlanUsageMinutes(planUsageMinutes) || !isHotkeyValue(hotkey) || !isLanguageValue(language)) return undefined
  return {
    autostart,
    hideAfterLastDecision,
    jumpToTab,
    notifyOnRequest,
    notifyOnFinish,
    checkForUpdates,
    readPlanUsage,
    planUsageMinutes,
    hotkey,
    language,
  }
}

/** The settings the user has not confirmed yet, in window order; never one of `NEVER_ASKED`. */
export function settingsToAsk(
  confirmed: ReadonlySet<SettingKey>,
  options: { installed: boolean },
): SettingKey[] {
  return SETTINGS.map((setting) => setting.key).filter(
    (key) => !confirmed.has(key) && !NEVER_ASKED.has(key) && (options.installed || !isInstalledOnly(key)),
  )
}

/** The values of `keys` only: what the setup window saves, and the keys it keeps while merging. */
export function pickSettings(values: SettingValues, keys: Iterable<SettingKey>): Partial<SettingValues> {
  const picked: Partial<SettingValues> = {}
  // One case per key: a write through a key union does not type-check, and
  // `switch-exhaustiveness-check` makes a new setting add its case here.
  for (const key of keys) {
    switch (key) {
      case 'autostart':
        picked.autostart = values.autostart
        break
      case 'hideAfterLastDecision':
        picked.hideAfterLastDecision = values.hideAfterLastDecision
        break
      case 'jumpToTab':
        picked.jumpToTab = values.jumpToTab
        break
      case 'notifyOnRequest':
        picked.notifyOnRequest = values.notifyOnRequest
        break
      case 'notifyOnFinish':
        picked.notifyOnFinish = values.notifyOnFinish
        break
      case 'checkForUpdates':
        picked.checkForUpdates = values.checkForUpdates
        break
      case 'readPlanUsage':
        picked.readPlanUsage = values.readPlanUsage
        break
      case 'planUsageMinutes':
        picked.planUsageMinutes = values.planUsageMinutes
        break
      case 'hotkey':
        picked.hotkey = values.hotkey
        break
      case 'language':
        picked.language = values.language
        break
    }
  }
  return picked
}
