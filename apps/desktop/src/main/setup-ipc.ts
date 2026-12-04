import { isPermissionKind, isRecord } from '@claudeswitcher/core'
import { hotkeyRefusal, type HotkeyRegistration } from '../shared/hotkey-status.js'
import {
  DEFAULT_SETTINGS,
  isSettingKey,
  parseSettingValues,
  pickSettings,
  settingsToAsk,
  type SettingKey,
  type SettingValues,
} from '../shared/settings.js'
import type { LanguageChoice } from '../shared/i18n.js'
import type { StatusLineKind } from '../shared/integration.js'
import type { SetupState } from '../shared/setup-state.js'
import {
  SETUP_CHANNELS,
  type OpenRulesFileReply,
  type OpenRulesFileRequest,
  type PickFolderReply,
  type RuleEditRequest,
  type RuleFileSource,
  type RuleFolder,
  type RulesEditReply,
  type RuleSource,
  type RulesLoadReply,
} from '../shared/setup-channels.js'
import type { HotkeySwitch } from './hotkey.js'
import type { SettingsService, SettingsSnapshot } from './settings-service.js'
import { staleAdvice, type HookInstallState } from './claude-integration.js'
import type { createHandleFrom } from './ipc-handle.js'
import type { RendererLocation } from './ipc-sender.js'
import type { RulesService } from './rules-service.js'

/**
 * The answer to `setup:load`. The renderer checks it with `readSetupState`, against the same
 * `SetupState` type, so the two sides cannot drift apart. The integration never adds to `ask`:
 * installing it is an action, not a setting.
 *
 * While autostart is unconfirmed and the app is installed, the window shows its default (ticked) instead of
 * the OS state, which is off on a fresh install: saving then applies and confirms the default.
 * Once confirmed, the real OS value is shown. Only autostart needs this: `checkForUpdates` lives in
 * the config, so its snapshot value is already its default until the user answers.
 */
export function setupState(
  snapshot: SettingsSnapshot,
  extra: {
    hotkey: HotkeyRegistration
    integration: HookInstallState
    statusLine: StatusLineKind
    showAll: boolean
    languages: LanguageChoice[]
  },
): SetupState {
  const { values, confirmed, installed } = snapshot
  const presentDefault = installed && !confirmed.has('autostart')
  return {
    values: presentDefault ? { ...values, autostart: DEFAULT_SETTINGS.autostart } : values,
    ask: settingsToAsk(confirmed, { installed }),
    installed,
    hotkey: extra.hotkey,
    integration: extra.integration.kind,
    ...(extra.integration.kind === 'stale' ? { integrationAdvice: staleAdvice(extra.integration) } : {}),
    statusLine: extra.statusLine,
    showAll: extra.showAll,
    languages: extra.languages,
  }
}

/**
 * The setup window's save: the values it holds and the settings it showed. Only the shown ones
 * are applied and confirmed; a setting the window did not show keeps its value and its confirmation.
 */
export interface SaveRequest {
  values: SettingValues
  shown: SettingKey[]
}

export type SaveResult = { ok: true } | { ok: false; reason: string }

/** IPC input: the renderer may send anything. Repeated keys in `shown` collapse to one. */
export function parseSaveRequest(raw: unknown): SaveRequest | undefined {
  if (!isRecord(raw)) return undefined
  const values = parseSettingValues(raw['values'])
  const { shown } = raw
  if (values === undefined || !Array.isArray(shown) || !shown.every(isSettingKey)) return undefined
  return { values, shown: [...new Set(shown)] }
}

/**
 * Saves the setup window's request. A changed hotkey is switched FIRST, while nothing is applied
 * yet: if the new one does not register, nothing of this save is applied or persisted, and the
 * window stays open with the reason. So a refused hotkey never reaches the config file, and it
 * never counts as confirmed.
 *
 * An unchanged hotkey that does not hold now (taken, or invalid with the default in its place) is
 * left out too: confirming it would stop the window from asking about a hotkey that does not work.
 */
export async function saveSetup(
  request: SaveRequest,
  deps: {
    settings: Pick<SettingsService, 'snapshot' | 'apply'>
    /** The registration that holds now (what `setup:load` reports as `hotkey`). */
    currentHotkey: () => HotkeyRegistration
    /** Moves the global shortcut to `next` (`switchHotkey` with the accelerator the app holds). */
    switchHotkey: (next: string) => HotkeySwitch
  },
): Promise<SaveResult> {
  const { values } = request
  let { shown } = request
  if (shown.includes('hotkey')) {
    if (values.hotkey !== deps.settings.snapshot().values.hotkey) {
      const result = deps.switchHotkey(values.hotkey)
      if (!result.switched) {
        return { ok: false, reason: hotkeyRefusal(values.hotkey, result.attempted, result.registration) }
      }
    } else if (deps.currentHotkey().status !== 'registered') {
      shown = shown.filter((key) => key !== 'hotkey')
    }
  }
  await deps.settings.apply(pickSettings(values, shown), shown)
  return { ok: true }
}

/**
 * At most this many characters in a folder the rules tab sends: the longest path Windows takes
 * (the `\\?\` form's 32 767), so only a broken or hostile sender hits it.
 */
const MAX_RULES_FOLDER_LENGTH = 32_767

/**
 * At most this many characters in a rule text the rules tab sends. Claude Code's "don't ask again"
 * can write an exact command as a rule, so this is wider than an app rule's limit
 * (`app-rule-allow.ts` `MAX_APP_RULE_LENGTH`), and still far past what one would type.
 */
const MAX_RULE_TEXT_LENGTH = 10_000

const RULE_SOURCES: readonly RuleSource[] = ['user', 'project', 'local', 'app']
const RULE_EDIT_OPS: readonly RuleEditRequest['op'][] = ['add', 'remove', 'replace']

const isRuleSource = (value: unknown): value is RuleSource => RULE_SOURCES.some((source) => source === value)
const isRuleEditOp = (value: unknown): value is RuleEditRequest['op'] => RULE_EDIT_OPS.some((op) => op === value)
const isRuleText = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= MAX_RULE_TEXT_LENGTH

/** True when the object has exactly these keys, no other. */
function hasExactKeys(raw: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(raw)
  return own.length === keys.length && keys.every((key) => own.includes(key))
}

/** IPC input: a folder, a non-empty string of at most `MAX_RULES_FOLDER_LENGTH`; whether main knows it is the service's check. */
export function readRulesFolder(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw !== '' && raw.length <= MAX_RULES_FOLDER_LENGTH ? raw : undefined
}

/**
 * IPC input: a `RuleEditRequest`, read strictly: a plain object with exactly `source`, `kind`, `op`
 * and `rule`, plus `next` exactly when `op` is `replace`; each of a known value or a non-empty rule
 * text of at most `MAX_RULE_TEXT_LENGTH`. Anything else is `undefined`. Whether a text is one rule is
 * the service's check (core `applyRuleEdit`).
 */
export function readRuleEdit(raw: unknown): RuleEditRequest | undefined {
  if (!isRecord(raw)) return undefined
  const { source, kind, op, rule, next } = raw
  if (!isRuleSource(source) || !isPermissionKind(kind) || !isRuleEditOp(op) || !isRuleText(rule)) return undefined
  if (op === 'replace') {
    if (!hasExactKeys(raw, ['source', 'kind', 'op', 'rule', 'next']) || !isRuleText(next)) return undefined
    return { source, kind, op, rule, next }
  }
  if (!hasExactKeys(raw, ['source', 'kind', 'op', 'rule'])) return undefined
  return { source, kind, op, rule }
}

/** IPC input: an `OpenRulesFileRequest`, exactly `folder` and a Claude Code file's `source` (not `app`). */
export function readOpenRulesFile(raw: unknown): OpenRulesFileRequest | undefined {
  if (!isRecord(raw) || !hasExactKeys(raw, ['folder', 'source'])) return undefined
  const folder = readRulesFolder(raw['folder'])
  const source = raw['source']
  if (folder === undefined || !isRuleSource(source) || source === 'app') return undefined
  const fileSource: RuleFileSource = source
  return { folder, source: fileSource }
}

const INVALID_REQUEST = { ok: false, code: 'invalid-request' } as const

/**
 * Registers the rules tab's handlers (`SETUP_CHANNELS.rules*`), each behind the sender check
 * (`ipc-handle.ts` `createHandleFrom`: only the setup page), each reading its arguments strictly
 * before the service sees them. A foreign sender gets a refusal and opens no dialog.
 */
export function registerRulesIpc(
  handleFrom: ReturnType<typeof createHandleFrom>,
  page: RendererLocation,
  service: RulesService,
): void {
  handleFrom(
    page,
    SETUP_CHANNELS.rulesFolders,
    (): RuleFolder[] => service.folders(),
    (): RuleFolder[] => [],
  )
  handleFrom(
    page,
    SETUP_CHANNELS.rulesPickFolder,
    (): Promise<PickFolderReply> => service.pickFolder(),
    (): PickFolderReply => ({ ok: false, code: 'cancelled' }),
  )
  handleFrom(
    page,
    SETUP_CHANNELS.rulesLoad,
    (raw: unknown): Promise<RulesLoadReply> | RulesLoadReply => {
      const folder = readRulesFolder(raw)
      return folder === undefined ? INVALID_REQUEST : service.load(folder)
    },
    (): RulesLoadReply => INVALID_REQUEST,
  )
  handleFrom(
    page,
    SETUP_CHANNELS.rulesEdit,
    (rawFolder: unknown, rawEdit: unknown): Promise<RulesEditReply> | RulesEditReply => {
      const folder = readRulesFolder(rawFolder)
      const edit = readRuleEdit(rawEdit)
      return folder === undefined || edit === undefined ? INVALID_REQUEST : service.edit(folder, edit)
    },
    (): RulesEditReply => INVALID_REQUEST,
  )
  handleFrom(
    page,
    SETUP_CHANNELS.rulesOpenFile,
    (raw: unknown): Promise<OpenRulesFileReply> | OpenRulesFileReply => {
      const request = readOpenRulesFile(raw)
      return request === undefined ? INVALID_REQUEST : service.openFile(request.folder, request.source)
    },
    (): OpenRulesFileReply => INVALID_REQUEST,
  )
}
