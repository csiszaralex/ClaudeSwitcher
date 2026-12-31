// Written by `scripts/make-message-keys.mjs` from `src/languages/en.yml`: do not edit by hand.
// After changing the messages of en.yml, run `node scripts/make-message-keys.mjs` in `apps/desktop`;
// the build fails while this file differs (`main/language-file.ts` `messageKeysModule`).

/** Every message key and the placeholder values it takes; `undefined` for a message without one. */
export interface MessageParams {
  'action.allow': undefined
  'action.deny': undefined
  'action.link-again': undefined
  'action.link-decline': undefined
  'action.link-done': undefined
  'action.link-open': undefined
  'action.rule-app': undefined
  'action.rule-machine': undefined
  'action.rule-project': undefined
  'action.rule-session': undefined
  'action.ruleGroup': undefined
  'action.scope.rule-app': undefined
  'action.scope.rule-machine': undefined
  'action.scope.rule-project': undefined
  'action.scope.rule-session': undefined
  'action.scopeText.rule-app': { folder: string | number; label: string | number }
  'action.scopeText.rule-machine': { label: string | number }
  'action.scopeText.rule-project': { label: string | number }
  'action.scopeText.rule-session': { label: string | number }
  'action.session-edits': undefined
  'appRule.confirmDriveRoot': { folder: string | number }
  'appRule.confirmShort': { rules: string | number }
  'appRule.notThisRequest': undefined
  'appRule.problem.bare-tool': { rule: string | number }
  'appRule.problem.inner-wildcard': { rule: string | number }
  'appRule.problem.line-break': { rule: string | number }
  'appRule.problem.malformed': { rule: string | number }
  'appRule.problem.mcp-form': { rule: string | number }
  'appRule.problem.no-program': { rule: string | number }
  'appRule.problem.quote': { rule: string | number }
  'appRule.problem.tool-not-allowed': { rule: string | number }
  'appRule.problem.webfetch-form': { rule: string | number }
  'appRule.problem.wildcard-only': { rule: string | number }
  'appRule.refusal.invalid': undefined
  'appRule.refusal.request-gone': undefined
  'appRule.refusal.request-not-tool': undefined
  'appRule.refusal.request-released': undefined
  'appRule.refusal.request-unreadable': undefined
  'appRule.refusal.session-folder-invalid': undefined
  'appRule.refusal.session-stands-out': undefined
  'appRule.refusal.session-unknown': undefined
  'appRule.save.file-unreadable': undefined
  'appRule.save.folder-invalid': undefined
  'appRule.save.no-rules': undefined
  'appRule.save.rule-exists': undefined
  'appRule.save.rule-missing': undefined
  'appRule.save.write-failed': undefined
  'appRule.tag': { count: number }
  'appRule.tagTitle': { rule: string | number }
  'autoAccept.hold': { seconds: string | number }
  'autoAccept.tag': { count: number }
  'autoAccept.tagTitle': { count: number }
  'decision.cancel': undefined
  'decision.danger': undefined
  'decision.denyReason': undefined
  'decision.details': undefined
  'decision.invalid': undefined
  'decision.invalidId': undefined
  'decision.kind.edit': undefined
  'decision.kind.form': undefined
  'decision.kind.link': undefined
  'decision.kind.plan': undefined
  'decision.kind.question': undefined
  'decision.kind.tool': undefined
  'decision.lines': { count: number; shown: string | number }
  'decision.linkHost': undefined
  'decision.linkOpenFailed': undefined
  'decision.linkRefused': undefined
  'decision.malformedReply': undefined
  'decision.moreLines': { count: number; shown: string | number }
  'decision.preview': undefined
  'decision.promptOnly': { where: string | number }
  'decision.questionUnreadable': undefined
  'decision.released': { where: string | number }
  'decision.rulesLink': undefined
  'decision.rulesLinkTitle': undefined
  'decision.sandboxOff': undefined
  'decision.truncated': { limit: string | number; where: string | number }
  'decision.unreadable': { where: string | number }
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
  'form.choose': undefined
  'form.optional': undefined
  'form.problem.date': undefined
  'form.problem.email': undefined
  'form.problem.integer': undefined
  'form.problem.maxItems': { limit: string | number }
  'form.problem.maxLength': { limit: string | number }
  'form.problem.maximum': { limit: string | number }
  'form.problem.minItems': { limit: string | number }
  'form.problem.minLength': { limit: string | number }
  'form.problem.minimum': { limit: string | number }
  'form.problem.number': undefined
  'form.problem.option': undefined
  'form.problem.pattern': undefined
  'form.problem.required': undefined
  'form.problem.uri': undefined
  'form.submit': undefined
  'git.add': undefined
  'git.branch.create': undefined
  'git.branch.delete': undefined
  'git.branch.forceDelete': undefined
  'git.checkoutName': undefined
  'git.cherryPick': undefined
  'git.clean.ignored': { what: string | number }
  'git.clean.untracked': { what: string | number }
  'git.clean.untrackedAndIgnored': { what: string | number }
  'git.clean.what.files': undefined
  'git.clean.what.filesAndFolders': undefined
  'git.commit': undefined
  'git.commit.amend': undefined
  'git.createAndSwitch': undefined
  'git.detach': undefined
  'git.discardAll': undefined
  'git.fetch': undefined
  'git.keepFiles': undefined
  'git.merge': undefined
  'git.pull': undefined
  'git.pull.merge': undefined
  'git.pull.rebase': undefined
  'git.push': undefined
  'git.push.delete': undefined
  'git.push.force': undefined
  'git.push.forceWithLease': undefined
  'git.push.mirror': undefined
  'git.push.prune': undefined
  'git.rebase': undefined
  'git.rebase.abort': undefined
  'git.rebase.skip': undefined
  'git.reset.hard': undefined
  'git.reset.mixed': undefined
  'git.reset.soft': undefined
  'git.reset.unstageAll': undefined
  'git.restorePaths': undefined
  'git.stash.apply': undefined
  'git.stash.clear': undefined
  'git.stash.drop': undefined
  'git.stash.pop': undefined
  'git.stash.push': undefined
  'git.switch': undefined
  'git.switchAndDiscard': undefined
  'git.switchBack': undefined
  'git.tag.create': undefined
  'git.tag.delete': undefined
  'git.tag.force': undefined
  'git.unstagePaths': undefined
  'help.group.list': undefined
  'help.group.panel': undefined
  'help.group.peek': undefined
  'help.group.question': undefined
  'help.group.search': undefined
  'help.group.tasks': undefined
  'help.keys': undefined
  'help.list.auto': { seconds: string | number }
  'help.list.autoKeys': undefined
  'help.list.done': { due: string | number }
  'help.list.doneKeys': undefined
  'help.list.group': undefined
  'help.list.groupKeys': undefined
  'help.list.help': undefined
  'help.list.helpKeys': undefined
  'help.list.hide': undefined
  'help.list.hideKeys': undefined
  'help.list.jump': undefined
  'help.list.jumpKeys': undefined
  'help.list.move': undefined
  'help.list.moveKeys': undefined
  'help.list.mute': undefined
  'help.list.peek': undefined
  'help.list.peekKeys': undefined
  'help.list.rules': undefined
  'help.list.search': undefined
  'help.list.settings': undefined
  'help.list.settingsKeys': undefined
  'help.list.tab': undefined
  'help.list.tabKeys': undefined
  'help.list.tasks': undefined
  'help.list.tasksKeys': undefined
  'help.list.timed': undefined
  'help.list.timedKeys': undefined
  'help.list.todo': undefined
  'help.markers': undefined
  'help.panel.guard': undefined
  'help.panel.letters': undefined
  'help.panel.scroll': undefined
  'help.panel.scrollKeys': undefined
  'help.panel.tab': undefined
  'help.panel.tabKeys': undefined
  'help.peek.back': undefined
  'help.peek.backKeys': undefined
  'help.peek.jump': undefined
  'help.peek.jumpKeys': undefined
  'help.peek.scroll': undefined
  'help.peek.scrollKeys': undefined
  'help.peek.tasks': undefined
  'help.peek.tasksKeys': undefined
  'help.question.leave': undefined
  'help.question.leaveKeys': undefined
  'help.question.options': undefined
  'help.question.optionsKeys': undefined
  'help.question.pick': undefined
  'help.question.pickKeys': undefined
  'help.question.questions': undefined
  'help.question.questionsKeys': undefined
  'help.question.send': undefined
  'help.question.sendKeys': undefined
  'help.question.tab': undefined
  'help.question.tabKeys': undefined
  'help.search.close': undefined
  'help.search.closeKeys': undefined
  'help.search.jump': undefined
  'help.search.jumpKeys': undefined
  'help.search.move': undefined
  'help.search.moveKeys': undefined
  'help.tasks.back': undefined
  'help.tasks.backKeys': undefined
  'help.tasks.jump': undefined
  'help.tasks.jumpKeys': undefined
  'help.tasks.move': undefined
  'help.tasks.moveKeys': undefined
  'help.tasks.scroll': undefined
  'help.tasks.scrollKeys': undefined
  'help.tasks.stop': undefined
  'help.tasks.stopKeys': undefined
  'help.title': undefined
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
  'integration.notInstalledNotice': undefined
  'integration.notice': { advice: string | number }
  'integration.overlayNotice': { notice: string | number }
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
  'jump.to': { where: string | number }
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
  'marker.failed': undefined
  'marker.failed-seen': undefined
  'marker.idle': undefined
  'marker.limit': undefined
  'marker.outsideApp': { where: string | number }
  'marker.released': { seconds: string | number; where: string | number }
  'marker.releasedLegend': undefined
  'marker.releasedWhere': { where: string | number }
  'marker.releasedWherePhone': { where: string | number }
  'marker.seen': undefined
  'marker.untaken': { tool: string | number; where: string | number }
  'marker.waiting': undefined
  'marker.waits-on': undefined
  'marker.working': undefined
  'mute.tag': undefined
  'mute.title': undefined
  'overlay.crashed': { error: string | number }
  'overlay.crashedRetries': { error: string | number }
  'overlay.jumpFailed': { name: string | number }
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
  'peek.unreadAnswer': undefined
  'peek.unreadable': undefined
  'plan.approveAt': { where: string | number }
  'plan.feedback': undefined
  'plan.missing': undefined
  'plan.reject': undefined
  'preview.cell.code': undefined
  'preview.cell.markdown': undefined
  'preview.cell.other': { type: string | number }
  'preview.cell.raw': undefined
  'preview.cellId': { id: string | number }
  'preview.change': undefined
  'preview.deleteCell': undefined
  'preview.empty': undefined
  'preview.mode.delete': undefined
  'preview.mode.insert': undefined
  'preview.mode.replace': undefined
  'preview.newCellContent': undefined
  'preview.newContent': undefined
  'preview.newNotebook': undefined
  'preview.noCells': undefined
  'preview.numbered': { number: string | number; title: string | number }
  'preview.replaceAll': undefined
  'question.other': undefined
  'question.submit': undefined
  'question.tab': { number: string | number }
  'refusal.answer-needs-question': undefined
  'refusal.fill-needs-form': undefined
  'refusal.form-answer-unsupported': undefined
  'refusal.form-content-invalid': { subject: string | number }
  'refusal.hand-over-unsupported': undefined
  'refusal.host-exited': undefined
  'refusal.host-no-reply': undefined
  'refusal.host-not-running': undefined
  'refusal.link-answer-unsupported': undefined
  'refusal.missing-answer': { subject: string | number }
  'refusal.plan-approval-unsupported': undefined
  'refusal.plan-deny-needs-feedback': undefined
  'refusal.prompt-only': undefined
  'refusal.question-needs-answer': undefined
  'refusal.questions-unreadable': undefined
  'refusal.request-closed': undefined
  'refusal.request-released': undefined
  'refusal.rules-empty': undefined
  'refusal.rules-need-tool': undefined
  'refusal.session-edits-need-edit': undefined
  'refusal.unknown-question': { subject: string | number }
  'refusal.unreadable-request': undefined
  'row.answer': undefined
  'row.answerTitle': undefined
  'row.linkOpened': undefined
  'row.linkOpenedTitle': undefined
  'row.otherName': { name: string | number }
  'row.pendingBadge': { count: number }
  'row.pendingCountTitle': undefined
  'row.promptedByTitle': { names: string | number }
  'row.remoteControl': undefined
  'row.toolDetail': { detail: string | number; tool: string | number }
  'row.toolRuns': { tool: string | number }
  'row.untaken': { tool: string | number; where: string | number }
  'row.waitsOn': { names: string | number }
  'rule.atLeastOne': undefined
  'rule.broad': { rules: string | number }
  'rule.confirmBroad': undefined
  'rule.confirmMachine': undefined
  'rule.count': { count: number; shown: string | number }
  'rule.multilineInTooltip': { count: number }
  'rule.multilineSkipped': { count: number; where: string | number }
  'rule.submit': undefined
  'rule.suggests': undefined
  'rule.unparsable': { line: string | number; text: string | number }
  'rules.add.heading': undefined
  'rules.add.kind': undefined
  'rules.add.none': undefined
  'rules.add.placeholder': undefined
  'rules.add.source': undefined
  'rules.add.submit': undefined
  'rules.additionalDirectories': { directories: string | number }
  'rules.cancel': undefined
  'rules.change': undefined
  'rules.defaultMode': { mode: string | number }
  'rules.editFailed': { error: string | number }
  'rules.file.local': undefined
  'rules.file.project': undefined
  'rules.file.user': undefined
  'rules.folderInvalid': undefined
  'rules.folderTwin': { folder: string | number; name: string | number }
  'rules.kind.allow': undefined
  'rules.kind.ask': undefined
  'rules.kind.deny': undefined
  'rules.kindEmpty': undefined
  'rules.loadFailed': { error: string | number }
  'rules.noProject': undefined
  'rules.offer': undefined
  'rules.offer.exists': undefined
  'rules.open': undefined
  'rules.openFailed': { error: string | number }
  'rules.pickFolder': undefined
  'rules.project': undefined
  'rules.refusal.changed-meanwhile': undefined
  'rules.refusal.duplicate': undefined
  'rules.refusal.file-missing': undefined
  'rules.refusal.folder-refused': undefined
  'rules.refusal.hand-formatted': undefined
  'rules.refusal.invalid-request': undefined
  'rules.refusal.invalid-rule': undefined
  'rules.refusal.open-failed': undefined
  'rules.refusal.unreadable': undefined
  'rules.refusal.write-failed': undefined
  'rules.refusal.wrong-types': undefined
  'rules.remove': undefined
  'rules.save': undefined
  'rules.shadow.ask': { rule: string | number; source: string | number }
  'rules.shadow.deny': { rule: string | number; source: string | number }
  'rules.shadow.denyApp': { rule: string | number; source: string | number }
  'rules.shadow.someAsk': { rule: string | number; source: string | number }
  'rules.shadow.someDeny': { rule: string | number; source: string | number }
  'rules.shadow.unknown': { rule: string | number; source: string | number }
  'rules.source.app': undefined
  'rules.source.local': { file: string | number }
  'rules.source.project': { file: string | number }
  'rules.source.user': { file: string | number }
  'rules.sources': undefined
  'rules.state.handFormatted': undefined
  'rules.state.missingApp': undefined
  'rules.state.missingLocal': undefined
  'rules.state.missingProject': undefined
  'rules.state.missingUser': undefined
  'rules.state.partialApp': undefined
  'rules.state.unreadable': { message: string | number }
  'search.keys': undefined
  'search.label': undefined
  'search.placeholder': undefined
  'setting.autostart': undefined
  'setting.checkForUpdates': undefined
  'setting.hideAfterLastDecision': undefined
  'setting.hotkey': undefined
  'setting.installedOnly': undefined
  'setting.jumpToTab': undefined
  'setting.language': undefined
  'setting.notifyOnFinish': undefined
  'setting.notifyOnRequest': undefined
  'setting.planUsageMinutes': undefined
  'setting.readPlanUsage': undefined
  'setup.captureFailed': { error: string | number }
  'setup.capturePrompt': undefined
  'setup.crashed': { error: string | number }
  'setup.everyMinutes': { minutes: string | number }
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
  'setup.keyHelp': undefined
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
  'setup.tab.rules': undefined
  'setup.tab.settings': undefined
  'setup.title.all': undefined
  'setup.title.first': undefined
  'setup.windowTitle': undefined
  'source.agent': { agent: string | number }
  'source.agentTitle': { model: string | number }
  'source.interactiveTitle': undefined
  'source.mode': { mode: string | number }
  'source.modelEffort': { effort: string | number; model: string | number }
  'source.standsOutTitle': undefined
  'source.unknown': undefined
  'source.unknownTitle': undefined
  'startup.failed': undefined
  'status.checked': { ago: string | number }
  'status.daemonStopped': undefined
  'status.notChecked': undefined
  'status.reconnecting': undefined
  'statusLine.failed': { error: string | number }
  'statusLine.fiveHour': { percent: string | number; time: string | number }
  'statusLine.foreign': undefined
  'statusLine.hint': undefined
  'statusLine.installed': undefined
  'statusLine.label': undefined
  'statusLine.needsIntegration': undefined
  'statusLine.removed': undefined
  'statusLine.sevenDay': { percent: string | number }
  'tasks.agentNoOutput': undefined
  'tasks.commandCut': undefined
  'tasks.ended': undefined
  'tasks.keys': undefined
  'tasks.keysStop': { keys: string | number }
  'tasks.kind.agent': undefined
  'tasks.kind.bash': undefined
  'tasks.kind.powershell': undefined
  'tasks.none': undefined
  'tasks.output.cut': { count: number }
  'tasks.output.empty': undefined
  'tasks.output.ended-unread': undefined
  'tasks.output.missing': undefined
  'tasks.output.unreadable': undefined
  'tasks.peekBar': { count: number }
  'tasks.runningFor': { time: string | number }
  'tasks.stop.ambiguous': undefined
  'tasks.stop.changed': undefined
  'tasks.stop.command-cut': undefined
  'tasks.stop.not-found': undefined
  'tasks.stop.not-stoppable': undefined
  'tasks.stop.query-failed': undefined
  'tasks.stop.stop-failed': undefined
  'tasks.stop.unknown-session': undefined
  'tasks.stop.unknown-task': undefined
  'tasks.stopConfirm': undefined
  'tasks.stopped': undefined
  'tasks.stopping': undefined
  'tasks.tag': { count: number }
  'tasks.tagTitle': { count: number }
  'tasks.title': { name: string | number }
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
  'toast.failed': { name: string | number }
  'toast.finished': { name: string | number }
  'toast.request': { name: string | number }
  'toast.requestUnnamed': undefined
  'toast.untaken': { name: string | number }
  'todo.onceTag': undefined
  'todo.onceTitle': undefined
  'todo.stickyTag': undefined
  'todo.stickyTitle': undefined
  'tray.installedOnly': { label: string | number; note: string | number }
  'tray.open': undefined
  'tray.openLog': undefined
  'tray.quit': undefined
  'tray.settings': undefined
  'tray.status': undefined
  'tray.status.ago.hours': { count: number }
  'tray.status.ago.minutes': { count: number }
  'tray.status.ago.now': undefined
  'tray.status.counters': { closed: string | number; dropped: string | number; released: string | number; unacked: string | number; unknown: string | number; versions: string | number }
  'tray.status.daemonDown': { restarts: string | number }
  'tray.status.daemonStopped': { count: number }
  'tray.status.daemonUp': { pid: string | number; restarts: string | number }
  'tray.status.integrationCurrent': undefined
  'tray.status.integrationMissing': undefined
  'tray.status.integrationPending': undefined
  'tray.status.integrationStale': undefined
  'tray.status.integrationToken': undefined
  'tray.status.integrationUnknown': undefined
  'tray.status.lastHook': { ago: string | number }
  'tray.status.lastScan': { ago: string | number }
  'tray.status.noHook': undefined
  'tray.status.noScan': undefined
  'tray.status.noVersion': undefined
  'tray.status.probeNative': undefined
  'tray.status.probePowerShell': undefined
  'tray.status.versions': { versions: string | number }
  'tray.tooltip': { app: string | number; parts: string | number }
  'tray.tooltip.choice': undefined
  'tray.tooltip.failed': { count: number }
  'tray.tooltip.finished': { count: number }
  'tray.tooltip.released': undefined
  'tray.tooltip.waiting': { count: number }
  'tray.tooltip.working': { count: number }
  'until.afterMidnight': { when: string | number }
  'until.fieldLabel': undefined
  'until.keys': undefined
  'until.past': undefined
  'until.placeholder': undefined
  'until.preset.limitReset': undefined
  'until.preset.mondayMorning': undefined
  'until.preset.oneHour': undefined
  'until.preset.thisMorning': undefined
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
  'usage.fiveHour': { percent: string | number; time: string | number }
  'usage.sevenDay': { percent: string | number }
  'usage.stale': { usage: string | number }
  'usage.title': { time: string | number }
  'usage.titleFiveHour': { time: string | number }
  'usage.titleStale': { count: number }
  'usage.titleWeek': { when: string | number }
}

export type MessageKey = keyof MessageParams
