import { BrowserWindow, screen } from 'electron'
import type { Language } from '../shared/i18n.js'
import { SETUP_CHANNELS, type SetupTab, type SetupView } from '../shared/setup-channels.js'
import { hardenWindow, loadPage, secureWebPreferences } from './harden-window.js'
import { captureStep } from './hotkey-capture.js'
import type { RendererLocation } from './ipc-sender.js'

/**
 * Content size of the setup window: every setting, the integration section and the save button fit
 * (measured in Chrome with the Hungarian texts: 690 px). A new row needs its height added here; without it the page scrolls.
 */
const SETUP_WIDTH = 480
const SETUP_HEIGHT = 692
/** Kept free of the display's work area, for the window's title bar and border. */
const FRAME_HEIGHT = 40
/**
 * Content width while the rules tab shows: a rule, its source and the buttons on one line, and the
 * shadowing notes under it. The height stays what it is.
 */
const RULES_WIDTH = 760

/** The content width of a tab: the rules tab is wider, the settings page keeps `SETUP_WIDTH`. */
export function tabWidth(tab: SetupTab): number {
  return tab === 'rules' ? RULES_WIDTH : SETUP_WIDTH
}

/** The content height on a display with this work area height: `SETUP_HEIGHT`, less on a low display. */
export function setupHeight(workAreaHeight: number): number {
  return Math.min(SETUP_HEIGHT, workAreaHeight - FRAME_HEIGHT)
}

/** What `open` is asked for. */
interface SetupOpenRequest {
  /** The tray's settings item: every setting, not only the unconfirmed ones. The rules tab implies it. */
  showAll: boolean
  tab: SetupTab
  /** For the rules tab: the project folder to show first. */
  folder?: string
}

export interface SetupWindowController {
  /**
   * Opens the window on a tab, or brings the open one to the front and shows that tab there
   * (`SETUP_CHANNELS.showView`). `showAll` (the tray's settings item) and the rules tab also turn a
   * window that was opened for the first run into the settings window.
   */
  open(request: SetupOpenRequest): void
  /** The view the window was last opened on, which the page asks for when it starts (`setup:view`). */
  view(): SetupView
  /** The page shows this tab now (`setup:tab`): the window takes its width (`tabWidth`). */
  showTab(tab: SetupTab): void
  /** Whether the open window shows every setting; what `setup:load` reports. */
  showAll(): boolean
  /** Tells an open window to reload its state (`setup:changed`). */
  notifyChanged(): void
  /** Sends a capture's result to an open window (`setup:captured`). */
  sendCaptured(payload: CapturedPayload): void
  /** Sends the new active language to an open window (`setup:language-changed`). */
  sendLanguage(language: Language): void
}

/** The `setup:captured` payload; the renderer reads it with `readCaptured`. */
type CapturedPayload = { accelerator: string } | { cancelled: true }

/** The hotkey capture as the window sees it (`HotkeyController`: `capturing` and `endCapture`). */
export interface WindowCapture {
  active(): boolean
  /** Ends the capture and registers the held hotkey again. Does nothing when none is active. */
  end(): void
}

/**
 * Brings a window to the front. On Windows a plain `show()` + `focus()` from an app started in the
 * background (autostart, a start from the tray) is often refused by the foreground lock: the window
 * opens behind the others, and the user never sees the first-run window. Briefly making it
 * always-on-top lifts it above the other windows even when the focus is refused; `moveTop` puts it
 * at the top of the z-order. It is not left always on top.
 */
function bringToFront(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore()
  window.show()
  window.setAlwaysOnTop(true)
  window.focus()
  window.moveTop()
  window.setAlwaysOnTop(false)
}

/**
 * The one setup window. Unlike the overlay it is a normal framed window: not always on top, in
 * the taskbar, and closing it really closes it (which confirms nothing). It gets its own preload,
 * `setup.cjs`, which exposes only `SetupApi`.
 */
export function createSetupWindowController(options: {
  page: RendererLocation
  preload: string
  capture: WindowCapture
}): SetupWindowController {
  let window: BrowserWindow | undefined
  let showAll = false
  let view: SetupView = { tab: 'settings' }

  const isOpen = (current: BrowserWindow | undefined): current is BrowserWindow =>
    current !== undefined && !current.isDestroyed()

  const notifyChanged = (): void => {
    if (isOpen(window)) window.webContents.send(SETUP_CHANNELS.changed)
  }
  const sendCaptured = (payload: CapturedPayload): void => {
    if (isOpen(window)) window.webContents.send(SETUP_CHANNELS.captured, payload)
  }

  const create = (): BrowserWindow => {
    const created = new BrowserWindow({
      width: tabWidth(view.tab),
      height: setupHeight(screen.getPrimaryDisplay().workArea.height),
      useContentSize: true,
      minWidth: 380,
      minHeight: 300,
      maximizable: false,
      fullscreenable: false,
      show: false,
      // No `title` here: the page names the window (`document.title`, `renderer/setup-main.tsx`), in its language.
      // Also in `styles.css` (`--bg`), and needed here too: this colour shows before the
      // page has painted, so the window does not flash white. Keep the two the same.
      backgroundColor: '#1c1b1a',
      webPreferences: secureWebPreferences(options.preload),
    })
    // A framed window gets Electron's default menu bar (File, Edit, …); this page has no use for it.
    created.removeMenu()
    hardenWindow(created)
    created.once('ready-to-show', () => {
      bringToFront(created)
    })

    // While capturing, the main process reads the keys, not the page. `preventDefault` keeps the key
    // from the page and from menu shortcuts (Electron docs, `before-input-event`). The Alt+Space
    // family never gets here: Windows takes it for the system menu first, so it is captured through
    // temporary global shortcuts instead (`CAPTURE_SHORTCUTS`).
    created.webContents.on('before-input-event', (event, input) => {
      if (!options.capture.active()) return
      event.preventDefault()
      const step = captureStep(input)
      if (step.kind === 'ignore') return
      options.capture.end()
      sendCaptured(step.kind === 'captured' ? { accelerator: step.accelerator } : { cancelled: true })
    })
    created.on('blur', () => {
      if (!options.capture.active()) return
      options.capture.end()
      sendCaptured({ cancelled: true })
    })
    created.on('closed', () => {
      options.capture.end()
      if (window === created) window = undefined
    })
    loadPage(created, options.page)
    return created
  }

  /** Takes the tab's width when the tab changes; the height stays as the user left it. */
  const setTab = (current: BrowserWindow, tab: SetupTab): void => {
    if (tab === view.tab) return
    const [, height] = current.getContentSize()
    current.setContentSize(tabWidth(tab), height ?? SETUP_HEIGHT)
  }

  return {
    open(request) {
      const next: SetupView =
        request.tab === 'settings'
          ? { tab: 'settings' }
          : request.folder === undefined
            ? { tab: 'rules' }
            : { tab: 'rules', folder: request.folder }
      const all = request.showAll || request.tab === 'rules'
      if (isOpen(window)) {
        if (all && !showAll) {
          showAll = true
          notifyChanged()
        }
        setTab(window, next.tab)
        view = next
        window.webContents.send(SETUP_CHANNELS.showView, next)
        bringToFront(window)
        return
      }
      showAll = all
      view = next
      window = create()
    },
    view: () => view,
    showTab(tab) {
      if (isOpen(window)) setTab(window, tab)
      // The page chose the tab itself: a folder asked for earlier no longer applies.
      view = tab === 'rules' ? { tab: 'rules' } : { tab: 'settings' }
    },
    showAll: () => showAll,
    notifyChanged,
    sendCaptured,
    sendLanguage(language) {
      if (isOpen(window)) window.webContents.send(SETUP_CHANNELS.languageChanged, language)
    },
  }
}
