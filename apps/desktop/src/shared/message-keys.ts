// Written by `scripts/make-message-keys.mjs` from `src/languages/en.yml`: do not edit by hand.
// After changing the messages of en.yml, run `node scripts/make-message-keys.mjs` in `apps/desktop`;
// the build fails while this file differs (`main/language-file.ts` `messageKeysModule`).

/** Every message key and the placeholder values it takes; `undefined` for a message without one. */
export interface MessageParams {
  'hotkey.invalidDefaultHolds': { fallback: string | number; hotkey: string | number }
  'hotkey.invalidDefaultTaken': { fallback: string | number; hotkey: string | number }
  'hotkey.invalidNone': { hotkey: string | number }
  'hotkey.keptOld': { hotkey: string | number }
  'hotkey.lostOld': { hotkey: string | number }
  'hotkey.refusedInvalid': { hotkey: string | number }
  'hotkey.refusedTaken': { hotkey: string | number }
  'hotkey.registered': { hotkey: string | number }
  'hotkey.taken': { hotkey: string | number }
  'integration.conflict.env': undefined
  'integration.conflict.event': { event: string | number }
  'integration.conflict.hooks': undefined
  'integration.installFailed': { error: string | number }
  'integration.installFailedTitle': undefined
  'integration.installed': undefined
  'integration.installedDetail': undefined
  'integration.notice': { advice: string | number }
  'integration.partlyInstalled': undefined
  'integration.stale.advice': { action: string | number; reasons: string | number }
  'integration.stale.envMalformed': undefined
  'integration.stale.fixByHand': undefined
  'integration.stale.missing': { count: number }
  'integration.stale.reinstall': undefined
  'integration.stale.token': undefined
  'integration.uninstallFailed': { error: string | number }
  'integration.uninstallFailedTitle': undefined
  'integration.uninstalled': undefined
  'setting.autostart': undefined
  'setting.checkForUpdates': undefined
  'setting.hideAfterLastDecision': undefined
  'setting.hotkey': undefined
  'setting.installedOnly': undefined
  'setting.jumpToTab': undefined
  'setting.language': undefined
  'setting.notifyOnFinish': undefined
  'setting.notifyOnRequest': undefined
  'setup.captureFailed': { error: string | number }
  'setup.capturePrompt': undefined
  'setup.crashed': { error: string | number }
  'setup.integration.current': undefined
  'setup.integration.heading': undefined
  'setup.integration.install': undefined
  'setup.integration.notInstalled': undefined
  'setup.integration.stale': undefined
  'setup.integration.staleAdvice': { advice: string | number }
  'setup.integration.uninstall': undefined
  'setup.integration.unknown': undefined
  'setup.intro': undefined
  'setup.invalidRequest': undefined
  'setup.language.folderFailed': { error: string | number }
  'setup.language.missing': { code: string | number }
  'setup.language.openFolder': undefined
  'setup.language.system': undefined
  'setup.loadFailed': { error: string | number }
  'setup.loadMalformed': undefined
  'setup.loading': undefined
  'setup.malformedReply': undefined
  'setup.save': undefined
  'setup.saveFailed': { error: string | number }
  'setup.showAll': undefined
  'setup.title.all': undefined
  'setup.title.first': undefined
  'setup.windowTitle': undefined
  'tray.installedOnly': { label: string | number; note: string | number }
}

export type MessageKey = keyof MessageParams
