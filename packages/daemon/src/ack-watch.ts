import type { BrokerClock } from './decision-broker.js'

/**
 * How long after the app's decision Claude Code has to show that it went on before the decision
 * counts as not acknowledged (the `unacknowledged` diagnostic). A bound, not a measurement: the
 * issue that asked for the counter named it.
 */
export const ACK_TIMEOUT_MS = 10_000

export interface AckWatchOptions {
  clock: BrokerClock
  /**
   * Whether the session's registry `status` changed after `since` (`SessionStore.statusUpdatedAt`).
   * Asked when the time is up: a tool allowed in the app may run longer than `ACK_TIMEOUT_MS`, and
   * no hook comes until it ends, but the registry shows the session busy again once the prompt is
   * gone.
   */
  statusChangedSince: (sessionId: string, since: number) => boolean
  /** A decision nothing acknowledged within `ACK_TIMEOUT_MS`. */
  report: (sessionId: string, toolName: string, allowed: boolean) => void
}

export interface AckWatch {
  /** The app decided a request of the session (in the app or by auto-accept), `allowed` or not: the wait starts. */
  decided: (sessionId: string, toolName: string, allowed: boolean) => void
  /**
   * Claude Code went on with the session: a hook of it arrived that only comes after the prompt
   * was answered (`PreToolUse`, `PermissionRequest`, `PostToolUse`, `Stop`, `SubagentStop`,
   * `SessionEnd`). Every wait of the session ends.
   */
  acknowledged: (sessionId: string) => void
  /** Ends every wait without a report (the daemon stops). */
  stop: () => void
}

interface Wait {
  toolName: string
  at: number
  timer: unknown
}

/**
 * Watches the app's decisions for a sign that Claude Code got them. Per session, since the hooks
 * that follow a decision carry the session, not the request: a sign of the session acknowledges every
 * decision of it that waits. Not the `Notification`: its `permission_prompt` comes about 6 s after the
 * request even when the app decided it by then (`session-store.ts` `LATE_PROMPT_WINDOW_MS`).
 */
export function createAckWatch(options: AckWatchOptions): AckWatch {
  const { clock } = options
  const waits = new Map<string, Wait[]>()

  return {
    decided(sessionId, toolName, allowed) {
      const at = clock.now()
      const wait: Wait = { toolName, at, timer: undefined }
      wait.timer = clock.setTimeout(() => {
        const list = waits.get(sessionId)
        if (list === undefined) return
        const rest = list.filter((entry) => entry !== wait)
        if (rest.length > 0) waits.set(sessionId, rest)
        else waits.delete(sessionId)
        if (!options.statusChangedSince(sessionId, at)) options.report(sessionId, toolName, allowed)
      }, ACK_TIMEOUT_MS)
      waits.set(sessionId, [...(waits.get(sessionId) ?? []), wait])
    },
    acknowledged(sessionId) {
      const list = waits.get(sessionId)
      if (list === undefined) return
      for (const wait of list) clock.clearTimeout(wait.timer)
      waits.delete(sessionId)
    },
    stop() {
      for (const list of waits.values()) for (const wait of list) clock.clearTimeout(wait.timer)
      waits.clear()
    },
  }
}
