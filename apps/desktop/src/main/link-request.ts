import { isElicitation, openableLink, type UserDecision } from '@claudeswitcher/core'
import type { DaemonState } from '@claudeswitcher/daemon'
import type { HostDecideResult } from '../shared/decision-refusal.js'
import { t } from '../shared/i18n.js'
import type { DecideOutcome } from '../shared/overlay-channels.js'

/**
 * The main side of an MCP server's link (the kind `link`, core `elicitation.ts`): opening it in the
 * browser, and handing it, or a server's form, over to Claude Code's own card when the user jumps to the session.
 */

export interface OpenLinkDeps {
  /** The daemon's state mirror (`DaemonClient.state`), read synchronously. */
  state: () => DaemonState
  /** Opens the address in the user's browser (`shell.openExternal`). */
  open: (url: string) => Promise<void>
  /** Told the request's id once its link is open: the tray shows it as a yes/no from then on. */
  opened: (requestId: string) => void
  /** Hides the overlay without giving the focus back: the browser has it. */
  hide: () => void
}

/**
 * The IPC handler of `OVERLAY_CHANNELS.openLink`, for main's `handleFrom` (which checks the sender
 * first). The link comes from the held request, never from the renderer, and `openableLink` checks
 * it once more right before it opens. The overlay hides only after a successful open: a refusal shows
 * in its panel.
 */
export function openLinkHandler(deps: OpenLinkDeps): (requestId: unknown) => Promise<DecideOutcome> {
  return async (requestId) => {
    const request = deps.state().decisions.find((decision) => decision.id === requestId)
    if (request === undefined) return { ok: false, reason: t('refusal.request-closed') }
    const link = openableLink(request.link?.url)
    if (link === undefined) return { ok: false, reason: t('decision.linkRefused') }
    try {
      await deps.open(link.url)
    } catch (error) {
      // Without the address: it can carry a one-time token.
      console.error(`[link] could not open a link of ${link.host}`, error instanceof Error ? error.name : 'unknown error')
      return { ok: false, reason: t('decision.linkOpenFailed') }
    }
    deps.opened(request.id)
    deps.hide()
    return { ok: true }
  }
}

/**
 * Hands every held `link` and `form` request of the session over, so Claude Code shows its own card there: while
 * the app holds one, the session shows nothing (measured, design doc). Not awaited by the jump; a
 * refusal (the request is gone) needs nothing.
 */
export function handOverElicitations(
  state: DaemonState,
  sessionId: string,
  decide: (requestId: string, decision: UserDecision) => Promise<HostDecideResult>,
): void {
  for (const request of state.decisions) {
    if (request.sessionId !== sessionId || !isElicitation(request.kind)) continue
    decide(request.id, { type: 'hand-over' }).catch((error: unknown) => {
      console.error('[link] could not hand a request over', error)
    })
  }
}
