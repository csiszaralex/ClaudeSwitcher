import type { ProbeKind } from '../daemon-host/protocol.js'
import type { DaemonConnection } from '../shared/daemon-connection.js'
import { t } from '../shared/i18n.js'
import type { HookInstallState } from './claude-integration.js'
import { closedTotal, type DiagCounts } from './diagnostics.js'

/**
 * How often the tray tick reads `settings.json` again for the integration line (`index.ts`): the
 * file can change outside the app (an edit by hand, another tool). Reading only, and a bound, not a
 * measurement.
 */
export const INTEGRATION_RECHECK_MS = 60_000

/** What the status submenu shows; `index.ts` gathers it on every tray tick. */
export interface StatusInput {
  connection: DaemonConnection
  /** The daemon host's process id while it runs. */
  pid: number | undefined
  /** The restarts of a lost host so far (`DaemonClient.restarts`). */
  restarts: number
  probe: ProbeKind
  /** The integration in `settings.json` (`readHookInstallState`); `undefined` until the first read ended. */
  integration: HookInstallState | undefined
  lastHookAt: number | undefined
  lastScanAt: number | undefined
  /** The Claude Code versions seen since the app started (`Diagnostics.versions`). */
  versions: readonly string[]
  /** The counters since the app started (`Diagnostics.totals`). */
  counts: DiagCounts
  now: number
}

/**
 * An age in whole minutes or hours, under a minute as one text: the line then changes about once
 * a minute, so the tray rebuilds its menu that seldom (`tray.ts` `setStatus` rebuilds only on a
 * change), and what the line is for, a scan or a hook that stopped long ago, still shows.
 */
export function ageText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  if (minutes < 1) return t('tray.status.ago.now')
  if (minutes < 60) return t('tray.status.ago.minutes', { count: minutes })
  return t('tray.status.ago.hours', { count: Math.floor(minutes / 60) })
}

function daemonLine({ connection, pid, restarts }: StatusInput): string {
  switch (connection) {
    case 'up':
      return t('tray.status.daemonUp', { pid: String(pid ?? '?'), restarts })
    case 'down':
      return t('tray.status.daemonDown', { restarts })
    case 'stopped':
      return t('tray.status.daemonStopped', { count: restarts })
  }
}

function integrationLine(state: HookInstallState | undefined): string {
  if (state === undefined) return t('tray.status.integrationPending')
  switch (state.kind) {
    case 'current':
      return t('tray.status.integrationCurrent')
    case 'stale':
      // The token first: with the wrong token every hook is refused, whatever else is missing.
      return state.tokenMismatch ? t('tray.status.integrationToken') : t('tray.status.integrationStale')
    case 'not-installed':
      return t('tray.status.integrationMissing')
    case 'unknown':
      return t('tray.status.integrationUnknown')
  }
}

/**
 * The status submenu's lines, read only: the daemon host (running with its pid, down with a
 * restart to follow, or stopped for good, and the restarts so far), the process probe, the
 * integration, the age of the last hook and of the last scan, the Claude Code versions seen, and the
 * counters since the start (`main/diagnostics.ts`).
 */
export function statusLines(input: StatusInput): string[] {
  const { now, counts } = input
  return [
    daemonLine(input),
    input.probe === 'native' ? t('tray.status.probeNative') : t('tray.status.probePowerShell'),
    integrationLine(input.integration),
    input.lastHookAt === undefined ? t('tray.status.noHook') : t('tray.status.lastHook', { ago: ageText(now - input.lastHookAt) }),
    input.lastScanAt === undefined ? t('tray.status.noScan') : t('tray.status.lastScan', { ago: ageText(now - input.lastScanAt) }),
    input.versions.length === 0 ? t('tray.status.noVersion') : t('tray.status.versions', { versions: input.versions.join(', ') }),
    t('tray.status.counters', {
      dropped: counts.dropped,
      unknown: counts.unknownTypes,
      versions: counts.newVersions,
      unacked: counts.unacknowledged,
      closed: closedTotal(counts),
      released: counts.closed.released,
    }),
  ]
}
