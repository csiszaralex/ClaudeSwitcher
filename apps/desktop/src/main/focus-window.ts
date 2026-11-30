import { exec, type ExecOptions } from 'node:child_process'
import { createRequire } from 'node:module'
import type { PermissionRequestInfo, SessionView } from '@claudeswitcher/core'
import { VSCODE_ENTRYPOINT } from '../shared/entrypoint.js'
import { takeProcessTree, type ProcessTree } from './process-probe.js'

// Not named `require`: in the module wrapper of the CJS bundle `require` already exists as a
// parameter, and a `const` of the same name would clash with it.
const requireNative = createRequire(import.meta.url)

const SW_RESTORE = 9
/** `GetWindow` commands (`winuser.h`): the next window in Z order, and the owner window. */
export const GW_HWNDNEXT = 2
export const GW_OWNER = 4
/** The longest window class name is 256 characters (`WNDCLASS`); this is the buffer for `GetClassNameW`. */
const CLASS_NAME_CHARS = 256

interface User32 {
  // In koffi an `intptr` return value can be a `number` or a `bigint` at run time.
  GetTopWindow(hWnd: number): number | bigint
  GetWindow(hWnd: number, uCmd: number): number | bigint
  GetWindowThreadProcessId(hWnd: number, pid: [number]): number
  IsWindowVisible(hWnd: number): number
  GetWindowTextLengthW(hWnd: number): number
  /** Writes the class name as UTF-16 into `buffer` and returns its length in characters, 0 on error. */
  GetClassNameW(hWnd: number, buffer: Buffer, maxChars: number): number
  /** Writes the window title as UTF-16 into `buffer` and returns its length in characters, 0 on error or for no title. */
  GetWindowTextW(hWnd: number, buffer: Buffer, maxChars: number): number
  GetForegroundWindow(): number | bigint
  SetForegroundWindow(hWnd: number): number
  IsIconic(hWnd: number): number
  ShowWindowAsync(hWnd: number, nCmdShow: number): number
  IsWindow(hWnd: number): number
}

/** `undefined`: not tried yet. `null`: loading failed. */
let user32: User32 | null | undefined

/**
 * Loads the user32 bindings lazily and swallows an error.
 *
 * Deliberately not at module level: `index.ts` imports `focus-window.ts` before `app.whenReady()`,
 * so a module-level koffi error would throw BEFORE the startup error dialog is wired up, and the
 * app would die silently, without a dialog. This way an unavailable native module only disables the
 * paths that need user32: the fast pid path of a VS Code session, whose `code` CLI fallback keeps
 * working, and the terminal path, which has no fallback, so a terminal session's jump then fails.
 * Reading the foreground window's title (`readForegroundTitle`) stops too, so a finish then counts
 * as seen only when the session is opened from the overlay.
 */
function loadUser32(): User32 | null {
  if (user32 !== undefined) return user32
  try {
    const koffi = requireNative('koffi') as typeof import('koffi')
    const lib = koffi.load('user32.dll')
    user32 = {
      GetTopWindow: lib.func('intptr GetTopWindow(intptr hWnd)'),
      GetWindow: lib.func('intptr GetWindow(intptr hWnd, uint32 uCmd)'),
      GetWindowThreadProcessId: lib.func(
        'uint32 GetWindowThreadProcessId(intptr hWnd, _Out_ uint32 *pid)',
      ),
      // A Win32 BOOL is a 4-byte int, not the 1-byte C bool.
      IsWindowVisible: lib.func('int IsWindowVisible(intptr hWnd)'),
      GetWindowTextLengthW: lib.func('int GetWindowTextLengthW(intptr hWnd)'),
      GetClassNameW: lib.func('int GetClassNameW(intptr hWnd, _Out_ uint8_t *lpClassName, int nMaxCount)'),
      GetWindowTextW: lib.func('int GetWindowTextW(intptr hWnd, _Out_ uint8_t *lpString, int nMaxCount)'),
      GetForegroundWindow: lib.func('intptr GetForegroundWindow()'),
      SetForegroundWindow: lib.func('int SetForegroundWindow(intptr hWnd)'),
      IsIconic: lib.func('int IsIconic(intptr hWnd)'),
      ShowWindowAsync: lib.func('int ShowWindowAsync(intptr hWnd, int nCmdShow)'),
      IsWindow: lib.func('int IsWindow(intptr hWnd)'),
    }
  } catch (error) {
    console.error('[focus] user32 bindings unavailable; only the code CLI fallback is left', error)
    user32 = null
  }
  return user32
}

/**
 * Upper bound on the windows walked. A Windows desktop typically has a few hundred top-level
 * windows. The bound keeps an unexpected type (for example `koffi` returning `intptr` as a BigInt,
 * so that `hwnd !== 0` would never be false) from sending the Electron main process into an endless
 * loop, which would freeze the whole app.
 */
const MAX_WINDOWS_SCANNED = 10_000

/** The user32 subset the window walk needs, so it can be tested with a fake. */
export type WindowScanner = Pick<
  User32,
  'GetTopWindow' | 'GetWindow' | 'GetWindowThreadProcessId' | 'IsWindowVisible' | 'GetWindowTextLengthW'
>

/**
 * The visible, titled top-level windows of the given process, at most `cap` of them.
 *
 * It deliberately walks the GetTopWindow + GetWindow chain, not EnumWindows: EnumWindows takes a
 * callback that has to be registered in koffi, and the lifetime of a registered callback easily goes
 * wrong in the Electron main process. Walking the chain gives the same result with plain scalar
 * calls.
 *
 * Thanks to `cap` the whole desktop need not be walked: the callers only care whether there are
 * zero, one or more than one windows.
 */
export function scanWindowsForPid(api: WindowScanner, targetPid: number, cap = 2): number[] {
  const found: number[] = []
  const pidOut: [number] = [0]
  let hwnd = Number(api.GetTopWindow(0))

  for (let scanned = 0; hwnd !== 0 && scanned < MAX_WINDOWS_SCANNED; scanned++) {
    if (api.IsWindowVisible(hwnd) !== 0 && api.GetWindowTextLengthW(hwnd) > 0) {
      api.GetWindowThreadProcessId(hwnd, pidOut)
      if (pidOut[0] === targetPid) {
        found.push(hwnd)
        if (found.length >= cap) return found
      }
    }
    hwnd = Number(api.GetWindow(hwnd, GW_HWNDNEXT))
  }
  return found
}

/**
 * The window of the given process, BUT only if there is exactly one. Otherwise 0.
 *
 * Why is the first match not enough? Measured live, not assumed: a VSCode main process owns ALL
 * its windows, and in the `~/.claude/ide/*.lock` files a single pid belongs to 8 to 12 DIFFERENT
 * workspace folders (one pid to ten folders while it had a single window). So a pid does not
 * identify a window. The first match in Z order would be the TOPMOST window, not the session's, so
 * Enter would bring up another project's window, and since `SetForegroundWindow` succeeds, the
 * `code` CLI fallback, which would find the right one, would not run either.
 *
 * Without an unambiguous match it therefore picks none: the caller falls back to the `code` CLI,
 * which works from the folder and uses VSCode's own window resolution.
 */
export function findMainWindow(targetPid: number): number {
  const api = loadUser32()
  if (api === null) return 0
  const windows = scanWindowsForPid(api, targetPid)
  const only = windows[0]
  return windows.length === 1 && only !== undefined ? only : 0
}

/**
 * The number of visible windows the process has, stopping at two.
 *
 * Separate from `findMainWindow` because the live test uses it to prove that the out parameter of
 * `GetWindowThreadProcessId` really writes: for a process owning several windows `findMainWindow`
 * correctly returns 0, which looks the same as an out parameter that does not work.
 */
export function countMainWindows(targetPid: number): number {
  const api = loadUser32()
  if (api === null) return 0
  return scanWindowsForPid(api, targetPid).length
}

/**
 * True if the user32 bindings loaded: the fast, pid-based path of a VS Code session needs them, and
 * so does the terminal path, which has no fallback (without them a terminal session's jump fails).
 * For the startup log: because of the lazy loading `koffi` would otherwise load only on the first
 * focus request, and until then nothing would prove that it works in the Electron main process.
 */
export function isFastFocusAvailable(): boolean {
  return loadUser32() !== null
}

/** The window currently in the foreground, or 0. Only reads, brings nothing forward. */
export function foregroundWindow(): number {
  const api = loadUser32()
  return api === null ? 0 : Number(api.GetForegroundWindow())
}

/** The user32 subset focusing needs, so `bringToFront` can be tested with a fake. */
export type FocusApi = Pick<User32, 'IsIconic' | 'ShowWindowAsync' | 'SetForegroundWindow' | 'GetForegroundWindow'>

/** How many times the foreground window is checked again, `FOREGROUND_POLL_INTERVAL_MS` apart. */
export const FOREGROUND_POLL_ATTEMPTS = 5
export const FOREGROUND_POLL_INTERVAL_MS = 20

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Brings the window to the front and returns true if it really is the one in the foreground.
 *
 * - Only a minimised window is restored (`IsIconic`). `SW_RESTORE` would also return a maximised
 *   window to its normal size, so every jump would shrink the user's maximised VSCode.
 * - `ShowWindowAsync`, not `ShowWindow`: `ShowWindow` is synchronous on another process's window,
 *   and with a frozen VSCode it would block the main thread, and with it the tray, the hotkey and
 *   the overlay (the daemon and the session hooks run in the daemon host, `daemon-host/index.ts`).
 * - The return value of `SetForegroundWindow` is not reliable: under the Windows foreground lock it
 *   can report "success" while it only flashes the taskbar button. Believing it would mean the
 *   `code` CLI fallback never runs. So it checks what actually came to the foreground. Since the
 *   restore is asynchronous, it checks several times for a short while (at most about 100 ms), with
 *   a timer, not a busy loop.
 */
export async function bringToFront(
  api: FocusApi,
  hwnd: number,
  wait: (ms: number) => Promise<void> = delay,
): Promise<boolean> {
  if (api.IsIconic(hwnd) !== 0) api.ShowWindowAsync(hwnd, SW_RESTORE)
  api.SetForegroundWindow(hwnd)

  let waited = 0
  while (Number(api.GetForegroundWindow()) !== hwnd) {
    if (waited === FOREGROUND_POLL_ATTEMPTS) return false
    await wait(FOREGROUND_POLL_INTERVAL_MS)
    waited++
  }
  return true
}

/**
 * Brings up the one window of the VS Code process `pid` whose title shows the session's tab
 * (`showsTab`, `main/seen-elsewhere.ts` `showsSessionTab`). None, or several: nothing, so the jump
 * goes on to the `code` CLI (`focusWith`).
 */
async function focusByShownTab(pid: number, showsTab: (window: ForegroundTitle) => boolean): Promise<boolean> {
  const api = loadUser32()
  if (api === null) return false
  titleBuffer ??= Buffer.alloc(WINDOW_TITLE_CHARS * 2)
  const [only, ...more] = windowsShowing(api, pid, titleBuffer, showsTab)
  if (only === undefined || more.length > 0) return false
  return bringToFront(api, only)
}

async function focusByPid(pid: number): Promise<boolean> {
  const api = loadUser32()
  if (api === null) return false
  const hwnd = findMainWindow(pid)
  if (hwnd === 0) return false
  return bringToFront(api, hwnd)
}

/**
 * The class of the hidden window a pseudo console (ConPTY) has. Measured (2026-11-16, Claude Code
 * 2.1.325, `docs/design.md` "Mapping to terminal windows"): the shell a terminal session runs in owns
 * one, and its owner (`GW_OWNER`) is the top-level window that shows the terminal: a Windows Terminal
 * window or the right VS Code window.
 */
export const PSEUDO_CONSOLE_CLASS = 'PseudoConsoleWindow'

/**
 * The class of a classic console host window (conhost without Windows Terminal). Not seen as a
 * session's console in the read-only measurement; in the owner's live test (2026-11-17) a session in
 * `conhost.exe pwsh` came forward, but which path found its window was not recorded (`docs/design.md`
 * "Mapping to terminal windows"). It counts only when visible, because the hidden ones belong to
 * background console programs: in the measurement every one was such (7 of 7).
 */
export const CLASSIC_CONSOLE_CLASS = 'ConsoleWindowClass'

/**
 * Upper bound on the ancestors walked. For the native `claude.exe` started from pwsh or cmd the shell
 * is the session's parent (measured, `docs/design.md` "Mapping to terminal windows"), so a handful is
 * enough; the bound and the seen set keep a cycle of stale parent ids from looping.
 */
export const MAX_ANCESTORS = 32

/** True if both start times are known and `parent` started after `child`: a later process on a reused pid. */
function startedAfter(tree: ProcessTree, parent: number, child: number): boolean {
  const parentStart = tree.startFileTime(parent)
  const childStart = tree.startFileTime(child)
  if (parentStart === undefined || childStart === undefined) return false
  if (!/^\d+$/.test(parentStart) || !/^\d+$/.test(childStart)) return false
  return BigInt(parentStart) > BigInt(childStart)
}

/**
 * The process and its live ancestors, nearest first, at most `MAX_ANCESTORS` of them. Empty if the
 * process itself is not listed (it has exited).
 *
 * `th32ParentProcessID` is only what was recorded at creation, so the walk stops at a parent that
 * is not listed (it exited), at one that started after its child (its pid was reused by a later
 * process, which is not an ancestor), and at a pid it has already seen (a cycle of such stale ids).
 *
 * In Git Bash the walk can end early: an MSYS program that an MSYS process starts through `exec`
 * (bash running the npm `claude` sh shim, or a bash started inside bash) records as its parent a
 * process that has already exited (measured, `docs/design.md` "Mapping to terminal windows"). The
 * chain then stops before the shell that owns the console, and the jump finds no window.
 */
export function ancestorChain(tree: ProcessTree, pid: number): number[] {
  if (tree.parentOf(pid) === undefined) return []
  const chain = [pid]
  const seen = new Set(chain)
  let child = pid
  while (chain.length < MAX_ANCESTORS) {
    const parent = tree.parentOf(child)
    if (parent === undefined || seen.has(parent) || tree.parentOf(parent) === undefined) break
    if (startedAfter(tree, parent, child)) break
    chain.push(parent)
    seen.add(parent)
    child = parent
  }
  return chain
}

/** The user32 subset the terminal window search needs, so it can be tested with a fake desktop. */
export interface TerminalWindowScanner
  extends Pick<User32, 'GetTopWindow' | 'GetWindow' | 'GetWindowThreadProcessId' | 'IsWindowVisible'> {
  className(hWnd: number): string
}

/**
 * The window that shows the terminal of the given process chain (`ancestorChain`), or 0.
 *
 * The first process of the chain, nearest first, that owns a `PSEUDO_CONSOLE_CLASS` window gives
 * that window's owner; one that owns a visible `CLASSIC_CONSOLE_CLASS` window gives that window. A
 * pseudo console without an owner decides too: the result is 0, and a farther ancestor's console
 * window does not win, because it shows another terminal (a missed focus is better than a wrong one).
 * A hidden classic console window does not decide: it belongs to a background program. The parent
 * chain alone is not enough (measured): for Windows Terminal's default-terminal hand-off it ends in
 * `explorer.exe`, and VS Code's main process owns all of its windows.
 *
 * One walk over the top-level windows (the same GetTopWindow + GetWindow chain as
 * `scanWindowsForPid`, and the same `MAX_WINDOWS_SCANNED` bound; the hidden pseudo console windows
 * are top-level too). The class is read only for the windows of the chain's processes.
 */
export function findTerminalWindow(api: TerminalWindowScanner, chain: readonly number[]): number {
  const rank = new Map(chain.map((pid, index) => [pid, index]))
  const pidOut: [number] = [0]
  let best: { rank: number; hwnd: number } | undefined
  let hwnd = Number(api.GetTopWindow(0))

  for (let scanned = 0; hwnd !== 0 && scanned < MAX_WINDOWS_SCANNED; scanned++) {
    // Reset first: for a window destroyed meanwhile the call fails and need not write the pid, and
    // the previous window's pid must not stand in for it.
    pidOut[0] = 0
    api.GetWindowThreadProcessId(hwnd, pidOut)
    const at = rank.get(pidOut[0])
    if (at !== undefined && (best === undefined || at < best.rank)) {
      const found = consoleTarget(api, hwnd)
      if (found !== undefined) {
        best = { rank: at, hwnd: found }
        if (at === 0) break
      }
    }
    hwnd = Number(api.GetWindow(hwnd, GW_HWNDNEXT))
  }
  return best?.hwnd ?? 0
}

/**
 * What a window of the chain decides: the window to bring forward, 0 for a pseudo console without an
 * owner (nothing to bring forward, see `findTerminalWindow`), or `undefined` if it does not decide.
 */
function consoleTarget(api: TerminalWindowScanner, hwnd: number): number | undefined {
  const name = api.className(hwnd)
  if (name === PSEUDO_CONSOLE_CLASS) return Number(api.GetWindow(hwnd, GW_OWNER))
  if (name === CLASSIC_CONSOLE_CLASS && api.IsWindowVisible(hwnd) !== 0) return hwnd
  return undefined
}

/** A window class name reader over `GetClassNameW` and one reused buffer. */
function classNameReader(api: User32): (hWnd: number) => string {
  const buffer = Buffer.alloc(CLASS_NAME_CHARS * 2)
  return (hWnd) => buffer.toString('utf16le', 0, api.GetClassNameW(hWnd, buffer, CLASS_NAME_CHARS) * 2)
}

/** The real scanner: user32 plus a class name reader. */
function terminalScanner(api: User32): TerminalWindowScanner {
  return { ...api, className: classNameReader(api) }
}

/** The real terminal window scanner, or `undefined` if the user32 bindings did not load. */
export function liveTerminalScanner(): TerminalWindowScanner | undefined {
  const api = loadUser32()
  return api === null ? undefined : terminalScanner(api)
}

/**
 * The window that shows the terminal of the process `pid`, or 0, from one process snapshot and one
 * window walk. Only reads, brings nothing forward.
 */
export function terminalWindowOf(pid: number): number {
  const scanner = liveTerminalScanner()
  if (scanner === undefined) return 0
  const tree = takeProcessTree()
  if (tree === undefined) return 0
  return findTerminalWindow(scanner, ancestorChain(tree, pid))
}

/**
 * The window that was in the foreground before the overlay took the focus, to give the focus back to
 * on Esc (`main/focus-return.ts`). With its process: a window handle can be reused by a later window,
 * and then the process tells them apart.
 */
export interface PreviousWindow {
  hwnd: number
  pid: number
}

/**
 * The classes of the shell's own windows: the desktop (`Progman`, the class of `GetShellWindow`, and
 * `WorkerW`, which holds the wallpaper and the icons) and the taskbars (`Shell_TrayWnd`, and
 * `Shell_SecondaryTrayWnd` on another display). Read-only check on Windows 11 (2026-11-19):
 * `GetShellWindow` has the class `Progman`, and `FindWindowW` finds a window of each. Giving the focus
 * back to one of them is nothing worth doing: after a click on the tray icon the taskbar is the
 * foreground window, not the one the user worked in.
 */
export const SHELL_WINDOW_CLASSES: ReadonlySet<string> = new Set([
  'Progman',
  'WorkerW',
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
])

/** The user32 subset reading the foreground window needs, so it can be tested with a fake. */
export interface ForegroundReader extends Pick<User32, 'GetForegroundWindow' | 'GetWindowThreadProcessId'> {
  className(hWnd: number): string
}

/**
 * The foreground window as one to give the focus back to later, or `undefined`: no foreground window
 * (0), or one of the shell's own (`SHELL_WINDOW_CLASSES`). Only reads.
 */
export function previousWindowOf(api: ForegroundReader): PreviousWindow | undefined {
  const hwnd = Number(api.GetForegroundWindow())
  if (hwnd === 0 || SHELL_WINDOW_CLASSES.has(api.className(hwnd))) return undefined
  const pidOut: [number] = [0]
  api.GetWindowThreadProcessId(hwnd, pidOut)
  return { hwnd, pid: pidOut[0] }
}

/** The user32 subset `canGiveBack` needs. */
export type GiveBackCheck = Pick<User32, 'IsWindow' | 'IsWindowVisible' | 'IsIconic' | 'GetWindowThreadProcessId'>

/**
 * True if the focus may go back to the window: it still exists, is visible and not minimised (a
 * window the user minimised meanwhile stays so), and still belongs to the same process (its handle
 * was not reused). Only reads.
 */
export function canGiveBack(api: GiveBackCheck, window: PreviousWindow): boolean {
  if (api.IsWindow(window.hwnd) === 0) return false
  if (api.IsWindowVisible(window.hwnd) === 0 || api.IsIconic(window.hwnd) !== 0) return false
  const pidOut: [number] = [0]
  api.GetWindowThreadProcessId(window.hwnd, pidOut)
  return pidOut[0] === window.pid
}

/** The foreground window now (`previousWindowOf`), or `undefined`, also without the user32 bindings. */
export function captureForeground(): PreviousWindow | undefined {
  const api = loadUser32()
  return api === null ? undefined : previousWindowOf({ ...api, className: classNameReader(api) })
}

/**
 * The foreground window with its process and title, for counting a finish as seen when its VS Code
 * tab is in front (`main/seen-elsewhere.ts`).
 */
export interface ForegroundTitle {
  hwnd: number
  pid: number
  title: string
}

/**
 * The title buffer in characters. VS Code's titles are far shorter; a longer title is cut by
 * `GetWindowTextW`, which loses only its end.
 */
const WINDOW_TITLE_CHARS = 512

/** The user32 subset reading the foreground window's title needs, so it can be tested with a fake. */
export type ForegroundTitleReader = Pick<User32, 'GetForegroundWindow' | 'GetWindowThreadProcessId' | 'GetWindowTextW'>

/**
 * The foreground window and its title, or `undefined`: no foreground window (0), or a window without
 * a title. Only reads. `GetWindowTextW` on another process's window reads the caption Windows keeps
 * for it and sends that window no message (the Win32 documentation of `GetWindowTextW`), so a hung
 * VS Code cannot block the main thread here.
 */
export function foregroundTitleOf(api: ForegroundTitleReader, buffer: Buffer): ForegroundTitle | undefined {
  const hwnd = Number(api.GetForegroundWindow())
  if (hwnd === 0) return undefined
  const title = windowTitleOf(api, hwnd, buffer)
  if (title === undefined) return undefined
  const pidOut: [number] = [0]
  api.GetWindowThreadProcessId(hwnd, pidOut)
  return { hwnd, pid: pidOut[0], title }
}

/**
 * A window's title, or `undefined` for none. Only reads, and sends the window no message (see
 * `foregroundTitleOf`). `buffer` caps it: its size in characters is passed, so a long title is cut.
 */
function windowTitleOf(api: Pick<User32, 'GetWindowTextW'>, hwnd: number, buffer: Buffer): string | undefined {
  const length = api.GetWindowTextW(hwnd, buffer, Math.floor(buffer.length / 2))
  return length <= 0 ? undefined : buffer.toString('utf16le', 0, length * 2)
}

/** The user32 subset `windowsShowing` needs, so it can be tested with a fake. */
export type WindowTitleScanner = WindowScanner & Pick<User32, 'GetWindowTextW'>

/**
 * The visible, titled windows of the process `pid` (`scanWindowsForPid`, every one of them) whose
 * title `shows` accepts. Only reads.
 */
export function windowsShowing(
  api: WindowTitleScanner,
  pid: number,
  buffer: Buffer,
  shows: (window: ForegroundTitle) => boolean,
): number[] {
  return scanWindowsForPid(api, pid, MAX_WINDOWS_SCANNED).filter((hwnd) => {
    const title = windowTitleOf(api, hwnd, buffer)
    return title !== undefined && shows({ hwnd, pid, title })
  })
}

/** One reused buffer: the poll reads every `main/seen-elsewhere.ts` `SEEN_POLL_MS`. */
let titleBuffer: Buffer | undefined

/** The foreground window and its title now (`foregroundTitleOf`), or `undefined`, also without the user32 bindings. */
export function readForegroundTitle(): ForegroundTitle | undefined {
  const api = loadUser32()
  if (api === null) return undefined
  titleBuffer ??= Buffer.alloc(WINDOW_TITLE_CHARS * 2)
  return foregroundTitleOf(api, titleBuffer)
}

/**
 * Gives the focus back to the window (`canGiveBack`), through `bringToFront`, the same path and the
 * same check of what came to the front as the jump. True if it is in the foreground then.
 */
export async function giveBackForeground(window: PreviousWindow): Promise<boolean> {
  const api = loadUser32()
  if (api === null || !canGiveBack(api, window)) return false
  return bringToFront(api, window.hwnd)
}

/** Brings up the window that shows the terminal of the session's process (`SessionView.pid`). */
async function focusByTerminal(pid: number): Promise<boolean> {
  const api = loadUser32()
  if (api === null) return false
  const hwnd = terminalWindowOf(pid)
  if (hwnd === 0) return false
  return bringToFront(api, hwnd)
}

/** True if `ancestor` is in the live ancestor chain of `pid` (`ancestorChain`), from one snapshot. */
function runsUnder(pid: number, ancestor: number): boolean {
  const tree = takeProcessTree()
  return tree !== undefined && ancestorChain(tree, pid).includes(ancestor)
}

/**
 * Characters cmd.exe interprets even inside quotes: `%` expands as an environment variable, and a
 * `"` would break the quoting itself. `&`, `^`, `|`, `<`, `>`, `(`, `)` are harmless inside quotes,
 * as a review measured empirically.
 */
const CMD_UNSAFE_IN_QUOTES = /[%"]/

/**
 * The start of an absolute Windows path: a drive (`X:\` or `X:/`) or a UNC share
 * (`\\server\share`). The `\\?\` and `\\.\` device namespaces are not shares; the `?` and `.`
 * excluded from the server name filter them out.
 */
const ABSOLUTE_WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/?.][^\\/]*\\[^\\/]+)/

/** True if the text contains a C0 or C1 control character, or DEL. */
function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.charCodeAt(0)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true
  }
  return false
}

/**
 * True if the folder can safely be passed to the `code` CLI through a cmd.exe shell.
 *
 * The folder comes from the registry or from an `ide/*.lock` file, where only its type is checked.
 * A value starting with `-` would reach `code` as an option even after quoting (for example
 * `--install-extension=...`), so only an absolute path is allowed, which never starts with `-`. A
 * control character (a line break, for example) never occurs in a real folder name, but can mean
 * something else on the cmd.exe command line.
 */
export function isSafeForCli(folder: string): boolean {
  if (folder.startsWith('-')) return false
  if (!ABSOLUTE_WINDOWS_PATH.test(folder)) return false
  if (hasControlCharacter(folder)) return false
  return !CMD_UNSAFE_IN_QUOTES.test(folder)
}

/**
 * Quotes a folder so that the Windows CRT argv parser returns exactly that folder.
 *
 * The CRT treats the backslashes before a closing quote as escapes: N backslashes and a `"` give
 * N/2 backslashes, and with an odd N the `"` is taken literally too. With plain quoting a `C:\`
 * workspace would therefore arrive as `C:"`, a `\\server\share\` would lose its closing quote, and
 * a `double\\` would lose a backslash, so drive-root and share-root workspaces would silently get a
 * wrong path. Measured, not assumed: plain quoting broke the path in 4 cases out of 7.
 *
 * Doubling the trailing run of backslashes compensates for this. Elsewhere a backslash is literal,
 * and a `"` cannot occur in the folder because `isSafeForCli` excludes it.
 */
export function quoteForCli(folder: string): string {
  return `"${folder.replace(/(\\+)$/, '$1$1')}"`
}

/**
 * The command that brings the folder up in VSCode.
 *
 * Deliberately without `-r`. `-r` opens the folder in the most recently active window: if the
 * folder is open nowhere, it replaces that window's workspace and reloads it, together with the
 * Claude Code sessions running in it. Without `-r` the window of an already open folder still comes
 * up, and a folder that is not open gets a new window and takes no existing window away.
 */
export function codeCliCommand(folder: string): string {
  return `code ${quoteForCli(folder)}`
}

/**
 * The run options of the `code` CLI. Without a timeout a stuck `code.cmd` (an update, a stalled
 * single-instance handshake) would never complete the `session:focus` request, and the overlay
 * would stay up.
 */
export const CLI_EXEC_OPTIONS = { windowsHide: true, timeout: 10_000 } as const satisfies ExecOptions

function focusByCli(folder: string): Promise<boolean> {
  // With such a folder name it does not even try: expanding `%` would silently open a DIFFERENT
  // path. A missed focus is better than a wrong one.
  if (!isSafeForCli(folder)) return Promise.resolve(false)

  // On Windows `code` is `code.cmd`, hence the shell. The whole command is passed as a single
  // string, and `quoteForCli` does the quoting, in one place and tested.
  return new Promise((resolve) => {
    exec(codeCliCommand(folder), CLI_EXEC_OPTIONS, (error) => {
      resolve(error === null)
    })
  })
}

/**
 * Which path brought the window up. The tab focus needs this, not a bare "it worked":
 * - `pid`: the fast path, and the window that came to the front was checked (`bringToFront`);
 * - `tab`: the process has several windows, and exactly one of their titles showed the session's
 *   tab (`byShownTab`); that window came up and was checked (`bringToFront`). The tab is in front
 *   already, so no tab focus URI is needed (`tabFocusUri`);
 * - `workspace`: the `code` CLI got the lock file's folder, and VSCode resolved the window itself;
 * - `cwd`: the `code` CLI got the session's cwd because the folder is unknown. If the cwd is open
 *   nowhere, this opened a BRAND NEW window, so it is unknown whether the session's window is in
 *   front;
 * - `terminal`: the window showing a terminal session's console came up (`findTerminalWindow`) and
 *   was checked (`bringToFront`). Only the window: Windows Terminal stays on its current tab, VS Code
 *   does not open its terminal panel;
 * - `failed`: no path succeeded.
 */
export type FocusOutcome = 'pid' | 'tab' | 'workspace' | 'cwd' | 'terminal' | 'failed'

/** The focus steps, so the order in `focusWith` can be tested without bringing up a window. */
export interface FocusSteps {
  byPid(pid: number): Promise<boolean>
  /** By the one window of the VS Code process whose title shows the session's tab (`focusByShownTab`). */
  byShownTab(pid: number): Promise<boolean>
  byCli(folder: string): Promise<boolean>
  /** By the session's own process (`SessionView.pid`), up to the window showing its terminal. */
  byTerminal(pid: number): Promise<boolean>
  /** True if `ancestor` is a live ancestor of the process `pid` (`ancestorChain`). Only reads. */
  runsUnder(pid: number, ancestor: number): boolean
}

/**
 * The decision logic of `focusSessionWindow`, with injected steps.
 *
 * A session whose `entrypoint` is known and is not the VSCode extension's (a terminal or SDK
 * session) goes the terminal way first: from its own process up to the window that shows its
 * console. Not the `windowPid` fast path first: the daemon gives a session the lock of any VS Code
 * window whose workspace contains its cwd (core `liveness.ts` `resolveLiveSessions`), wherever the
 * session runs. For a CLI in Windows Terminal inside an open workspace that window is the wrong one,
 * and for a CLI in VS Code's integrated terminal the pseudo console's owner is already the right
 * window (measured, `docs/design.md` "Mapping to terminal windows").
 *
 * If the terminal way finds nothing, such a session takes the VS Code way below only when the lock's
 * process is a live ancestor of the session's own process (`runsUnder`): then the session really
 * runs under that VS Code, for example a `claude -p` started by an extension session's tool. A CLI in
 * Windows Terminal does not have the VS Code process in its chain (measured, the same section), so it
 * does not get that window. Without such an ancestor it goes no further: the session has no VSCode
 * window of its own, and `code <folder>` would only open a new one.
 *
 * Every other session (the extension's, or an unknown `entrypoint`): first by the pid known from the
 * lock file, because that is fast and its result is checked. But only if that pid has exactly one
 * window (see `findMainWindow`: a VSCode main process can own several windows, and then the pid does
 * not identify a window). With several windows, the one whose title shows the session's tab
 * (`byShownTab`): measured on 2026-11-21, the owner's 11 VS Code windows all have one pid, so every
 * jump went to the `code` CLI, and the tab was in front 1.13 to 1.29 s after Enter (51 of 56 jumps;
 * `code --version` alone takes about 0.5 s). The title decides only when exactly one window shows
 * the tab, and the tab is shown by the user's `window.title`, which may not name the active editor at
 * all; then this step finds nothing. Whenever these fail, the `code` CLI decides by the folder.
 */
export async function focusWith(view: SessionView, steps: FocusSteps): Promise<FocusOutcome> {
  if (view.entrypoint !== undefined && view.entrypoint !== VSCODE_ENTRYPOINT) {
    if (view.pid === undefined) return 'failed'
    if (await steps.byTerminal(view.pid)) return 'terminal'
    if (view.windowPid === undefined || !steps.runsUnder(view.pid, view.windowPid)) return 'failed'
  }
  return focusVSCodeWindow(view, steps)
}

/**
 * The VS Code way of `focusWith`: the lock's pid, then the one window of that process whose title
 * shows the session's tab, then the `code` CLI with the folder, else the cwd.
 */
async function focusVSCodeWindow(view: SessionView, steps: FocusSteps): Promise<FocusOutcome> {
  if (view.windowPid !== undefined) {
    if (await steps.byPid(view.windowPid)) return 'pid'
    if (await steps.byShownTab(view.windowPid)) return 'tab'
  }
  if (view.workspaceFolder !== undefined) {
    return (await steps.byCli(view.workspaceFolder)) ? 'workspace' : 'failed'
  }
  return (await steps.byCli(view.cwd)) ? 'cwd' : 'failed'
}

/**
 * Brings the session's window to the front and says by which path (see `FocusOutcome`). `showsTab`
 * tells whether a window's title shows the session's tab (`byShownTab`).
 */
export function focusSessionWindow(view: SessionView, showsTab: (window: ForegroundTitle) => boolean): Promise<FocusOutcome> {
  return focusWith(view, {
    byPid: focusByPid,
    byShownTab: (pid) => focusByShownTab(pid, showsTab),
    byCli: focusByCli,
    byTerminal: focusByTerminal,
    runsUnder,
  })
}

/**
 * The wait between bringing up the window and sending the tab focus URI. The URI goes to the
 * topmost, most recently active VSCode window (measured live, 2026-10-21): during the wait VSCode
 * processes the focus change and records the session's window as the last active one. Without it
 * the URI could still reach the previous window, which would open a new tab. Short, because the
 * user is waiting for it.
 */
export const TAB_FOCUS_SETTLE_MS = 200

/** A canonical UUID (8-4-4-4-12 hex). Claude Code session ids have this form. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The Claude Code extension URI that brings the session's existing tab forward, or `undefined` if
 * it is not safe to send. A pure function: the caller only sends what it gets.
 *
 * The extension handles the URI in the topmost VSCode window, and if the session is not in it, it
 * opens a NEW tab for it. That must never happen, so it is sent only if ALL of these hold:
 * - the window came up and is known to be the session's: the `pid` path checked the window that
 *   came to the front, and on the `workspace` path VSCode resolved it itself from the lock file's
 *   folder. The `cwd` path is not enough: `code <cwd>` may have opened a new window, and there the
 *   URI would open a second copy of the running session. With `failed` the topmost window can be
 *   any window. Nor `terminal`: the window is a terminal's, where the extension has no tab of the
 *   session (and such a session's `entrypoint` fails the extension check below anyway). Nor `tab`:
 *   that window's title shows the session's tab already, so the URI would change nothing, and VS
 *   Code would only take the focus from an overlay opened again in the meantime;
 * - the session's window is known (`windowPid` or `workspaceFolder`), regardless of the outcome
 *   too, so that a contradictory outcome cannot open a tab either;
 * - the session runs in the VSCode extension: for a CLI or terminal session the extension would
 *   open a new tab;
 * - the id is a UUID: unchecked text never goes into a URL opened with `openExternal`;
 * - the setting is on;
 * - the session has no pending file-write request (the `edit` kind, whether held or released). In
 *   that case VSCode shows the proposed change in a split diff tab and the native prompt is open
 *   too; the URI would switch away from the diff, which the user wants to look at, to the chat tab
 *   (live test, 2026-10-22). Then only the window comes up.
 */
export function tabFocusUri(
  view: SessionView,
  outcome: FocusOutcome,
  enabled: boolean,
  decisions: readonly Pick<PermissionRequestInfo, 'sessionId' | 'kind'>[],
): string | undefined {
  if (!enabled) return undefined
  if (decisions.some((d) => d.sessionId === view.sessionId && d.kind === 'edit')) return undefined
  if (outcome !== 'pid' && outcome !== 'workspace') return undefined
  if (view.windowPid === undefined && view.workspaceFolder === undefined) return undefined
  if (view.entrypoint !== VSCODE_ENTRYPOINT) return undefined
  if (!UUID.test(view.sessionId)) return undefined
  return `vscode://anthropic.claude-code/open?session=${encodeURIComponent(view.sessionId)}`
}
