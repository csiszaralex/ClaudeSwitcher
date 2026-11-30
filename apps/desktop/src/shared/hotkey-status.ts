import { t } from './i18n.js'

/**
 * What a hotkey registration ended in, and the text for it. The tray menu and the setup window both
 * show it, so it lives here: compiled by the main and the renderer projects alike, it imports no
 * `node:` module. The registration itself is in `main/hotkey.ts`.
 */

/**
 * - `registered`: it holds;
 * - `taken`: another application holds it. Electron documents that it does NOT throw then, but
 *   returns `false`;
 * - `invalid`: Electron could not parse it (it threw), for example a typo in config.json
 *   (`Shift+Alt+Spcae`).
 */
export type HotkeyStatus = 'registered' | 'taken' | 'invalid'

/** The configured hotkey's result, and if it was invalid, the default's. */
export interface HotkeyRegistration {
  requested: string
  status: HotkeyStatus
  /** Only for `invalid`: the default hotkey registered in its place. */
  fallback?: { accelerator: string; status: HotkeyStatus } | undefined
}

/** The tray menu's hotkey line: what holds, and if something does not, what to fix. */
export function hotkeyLabel(registration: HotkeyRegistration): string {
  const { requested, status, fallback } = registration
  if (status === 'registered') return t('hotkey.registered', { hotkey: requested })
  if (status === 'taken') return t('hotkey.taken', { hotkey: requested })
  if (fallback?.status === 'registered') return t('hotkey.invalidDefaultHolds', { hotkey: requested, fallback: fallback.accelerator })
  if (fallback?.status === 'taken') return t('hotkey.invalidDefaultTaken', { hotkey: requested, fallback: fallback.accelerator })
  return t('hotkey.invalidNone', { hotkey: requested })
}

/**
 * Why the setup window could not save a new hotkey (see `switchHotkey`). `kept` is the old
 * hotkey registered again; normally it holds, but another application may have taken it meanwhile.
 */
export function hotkeyRefusal(tried: string, attempted: Exclude<HotkeyStatus, 'registered'>, kept: HotkeyRegistration): string {
  const why = attempted === 'taken' ? t('hotkey.refusedTaken', { hotkey: tried }) : t('hotkey.refusedInvalid', { hotkey: tried })
  const old =
    kept.status === 'registered'
      ? t('hotkey.keptOld', { hotkey: kept.requested })
      : t('hotkey.lostOld', { hotkey: kept.requested })
  return `${why} ${old}`
}
