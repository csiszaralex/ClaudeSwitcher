import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  createNativeProcessProbe,
  entryFromStruct,
  fileTimeToDecimal,
  imageNameFromExe,
  snapshotFromEntries,
  stopTreeWith,
  takeNativeSnapshot,
  takeProcessTree,
  terminateIfCreated,
  treeFromEntries,
  type FileTime,
  type Kernel32,
  type ProcessListEntry,
  type TerminateKernel,
  type TerminateOutcome,
} from './process-probe.js'

const onWindows = process.platform === 'win32'

describe('imageNameFromExe', () => {
  it('drops the .exe extension, like the Get-Process Name column', () => {
    expect(imageNameFromExe('Code.exe')).toBe('Code')
    expect(imageNameFromExe('node.exe')).toBe('node')
    expect(imageNameFromExe('claude.exe')).toBe('claude')
  })

  it('keeps spaces and inner dots', () => {
    expect(imageNameFromExe('Code - Insiders.exe')).toBe('Code - Insiders')
    expect(imageNameFromExe('my.tool.exe')).toBe('my.tool')
  })

  it('drops the extension case-insensitively, keeping the name as written', () => {
    expect(imageNameFromExe('NOTEPAD.EXE')).toBe('NOTEPAD')
  })

  it('leaves names without an .exe extension alone', () => {
    // The system processes (Registry, System, Memory Compression) have no extension.
    expect(imageNameFromExe('Registry')).toBe('Registry')
    expect(imageNameFromExe('Memory Compression')).toBe('Memory Compression')
    expect(imageNameFromExe('setup.com')).toBe('setup.com')
  })
})

describe('fileTimeToDecimal', () => {
  it('joins the two 32-bit halves into the decimal FILETIME string', () => {
    expect(fileTimeToDecimal(2_309_737_967, 30_000_000)).toBe('128849021189737967')
  })

  it('treats the low half as unsigned', () => {
    expect(fileTimeToDecimal(0xffff_ffff, 0)).toBe('4294967295')
    expect(fileTimeToDecimal(-1, 0)).toBe('4294967295')
  })

  it('gives 0 for an empty FILETIME', () => {
    expect(fileTimeToDecimal(0, 0)).toBe('0')
  })
})

describe('entryFromStruct', () => {
  it('maps the pid, the exe name to the image name, and the parent pid', () => {
    expect(entryFromStruct({ th32ProcessID: 1234, th32ParentProcessID: 1200, szExeFile: 'claude.exe' })).toEqual({
      pid: 1234,
      image: 'claude',
      parentPid: 1200,
    })
  })

  it('cuts the exe name at the first NUL', () => {
    expect(entryFromStruct({ th32ProcessID: 7, th32ParentProcessID: 4, szExeFile: 'Code.exe\0\0garbage' })).toEqual({ pid: 7, image: 'Code', parentPid: 4 })
  })

  it('rejects an entry with no name', () => {
    expect(entryFromStruct({ th32ProcessID: 7, th32ParentProcessID: 4, szExeFile: '' })).toBeUndefined()
  })
})

describe('snapshotFromEntries', () => {
  const entries = [
    { pid: 100, image: 'claude', parentPid: 90 },
    { pid: 900, image: 'Code', parentPid: 4 },
  ]

  it('answers image names from the list', () => {
    const snapshot = snapshotFromEntries(entries, () => undefined)
    expect(snapshot.size).toBe(2)
    expect(snapshot.imageName(900)).toBe('Code')
    expect(snapshot.imageName(5)).toBeUndefined()
  })

  it('queries a start time lazily, at most once per pid, including failures', () => {
    const query = vi.fn((pid: number) => (pid === 100 ? '133' : undefined))
    const snapshot = snapshotFromEntries(entries, query)
    expect(query).not.toHaveBeenCalled()
    expect(snapshot.startFileTime(100)).toBe('133')
    expect(snapshot.startFileTime(100)).toBe('133')
    expect(snapshot.startFileTime(900)).toBeUndefined()
    expect(snapshot.startFileTime(900)).toBeUndefined()
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('never queries a pid that is not in the list', () => {
    const query = vi.fn(() => '1')
    const snapshot = snapshotFromEntries(entries, query)
    expect(snapshot.startFileTime(5)).toBeUndefined()
    expect(query).not.toHaveBeenCalled()
  })
})

describe('treeFromEntries', () => {
  const entries = [
    { pid: 100, image: 'claude', parentPid: 90 },
    { pid: 90, image: 'pwsh', parentPid: 4 },
  ]

  it('answers the recorded parent of a listed pid, and nothing for an unlisted one', () => {
    const tree = treeFromEntries(entries, () => undefined)
    expect(tree.parentOf(100)).toBe(90)
    expect(tree.parentOf(90)).toBe(4)
    expect(tree.parentOf(4)).toBeUndefined()
  })

  it('queries start times lazily, once per listed pid', () => {
    const query = vi.fn((pid: number) => String(pid))
    const tree = treeFromEntries(entries, query)
    expect(query).not.toHaveBeenCalled()
    expect(tree.startFileTime(90)).toBe('90')
    expect(tree.startFileTime(90)).toBe('90')
    expect(tree.startFileTime(4)).toBeUndefined()
    expect(query).toHaveBeenCalledTimes(1)
  })
})

describe('stopTreeWith (a fake kernel: no real process is touched)', () => {
  /** An invented process: its pid, parent pid and creation FILETIME. */
  interface FakeProcess {
    pid: number
    parentPid: number
    created: bigint | undefined
  }

  /** The fake clock's FILETIME, read right after the list: later than every invented process below. */
  const LISTED_AT = 10_000n

  /**
   * A fake kernel over invented processes. `terminate` records the order and, unless `outcomes`
   * names another outcome, stops the process (it leaves the list) when its creation still matches.
   * `stopWith` replaces what `terminate` does for one pid (after recording it).
   */
  function fakeKernel(processes: FakeProcess[], outcomes: Partial<Record<number, TerminateOutcome>> = {}) {
    const alive = new Map(processes.map((process) => [process.pid, process]))
    const terminated: number[] = []
    const stopWith = new Map<number, () => TerminateOutcome>()
    const kernel: TerminateKernel = {
      list: vi.fn((): ProcessListEntry[] => [...alive.values()].map((process) => ({ pid: process.pid, image: 'x', parentPid: process.parentPid }))),
      now: vi.fn(() => LISTED_AT),
      creationOf: vi.fn((pid: number) => alive.get(pid)?.created),
      terminate: vi.fn((pid: number, created: bigint): TerminateOutcome => {
        terminated.push(pid)
        const instead = stopWith.get(pid)
        if (instead !== undefined) return instead()
        const forced = outcomes[pid]
        if (forced !== undefined) return forced
        const process = alive.get(pid)
        if (process === undefined) return 'unopened'
        if (process.created !== created) return 'changed'
        alive.delete(pid)
        return 'stopped'
      }),
    }
    return { kernel, terminated, alive, stopWith }
  }

  // The measured shape (spec §7.1): the wrapper bash.exe, a second bash.exe, the program.
  const SESSION = { pid: 4000, parentPid: 3000, created: 100n }
  const ROOT = { pid: 5000, parentPid: 4000, created: 1_000n }
  const INNER = { pid: 5100, parentPid: 5000, created: 1_100n }
  const PROGRAM = { pid: 5200, parentPid: 5100, created: 1_200n }
  const CONHOST = { pid: 5010, parentPid: 5000, created: 1_050n }
  const OTHER = { pid: 7000, parentPid: 4000, created: 1_500n }
  const isRoot = (created: bigint): boolean => created === ROOT.created

  it('stops the whole tree top-down: every process before any of its children, and nothing else', () => {
    const { kernel, terminated } = fakeKernel([SESSION, ROOT, INNER, PROGRAM, CONHOST, OTHER])
    const result = stopTreeWith(kernel, ROOT.pid, isRoot, new Set())
    expect(result).toEqual({ kind: 'stopped', processes: 4, rootStopped: true, rootCreated: ROOT.created })
    expect(terminated).toEqual([ROOT.pid, INNER.pid, CONHOST.pid, PROGRAM.pid])
    expect(kernel.terminate).toHaveBeenCalledWith(PROGRAM.pid, PROGRAM.created)
    expect(kernel.terminate).toHaveBeenCalledWith(ROOT.pid, ROOT.created)
  })

  it('keeps a child only when it was created after its parent: a reused pid keeps its subtree out', () => {
    // 5100 names the root as its parent but is older: its real parent died, the pid was reused.
    const stale = { pid: 5100, parentPid: 5000, created: 900n }
    const staleChild = { pid: 5200, parentPid: 5100, created: 950n }
    const { kernel, terminated } = fakeKernel([SESSION, ROOT, stale, staleChild])
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toMatchObject({ kind: 'stopped', processes: 1 })
    expect(terminated).toEqual([ROOT.pid])
  })

  it('keeps out a child created after the list was taken: its pid changed hands since', () => {
    // 5200 was on the list as the root's child, exited, and a later process took its pid before its
    // creation time was read: that process is newer than the list, so it cannot be the listed one.
    const { kernel, terminated } = fakeKernel([SESSION, ROOT, { pid: 5200, parentPid: 5000, created: LISTED_AT + 1n }])
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toEqual({ kind: 'stopped', processes: 1, rootStopped: true, rootCreated: ROOT.created })
    expect(terminated).toEqual([ROOT.pid])
  })

  it('reads the clock right after the list, before any creation time', () => {
    const { kernel } = fakeKernel([ROOT, INNER])
    stopTreeWith(kernel, ROOT.pid, isRoot, new Set())
    const listed = vi.mocked(kernel.list).mock.invocationCallOrder[0] ?? 0
    const clock = vi.mocked(kernel.now).mock.invocationCallOrder[0] ?? 0
    const firstCreation = vi.mocked(kernel.creationOf).mock.invocationCallOrder[0] ?? 0
    expect(listed).toBeLessThan(clock)
    expect(clock).toBeLessThan(firstCreation)
  })

  it('keeps out a child created at the same time as its parent', () => {
    const { kernel, terminated } = fakeKernel([ROOT, { pid: 5100, parentPid: 5000, created: ROOT.created }])
    stopTreeWith(kernel, ROOT.pid, isRoot, new Set())
    expect(terminated).toEqual([ROOT.pid])
  })

  it('keeps out a child whose creation time cannot be read, with its subtree', () => {
    const { kernel, terminated } = fakeKernel([ROOT, { ...INNER, created: undefined }, PROGRAM])
    stopTreeWith(kernel, ROOT.pid, isRoot, new Set())
    expect(terminated).toEqual([ROOT.pid])
  })

  it('stops nothing when the root is not listed (changed)', () => {
    const { kernel, terminated } = fakeKernel([SESSION, OTHER])
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toEqual({ kind: 'changed' })
    expect(terminated).toEqual([])
  })

  it('stops nothing when the root pid now has another creation time (changed)', () => {
    const { kernel, terminated } = fakeKernel([{ ...ROOT, created: 2_000n }, { pid: 5100, parentPid: 5000, created: 2_100n }])
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toEqual({ kind: 'changed' })
    expect(terminated).toEqual([])
  })

  it("stops nothing when the root's creation time cannot be read (changed)", () => {
    const { kernel, terminated } = fakeKernel([{ ...ROOT, created: undefined }, INNER])
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toEqual({ kind: 'changed' })
    expect(terminated).toEqual([])
  })

  it('stops nothing when the tree holds a spared pid (this app itself)', () => {
    const { kernel, terminated } = fakeKernel([ROOT, INNER, PROGRAM])
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set([PROGRAM.pid]))).toEqual({ kind: 'spared' })
    expect(terminated).toEqual([])
  })

  it('gives unavailable when the process list fails, before anything is stopped', () => {
    const { kernel, terminated } = fakeKernel([ROOT])
    vi.mocked(kernel.list).mockImplementation(() => {
      throw new Error('snapshot failed')
    })
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toEqual({ kind: 'unavailable' })
    expect(terminated).toEqual([])
  })

  it('skips a process whose creation time changed before its turn, and counts it as gone', () => {
    const { kernel, terminated } = fakeKernel([ROOT, INNER, PROGRAM], { [PROGRAM.pid]: 'changed' })
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toMatchObject({ kind: 'stopped', processes: 3, rootStopped: true })
    expect(terminated).toEqual([ROOT.pid, INNER.pid, PROGRAM.pid])
  })

  it('counts a process that could not be opened as stopped only when a new list no longer has it', () => {
    const { kernel, alive, stopWith } = fakeKernel([ROOT, INNER, PROGRAM], { [INNER.pid]: 'unopened' })
    // PROGRAM exits on its own just before its turn; INNER stays (access denied).
    stopWith.set(PROGRAM.pid, () => {
      alive.delete(PROGRAM.pid)
      return 'unopened'
    })
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toMatchObject({ kind: 'stopped', processes: 2, rootStopped: true })
  })

  it('still stops the descendants when the root could not be stopped', () => {
    const { kernel, terminated } = fakeKernel([ROOT, INNER, PROGRAM], { [ROOT.pid]: 'failed' })
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toMatchObject({ kind: 'stopped', processes: 2, rootStopped: false })
    expect(terminated).toEqual([ROOT.pid, INNER.pid, PROGRAM.pid])
  })

  it('reports a root that could not be stopped', () => {
    const { kernel } = fakeKernel([ROOT, INNER], { [ROOT.pid]: 'failed' })
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toMatchObject({ kind: 'stopped', processes: 1, rootStopped: false })
  })

  it('counts nothing more when the list after a failure cannot be taken', () => {
    const { kernel } = fakeKernel([ROOT, INNER], { [INNER.pid]: 'failed' })
    vi.mocked(kernel.list)
      .mockImplementationOnce(() => [
        { pid: ROOT.pid, image: 'bash', parentPid: ROOT.parentPid },
        { pid: INNER.pid, image: 'bash', parentPid: INNER.parentPid },
      ])
      .mockImplementationOnce(() => {
        throw new Error('snapshot failed')
      })
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toMatchObject({ kind: 'stopped', processes: 1, rootStopped: true })
  })

  it('treats a throwing terminate as a failure and goes on', () => {
    const { kernel, terminated, stopWith } = fakeKernel([ROOT, INNER, PROGRAM])
    stopWith.set(INNER.pid, () => {
      throw new Error('native error')
    })
    expect(stopTreeWith(kernel, ROOT.pid, isRoot, new Set())).toMatchObject({ kind: 'stopped', processes: 2, rootStopped: true })
    expect(terminated).toEqual([ROOT.pid, INNER.pid, PROGRAM.pid])
  })

  it('walks a root that lists itself as its parent only once', () => {
    const { kernel, terminated } = fakeKernel([{ ...ROOT, parentPid: ROOT.pid }, INNER])
    stopTreeWith(kernel, ROOT.pid, isRoot, new Set())
    expect(terminated).toEqual([ROOT.pid, INNER.pid])
  })
})

describe('terminateIfCreated (a fake Kernel32: no real process is touched)', () => {
  const HANDLE = 77
  // An invented creation FILETIME and its two 32-bit halves.
  const CREATED = 134_000_000_012_345_678n
  const LOW = Number(CREATED & 0xffff_ffffn)
  const HIGH = Number(CREATED >> 32n)

  /** A fake kernel: OpenProcess gives `open`, GetProcessTimes fills `created` (or fails), TerminateProcess gives `terminated`. */
  function fakeApi(options: { open?: number; created?: bigint | undefined; terminated?: number } = {}) {
    const created = 'created' in options ? options.created : CREATED
    const api = {
      entrySize: 568,
      CreateToolhelp32Snapshot: vi.fn(() => 0),
      Process32FirstW: vi.fn(() => 0),
      Process32NextW: vi.fn(() => 0),
      OpenProcess: vi.fn<Kernel32['OpenProcess']>(() => options.open ?? HANDLE),
      GetProcessTimes: vi.fn((_process: number, creation: FileTime) => {
        if (created === undefined) return 0
        creation.dwLowDateTime = Number(created & 0xffff_ffffn)
        creation.dwHighDateTime = Number(created >> 32n)
        return 1
      }),
      TerminateProcess: vi.fn<Kernel32['TerminateProcess']>(() => options.terminated ?? 1),
      CloseHandle: vi.fn(() => 1),
    } satisfies Kernel32
    return api
  }

  it('stops a process whose creation time is still the recorded one, with exit code 1, through one handle', () => {
    const api = fakeApi()
    expect(fileTimeToDecimal(LOW, HIGH)).toBe(CREATED.toString())
    expect(terminateIfCreated(api, 5000, CREATED)).toBe('stopped')
    // PROCESS_TERMINATE (0x1) | PROCESS_QUERY_LIMITED_INFORMATION (0x1000), not inherited, the pid.
    expect(api.OpenProcess.mock.calls).toEqual([[0x1001, 0, 5000]])
    expect(api.GetProcessTimes.mock.calls[0]?.[0]).toBe(HANDLE)
    expect(api.TerminateProcess.mock.calls).toEqual([[HANDLE, 1]])
    expect(api.CloseHandle.mock.calls).toEqual([[HANDLE]])
  })

  it('never stops a process whose creation time differs (a reused pid): changed', () => {
    const api = fakeApi({ created: CREATED + 1n })
    expect(terminateIfCreated(api, 5000, CREATED)).toBe('changed')
    expect(api.TerminateProcess).not.toHaveBeenCalled()
    expect(api.CloseHandle.mock.calls).toEqual([[HANDLE]])
  })

  it('never stops a process whose creation time cannot be read: failed', () => {
    const api = fakeApi({ created: undefined })
    expect(terminateIfCreated(api, 5000, CREATED)).toBe('failed')
    expect(api.TerminateProcess).not.toHaveBeenCalled()
    expect(api.CloseHandle.mock.calls).toEqual([[HANDLE]])
  })

  it('gives unopened when the process cannot be opened, and closes nothing', () => {
    const api = fakeApi({ open: 0 })
    expect(terminateIfCreated(api, 5000, CREATED)).toBe('unopened')
    expect(api.GetProcessTimes).not.toHaveBeenCalled()
    expect(api.TerminateProcess).not.toHaveBeenCalled()
    expect(api.CloseHandle).not.toHaveBeenCalled()
  })

  it('gives failed when TerminateProcess fails, and closes the handle once', () => {
    const api = fakeApi({ terminated: 0 })
    expect(terminateIfCreated(api, 5000, CREATED)).toBe('failed')
    expect(api.TerminateProcess).toHaveBeenCalledTimes(1)
    expect(api.CloseHandle.mock.calls).toEqual([[HANDLE]])
  })
})

describe('native process probe (live)', () => {
  it.skipIf(!onWindows)('loads the kernel32 bindings', () => {
    expect(createNativeProcessProbe()).toBeDefined()
  })

  it.skipIf(!onWindows)('lists the current process with its exe name', () => {
    const snapshot = takeNativeSnapshot()
    expect(snapshot).toBeDefined()
    expect(snapshot?.size).toBeGreaterThan(10)
    expect(snapshot?.imageName(process.pid)).toBe(path.basename(process.execPath, '.exe'))
  })

  it.skipIf(!onWindows)('links the current process to its parent in the process tree', () => {
    const tree = takeProcessTree()
    expect(tree).toBeDefined()
    expect(tree?.parentOf(process.pid)).toBe(process.ppid)
  })

  it.skipIf(!onWindows)('reads the creation time of the current process', () => {
    const start = takeNativeSnapshot()?.startFileTime(process.pid)
    expect(start).toMatch(/^\d+$/)
    // FILETIME: 100 ns units since 1601-01-01.
    const startMs = Number(BigInt(start ?? '0') / 10_000n) - 11_644_473_600_000
    const expectedMs = Date.now() - process.uptime() * 1000
    expect(Math.abs(startMs - expectedMs)).toBeLessThan(5000)
  })

  it.skipIf(!onWindows)('answers through the probe API after a refresh', async () => {
    const probe = createNativeProcessProbe()
    const start = takeNativeSnapshot()?.startFileTime(process.pid)
    await probe?.refresh()
    expect(probe?.isAlive(process.pid)).toBe(true)
    expect(probe?.isAlive(process.pid, start)).toBe(true)
    expect(probe?.isAlive(process.pid, 'not-a-filetime')).toBe(false)
    expect(probe?.isAlive(999_999_998)).toBe(false)
    expect(probe?.imageName(process.pid)).toMatch(/\S/)
  })
})
