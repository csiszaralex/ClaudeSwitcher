import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import {
  DAEMON_HOST,
  findTranscriptPath,
  parseUserDecision,
  readTranscriptConversation,
  resolveClaudeDir,
  writeFileAtomic,
} from '@claudeswitcher/core'
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  shell,
} from 'electron'
import { APP_USER_MODEL_ID } from './app-id.js'
import { appRuleAllowHandler } from './app-rule-allow.js'
import { appRuleOutcomeLine, appRulesPath, createAppRules } from './app-rules.js'
import { createAllowCount } from './allow-count.js'
import { createAutoAccept } from './auto-accept.js'
import { createAutostart, type LoginItems } from './autostart.js'
import { createConversationReader } from './conversation-reader.js'
import { startDaemonClient } from './daemon-client.js'
import { createExcludedSessions } from './excluded-sessions.js'
import { loadConfig, saveExcludedSessions, saveSettings, saveSkippedVersion } from './config.js'
import { createFocusReturn } from './focus-return.js'
import {
  createKeptFinishes,
  keptFinishesOf,
  keptFinishesPath,
  loadKeptFinishes,
  seedSeenFinishes,
  startListsOf,
  type KeptFinishes,
  type KeptSession,
  type KeptStartLists,
} from './kept-finishes.js'
import {
  TAB_FOCUS_SETTLE_MS,
  captureForeground,
  focusSessionWindow,
  giveBackForeground,
  isFastFocusAvailable,
  readForegroundTitle,
  tabFocusUri,
  type FocusOutcome,
} from './focus-window.js'
import { connectionMessage } from '../shared/daemon-connection.js'
import { errorMessage } from '../shared/error-message.js'
import { refusalText } from '../shared/decision-refusal.js'
import { t, type Language } from '../shared/i18n.js'
import { acknowledgeFinish, clearFinish, seenFinishesReply, type SeenFinish } from '../shared/session-finished.js'
import { OVERLAY_CHANNELS, type ConversationReply, type TaskOutputReply, type TaskStopReply } from '../shared/overlay-channels.js'
import { isSetupTab, SETUP_CHANNELS, type InstallReply } from '../shared/setup-channels.js'
import { settingsToAsk, usagePollMsOf } from '../shared/settings.js'
import { hotkeyLogText } from './hotkey.js'
import { createHotkeyController } from './hotkey-controller.js'
import {
  HANDOVER_TIMEOUT_MS,
  HELPER_FLAG,
  LAUNCH_EXIT_CODE,
  describeBuild,
  instanceAction,
  launchMode,
  parseInstanceMessage,
  sameBuild,
  type BuildIdentity,
  type InstanceMessage,
  type LaunchMode,
} from './instance.js'
import { forkDaemonHost } from './host-process.js'
import { readInstanceRecord, removeInstanceRecord, writeInstanceRecord } from './instance-file.js'
import { createHandleFrom } from './ipc-handle.js'
import { createLanguageService } from './languages.js'
import { rendererLocation } from './ipc-sender.js'
import { handOverElicitations, openLinkHandler } from './link-request.js'
import { ensureLogFile, installFileLog } from './log-file.js'
import { createNotifier } from './notifier.js'
import { openRulesHandler, openSettingsHandler } from './overlay-open.js'
import { createOverlayController } from './overlay-window.js'
import { PERF_LOG_INTERVAL_MS, createPerfCounters } from './perf-log.js'
import { createQuitSequence } from './quit-sequence.js'
import { createRulesService } from './rules-service.js'
import { SEEN_JUMP_HOLD_MS, SEEN_POLL_MS, createSeenWatch, showsSessionTab, watchesSeen } from './seen-elsewhere.js'
import { createSettingsService } from './settings-service.js'
import { createTaskOutputReader } from './task-output.js'
import { stopBackgroundTask } from './task-stop.js'
import { parseSaveRequest, registerRulesIpc, saveSetup, setupState, type SaveResult } from './setup-ipc.js'
import { createSetupWindowController } from './setup-window.js'
import { createStateRelay, type StateSource } from './state-relay.js'
import {
  DAEMON_PORT,
  installIntegration,
  installStatusLine,
  integrationNotice,
  overlayIntegrationNotice,
  readHookInstallState,
  readStatusLineKind,
  uninstallIntegration,
  uninstallStatusLine,
  type HookInstallState,
} from './claude-integration.js'
import { createDiagnostics } from './diagnostics.js'
import { stopWithin } from './shutdown.js'
import { loadOrCreateToken } from './token.js'
import { createToaster } from './toast.js'
import { createTray } from './tray.js'
import { markOpenedLinks } from '../shared/request-kind.js'
import { trayState } from './tray-state.js'
import { INTEGRATION_RECHECK_MS, statusLines } from './status-lines.js'
import {
  CONSOLE_UPDATER_LOG,
  createUpdateController,
  updateChoice,
  updateNotice,
  updatePrompt,
  type UpdateController,
} from './updater.js'
import { userDataDir } from './user-data.js'
import { waitUntil } from './wait-for-exit.js'

// Must run before `requestSingleInstanceLock`, which is tied to `userData`. The packaged build
// sets `productName`, which would otherwise move the directory and lose the token (see `userDataDir`).
app.setPath('userData', userDataDir(app.getPath('appData')))

// Right after `userData` is known, so every later line is caught, the `--quit` helper's too (its
// pid tells the two apart). Core's `console` lines in this process land in the file without a
// call-site change, and so do the daemon host's, which come over as messages (`daemon-client.ts`).
installFileLog({ userData: app.getPath('userData'), target: console, now: () => new Date(), pid: process.pid })
console.log(
  `[claudeswitcher] start: version ${app.getVersion()}, ${app.isPackaged ? 'packaged' : 'repo build'}, electron ${process.versions.electron}`,
)

// `uncaughtExceptionMonitor` only observes: Electron's own handling (its error dialog) stays.
process.on('uncaughtExceptionMonitor', (error, origin) => {
  console.error(`[claudeswitcher] ${origin}`, error)
})
// Deliberately log and go on. Under Node's default mode (`throw`) a rejection without a handler
// becomes an uncaught exception; with this handler it does not, whatever Electron's own default is.
// A tray app that holds permission requests must not go down over one stray promise: the line in
// the log is what we need to find it.
process.on('unhandledRejection', (reason) => {
  console.error('[claudeswitcher] unhandled rejection', reason)
})

/**
 * The GUI's languages (`languages.ts`): the built-in fallback is active from here on, the setting's
 * language once the config is read (`startLanguage`).
 */
const languages = createLanguageService({
  userData: app.getPath('userData'),
  preferred: () => app.getPreferredSystemLanguages(),
  log: (line) => {
    console.log(line)
  },
})

/**
 * Makes the configured language the active one: the user's files read, then the setting applied.
 * Only after `app.whenReady`: the system's preferred languages are asked then.
 */
async function startLanguage(setting: string): Promise<void> {
  await languages.rescan()
  const language = languages.apply(setting)
  console.log(`[claudeswitcher] language: ${language.code} (setting ${setting})`)
}

const dirname = path.dirname(fileURLToPath(import.meta.url))
/** Loads electron-updater (externalized, like koffi) only where it is used: in the installed app. */
const requireRuntime = createRequire(import.meta.url)

const RENDERER_DIR = path.join(dirname, '../renderer')
/** The daemon host's entry, built next to this file (`electron.vite.config.ts`, the main build's `daemon-host` input). */
const DAEMON_HOST_ENTRY = path.join(dirname, 'daemon-host.js')
/** Where the overlay loads from; its handlers check the sender against it (`handleFrom`). */
const RENDERER = rendererLocation(process.env['ELECTRON_RENDERER_URL'], RENDERER_DIR, 'index.html')
/** Where the setup window loads from; its handlers check the sender against it (`handleFrom`). */
const SETUP_PAGE = rendererLocation(process.env['ELECTRON_RENDERER_URL'], RENDERER_DIR, 'setup.html')

/** This process's build: written to the instance record and sent with the lock request. */
const THIS_BUILD: BuildIdentity = {
  execPath: process.execPath,
  appPath: app.getAppPath(),
  renderer: RENDERER.kind,
  version: app.getVersion(),
  packaged: app.isPackaged,
}

/** Electron's login item, for the running app's settings and for `--uninstall` alike. */
const LOGIN_ITEMS: LoginItems = {
  get: () => app.getLoginItemSettings(),
  set: (openAtLogin) => {
    app.setLoginItemSettings({ openAtLogin })
  },
}

/**
 * Registers an IPC handler that answers only one of our pages. The overlay's handlers pass
 * `RENDERER`, the setup window's `SETUP_PAGE`: in the build each refuses the other page.
 */
const handleFrom = createHandleFrom(ipcMain)

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Sends the tab focus URI to VSCode after waiting `TAB_FOCUS_SETTLE_MS`, unless `skipReason`, read
 * after the wait, names a reason not to (the tab is in front already, or the user opened the
 * overlay again). VS Code takes the focus when it handles the URI, which hides an overlay opened in
 * the meantime, so the URI goes only when it changes something. Never throws: a failed open is only
 * logged, and the window is in front anyway, as it was before the tab focus existed.
 */
async function openTabFocusUri(uri: string, skipReason: () => string | undefined): Promise<void> {
  await wait(TAB_FOCUS_SETTLE_MS)
  const skip = skipReason()
  if (skip !== undefined) {
    console.log(`[focus] tab focus URI not sent: ${skip}`)
    return
  }
  try {
    await shell.openExternal(uri)
  } catch (error) {
    console.error('[focus] could not open the tab focus URI; the window stays focused', error)
  }
}

/** How often `logTabArrival` reads the foreground window, for at most `SEEN_JUMP_HOLD_MS` after a jump. */
const TAB_ARRIVAL_POLL_MS = 50

/**
 * Logs how long after a jump (`jumpedAt`) the foreground window showed the session's tab (`shows`),
 * or that it did not within `SEEN_JUMP_HOLD_MS`. Only a measurement: the time from the jump to the
 * tab is not known (`docs/design.md`), and it bounds both the hold of the seen watch and how soon
 * the overlay can be opened again without VS Code taking the focus.
 */
async function logTabArrival(sessionId: string, jumpedAt: number, shows: () => boolean): Promise<void> {
  for (;;) {
    const elapsed = Date.now() - jumpedAt
    if (shows()) {
      console.log(`[focus] the tab of session ${sessionId} was in front ${String(elapsed)} ms after the jump`)
      return
    }
    if (elapsed >= SEEN_JUMP_HOLD_MS) break
    await wait(TAB_ARRIVAL_POLL_MS)
  }
  console.log(`[focus] the tab of session ${sessionId} was not in front within ${String(SEEN_JUMP_HOLD_MS)} ms of the jump`)
}

/** Opens the log file with the default application; the file is created first, so there is always something to open. */
function openLog(): void {
  try {
    shell
      .openPath(ensureLogFile(app.getPath('userData')))
      .then((failure) => {
        // `openPath` resolves with an error message, an empty string on success.
        if (failure !== '') console.error('[claudeswitcher] could not open the log file', failure)
      })
      .catch((error: unknown) => {
        console.error('[claudeswitcher] could not open the log file', error)
      })
  } catch (error) {
    console.error('[claudeswitcher] could not create the log file', error)
  }
}

/** The `userData` directory this instance wrote its record to; the quit sequence removes it. */
let recordedIn: string | undefined
/**
 * The `before-quit` sequence (see `QuitSequence`). Created before `MODE`, so every launch path
 * below may read `isQuitting()` at once.
 */
const quitSequence = createQuitSequence({
  quit: () => {
    app.quit()
  },
  stopWithin,
  // Never throws, and only removes a record that still names this process.
  removeRecord: async () => {
    if (recordedIn !== undefined) await removeInstanceRecord(recordedIn, process.pid)
  },
})

/**
 * One instance at a time. A second instance would fail on the fixed port (with an error dialog),
 * and through the shared `userData` it would also tangle the Chromium cache ("Unable to move the
 * cache: Access is denied"). So the second instance quits silently, before it takes the port or
 * opens any window; the first one shows the overlay on the `second-instance` event.
 *
 * A different build that finds the lock taken asks first, and can hand over (`handOverOrQuit`).
 * The `--quit` and `--uninstall` helpers ask the running app to quit (`runHelper`). Each tells
 * the primary what it wants through the lock request's `additionalData` (`InstanceMessage`).
 */
const MODE = launchMode(process.argv)
const LOCK_MESSAGE: InstanceMessage = MODE === 'normal' ? { kind: 'show', build: THIS_BUILD } : { kind: 'quit' }
const isPrimaryInstance = app.requestSingleInstanceLock(LOCK_MESSAGE)

/** Shows the overlay once `startApp` has created it; until then a `show` request is ignored. */
let showOverlayWhenStarted: (() => void) | undefined

/**
 * Right after the lock is acquired, before `whenReady` and the startup: the record and the
 * `second-instance` handler exist from the first moment, so a `--quit` or a different build
 * arriving during the (slow) startup is not lost. A `quit` then runs the `before-quit` sequence,
 * which copes with a daemon not started yet (no daemon set, the cleanup still a no-op).
 */
function becomePrimary(): void {
  void recordInstance()
  app.on('second-instance', (_event, _argv, _workingDirectory, additionalData) => {
    switch (instanceAction(parseInstanceMessage(additionalData), THIS_BUILD)) {
      case 'quit':
        // A waiting helper repeats the request until it gets the lock (`closeRunningApp`): log once.
        if (!quitSequence.isQuitting()) console.log('[claudeswitcher] another instance asked this one to quit')
        app.quit()
        break
      case 'show':
        // A second start (clicking the shortcut, for example) brings up the running instance.
        showOverlayWhenStarted?.()
        break
      case 'ignore':
        break
    }
  })
}

/** Becomes the primary, then starts the app once Electron is ready. */
function launchPrimary(): Promise<void> {
  becomePrimary()
  return app.whenReady().then(startApp).catch(startupFailed)
}

/** A failed write only costs another build its hand-over dialog: it then quits silently, as before. */
async function recordInstance(): Promise<void> {
  const dir = app.getPath('userData')
  try {
    await writeInstanceRecord(dir, { pid: process.pid, build: THIS_BUILD })
    recordedIn = dir
  } catch (error) {
    console.error('[claudeswitcher] could not write the instance record', error)
  }
}

/**
 * Starts this same build in `--quit` mode. Packaged, the exe is the app. In a repo build the exe
 * is `electron.exe`, which needs the app path first: `electron-vite dev` and `preview` start it as
 * `electron.exe . <args>` in `apps/desktop`, and `app.getAppPath()` is that same directory as an
 * absolute path. The helper runs this same `index.ts`, so it sets the same `userData` and reaches
 * the same lock. Resolves once the helper is gone (or could not start).
 */
function runQuitHelper(): Promise<void> {
  const args = app.isPackaged ? [HELPER_FLAG.quit] : [app.getAppPath(), HELPER_FLAG.quit]
  const helper = spawn(process.execPath, args, { stdio: 'ignore', windowsHide: true })
  return new Promise((resolve) => {
    helper.on('error', (error) => {
      console.error('[claudeswitcher] could not start the quit helper', error)
      resolve()
    })
    helper.on('exit', (code) => {
      console.log(`[claudeswitcher] quit helper exited with ${String(code)}`)
      resolve()
    })
  })
}

/**
 * Normal start, lock refused. The same build (or one that left no record) quits silently, and the
 * primary shows the overlay. A different build asks whether to close the running one and take over.
 */
async function handOverOrQuit(): Promise<void> {
  const record = await readInstanceRecord(app.getPath('userData'))
  if (record === undefined || sameBuild(record.build, THIS_BUILD)) {
    console.log('[claudeswitcher] another instance is already running; quitting')
    app.quit()
    return
  }
  await app.whenReady()
  // The question is this build's first text: in the language of the shared config.
  await startLanguage((await loadConfig(app.getPath('userData'))).values.language)
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: 'ClaudeSwitcher',
    message: t('instance.handOver', { build: describeBuild(record.build) }),
    buttons: [t('instance.handOverConfirm'), t('instance.handOverCancel')],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  })
  if (response !== 0) {
    app.quit()
    return
  }
  // Requests the lock only after the helper is gone. While it waits, the helper retries the lock
  // with `{ kind: 'quit' }`: had this build taken the lock first, the helper's next retry would
  // have asked this build to quit (measured live, 2026-11-02). The helper exits once it holds
  // the lock (or gives up after `HANDOVER_TIMEOUT_MS`), and releases it while exiting, so the
  // lock is then polled too. Each refused request sends `{ kind: 'show', build }` to the holder:
  // the exiting helper has no `second-instance` handler, and an old primary that did not quit
  // ignores it (`instanceAction`: a different build).
  await runQuitHelper()
  const tookOver = await waitUntil(() => app.requestSingleInstanceLock(LOCK_MESSAGE), HANDOVER_TIMEOUT_MS)
  console.log(`[claudeswitcher] ${tookOver ? 'took over from' : 'could not take over from'} the running instance`)
  if (tookOver) {
    await launchPrimary()
    return
  }
  dialog.showErrorBox('ClaudeSwitcher', t('instance.notClosed'))
  app.quit()
}

/**
 * Lock refused in a helper mode: the lock request has already delivered `{ kind: 'quit' }`, so the
 * primary is running its `before-quit` sequence. True once this process holds the lock, which
 * Electron releases during the primary's quit sequence, after its daemon stopped. That is not the
 * same as the primary process being gone.
 *
 * It waits on the lock itself, not on the pid in the instance record: the primary removes its
 * record while quitting, possibly before this helper gets to read it; the holder may be another
 * helper, which writes no record; and a stale record may name a reused pid. Each retry delivers
 * `{ kind: 'quit' }` again, which a quitting primary ignores (`before-quit`).
 */
function closeRunningApp(): Promise<boolean> {
  return waitUntil(() => app.requestSingleInstanceLock(LOCK_MESSAGE), HANDOVER_TIMEOUT_MS)
}

/**
 * The `--quit` and `--uninstall` launch modes, run by the installer and the uninstaller. They never
 * start the daemon, a window, the tray or the hotkey, and never write the instance record. Exit codes:
 * `LAUNCH_EXIT_CODE`.
 */
async function runHelper(mode: Exclude<LaunchMode, 'normal'>, primary: boolean): Promise<void> {
  // Holding the lock means nothing was running: no wait, and `--quit` exits before `whenReady`.
  const closed = primary || (await closeRunningApp())
  if (!closed) {
    app.exit(LAUNCH_EXIT_CODE.notClosed)
    return
  }
  if (mode === 'quit') {
    app.exit(LAUNCH_EXIT_CODE.ok)
    return
  }
  await app.whenReady()
  try {
    createAutostart(app.isPackaged, LOGIN_ITEMS).set(false)
  } catch (error) {
    console.error('[claudeswitcher] could not remove the autostart entry', error)
  }
  try {
    await uninstallIntegration(resolveClaudeDir())
    app.exit(LAUNCH_EXIT_CODE.ok)
  } catch (error) {
    console.error('[claudeswitcher] could not remove the Claude Code integration', error)
    app.exit(LAUNCH_EXIT_CODE.integrationFailed)
  }
}

switch (MODE) {
  case 'normal':
    if (isPrimaryInstance) void launchPrimary()
    else void handOverOrQuit()
    break
  case 'quit':
  case 'uninstall':
    void runHelper(MODE, isPrimaryInstance)
    break
}

async function startApp(): Promise<void> {
  // A quit that began during startup (an early `--quit`) must not be followed by a daemon and windows.
  if (quitSequence.isQuitting()) return
  // So a toast is attributed to the app: the installer's Start menu shortcut carries the same ID
  // (`resources/installer.nsh` `csApplyShortcut`, from `appId`). Electron 45.1.0's `electron.d.ts`
  // says only "Changes the Application User Model ID" and nothing about what a toast needs beyond
  // it, so whether a repo build (no installer shortcut) shows toasts is not settled by the types and
  // was not measured (agents never launch the app). The installed app is what counts. It runs here,
  // so not in the `--quit` and `--uninstall` helpers, which show nothing.
  app.setAppUserModelId(APP_USER_MODEL_ID)
  // The token is persistent and the port is fixed: the installed hooks get these in settings.json,
  // so they stay valid after the app restarts. On a taken port the host's `startDaemon` rejects,
  // `startDaemonClient` rejects with its reason, and the startup error dialog appears.
  const userData = app.getPath('userData')
  // Every handler reads the settings from the service at the time of use, so a change from the
  // tray (or the setup window) takes effect at once.
  const stored = await loadConfig(userData)
  // `example.yml` is written again at every start, so it always has every message of this version.
  await languages.writeExample()
  await startLanguage(stored.values.language)
  const settings = createSettingsService({
    stored,
    autostart: createAutostart(app.isPackaged, LOGIN_ITEMS),
    persist: (patch, confirm) => saveSettings(userData, patch, confirm),
  })
  const token = await loadOrCreateToken(userData)
  // The counters of the `[perf]` line (`perf-log.ts`), from before the daemon starts, so its scans
  // and broadcasts count from the first one.
  const perf = createPerfCounters()
  // The diagnostic counters of the `[diag]` line and the tray's status submenu (`diagnostics.ts`),
  // from before the daemon starts too, so its first scan's events count.
  const diagnostics = createDiagnostics((line) => {
    console.log(line)
  })
  // The per-session auto-accept mode (Shift+A on a row, held to turn it on), in memory only. The
  // daemon host's decider sees every new request before the daemon's state does, so a request it
  // allows never reaches the overlay, the toasts or the tray (`auto-accept.ts`). Its counts and the
  // app rules' live in the shared counter (`allow-count.ts`), whose entries the overlay gets. Their
  // changes (a reset count included, `observe` below) go to the overlay as a push once the overlay
  // exists (`pushAutoAccept`, set below); one before that (an app rule's allow while the daemon
  // starts) reaches the overlay with its first read of the entries. `onSessions` never runs before
  // `running` exists: only `set` and `observe` call it, from the IPC handler and the tray tick below.
  let pushAutoAccept = (): void => undefined
  const allowCount = createAllowCount()
  // The session's last own prompt now, the start of an app rule count (`AllowCount.addRule`). Set
  // once `running` exists; an allow while the daemon starts begins its count without one, so the
  // first own prompt the tray tick sees sets it back to 0.
  let lastOwnPromptOf: (sessionId: string) => number | undefined = () => undefined
  const autoAccept = createAutoAccept({
    counts: allowCount,
    log: (line) => {
      console.log(line)
    },
    onChange: () => {
      pushAutoAccept()
    },
    onSessions: (sessionIds) => {
      running.setAutoAccept(sessionIds)
    },
  })
  // The app rules (`app-rules.ts`, `app-rules.json` beside `config.json`, in the directory
  // `loadConfig` above found or made): read before the daemon host starts, so its first `start` carries them.
  // Every change goes to the host (`setAppRules`); `onChange` never runs before `running` exists,
  // since only a change or the watch calls it, nothing changes the rules during the startup, and the
  // watch starts once the daemon host runs (`appRules.watch` below).
  const appRules = createAppRules({
    file: appRulesPath(userData),
    log: (line) => {
      console.log(line)
    },
    onChange: (projects) => {
      running.setAppRules(projects)
    },
  })
  await appRules.load()
  // The finishes kept from the last run (`kept-finishes.ts`, `finishes.json` beside `config.json`),
  // read before the daemon host starts, so its first `start` carries them.
  const keptAtStart = await loadKeptFinishes(userData, (line) => {
    console.log(line)
  })
  // The finishes the user has seen (`acknowledgeFinish`): by opening the session from the overlay
  // (`focusSession`) or its peek (`OVERLAY_CHANNELS.seeFinish`), or by keeping its VS Code tab in
  // front (`watchSeen`); and the ones whose ✓ the user cleared (`clearFinish`, Delete or Backspace
  // in the list). The tray tick and the overlay (`OVERLAY_CHANNELS.finishesSeen`) read them. Seeded
  // with the seen and cleared marks of `finishes.json`; the marks of the finishes the daemon still
  // lists are written back there (`keptFinishes` below), so they survive a restart.
  const finishesSeen = new Map<string, SeenFinish>()
  seedSeenFinishes(finishesSeen, keptAtStart)
  // What the current host's start got (`kept` below), carried into the file while its daemon may
  // still restore it; `undefined` once the daemon reported `finishes-settled` (`keptFinishesOf`).
  let carried: KeptStartLists | undefined = startListsOf(keptAtStart)
  // The mirror's sessions once `running` exists; none while the first host starts.
  let mirroredSessions = (): readonly KeptSession[] => []
  const keptNow = (): KeptFinishes => keptFinishesOf(mirroredSessions(), finishesSeen, carried)
  // Writes `finishes.json` when its content changed (`observe` in the tray tick below), at most once
  // per `KEPT_FINISHES_WRITE_DELAY_MS`, and once more at quit (`setPersist` below).
  const keptFinishes = createKeptFinishes({
    file: keptFinishesPath(userData),
    initial: keptAtStart,
    write: writeFileAtomic,
    log: (line) => {
      console.log(line)
    },
    error: (line, error) => {
      console.error(line, error)
    },
  })
  // The daemon runs in a process of its own, the daemon host (`daemon-client.ts`, `host-process.ts`),
  // and `running` is main's client of it. A local, non-null constant: the handlers capture it, so no
  // `!` is needed, and the type guarantees that every handler sees the same client after startup.
  // The quit sequence gets it through `setDaemon`. The host creates the process probe (native first,
  // PowerShell as the fallback); this process still loads koffi for the window work.
  const running = await startDaemonClient({
    fork: () => forkDaemonHost(DAEMON_HOST_ENTRY),
    start: { claudeDir: resolveClaudeDir(), port: DAEMON_PORT, token },
    language: languages.current(),
    usagePollMs: usagePollMsOf(settings.snapshot().values),
    appRules: appRules.list(),
    // Every start, a restart's too, gets what the file would hold now: for the first, the file as
    // read; for a restart, the finishes the lost host showed and what its start still carried.
    kept: () => {
      carried = startListsOf(keptNow())
      return carried
    },
    onFinishesSettled: () => {
      carried = undefined
    },
    isQuitting: quitSequence.isQuitting,
    onTimed: (job, ms, chars) => {
      perf.add(job, ms, chars)
    },
    // Only the mode's own allows reach its count. An app rule's allow is logged (the session, the
    // tool's name and the rule, never the command) and counted with its rule for the row's tag.
    onAutoDecided: (outcome) => {
      if (outcome.source === 'auto-accept') {
        autoAccept.decided(outcome)
        return
      }
      console.log(appRuleOutcomeLine(outcome))
      if (!outcome.result.ok) return
      allowCount.addRule(outcome.sessionId, outcome.rule, lastOwnPromptOf(outcome.sessionId), Date.now())
      pushAutoAccept()
    },
    onDiagnostic: diagnostics.record,
  })
  lastOwnPromptOf = (sessionId) => running.state().sessions.find((s) => s.sessionId === sessionId)?.activity.lastOwnPromptAt
  mirroredSessions = () => running.state().sessions
  quitSequence.setDaemon(running)
  // A quit began while the daemon started: `before-quit` saw no daemon then, so stop this one here.
  if (quitSequence.isQuitting()) {
    if (!(await stopWithin(() => running.stop()))) running.kill()
    return
  }
  // A hand edit of `app-rules.json` reaches the host while the app runs, a removed rule included
  // (`AppRules.watch`, which also reads the file once more for an edit since `load`). Stopped by the
  // quit cleanup below.
  appRules.watch()
  await running.refresh()

  // The watch that counts a finish as seen when its VS Code tab stays in front (`watchSeen` below);
  // here, before the jump handler, which holds it while a jump brings up a tab (`jumpedTo`).
  const seenWatch = createSeenWatch()
  // The sessions the user moved out of the list (Delete or Backspace, Shift with a time), the ones
  // whose time passed (the due marks) and the to-do marks set by hand (T), kept in `config.json`,
  // and the ones that came back because they started running (in memory only). A failed write is logged there (`saveExcludedSessions`);
  // the list then holds until the app quits. Its changes that the overlay did not ask for (the tray
  // tick's `observe`, a jump's `acknowledgeReturn`) go to it as a push (`pushExcluded`, defined once
  // the overlay exists).
  const excludedSessions = createExcludedSessions({
    initial: stored.excludedSessions,
    initialDue: stored.dueSessions,
    initialTodo: stored.todoSessions,
    initialMuted: stored.mutedSessions,
    weeklyReset: stored.weeklyReset,
    persist: (exclusions) => {
      void saveExcludedSessions(userData, exclusions)
    },
    log: (line) => {
      console.log(line)
    },
  })
  // Whether a jump is bringing up a window now (`OVERLAY_CHANNELS.focusSession`): one at a time.
  let jumpInFlight = false
  // Where the overlay's daemon state comes from: its request below and its push (`stateRelay`).
  const stateSource: StateSource = running

  // Every handler first checks the sender (`handleFrom`). Where the reply has a failure shape, a
  // foreign sender gets that; the other handlers throw, which is a rejected promise in the renderer.
  handleFrom(RENDERER, OVERLAY_CHANNELS.state, () => {
    // While the daemon is down the mirror is stale: a page loaded then retries until the daemon is
    // back (`useDaemonState`), instead of showing the stale list as live.
    if (!running.isUp()) throw new Error('the daemon is down')
    return stateSource.state()
  })
  handleFrom(RENDERER, OVERLAY_CHANNELS.finishesSeen, () => {
    return seenFinishesReply(finishesSeen)
  })
  handleFrom(RENDERER, OVERLAY_CHANNELS.clearFinish, (sessionId: unknown) => {
    // IPC input: the renderer may send anything, hence `unknown`, checked here. The session is read
    // from the daemon's state now, not as the renderer saw it: a session that started a new turn
    // since the key was pressed has no finish to clear (`clearFinish`), and a second press changes
    // nothing. The tray shows the change on its next tick.
    if (typeof sessionId === 'string') {
      const { sessions } = running.state()
      const view = sessions.find((s) => s.sessionId === sessionId)
      if (view !== undefined) clearFinish(finishesSeen, view, sessions)
    }
    return seenFinishesReply(finishesSeen)
  })
  handleFrom(RENDERER, OVERLAY_CHANNELS.seeFinish, (sessionId: unknown) => {
    // IPC input, checked here. The user opened the session's peek (Space): they see its
    // conversation, so its finish is seen, as after a jump (`focusSession`). Read from the daemon's
    // state now, so a session that waits on the ones it prompted records nothing (`acknowledgeFinish`).
    // The tray shows the change on its next tick.
    if (typeof sessionId === 'string') {
      const { sessions } = running.state()
      const view = sessions.find((s) => s.sessionId === sessionId)
      if (view !== undefined) acknowledgeFinish(finishesSeen, view, sessions)
    }
    return seenFinishesReply(finishesSeen)
  })
  handleFrom(RENDERER, OVERLAY_CHANNELS.excludedSessions, () => excludedSessions.reply())
  handleFrom(RENDERER, OVERLAY_CHANNELS.setExcluded, (sessionId: unknown, exclude: unknown) => {
    // IPC input: the renderer may send anything, hence `unknown`, checked here. Only a session the
    // daemon lists now can be excluded (`exclude`, which reads its status now too), and both
    // directions are idempotent, so a key pressed twice, or a session that ended since the key, does
    // no harm. The tray and the toasts follow on the next tick.
    if (typeof sessionId === 'string' && typeof exclude === 'boolean') {
      if (exclude) excludedSessions.exclude(sessionId, running.state().sessions)
      else excludedSessions.include(sessionId)
    }
    return excludedSessions.reply()
  })
  handleFrom(RENDERER, OVERLAY_CHANNELS.setExcludedUntil, (sessionId: unknown, until: unknown) => {
    // IPC input: the renderer may send anything, hence `unknown`, checked here and in `excludeUntil`,
    // which refuses an `until` that is not a finite number or not in the future, so a misread time
    // never hides a session. As for `setExcluded`, the session is read from the daemon's state now.
    if (typeof sessionId === 'string') excludedSessions.excludeUntil(sessionId, until, running.state().sessions, Date.now())
    return excludedSessions.reply()
  })
  handleFrom(RENDERER, OVERLAY_CHANNELS.clearDue, (sessionId: unknown) => {
    // IPC input, checked. Delete or Backspace on a row with the due mark: the mark ends, and is stored so.
    if (typeof sessionId === 'string') excludedSessions.clearDue(sessionId)
    return excludedSessions.reply()
  })
  handleFrom(RENDERER, OVERLAY_CHANNELS.setTodo, (sessionId: unknown, state: unknown) => {
    // IPC input, checked here and in `setTodo`, which takes only a `TodoState` and marks only a
    // session the daemon lists now. T on a row: the mark is stored at once.
    if (typeof sessionId === 'string') excludedSessions.setTodo(sessionId, state, running.state().sessions, Date.now())
    return excludedSessions.reply()
  })
  handleFrom(RENDERER, OVERLAY_CHANNELS.setMuted, (sessionId: unknown, muted: unknown) => {
    // IPC input, checked here and in `setMuted`. N on a row: stored at once.
    if (typeof sessionId === 'string') excludedSessions.setMuted(sessionId, muted, running.state().sessions)
    return excludedSessions.reply()
  })
  handleFrom(RENDERER, OVERLAY_CHANNELS.autoAccept, () => allowCount.entries())
  handleFrom(RENDERER, OVERLAY_CHANNELS.setAutoAccept, async (sessionId: unknown, on: unknown) => {
    // IPC input: the renderer may send anything, hence `unknown`, checked here. The session and its
    // waiting requests are read from the daemon's state now (`AutoAccept.set`), and both directions
    // are idempotent. The reply waits for the waiting requests' decisions, so it carries their count.
    if (typeof sessionId === 'string' && typeof on === 'boolean') await autoAccept.set(sessionId, on, running)
    return allowCount.entries()
  })
  handleFrom(
    RENDERER,
    OVERLAY_CHANNELS.decide,
    (id: unknown, raw: unknown) => {
      // IPC input: the renderer may send anything. Only a strictly valid decision reaches the
      // daemon, and the broker checks separately that it is valid for that request.
      if (typeof id !== 'string') return { ok: false, reason: t('decision.invalidId') }
      const decision = parseUserDecision(raw)
      if (decision === undefined) return { ok: false, reason: t('decision.invalid') }
      // The panel shows a refusal in the active language, by its code; the log keeps the English reason.
      return running.decide(id, decision).then((result) => (result.ok ? result : { ok: false, reason: refusalText(result) }))
    },
    (reason) => ({ ok: false, reason }),
  )
  // "Itt mindig" (`app-rule-allow.ts`): the rules saved for the request's session's project, whose
  // folder comes from the daemon's mirror, never from the renderer; the set goes to the host through
  // the store's `onChange` before the allow (the order is in `allowWithAppRule`'s comment).
  handleFrom(
    RENDERER,
    OVERLAY_CHANNELS.allowWithAppRule,
    appRuleAllowHandler({
      state: () => running.state(),
      add: (folder, rules) => appRules.add(folder, rules),
      decide: (id, decision) => running.decide(id, decision),
    }),
    (reason) => ({ ok: false, reason }),
  )

  // An MCP server's link (`link-request.ts`): opened only here, on the user's own key or click. The
  // opened ones, by request id, for the tray's colour (`syncTray`); the overlay keeps its own.
  const openedLinks = new Set<string>()
  handleFrom(
    RENDERER,
    OVERLAY_CHANNELS.openLink,
    openLinkHandler({
      state: () => running.state(),
      open: (url) => shell.openExternal(url),
      opened: (requestId) => {
        openedLinks.add(requestId)
      },
      hide: () => {
        overlay.hide()
      },
    }),
    (reason) => ({ ok: false, reason }),
  )

  handleFrom(
    RENDERER,
    OVERLAY_CHANNELS.focusSession,
    async (sessionId: unknown) => {
      // IPC input: the renderer may send anything, hence `unknown`, checked here.
      if (typeof sessionId !== 'string') return false
      const { sessions } = running.state()
      const view = sessions.find((s) => s.sessionId === sessionId)
      if (view === undefined) return false
      // One jump at a time: a held Enter repeats its keydown, and each repeat started another jump
      // while the first still brought the window up (the owner's log, 2026-11-21: six jumps to one
      // session within 0.4 s). A request that arrives meanwhile is dropped, and is no failure: the
      // first one answers for itself.
      if (jumpInFlight) return true
      // Before the window comes up: until it shows this session's tab, the tab active before in that
      // window must not count as seen by the watch (`SEEN_JUMP_HOLD_MS`).
      const jumpedAt = Date.now()
      // Before the window comes up, so Claude Code's own card for a held link or form is there on arrival.
      handOverElicitations(running.state(), view.sessionId, (id, decision) => running.decide(id, decision))
      seenWatch.jumpedTo(view.sessionId, jumpedAt)
      // Focus first, hide the overlay only afterwards. Windows allows SetForegroundWindow only to
      // the process currently in the foreground: hiding the overlay would take that right away, and
      // the call would silently just flash the taskbar button. If it fails anyway, the `code` CLI
      // fallback handles it.
      let outcome: FocusOutcome
      jumpInFlight = true
      try {
        outcome = await focusSessionWindow(view, (window) =>
          showsSessionTab(window, running.state().sessions, view.sessionId),
        )
      } finally {
        jumpInFlight = false
      }
      // So the jump's paths and their times can be measured (`focus-window.ts` `focusWith`).
      console.log(`[focus] session ${view.sessionId}: window by ${outcome} in ${String(Date.now() - jumpedAt)} ms`)
      // No window came up, so the user has opened nothing: the overlay stays and says so (App's
      // `jump`), and the session keeps its marks. A ✓ whose window never comes forward (a terminal
      // the console search does not recognise) is seen with Space or cleared with Delete.
      if (outcome === 'failed') return false
      overlay.hide()
      // The user has opened the session from the overlay, so its finish is seen. The tray's done mark
      // goes and the list's ✓ turns blue (`finishState`). Recorded only after `overlay.hide()`: the
      // overlay reads the map on `shown` (`useSeenFinishes`), so its next pull has this finish. A
      // session that waits on the sessions it prompted records nothing (`acknowledgeFinish`).
      acknowledgeFinish(finishesSeen, view, sessions)
      // The first jump ends the mark of a session that came back because it started running or
      // because its time passed, and its one-shot to-do mark (`acknowledgeReturn`).
      if (excludedSessions.acknowledgeReturn(view.sessionId)) pushExcluded()
      // The exact tab only AFTER the window, and only if every condition of `tabFocusUri` holds.
      // The decisions are read AFTER the focus: a file-write request may have arrived during the
      // wait. Not awaited: the renderer gets the result of the window focus, as before.
      const uri = tabFocusUri(view, outcome, settings.snapshot().values.jumpToTab, running.state().decisions)
      if (uri !== undefined) {
        const showsTab = (): boolean => showsSessionTab(readForegroundTitle(), running.state().sessions, view.sessionId)
        void openTabFocusUri(uri, () => {
          if (overlay.isVisible()) return 'the overlay is open again'
          if (showsTab()) return 'the tab is in front already'
          return undefined
        })
        if (view.activity.tabTitle !== undefined) void logTabArrival(view.sessionId, jumpedAt, showsTab)
      }
      return true
    },
    () => false,
  )

  // The peek (Space on a row): the session's recent conversation, read from its transcript by core,
  // only for a session the daemon lists, so the renderer cannot name any other file.
  const readConversation = createConversationReader({
    isLiveSession: (sessionId) => running.state().sessions.some((s) => s.sessionId === sessionId),
    findPath: (sessionId) => findTranscriptPath(resolveClaudeDir(), sessionId),
    stat: (file) =>
      stat(file).then(
        (info) => ({ size: info.size, mtimeMs: info.mtimeMs }),
        () => undefined,
      ),
    read: (file) => readTranscriptConversation(file),
  })
  handleFrom(
    RENDERER,
    OVERLAY_CHANNELS.conversation,
    (sessionId: unknown): ConversationReply | Promise<ConversationReply> => {
      // IPC input: the renderer may send anything, hence `unknown`, checked here.
      if (typeof sessionId !== 'string') return { ok: false, reason: 'unknown-session' }
      return readConversation(sessionId)
    },
    (): ConversationReply => ({ ok: false, reason: 'unknown-session' }),
  )

  // The background tasks' details view: the last lines of a task's output file, the file taken from
  // the task in the daemon's mirror, so the renderer cannot name any file (`task-output.ts`).
  const readTaskOutput = createTaskOutputReader({ state: () => running.state() })
  handleFrom(
    RENDERER,
    OVERLAY_CHANNELS.taskOutput,
    // IPC input: the renderer may send anything; the reader checks both ids.
    (sessionId: unknown, taskId: unknown): Promise<TaskOutputReply> => readTaskOutput(sessionId, taskId),
    (): TaskOutputReply => ({ ok: false, reason: 'unknown-session' }),
  )

  // The details view's stop, sent only after the user confirmed it there: the process is found
  // from the task in the daemon's mirror, so the renderer names no process (`task-stop.ts`).
  handleFrom(
    RENDERER,
    OVERLAY_CHANNELS.stopTask,
    // IPC input: the renderer may send anything; the handler checks both ids.
    (sessionId: unknown, taskId: unknown): Promise<TaskStopReply> => stopBackgroundTask({ state: () => running.state() }, sessionId, taskId),
    (): TaskStopReply => ({ ok: false, reason: 'unknown-session' }),
  )

  // Esc, and the hide after the last decision: the user is done with the list, so the focus goes
  // back to the window in front before it opened (`dismiss`). Not the jump above, which brings up
  // the session's window on purpose.
  handleFrom(RENDERER, OVERLAY_CHANNELS.hide, () => overlay.dismiss())

  handleFrom(RENDERER, OVERLAY_CHANNELS.settings, () => {
    return { hideAfterLastDecision: settings.snapshot().values.hideAfterLastDecision }
  })

  // The status bar's version: the installed app's release, a repo build its `package.json` version.
  handleFrom(RENDERER, OVERLAY_CHANNELS.appVersion, () => app.getVersion())

  handleFrom(RENDERER, OVERLAY_CHANNELS.language, () => languages.current())

  // A startup summary on the main process's stdout. It makes the startup check automatable: no
  // typing into the DevTools console is needed to see that the daemon started and really found the
  // running sessions.
  console.log(
    `[claudeswitcher] daemon on ${DAEMON_HOST}:${running.port} in its host process (pid ${String(running.pid())}), ` +
      `${running.state().sessions.length} session(s) discovered, ` +
      `fast focus ${isFastFocusAvailable() ? 'available' : 'UNAVAILABLE'}, ` +
      `process probe ${running.probe === 'native' ? 'native' : 'PowerShell (fallback)'}`,
  )

  // Created after the overlay handlers above: its page invokes them as soon as it has loaded. Only
  // the overlay's preload exposes them, so none of them can reach `overlay` before this line.
  const overlay = createOverlayController({
    page: RENDERER,
    preload: path.join(dirname, '../preload/index.cjs'),
    isQuitting: quitSequence.isQuitting,
    focusReturn: createFocusReturn({ capture: captureForeground, restore: giveBackForeground }),
  })
  // The daemon's state goes to the overlay as a push. Subscribed in the same synchronous run that
  // created the overlay, so its page, which asks for the state once it has loaded, cannot ask
  // before the subscription and miss a change in between.
  const stateRelay = createStateRelay({ source: stateSource, send: overlay.send, isVisible: overlay.isVisible })
  overlay.beforeShown(stateRelay.beforeShown)
  // The daemon going down (its host lost), coming back, or staying down for good: the overlay's
  // reconnecting or stopped text (`shared/daemon-connection.ts`).
  const stopConnectionPush = running.onConnection((connection) => {
    overlay.send(OVERLAY_CHANNELS.daemonConnection, connectionMessage(connection))
  })
  // A page loaded after the push (a reloaded overlay) would otherwise never learn that the daemon
  // stopped for good: its state request is refused while the daemon is down, so it would show the
  // reconnecting text. Once per `shown`, only then.
  overlay.beforeShown(() => {
    if (running.connection() === 'stopped') overlay.send(OVERLAY_CHANNELS.daemonConnection, connectionMessage('stopped'))
  })
  pushAutoAccept = () => {
    overlay.send(OVERLAY_CHANNELS.autoAcceptChanged, allowCount.entries())
  }
  // The excluded and the returned sessions, after a change the overlay did not ask for, so an open
  // overlay moves the row at once. Called only from the jump handler and the tray tick, both after
  // this line.
  const pushExcluded = (): void => {
    overlay.send(OVERLAY_CHANNELS.excludedChanged, excludedSessions.reply())
  }

  // The hotkey is registered BEFORE the tray, because the menu shows the result. An invalid
  // (mistyped) value does not stop the startup: the default holds instead, and the tray says what
  // to fix.
  const hotkeyController = createHotkeyController({
    register: (accelerator, handler) => globalShortcut.register(accelerator, handler),
    unregister: (accelerator) => {
      globalShortcut.unregister(accelerator)
    },
    configured: settings.snapshot().values.hotkey,
    onFire: overlay.toggle,
    // `tray` and `setupWindow` are defined below; neither callback runs during startup.
    onRegistrationChanged: (registration, change) => {
      tray.setHotkey(registration)
      // A successful switch is followed by the settings change, which reloads the window.
      if (change !== 'switched') setupWindow.notifyChanged()
    },
    onCaptured: (accelerator) => {
      setupWindow.sendCaptured({ accelerator })
    },
  })
  const hotkey = hotkeyController.registration()

  const setupWindow = createSetupWindowController({
    page: SETUP_PAGE,
    preload: path.join(dirname, '../preload/setup.cjs'),
    capture: { active: hotkeyController.capturing, end: hotkeyController.endCapture },
  })

  const tray = createTray({
    settings: settings.snapshot(),
    hotkey,
    // A tray change confirms that setting. It holds at once even if saving fails (for example a
    // broken config file), then only until the app quits.
    onToggle: (key, enabled) => {
      void settings.apply({ [key]: enabled }, [key])
    },
    onOpen: () => {
      overlay.show()
    },
    onSettings: () => {
      if (!quitSequence.isQuitting()) setupWindow.open({ showAll: true, tab: 'settings' })
    },
    onOpenLog: openLog,
    onQuit: () => {
      app.quit()
    },
    // The integration is handled in the setup window only; the notice line leads there.
    onNotice: () => {
      if (!quitSequence.isQuitting()) setupWindow.open({ showAll: true, tab: 'settings' })
    },
    // `updates` is defined below. The update item is shown only with it (`onItem`), that is in the
    // installed app, and offers the install only while a downloaded update is on offer.
    onInstallUpdate: () => {
      if (!quitSequence.isQuitting()) updates?.install()
    },
    onCheckUpdate: () => {
      if (!quitSequence.isQuitting()) updates?.checkNow()
    },
  })

  // The installed app only: a repo build has no `app-update.yml` and no updater at all, so no
  // check and no update item.
  const updates: UpdateController | undefined = app.isPackaged
    ? createUpdateController({
        updater: (requireRuntime('electron-updater') as typeof import('electron-updater')).autoUpdater,
        enabled: settings.snapshot().values.checkForUpdates,
        // No parent window: the overlay is hidden by then, and the setup window may be closed.
        prompt: (version) =>
          dialog.showMessageBox(updatePrompt(version, app.getVersion())).then(({ response }) => updateChoice(response)),
        notify: (notice) => dialog.showMessageBox(updateNotice(notice, app.getVersion())),
        onItem: (item) => {
          tray.setUpdateItem(item)
        },
        overlayVisible: overlay.isVisible,
        onOverlayHidden: overlay.onHidden,
        skippedVersion: stored.skippedVersion,
        saveSkipped: (version) => saveSkippedVersion(userData, version),
        log: CONSOLE_UPDATER_LOG,
      })
    : undefined
  console.log(
    `[claudeswitcher] updater: ${updates === undefined ? 'none (repo build)' : `checks ${settings.snapshot().values.checkForUpdates ? 'on' : 'off'}`}`,
  )

  /**
   * The integration as last read (`readIntegration`), for the status submenu's line and the overlay's; `undefined`
   * until the first read ended. Read at startup, after every install or uninstall, on a language
   * change, on every load of the setup window, and every `INTEGRATION_RECHECK_MS` from the tray tick
   * (`syncTray`).
   */
  let integration: HookInstallState | undefined
  let integrationReadAt = Number.NEGATIVE_INFINITY
  function readIntegration(): Promise<HookInstallState> {
    integrationReadAt = Date.now()
    return readHookInstallState(resolveClaudeDir(), token).then((state) => {
      integration = state
      return state
    })
  }

  /**
   * Whether the installed integration is stale. An install by an earlier version lacks a hook added
   * since, and that does not show by itself: the new hook simply does not fire. Runs at startup and
   * after every install or uninstall; it only reads settings.json.
   */
  function syncIntegrationNotice(): void {
    readIntegration()
      .then((state) => {
        console.log(
          `[claudeswitcher] hook install state: ${state.kind}` +
            (state.kind === 'stale'
              ? ` (missing: ${state.missing.length > 0 ? state.missing.join(', ') : 'none'}${state.tokenMismatch ? '; token mismatch' : ''})`
              : ''),
        )
        tray.setNotice(integrationNotice(state))
        // An open setup window shows the integration state too.
        setupWindow.notifyChanged()
      })
      .catch((error: unknown) => {
        console.error('[claudeswitcher] hook install check failed', error)
      })
  }
  syncIntegrationNotice()
  // The last read, which the tray tick renews (`INTEGRATION_RECHECK_MS`); before the first one ended,
  // a read of its own.
  handleFrom(RENDERER, OVERLAY_CHANNELS.integrationNotice, async () =>
    overlayIntegrationNotice(integration ?? (await readIntegration())),
  )

  /**
   * Installs the Claude Code integration for the setup window (the tray has no install item): shows the
   * dialogs, resyncs the tray notice, and answers the window with a short text. Never rejects.
   */
  function installFromUi(): Promise<InstallReply> {
    return installIntegration(resolveClaudeDir(), { port: DAEMON_PORT, token })
      .then((conflicts) => {
        const message = conflicts.length === 0 ? t('integration.installed') : t('integration.partlyInstalled')
        void dialog.showMessageBox({
          type: conflicts.length === 0 ? 'info' : 'warning',
          title: 'ClaudeSwitcher',
          message,
          detail: [...conflicts, t('integration.installedDetail')].join('\n\n'),
        })
        return { ok: conflicts.length === 0, message }
      })
      .catch((error: unknown) => {
        dialog.showErrorBox(t('integration.installFailedTitle'), errorMessage(error))
        return { ok: false, message: t('integration.installFailed', { error: errorMessage(error) }) }
      })
      .finally(syncIntegrationNotice)
  }

  /** Removes the Claude Code integration for the setup window: dialogs, notice resync, a short text. Never rejects. */
  function uninstallFromUi(): Promise<InstallReply> {
    return uninstallIntegration(resolveClaudeDir())
      .then(() => {
        const message = t('integration.uninstalled')
        void dialog.showMessageBox({ type: 'info', title: 'ClaudeSwitcher', message })
        return { ok: true, message }
      })
      .catch((error: unknown) => {
        dialog.showErrorBox(t('integration.uninstallFailedTitle'), errorMessage(error))
        return { ok: false, message: t('integration.uninstallFailed', { error: errorMessage(error) }) }
      })
      .finally(syncIntegrationNotice)
  }

  /**
   * Turns our statusLine on or off for the setup window's checkbox (`installStatusLine`,
   * `uninstallStatusLine`) and answers it with a short text. Turning it on needs the integration:
   * the command reports with the token its install writes into `env`. A foreign status line keeps it
   * off. Never rejects.
   */
  async function statusLineFromUi(on: boolean): Promise<InstallReply> {
    try {
      if (!on) {
        await uninstallStatusLine(resolveClaudeDir())
        return { ok: true, message: t('statusLine.removed') }
      }
      const hooks = await readIntegration()
      if (hooks.kind !== 'current' && hooks.kind !== 'stale') return { ok: false, message: t('statusLine.needsIntegration') }
      const conflict = await installStatusLine(resolveClaudeDir(), DAEMON_PORT)
      return conflict === undefined ? { ok: true, message: t('statusLine.installed') } : { ok: false, message: conflict }
    } catch (error) {
      return { ok: false, message: t('statusLine.failed', { error: errorMessage(error) }) }
    }
  }

  /**
   * Makes the language the setting means the active one again (`languages.apply`) and, when it
   * differs from the one shown, shows it at once: pushed to the overlay and the setup window, the
   * tray menu rebuilt (its tooltip follows on the next tick, `syncTray`), the tray notice written
   * again, and handed to the daemon host for the statusLine's line. Later texts, the toasts and the
   * dialogs, use it by themselves. Runs after a settings
   * change and after a rescan of the user's files (the setup window's load), so an edited file
   * shows too.
   */
  let shownLanguage: Language = languages.current()
  function applyLanguage(): void {
    const next = languages.apply(settings.snapshot().values.language)
    if (JSON.stringify(next) === JSON.stringify(shownLanguage)) return
    shownLanguage = next
    console.log(`[claudeswitcher] language: ${next.code}`)
    overlay.send(OVERLAY_CHANNELS.languageChanged, next)
    setupWindow.sendLanguage(next)
    running.setLanguage(next)
    tray.refresh()
    syncIntegrationNotice()
  }

  // Changes only reach the tray and the window here; the hotkey has already been switched by then.
  settings.onChange((snapshot) => {
    tray.setSettings(snapshot)
    setupWindow.notifyChanged()
    applyLanguage()
    // Live, without a restart: off stops the checks, on checks now.
    updates?.setEnabled(snapshot.values.checkForUpdates)
    running.setUsagePoll(usagePollMsOf(snapshot.values))
  })

  // Every setup handler first checks that the setup page sent it (`handleFrom`).
  handleFrom(SETUP_PAGE, SETUP_CHANNELS.load, async () => {
    const hookState = await readIntegration()
    const statusLine = await readStatusLineKind(resolveClaudeDir())
    // A language file copied or edited since shows in the select, and in the window if it is the active one.
    await languages.rescan()
    applyLanguage()
    return setupState(settings.snapshot(), {
      hotkey: hotkeyController.registration(),
      integration: hookState,
      statusLine,
      showAll: setupWindow.showAll(),
      languages: languages.choices(),
    })
  })
  handleFrom(SETUP_PAGE, SETUP_CHANNELS.language, () => languages.current())
  // The tab: the page asks once which one it was opened on, and reports each switch for the width.
  handleFrom(SETUP_PAGE, SETUP_CHANNELS.view, () => setupWindow.view())
  handleFrom(SETUP_PAGE, SETUP_CHANNELS.tab, (tab: unknown) => {
    // IPC input: anything but a known tab is ignored.
    if (isSetupTab(tab)) setupWindow.showTab(tab)
  })
  handleFrom(
    SETUP_PAGE,
    SETUP_CHANNELS.openLanguages,
    async (): Promise<string> => {
      try {
        await languages.ensureFolder()
        // `openPath` resolves with an error message, an empty string on success.
        const failure = await shell.openPath(languages.folder())
        if (failure === '') return ''
        console.error('[claudeswitcher] could not open the languages folder', failure)
        return t('setup.language.folderFailed', { error: failure })
      } catch (error) {
        console.error('[claudeswitcher] could not create the languages folder', error)
        return t('setup.language.folderFailed', { error: errorMessage(error) })
      }
    },
    (reason) => reason,
  )
  handleFrom(
    SETUP_PAGE,
    SETUP_CHANNELS.save,
    (raw: unknown): Promise<SaveResult> | SaveResult => {
      // IPC input: the renderer may send anything.
      const request = parseSaveRequest(raw)
      if (request === undefined) return { ok: false, reason: t('setup.invalidRequest') }
      return saveSetup(request, {
        settings,
        currentHotkey: hotkeyController.registration,
        switchHotkey: hotkeyController.switchTo,
      })
    },
    (reason) => ({ ok: false, reason }),
  )
  handleFrom(
    SETUP_PAGE,
    SETUP_CHANNELS.install,
    () => installFromUi(),
    (reason) => ({ ok: false, message: reason }),
  )
  handleFrom(
    SETUP_PAGE,
    SETUP_CHANNELS.uninstall,
    () => uninstallFromUi(),
    (reason) => ({ ok: false, message: reason }),
  )
  handleFrom(
    SETUP_PAGE,
    SETUP_CHANNELS.statusLine,
    // IPC input: only a literal `true` turns it on.
    (on: unknown) => statusLineFromUi(on === true),
    (reason) => ({ ok: false, message: reason }),
  )
  handleFrom(SETUP_PAGE, SETUP_CHANNELS.capture, (active: unknown) => {
    // IPC input: only a literal `true` starts a capture; anything else ends it.
    if (active === true) hotkeyController.startCapture()
    else hotkeyController.endCapture()
    return hotkeyController.capturing()
  })
  // The rules tab (`rules-service.ts`): the project files of a folder main knows (a listed
  // session's registry `cwd` from the daemon's mirror, an app rule's project, or a folder this
  // dialog returned), the user file, and the app rules. Only permission lists reach the page.
  const rules = createRulesService({
    claudeDir: resolveClaudeDir(),
    sessionFolders: () => running.state().sessions.map((session) => session.cwd),
    appRules,
    chooseFolder: async () => {
      // The setup window that asked is normally the focused one, and the dialog is then modal to it.
      const parent = BrowserWindow.getFocusedWindow()
      const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] }
      const result = parent === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options)
      return result.canceled ? undefined : result.filePaths[0]
    },
    openPath: (file) => shell.openPath(file),
    log: (line) => {
      console.log(line)
    },
  })
  registerRulesIpc(handleFrom, SETUP_PAGE, rules)

  // The overlay's ways into the setup window (`overlay-open.ts`): Ctrl+, and R / "Szabályok…". Like
  // the tray's settings item, they only open the window; the overlay is not hidden here, it hides
  // itself when the window takes the focus (`overlay-window.ts` `blur`).
  const overlayOpen = { state: () => running.state(), setup: setupWindow, isQuitting: quitSequence.isQuitting }
  handleFrom(RENDERER, OVERLAY_CHANNELS.openSettings, openSettingsHandler(overlayOpen))
  handleFrom(RENDERER, OVERLAY_CHANNELS.openRules, openRulesHandler(overlayOpen))

  // The window opens by itself only while a setting is unconfirmed; the integration never opens it.
  const startup = settings.snapshot()
  const toAsk = settingsToAsk(startup.confirmed, { installed: startup.installed })
  console.log(`[claudeswitcher] setup window: ${toAsk.length > 0 ? `asking ${toAsk.join(', ')}` : 'nothing to ask'}`)
  if (toAsk.length > 0) setupWindow.open({ showAll: false, tab: 'settings' })

  // From here on a second start of the same build brings the overlay up (`becomePrimary`).
  showOverlayWhenStarted = overlay.show

  // The tray and hotkey state on stdout. It makes the tray check measurable without pressing a key:
  // createTray throws on an empty icon, so if this line appears, the tray icon got a visible image.
  console.log(`[claudeswitcher] tray ready, ${hotkeyLogText(hotkey)}`)

  // A toast click opens the list on that session. `overlay.show` ignores the call while quitting.
  const showToast = createToaster((sessionId) => {
    overlay.show(sessionId)
  })
  // Created now: a finish stamped before this moment (restored from the last run) is no news.
  const notifier = createNotifier(Date.now())

  // A finish counts as seen too when its VS Code tab stays in front (`main/seen-elsewhere.ts`). The
  // foreground window is read every `SEEN_POLL_MS`, only while such a finish may be seen
  // (`watchesSeen`): the tray tick starts the timer, and the timer stops itself when nothing is left.
  // Its own timer, because the tray tick's second is too coarse for the dwell. Without the user32
  // bindings it never starts.
  let seenTimer: ReturnType<typeof setInterval> | undefined
  let seenWatchOff = !isFastFocusAvailable()
  const stopSeenWatch = (): void => {
    if (seenTimer !== undefined) clearInterval(seenTimer)
    seenTimer = undefined
  }
  const watchSeen = (): void => {
    const started = performance.now()
    try {
      const { sessions } = running.state()
      const watching = watchesSeen(sessions, finishesSeen)
      // While the overlay is up the user looks at the list, which reads the seen map only on `shown`
      // (`useSeenFinishes`): a finish seen meanwhile would stay green there. The overlay hides on
      // blur, so it is up without the focus only when Windows refused it the focus. No foreground
      // also ends the dwell, so a stopped watch starts from nothing next time.
      const foreground = !watching || overlay.isVisible() ? undefined : readForegroundTitle()
      const seenNow = seenWatch.observe({ foreground, sessions, seen: finishesSeen, now: Date.now() })
      // The tray shows it on its next tick: an extra `setState` would put the flash out of step.
      if (seenNow !== undefined) {
        acknowledgeFinish(finishesSeen, seenNow, sessions)
        // So a finish that stays green can be told apart from one the app saw: the log shows each one it counted.
        console.log(`[seen] session ${seenNow.sessionId} counts as seen: its tab was in front`)
      }
      if (!watching) stopSeenWatch()
    } catch (error) {
      // Logged once, then off until the app restarts: a failure every half second would flood the log.
      console.error('[seen] reading the foreground window failed; finishes count as seen only from the list', error)
      seenWatchOff = true
      stopSeenWatch()
    } finally {
      perf.add('seen', performance.now() - started)
    }
  }

  const syncTray = (): void => {
    const started = performance.now()
    const state = running.state()
    const now = Date.now()
    // Turns the exclusions whose time passed into due marks, brings back the sessions excluded while
    // idle that started running, ends the one-shot to-do marks a new own prompt answered, and drops
    // the excluded ids and the marks whose session is gone (`EXCLUDED_GONE_AFTER_MS`); the overlay
    // gets the change at once. Before the tray and the notifier read the set: a session that came
    // back by running counts as any session's in this very tick, and one whose time passed stays
    // quiet (`quietFinishes`).
    if (excludedSessions.observe(state.sessions, now)) pushExcluded()
    // Starts an auto-accept count again at the session's new own prompt, and ends the mode of a
    // session that is gone (`ALLOW_COUNT_GONE_AFTER_MS`); each change is pushed. The app rules'
    // counts follow the same rule (`allow-count.ts` `observe`).
    autoAccept.observe(state, now)
    const ruleCounts = allowCount.observe('app-rule', state, now)
    if (ruleCounts.restarted.length > 0 || ruleCounts.gone.length > 0) pushAutoAccept()
    const excluded = excludedSessions.quietFinishes(state.sessions)
    const decisions = markOpenedLinks(state.decisions, openedLinks)
    tray.setState(trayState({ ...state, decisions, acknowledged: finishesSeen, excluded, muted: excludedSessions.muted(), now }))
    // The finish marks to keep, from this tick's state and the seen marks: a change since the last
    // write is written within KEPT_FINISHES_WRITE_DELAY_MS (`kept-finishes.ts`).
    keptFinishes.observe(keptFinishesOf(state.sessions, finishesSeen, carried))
    // Reads only; the notice follows a change made outside the app too. The line shows the last read.
    if (now - integrationReadAt >= INTEGRATION_RECHECK_MS) {
      readIntegration().then(
        (read) => {
          tray.setNotice(integrationNotice(read))
        },
        (error: unknown) => {
          console.error('[claudeswitcher] hook install check failed', error)
        },
      )
    }
    tray.setStatus(
      statusLines({
        connection: running.connection(),
        pid: running.pid(),
        restarts: running.restarts(),
        probe: running.probe,
        integration,
        lastHookAt: running.lastHookAt(),
        lastScanAt: running.lastScanAt(),
        versions: diagnostics.versions(),
        counts: diagnostics.totals(),
        now,
      }),
    )
    if (seenTimer === undefined && !seenWatchOff && watchesSeen(state.sessions, finishesSeen)) {
      seenTimer = setInterval(watchSeen, SEEN_POLL_MS)
      seenTimer.unref()
    }
    const notifierStarted = performance.now()
    perf.add('tray', notifierStarted - started)
    // Never lets a failing toast stop the tray tick.
    try {
      const { notifyOnRequest, notifyOnFinish } = settings.snapshot().values
      for (const notice of notifier.observe({
        state,
        settings: { notifyOnRequest, notifyOnFinish },
        overlayVisible: overlay.isVisible(),
        excluded,
        now,
      })) {
        showToast(notice)
      }
    } catch (error) {
      console.error('[claudeswitcher] notification check failed', error)
    }
    perf.add('notifier', performance.now() - notifierStarted)
  }
  syncTray()
  const trayTimer = setInterval(syncTray, 1000)
  trayTimer.unref()

  // Where the main process's CPU goes while the app idles: one line per period (`perf-log.ts`
  // `formatPerfLine`; how to read it: `CONTRIBUTING.md` "Environment notes"). Beside it the
  // diagnostic counts of the same period (`diagnostics.ts` `formatDiagLine`), only when one is not zero.
  const logDiagnostics = (): void => {
    const line = diagnostics.flush()
    if (line !== undefined) console.log(line)
  }
  const perfTimer = setInterval(() => {
    console.log(perf.flush())
    logDiagnostics()
  }, PERF_LOG_INTERVAL_MS)
  perfTimer.unref()

  // The quit writes the kept finishes once more, from the state at that moment (the tray tick has
  // stopped by then), in parallel with the daemon stop.
  quitSequence.setPersist(() => {
    keptFinishes.observe(keptNow())
    return keptFinishes.flush()
  })
  // The quit cleanup belongs to the quit sequence's single `before-quit` handler, which runs it once.
  // The timer stops BEFORE the tray: the quit still waits up to STOP_TIMEOUT_MS for the daemon, and
  // a `syncTray` running meanwhile would reach a destroyed tray icon.
  quitSequence.setCleanup(() => {
    clearInterval(trayTimer)
    clearInterval(perfTimer)
    // The counts since the last line would be lost with the process; a quiet period writes nothing.
    logDiagnostics()
    stateRelay.stop()
    stopConnectionPush()
    stopSeenWatch()
    appRules.stop()
    // Before the tray too: a download finishing during the quit must not reach the destroyed icon.
    updates?.stop()
    // A capture still running holds temporary shortcuts; end it before everything is released.
    hotkeyController.endCapture()
    globalShortcut.unregisterAll()
    tray.destroy()
  })
}

function startupFailed(error: unknown): void {
  // A tray app: if the startup fails (typically the daemon), there is no window and no tray icon,
  // the process would stay silently dead, and the user would only see that "it does nothing".
  // showErrorBox is synchronous and works without a window, so this is the one place where the
  // error surely reaches the user.
  console.error('[claudeswitcher] startup failed', error)
  dialog.showErrorBox(t('startup.failed'), errorMessage(error))
  app.quit()
}

app.on('window-all-closed', () => {
  // A tray app: closing the window does not quit it.
})

// The single `before-quit` handler: the quit sequence (`createQuitSequence`).
app.on('before-quit', quitSequence.onBeforeQuit)
