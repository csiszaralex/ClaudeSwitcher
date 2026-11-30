// Written by `scripts/make-message-keys.mjs` from `src/languages/en.yml`: do not edit by hand.
// After changing the messages of en.yml, run `node scripts/make-message-keys.mjs` in `apps/desktop`;
// the build fails while this file differs (`main/language-file.ts` `messageKeysModule`).

/** Every message key and the placeholder values it takes; `undefined` for a message without one. */
export interface MessageParams {
  'autoAccept.hold': { seconds: string | number }
  'autoAccept.tag': { count: number }
  'autoAccept.tagTitle': { count: number }
  'decision.invalid': undefined
  'decision.invalidId': undefined
  'decision.unrenderable': undefined
  'excluded.dueTag': undefined
  'excluded.dueTitle': { when: string | number }
  'excluded.group': { count: number }
  'excluded.groupTitle': undefined
  'excluded.matchTitle': undefined
  'excluded.returnedTag': undefined
  'excluded.returnedTitle': undefined
  'excluded.tag': undefined
  'excluded.tagTitle': undefined
  'excluded.untilTitle': { when: string | number }
  'excluded.whileRunningTag': undefined
  'excluded.whileRunningTitle': undefined
  'host.session.inside': undefined
  'host.session.to': undefined
  'host.terminal.inside': undefined
  'host.terminal.to': undefined
  'host.vscode.inside': undefined
  'host.vscode.to': undefined
  'hotkey.invalidDefaultHolds': { fallback: string | number; hotkey: string | number }
  'hotkey.invalidDefaultTaken': { fallback: string | number; hotkey: string | number }
  'hotkey.invalidNone': { hotkey: string | number }
  'hotkey.keptOld': { hotkey: string | number }
  'hotkey.lostOld': { hotkey: string | number }
  'hotkey.refusedInvalid': { hotkey: string | number }
  'hotkey.refusedTaken': { hotkey: string | number }
  'hotkey.registered': { hotkey: string | number }
  'hotkey.taken': { hotkey: string | number }
  'instance.handOver': { build: string | number }
  'instance.handOverCancel': undefined
  'instance.handOverConfirm': undefined
  'instance.installed': { version: string | number }
  'instance.notClosed': undefined
  'instance.repoDev': undefined
  'instance.repoStart': undefined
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
  'limit.fiveHour': undefined
  'limit.fiveHourUntil': { when: string | number }
  'limit.other': undefined
  'limit.otherUntil': { when: string | number }
  'limit.over': undefined
  'limit.sevenDay': undefined
  'limit.sevenDayUntil': { when: string | number }
  'limit.status.fiveHour': { when: string | number }
  'limit.status.other': { when: string | number }
  'limit.status.sevenDay': { when: string | number }
  'limit.statusTitle': undefined
  'list.noDaemon': undefined
  'list.noMatch': undefined
  'list.noSession': undefined
  'marker.choice': undefined
  'marker.done': undefined
  'marker.idle': undefined
  'marker.limit': undefined
  'marker.outsideApp': { where: string | number }
  'marker.released': { seconds: string | number; where: string | number }
  'marker.releasedWhere': { where: string | number }
  'marker.releasedWherePhone': { where: string | number }
  'marker.seen': undefined
  'marker.waiting': undefined
  'marker.waits-on': undefined
  'marker.working': undefined
  'overlay.crashed': { error: string | number }
  'overlay.crashedRetries': { error: string | number }
  'peek.decideHere': undefined
  'peek.decideInVSCode': undefined
  'peek.empty': undefined
  'peek.images': { count: number }
  'peek.keys': undefined
  'peek.loading': undefined
  'peek.request': undefined
  'peek.title': { name: string | number }
  'peek.truncated': undefined
  'peek.unknownSender': undefined
  'peek.unreadable': undefined
  'row.otherName': { name: string | number }
  'row.pendingBadge': { count: number }
  'row.pendingCountTitle': undefined
  'row.promptedByTitle': { names: string | number }
  'row.remoteControl': undefined
  'row.toolDetail': { detail: string | number; tool: string | number }
  'row.toolRuns': { tool: string | number }
  'row.waitsOn': { names: string | number }
  'search.hint': { keys: string | number }
  'search.keys': undefined
  'search.label': undefined
  'search.placeholder': undefined
  'search.title': undefined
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
  'source.interactiveTitle': undefined
  'source.mode': { mode: string | number }
  'source.standsOutTitle': undefined
  'source.unknown': undefined
  'source.unknownTitle': undefined
  'startup.failed': undefined
  'status.checked': { ago: string | number }
  'status.notChecked': undefined
  'status.reconnecting': undefined
  'time.date': { day: string | number; month: string | number; year: string | number }
  'time.dayAndTime': { day: string | number; time: string | number }
  'time.seconds': { seconds: string | number }
  'time.today': undefined
  'time.tomorrow': undefined
  'time.weekday.friday': undefined
  'time.weekday.monday': undefined
  'time.weekday.saturday': undefined
  'time.weekday.sunday': undefined
  'time.weekday.thursday': undefined
  'time.weekday.tuesday': undefined
  'time.weekday.wednesday': undefined
  'time.yesterday': undefined
  'toast.finished': { name: string | number }
  'toast.request': { name: string | number }
  'toast.requestUnnamed': undefined
  'tray.installedOnly': { label: string | number; note: string | number }
  'tray.open': undefined
  'tray.openLog': undefined
  'tray.quit': undefined
  'tray.settings': undefined
  'tray.tooltip': { app: string | number; parts: string | number }
  'tray.tooltip.choice': undefined
  'tray.tooltip.finished': { count: number }
  'tray.tooltip.released': undefined
  'tray.tooltip.waiting': { count: number }
  'tray.tooltip.working': { count: number }
  'until.fieldLabel': undefined
  'until.keys': undefined
  'until.past': undefined
  'until.placeholder': undefined
  'until.preset.limitReset': undefined
  'until.preset.mondayMorning': undefined
  'until.preset.oneHour': undefined
  'until.preset.tomorrowMorning': undefined
  'until.preset.weeklyReset': undefined
  'until.unknown': undefined
  'until.until': { when: string | number }
  'update.available': undefined
  'update.availableDetail': undefined
  'update.availableMessage': { current: string | number; version: string | number }
  'update.checkNow': undefined
  'update.checking': undefined
  'update.choice.install': undefined
  'update.choice.later': undefined
  'update.choice.skip': undefined
  'update.failed': undefined
  'update.install': { version: string | number }
  'update.latest': { version: string | number }
}

export type MessageKey = keyof MessageParams
