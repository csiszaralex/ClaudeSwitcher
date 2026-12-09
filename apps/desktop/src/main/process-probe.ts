import { createRequire } from 'node:module'
import { PROBE_TTL_MS, createSnapshotProbe, epochMsToFileTime, type ProcessProbe, type ProcessSnapshot } from '@claudeswitcher/core'

// Not named `require`: in the module wrapper of the CJS bundle `require` already exists as a
// parameter, and a `const` of the same name would clash with it.
const requireNative = createRequire(import.meta.url)

const TH32CS_SNAPPROCESS = 0x2
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const PROCESS_TERMINATE = 0x1
/** The exit code a stopped process gets (`TerminateProcess`); any non-zero code tells a failure. */
const STOPPED_EXIT_CODE = 1
const INVALID_HANDLE_VALUE = -1
const MAX_PATH = 260
/** The size of `PROCESSENTRY32W` on x64: 9 scalar fields (one an 8-byte ULONG_PTR) + 260 WCHARs. */
const PROCESSENTRY32W_SIZE_X64 = 568

/**
 * Upper bound on the processes walked. A desktop machine runs a few hundred processes; the bound
 * keeps an unexpectedly behaving `Process32NextW` from sending the process that walks the list into
 * an endless loop: the main process for the jump (`takeProcessTree`), which would freeze the UI, or
 * the daemon host for the probe (`createNativeProcessProbe`), which would hold up every session hook.
 */
const MAX_PROCESSES = 100_000

/** The fields of `PROCESSENTRY32W`, as koffi converts between the JS object and the struct both ways. */
interface ProcessEntry32 {
  dwSize: number
  cntUsage: number
  th32ProcessID: number
  th32DefaultHeapID: number | bigint
  th32ModuleID: number
  cntThreads: number
  th32ParentProcessID: number
  pcPriClassBase: number
  dwFlags: number
  szExeFile: string
}

export interface FileTime {
  dwLowDateTime: number
  dwHighDateTime: number
}

/** The kernel32 calls this module makes; exported as a type so `terminateIfCreated` can be tested with a fake. */
export interface Kernel32 {
  /** `koffi.sizeof(PROCESSENTRY32W)`: it goes into `dwSize`; without it Process32FirstW fails. */
  entrySize: number
  // In koffi a HANDLE (`intptr`) return value can be a `number` or a `bigint` at run time.
  CreateToolhelp32Snapshot(flags: number, pid: number): number | bigint
  Process32FirstW(snapshot: number, entry: ProcessEntry32): number
  Process32NextW(snapshot: number, entry: ProcessEntry32): number
  OpenProcess(access: number, inherit: number, pid: number): number | bigint
  GetProcessTimes(process: number, creation: FileTime, exit: FileTime, kernel: FileTime, user: FileTime): number
  TerminateProcess(process: number, exitCode: number): number
  CloseHandle(handle: number): number
}

/** `undefined`: not tried yet. `null`: loading failed. */
let kernel32: Kernel32 | null | undefined

/**
 * Loads the kernel32 bindings lazily and swallows an error, for the same reason `focus-window.ts`
 * does with user32 (`loadUser32`): a module-level koffi error would throw before the startup error
 * dialog is wired up. With an unavailable native module the caller falls back to the PowerShell
 * probe; this is logged once, because the result is remembered.
 *
 * The structs are anonymous: koffi registers type names per process, and a reloaded module (a
 * test, HMR) could not define a named struct a second time.
 */
function loadKernel32(): Kernel32 | null {
  if (kernel32 !== undefined) return kernel32
  try {
    const koffi = requireNative('koffi') as typeof import('koffi')
    const lib = koffi.load('kernel32.dll')
    const entryType = koffi.struct({
      dwSize: 'uint32',
      cntUsage: 'uint32',
      th32ProcessID: 'uint32',
      th32DefaultHeapID: 'uintptr',
      th32ModuleID: 'uint32',
      cntThreads: 'uint32',
      th32ParentProcessID: 'uint32',
      pcPriClassBase: 'int32',
      dwFlags: 'uint32',
      szExeFile: koffi.array('char16_t', MAX_PATH, 'String'),
    })
    const entrySize = koffi.sizeof(entryType)
    if (process.arch === 'x64' && entrySize !== PROCESSENTRY32W_SIZE_X64) {
      throw new Error(`unexpected PROCESSENTRY32W size ${String(entrySize)}`)
    }
    const fileTime = koffi.struct({ dwLowDateTime: 'uint32', dwHighDateTime: 'uint32' })
    const entryPtr = koffi.inout(koffi.pointer(entryType))
    const fileTimeOut = koffi.out(koffi.pointer(fileTime))
    kernel32 = {
      entrySize,
      CreateToolhelp32Snapshot: lib.func('CreateToolhelp32Snapshot', 'intptr', ['uint32', 'uint32']),
      Process32FirstW: lib.func('Process32FirstW', 'int', ['intptr', entryPtr]),
      Process32NextW: lib.func('Process32NextW', 'int', ['intptr', entryPtr]),
      // A Win32 BOOL is a 4-byte int, not the 1-byte C bool.
      OpenProcess: lib.func('OpenProcess', 'intptr', ['uint32', 'int', 'uint32']),
      GetProcessTimes: lib.func('GetProcessTimes', 'int', ['intptr', fileTimeOut, fileTimeOut, fileTimeOut, fileTimeOut]),
      TerminateProcess: lib.func('TerminateProcess', 'int', ['intptr', 'uint32']),
      CloseHandle: lib.func('CloseHandle', 'int', ['intptr']),
    }
  } catch (error) {
    console.error('[probe] kernel32 bindings unavailable; falling back to the PowerShell probe', error)
    kernel32 = null
  }
  return kernel32
}

/**
 * The `Name` column of `Get-Process` from the exe name: without the `.exe` extension, keeping the
 * case (`Code.exe` → `Code`, `Code - Insiders.exe` → `Code - Insiders`). .NET does not cut any other
 * extension either, and the system processes (`Registry`, `System`) have none.
 */
export function imageNameFromExe(exe: string): string {
  return exe.replace(/\.exe$/i, '')
}

/**
 * The decimal string from the two 32-bit halves of a FILETIME: the same value
 * `StartTime.ToFileTime()` gave and the session file's `procStart` stores. The 64-bit value does
 * not fit exactly in a `number`, so it is put together with BigInt; the halves are taken as
 * unsigned.
 */
export function fileTimeToDecimal(low: number, high: number): string {
  return ((BigInt(high >>> 0) << 32n) | BigInt(low >>> 0)).toString()
}

/** A process from the Toolhelp32 list. */
export interface ProcessListEntry {
  pid: number
  image: string
  /**
   * `th32ParentProcessID`: the pid of the process that created it, recorded at its creation. That
   * parent may have exited since, and its pid may belong to an unrelated, later process now.
   */
  parentPid: number
}

/** A list entry from the relevant fields of the struct, or `undefined` if it has no name. */
export function entryFromStruct(
  raw: Pick<ProcessEntry32, 'th32ProcessID' | 'th32ParentProcessID' | 'szExeFile'>,
): ProcessListEntry | undefined {
  const nul = raw.szExeFile.indexOf('\0')
  const exe = nul === -1 ? raw.szExeFile : raw.szExeFile.slice(0, nul)
  if (exe === '') return undefined
  return { pid: raw.th32ProcessID, image: imageNameFromExe(exe), parentPid: raw.th32ParentProcessID }
}

/**
 * A snapshot from a process list. The start time is queried lazily, only for the pids actually
 * asked about (a scan asks about 20 to 30 pids, not all ~650), and at most once per pid: a failed
 * query is remembered too. A pid not on the list is not queried: it is dead, whatever might run on
 * that pid now.
 */
export function snapshotFromEntries(
  entries: readonly ProcessListEntry[],
  queryStart: (pid: number) => string | undefined,
): ProcessSnapshot {
  const images = new Map(entries.map((entry) => [entry.pid, entry.image]))
  /** `null`: queried, and it failed. */
  const starts = new Map<number, string | null>()
  return {
    size: images.size,
    imageName: (pid) => images.get(pid),
    startFileTime(pid) {
      if (!images.has(pid)) return undefined
      const cached = starts.get(pid)
      if (cached !== undefined) return cached ?? undefined
      const start = queryStart(pid)
      starts.set(pid, start ?? null)
      return start
    },
  }
}

/** The parent links of a process list, for walking up from a process to its ancestors. */
export interface ProcessTree {
  /** The recorded parent pid (see `ProcessListEntry.parentPid`), or `undefined` if the pid is not listed. */
  parentOf(pid: number): number | undefined
  /** As `ProcessSnapshot.startFileTime`: it tells a live parent from a later process on a reused pid. */
  startFileTime(pid: number): string | undefined
}

/** A process tree from a process list; the start times come from `snapshotFromEntries`. */
export function treeFromEntries(
  entries: readonly ProcessListEntry[],
  queryStart: (pid: number) => string | undefined,
): ProcessTree {
  const parents = new Map(entries.map((entry) => [entry.pid, entry.parentPid]))
  const snapshot = snapshotFromEntries(entries, queryStart)
  return {
    parentOf: (pid) => parents.get(pid),
    startFileTime: (pid) => snapshot.startFileTime(pid),
  }
}

function emptyEntry(size: number): ProcessEntry32 {
  return {
    dwSize: size,
    cntUsage: 0,
    th32ProcessID: 0,
    th32DefaultHeapID: 0,
    th32ModuleID: 0,
    cntThreads: 0,
    th32ParentProcessID: 0,
    pcPriClassBase: 0,
    dwFlags: 0,
    szExeFile: '',
  }
}

function listProcesses(api: Kernel32): ProcessListEntry[] {
  const handle = Number(api.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0))
  if (handle === INVALID_HANDLE_VALUE || handle === 0) throw new Error('CreateToolhelp32Snapshot failed')
  try {
    const entry = emptyEntry(api.entrySize)
    const found: ProcessListEntry[] = []
    let more = api.Process32FirstW(handle, entry)
    for (let n = 0; more !== 0 && n < MAX_PROCESSES; n++) {
      const mapped = entryFromStruct(entry)
      if (mapped !== undefined) found.push(mapped)
      more = api.Process32NextW(handle, entry)
    }
    return found
  } finally {
    api.CloseHandle(handle)
  }
}

/**
 * The process's creation FILETIME, or `undefined` if it cannot be queried: access denied (another
 * user or a protected process), or the process exited meanwhile. The registry's sessions are
 * `claude` processes of the current user, and for them it succeeds.
 */
function queryStartTime(api: Kernel32, pid: number): string | undefined {
  const handle = Number(api.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid))
  if (handle === 0) return undefined
  try {
    return creationOfHandle(api, handle)
  } finally {
    api.CloseHandle(handle)
  }
}

/** The creation FILETIME of an open process handle, or `undefined` if `GetProcessTimes` fails. */
function creationOfHandle(api: Kernel32, handle: number): string | undefined {
  const creation: FileTime = { dwLowDateTime: 0, dwHighDateTime: 0 }
  const exit: FileTime = { dwLowDateTime: 0, dwHighDateTime: 0 }
  const kernel: FileTime = { dwLowDateTime: 0, dwHighDateTime: 0 }
  const user: FileTime = { dwLowDateTime: 0, dwHighDateTime: 0 }
  if (api.GetProcessTimes(handle, creation, exit, kernel, user) === 0) return undefined
  return fileTimeToDecimal(creation.dwLowDateTime, creation.dwHighDateTime)
}

/**
 * What one stop of one process gave. `stopped`: `TerminateProcess` succeeded; `changed`: the pid
 * now belongs to a process created at another time, so the recorded one is gone and nothing was
 * done; `unopened`: the process could not be opened (it is gone, or access is denied); `failed`:
 * it was opened, but reading its creation time or stopping it failed.
 */
export type TerminateOutcome = 'stopped' | 'changed' | 'unopened' | 'failed'

/** The kernel calls a tree stop makes, injected so its rules can be tested without touching a process. */
export interface TerminateKernel {
  /** One Toolhelp32 process list; throws when it cannot be taken. */
  list(): readonly ProcessListEntry[]
  /** The clock as a FILETIME, read right after `list` returns: no listed process was created later. */
  now(): bigint
  /** The process's creation FILETIME, or `undefined` when it cannot be read. */
  creationOf(pid: number): bigint | undefined
  /**
   * Stops the process only if it is still the one created at `created`: one handle is opened, its
   * creation time read and compared, and only then is it terminated, so a pid reused in between is
   * never hit (an open handle keeps its process's pid from being reused).
   */
  terminate(pid: number, created: bigint): TerminateOutcome
}

/**
 * What a tree stop did. `stopped`: `processes` of the tree are stopped or already gone,
 * `rootStopped` tells whether the root is among them, `rootCreated` is its creation FILETIME;
 * `changed`: the root is not listed, its creation time cannot be read or is not the expected one,
 * and nothing was stopped; `spared`: the tree holds a pid that must not be stopped, and nothing was
 * stopped; `unavailable`: the process list could not be taken (or the kernel32 bindings could not
 * be loaded), and nothing was stopped.
 */
export type TreeStop =
  | { kind: 'stopped'; processes: number; rootStopped: boolean; rootCreated: bigint }
  | { kind: 'changed' }
  | { kind: 'spared' }
  | { kind: 'unavailable' }

/** A process of the tree to stop, with the creation time it had when the tree was walked. */
interface TreeMember {
  pid: number
  created: bigint
}

/**
 * Stops a process tree (design docs/superpowers/specs/2026-12-09-background-tasks-design.md §7.3),
 * every step able only to refuse:
 *
 * 1. One process list, and the clock right after it (`now`). The root must be on the list, and its
 *    creation time must satisfy `rootMatches` (the caller's record of the process it means), else
 *    nothing is stopped (`changed`).
 * 2. Its descendants by recorded parent pid, keeping a child only when it was created strictly
 *    after its parent and not after the list: a child of a parent that died, whose pid a later
 *    process took, is older than that later process and stays out, with its own subtree; a listed
 *    child that exited before its creation time was read, its pid taken by a new process, gives a
 *    time later than the list and stays out too. A child whose creation time cannot be read stays
 *    out as well.
 * 3. A tree holding a pid of `spare` (this app's own process) stops nothing (`spared`).
 * 4. The whole tree is stopped top-down, in the walk's breadth-first order (the root, its children,
 *    theirs), also when the root could not be stopped: every process is stopped before any of its
 *    children, so no process already stopped can start a new one (a loop, a supervisor). A member
 *    can still start a child between the list and its own stop; that child is not a member and is
 *    not stopped. Each by `terminate` with the creation time recorded in step 2. A member whose pid
 *    changed hands counts as gone. A member that could not be opened or stopped counts as gone only
 *    if a second list no longer has its pid. A descendant whose parent exited before the walk is not
 *    reachable by parent pid and is not stopped.
 */
export function stopTreeWith(
  kernel: TerminateKernel,
  rootPid: number,
  rootMatches: (created: bigint) => boolean,
  spare: ReadonlySet<number>,
): TreeStop {
  let entries: readonly ProcessListEntry[]
  let listedAt: bigint
  try {
    entries = kernel.list()
    listedAt = kernel.now()
  } catch (error) {
    console.error('[probe] process list unavailable for a stop', error)
    return { kind: 'unavailable' }
  }
  const creationOf = (pid: number): bigint | undefined => {
    try {
      return kernel.creationOf(pid)
    } catch {
      return undefined
    }
  }
  if (!entries.some((entry) => entry.pid === rootPid)) return { kind: 'changed' }
  const rootCreated = creationOf(rootPid)
  if (rootCreated === undefined || !rootMatches(rootCreated)) return { kind: 'changed' }

  const children = new Map<number, number[]>()
  for (const entry of entries) {
    const list = children.get(entry.parentPid) ?? []
    list.push(entry.pid)
    children.set(entry.parentPid, list)
  }
  const members: TreeMember[] = [{ pid: rootPid, created: rootCreated }]
  const seen = new Set([rootPid])
  for (let i = 0; i < members.length && members.length < MAX_PROCESSES; i++) {
    const parent = members[i]
    if (parent === undefined) break
    for (const pid of children.get(parent.pid) ?? []) {
      if (seen.has(pid)) continue
      const created = creationOf(pid)
      if (created === undefined || created <= parent.created || created > listedAt) continue
      seen.add(pid)
      members.push({ pid, created })
    }
  }
  if (members.some((member) => spare.has(member.pid))) return { kind: 'spared' }

  const gone = new Set<number>()
  const unresolved: number[] = []
  // Top-down, in the walk's own breadth-first order: every process before any of its children.
  for (const member of members) {
    let outcome: TerminateOutcome
    try {
      outcome = kernel.terminate(member.pid, member.created)
    } catch (error) {
      console.error(`[probe] could not stop process ${String(member.pid)}`, error)
      outcome = 'failed'
    }
    if (outcome === 'stopped' || outcome === 'changed') gone.add(member.pid)
    else unresolved.push(member.pid)
  }
  if (unresolved.length > 0) {
    try {
      const listed = new Set(kernel.list().map((entry) => entry.pid))
      for (const pid of unresolved) if (!listed.has(pid)) gone.add(pid)
    } catch (error) {
      console.error('[probe] process list unavailable after a stop', error)
    }
  }
  return { kind: 'stopped', processes: gone.size, rootStopped: gone.has(rootPid), rootCreated }
}

/**
 * `TerminateKernel.terminate` on the kernel32 calls: one handle for the creation check and the stop.
 * Exported for its tests, which pass a fake `Kernel32`.
 */
export function terminateIfCreated(api: Kernel32, pid: number, created: bigint): TerminateOutcome {
  const handle = Number(api.OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid))
  if (handle === 0) return 'unopened'
  try {
    const now = creationOfHandle(api, handle)
    if (now === undefined) return 'failed'
    if (BigInt(now) !== created) return 'changed'
    return api.TerminateProcess(handle, STOPPED_EXIT_CODE) === 0 ? 'failed' : 'stopped'
  } finally {
    api.CloseHandle(handle)
  }
}

/**
 * Stops a process tree with the real kernel (`stopTreeWith`), from the main process, only after
 * the user confirmed it (`task-stop.ts`). `unavailable` when the kernel32 bindings cannot be loaded.
 * Synchronous: one Toolhelp32 snapshot (about 15 ms, see `createNativeProcessProbe`), a second one
 * only after a failure, and a few calls per process.
 */
export function stopProcessTree(rootPid: number, rootMatches: (created: bigint) => boolean, spare: ReadonlySet<number>): TreeStop {
  const api = loadKernel32()
  if (api === null) return { kind: 'unavailable' }
  return stopTreeWith(
    {
      list: () => listProcesses(api),
      now: () => epochMsToFileTime(Date.now()),
      creationOf: (pid) => {
        const start = queryStartTime(api, pid)
        return start === undefined ? undefined : BigInt(start)
      },
      terminate: (pid, created) => terminateIfCreated(api, pid, created),
    },
    rootPid,
    rootMatches,
    spare,
  )
}

function snapshotWith(api: Kernel32): ProcessSnapshot {
  return snapshotFromEntries(listProcesses(api), (pid) => queryStartTime(api, pid))
}

/**
 * A native snapshot now, or `undefined` if the kernel32 bindings cannot be loaded. Throws on an
 * error. The probe uses the same snapshot; this is exported separately so the measurement and the
 * live test can see it directly.
 */
export function takeNativeSnapshot(): ProcessSnapshot | undefined {
  const api = loadKernel32()
  return api === null ? undefined : snapshotWith(api)
}

/**
 * The process tree now, from one Toolhelp32 snapshot, or `undefined` if the kernel32 bindings cannot
 * be loaded or the snapshot fails. The jump to a terminal session takes one per request
 * (`focus-window.ts` `terminalWindowOf`). A failed snapshot is logged and gives `undefined`: a jump
 * that cannot see the tree only fails, it must not throw into the IPC handler.
 */
export function takeProcessTree(): ProcessTree | undefined {
  const api = loadKernel32()
  if (api === null) return undefined
  try {
    return treeFromEntries(listProcesses(api), (pid) => queryStartTime(api, pid))
  } catch (error) {
    console.error('[probe] process tree unavailable', error)
    return undefined
  }
}

/**
 * The native Windows process probe, or `undefined` if the kernel32 bindings cannot be loaded: then
 * the caller falls back to the core PowerShell probe.
 *
 * `refresh()` takes the list on the main thread, without PowerShell. Measured at ~15 ms for ~680
 * processes (2026-10-22), almost all of it the `CreateToolhelp32Snapshot` kernel call itself (a raw
 * Buffer-based walk took the same), and querying the 20 to 30 start times took ~0.3 ms. That is
 * negligible next to the earlier 330 ms to 10 s of blocking, but not zero, so the TTL stays at the
 * old 2 s: the scans that the poll and the lifecycle hooks start often do not ask more often either.
 */
export function createNativeProcessProbe(ttlMs = PROBE_TTL_MS): ProcessProbe | undefined {
  const api = loadKernel32()
  if (api === null) return undefined
  return createSnapshotProbe(() => Promise.resolve(snapshotWith(api)), { ttlMs })
}
