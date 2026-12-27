import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { USAGE_COMMAND_ARGS, planUsageOfCommand, usageProblemOfCommand, type PlanUsage } from '@claudeswitcher/core'

/**
 * The shortest time after a report before the usage counts as stale; with longer polls it is two
 * polls (`UsagePoll.staleAfterMs`), so one failed run does not grey the value. A bound, not a measurement.
 */
const USAGE_STALE_MIN_MS = 10 * 60_000
/** The longest a run may take before it is ended. It took 3.5 to 5 s (measured 2026-12-27). A bound, not a measurement. */
const USAGE_TIMEOUT_MS = 30_000
/**
 * How long after its end a run's pid still counts as ours. A scan that listed the registry while the
 * run was alive filters it only later. A bound, not a measurement; short, since Windows reuses pids.
 */
const OWN_PID_LINGER_MS = 10_000

/** One run of the usage command. */
export interface UsageRun {
  /** The process id; `undefined` when it did not start. */
  pid: number | undefined
  /** The standard output; rejects when the run failed, timed out or was ended. */
  output: Promise<string>
}

/** Starts the usage command, or gives `undefined` when Claude Code's program is not found. `signal` ends the run. */
export type RunUsageCommand = (signal: AbortSignal) => UsageRun | undefined

/** `claude.exe` where Claude Code's native installer puts it, else the first one on the PATH. */
export function findClaude(
  home: string = os.homedir(),
  searchPath: string = process.env['PATH'] ?? '',
  exists: (file: string) => boolean = existsSync,
): string | undefined {
  const folders = [path.join(home, '.local', 'bin'), ...searchPath.split(path.delimiter).filter((folder) => path.isAbsolute(folder))]
  return folders.map((folder) => path.join(folder, 'claude.exe')).find((file) => exists(file))
}

/** `RunUsageCommand` with the installed Claude Code (`findClaude`), in the temp folder, without a window. */
export const runUsageCommand: RunUsageCommand = (signal) => {
  const file = findClaude()
  if (file === undefined) return undefined
  let pid: number | undefined
  const output = new Promise<string>((resolve, reject) => {
    const child = execFile(
      file,
      [...USAGE_COMMAND_ARGS],
      { cwd: os.tmpdir(), encoding: 'utf8', windowsHide: true, timeout: USAGE_TIMEOUT_MS, signal },
      (error, stdout) => {
        if (error === null) resolve(stdout)
        // Not `error.message`: it repeats the command and carries the whole standard error.
        else reject(new Error(`the run failed (${String(error.code ?? error.signal ?? error.name)})`))
      },
    )
    pid = child.pid
    // Claude Code waits 3 s for a standard input that stays open.
    child.stdin?.end()
  })
  return { pid, output }
}

export interface UsagePoll {
  /**
   * Starts a run when one is due: none is running, at least one session is live, and neither the
   * held usage (`heldAt`, its `reportedAt`) nor the last try is younger than the period. The
   * daemon calls it after every scan, so the poll needs no timer of its own.
   */
  tick(now: number, liveSessions: number, heldAt: number | undefined): void
  /** Changes the period, in ms; 0 turns the poll off. A running run goes on, its answer still counts. */
  setEvery(ms: number): void
  /** How long a report counts as fresh with the current period (`HeldPlanUsage.staleAfterMs`). */
  staleAfterMs(): number
  /** Whether the registry file of this pid is a run of ours (`OWN_PID_LINGER_MS`), not a session of the user. */
  isOwnPid(pid: number): boolean
  /** Ends a running run; no run starts from then on. */
  stop(): void
}

/**
 * Asks Claude Code for the plan usage every `everyMs` (0: never) and hands every readable answer to `onUsage`.
 * A run that fails, or whose text is not readable, changes nothing: the held usage grows old and the
 * overlay greys it. Logged only when the outcome changes, so an offline evening is one line.
 */
export function createUsagePoll(run: RunUsageCommand, onUsage: (usage: PlanUsage) => void, everyMs: number): UsagePoll {
  let every = everyMs
  let current: AbortController | undefined
  let stopped = false
  let lastTryAt: number | undefined
  let own: { pid: number; endedAt: number | undefined } | undefined
  let lastOutcome: string | undefined

  function outcome(text: string, failed: boolean): void {
    if (text === lastOutcome) return
    lastOutcome = text
    if (failed) console.warn(`[usage] ${text}`)
    else console.log(`[usage] ${text}`)
  }

  async function ask(): Promise<void> {
    const controller = new AbortController()
    current = controller
    try {
      const started = run(controller.signal)
      if (started === undefined) {
        outcome('claude.exe was not found; the plan usage comes only from terminal sessions', true)
        return
      }
      if (started.pid !== undefined) own = { pid: started.pid, endedAt: undefined }
      const stdout = await started.output
      if (stopped) return
      const usage = planUsageOfCommand(stdout, Date.now())
      if (usage === undefined) {
        outcome(`the answer of claude /usage was not readable: ${usageProblemOfCommand(stdout)}`, true)
        return
      }
      outcome('the plan usage was read with claude /usage', false)
      onUsage(usage)
    } catch (error) {
      if (!stopped) outcome(`claude /usage: ${error instanceof Error ? error.message : String(error)}`, true)
    } finally {
      if (own !== undefined) own.endedAt ??= Date.now()
      current = undefined
    }
  }

  const young = (at: number | undefined, now: number): boolean => at !== undefined && now - at < every

  return {
    tick(now, liveSessions, heldAt) {
      if (every <= 0 || stopped || current !== undefined || liveSessions === 0) return
      if (young(lastTryAt, now) || young(heldAt, now)) return
      lastTryAt = now
      void ask()
    },
    setEvery(ms) {
      every = ms
    },
    staleAfterMs: () => Math.max(USAGE_STALE_MIN_MS, 2 * every),
    isOwnPid: (pid) => own?.pid === pid && (own.endedAt === undefined || Date.now() - own.endedAt < OWN_PID_LINGER_MS),
    stop() {
      stopped = true
      current?.abort()
    },
  }
}
