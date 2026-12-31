import type { SessionStatus } from '@claudeswitcher/core'
import { PERMISSION_RELEASE_AFTER_MS } from '@claudeswitcher/core/browser'
import { capitalized } from '../shared/text-case.js'
import { t } from '../shared/i18n.js'
import type { ChoiceRequest } from '../shared/request-kind.js'
import { sessionHost, type SessionHost } from '../shared/request-source.js'
import type { LinkedSession } from '../shared/prompt-links.js'
import { finishState, turnFailed, waitsOn, type SeenFinishes } from '../shared/session-finished.js'
import { sessionState } from '../shared/session-state.js'
import { sessionUsageLimit } from './usage-limit.js'

/**
 * The states of the mark at the start of the row; the CSS class `tone-…` gives its color. `waiting`
 * is a yes/no request (or a Notification wait), `choice` one that asks for more (`sessionState`). `done` is a finish the user has not seen yet,
 * `seen` one they have (`finishState`): the same ✓ in another color. `limit` is a session whose turn
 * ended at the account's usage limit (`sessionUsageLimit`). `failed` is an unseen finish an API error
 * ended (`turnFailed`), `failed-seen` the same once seen. `waits-on` is a session whose turn
 * ended while sessions it prompted still work on its message (`waitsOn`).
 */
export type MarkerTone =
  | 'waiting'
  | 'choice'
  | 'released'
  | 'working'
  | 'waits-on'
  | 'done'
  | 'seen'
  | 'failed'
  | 'failed-seen'
  | 'limit'
  | 'idle'

export interface StatusMarker {
  tone: MarkerTone
  glyph: string
  /** A tooltip: the color and the glyph do not explain themselves. */
  title: string
}

// The shape differs too, not just the color: it stays readable for a color-blind eye.
const GLYPHS: Readonly<Record<MarkerTone, string>> = {
  waiting: '●',
  choice: '◉',
  released: '◆',
  working: '◐',
  'waits-on': '◌',
  done: '✓',
  // The same ✓: whether the finish was seen is told by the color and the tooltip, not the shape.
  seen: '✓',
  failed: '⚠',
  'failed-seen': '⚠',
  limit: '◷',
  idle: '○',
}

/**
 * The marker of a tone with its tooltip (`marker.<tone>`), in the active language. The released
 * marker's tooltip depends on Remote Control, so `releasedMarker` builds it. The `waits-on` row's
 * text names the sessions it waits on (`format.ts` `waitsOnText`), the `limit` row's which limit and
 * until when (`usageLimitRowText`).
 */
function marker(tone: Exclude<MarkerTone, 'released'>): StatusMarker {
  return { tone, glyph: GLYPHS[tone], title: t(`marker.${tone}`) }
}

/** One line of the key help's marker legend. */
export type MarkerLegendLine = Pick<StatusMarker, 'tone' | 'glyph'> & { text: string }

/** Every marker with what it means, in the order the list groups the rows (`rows.ts`), for the key help. */
export function markerLegend(): MarkerLegendLine[] {
  const tones = ['waiting', 'choice', 'released', 'failed', 'done', 'limit', 'working', 'waits-on', 'seen', 'failed-seen', 'idle'] as const
  return tones.map((tone) => ({ tone, glyph: GLYPHS[tone], text: tone === 'released' ? t('marker.releasedLegend') : t(`marker.${tone}`) }))
}

/**
 * Where a released request can be decided. The one place the tooltip's and the decision panel's
 * text come from: the session's own host (`sessionHost`), and the phone only with Remote Control
 * (`hasRemoteControl`).
 */
export function releasedMessage(remoteControl: boolean, host: SessionHost): string {
  const where = capitalized(host.inside)
  return remoteControl ? t('marker.releasedWherePhone', { where }) : t('marker.releasedWhere', { where })
}

/**
 * The decision panel's text for an unreadable request: why the app cannot allow it, then the way out
 * at the session's own host (`sessionHost`).
 */
export function unreadableMessage(host: SessionHost): string {
  return t('decision.unreadable', { where: host.inside })
}

/** The decision panel's text for a request only the session's own prompt can allow (`PendingDecisionView.promptOnly`). */
export function promptOnlyMessage(host: SessionHost): string {
  return t('decision.promptOnly', { where: host.inside })
}

/**
 * The notice of a session that waits for a decision the app holds no request for (`rows.ts`
 * `waitsOutsideApp`): only the session's own prompt can decide it. With `untakenTool`
 * (`SessionView.untakenTool`) the user did decide it here, and the notice says so.
 */
export function outsideAppMessage(host: SessionHost, untakenTool?: string): string {
  if (untakenTool !== undefined) return t('marker.untaken', { where: capitalized(host.inside), tool: untakenTool })
  return t('marker.outsideApp', { where: capitalized(host.inside) })
}

/** The released mark on a wait only the session's own prompt can end, though the app let go of nothing. */
function ownPromptMarker(title: string): StatusMarker {
  return { tone: 'released', glyph: GLYPHS.released, title }
}

function releasedMarker(remoteControl: boolean, host: SessionHost): StatusMarker {
  return {
    tone: 'released',
    glyph: GLYPHS.released,
    title: t('marker.released', { seconds: PERMISSION_RELEASE_AFTER_MS / 1000, where: releasedMessage(remoteControl, host) }),
  }
}

/**
 * The session's status marker. `decisions` are the session's OWN pending decisions, `seen` the
 * finishes the user has seen (`useSeenFinishes`).
 *
 * Order: first the steps the tray icon shows too (`sessionState`, their one home): a request the
 * app can still decide (`decidableHere`) is the strongest sign, in the choice color if one of them asks
 * for more than a yes or a no; if only the session's own prompt can decide, that is a state of its own; then the Notification wait, running, and waiting on the
 * sessions it prompted (`waitsOn`; `sessions` are all the live sessions).
 * Then come the usage limit (`sessionUsageLimit`: a turn the limit
 * ended has a `stoppedAt` too, from the `StopFailure` hook, and the limit says more than the ✓), and
 * "just finished" (`finishState`, the rule the tray's done mark follows too): green while unseen,
 * blue once seen, or the ⚠ in its place when an API error ended the turn (`turnFailed`).
 */
export function statusMarker(
  view: {
    sessionId: string
    status: SessionStatus
    waitingFor?: string | undefined
    untakenTool?: string | undefined
    stoppedAt?: number | undefined
    bridgeSessionId?: unknown
    entrypoint?: string | undefined
    messagingSocketPath?: string | undefined
    activity?: { usageLimit?: unknown; apiError?: unknown } | undefined
  },
  decisions: readonly (ChoiceRequest & { released: boolean; promptOnly?: boolean | undefined })[],
  seen: SeenFinishes,
  sessions: readonly LinkedSession[],
): StatusMarker {
  switch (sessionState(view.status, decisions, waitsOn(view, sessions).length > 0, view.waitingFor, view.untakenTool)) {
    case 'choice':
      return marker('choice')
    case 'yes-no':
      return marker('waiting')
    case 'released': {
      const host = sessionHost(view.entrypoint)
      if (decisions.length === 0) return ownPromptMarker(outsideAppMessage(host, view.untakenTool))
      if (decisions.some((decision) => !decision.released)) return ownPromptMarker(promptOnlyMessage(host))
      return releasedMarker(hasRemoteControl(view), host)
    }
    case 'working':
      return marker('working')
    case 'waits-on':
      return marker('waits-on')
    case 'rest':
      break
  }
  if (sessionUsageLimit(view) !== undefined) return marker('limit')
  switch (finishState(view, seen, sessions)) {
    case 'unseen':
      return marker(turnFailed(view) ? 'failed' : 'done')
    case 'seen':
      return marker(turnFailed(view) ? 'failed-seen' : 'seen')
    case 'none':
      return marker('idle')
  }
}

/**
 * Whether the session has a Remote Control connection (reachable from a phone too). The registry
 * record's `bridgeSessionId` tells; at runtime it can be anything, hence `unknown`.
 */
export function hasRemoteControl(view: { bridgeSessionId?: unknown }): boolean {
  return typeof view.bridgeSessionId === 'string' && view.bridgeSessionId.trim() !== ''
}
