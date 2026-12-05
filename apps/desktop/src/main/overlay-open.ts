import { projectFolder } from '@claudeswitcher/core'
import type { DaemonState } from '@claudeswitcher/daemon'
import type { SetupTab } from '../shared/setup-channels.js'

/**
 * The main side of the overlay's two ways into the setup window (`OVERLAY_CHANNELS.openSettings`:
 * Ctrl+,; `OVERLAY_CHANNELS.openRules`: R on a row and the decision panel's "Szabályok…"; design
 * docs/superpowers/specs/2026-12-03-rules-design.md §2.8). Both call the setup window's `open`
 * (`setup-window.ts`) as the tray's settings item does, with `showAll: true`.
 */

/** At most this many characters in the session id (a UUID is 36). */
export const MAX_OPEN_RULES_ID_LENGTH = 200

/** What the handlers need of the setup window. */
interface SetupOpener {
  open(request: { showAll: boolean; tab: SetupTab; folder?: string }): void
}

export interface OverlayOpenDeps {
  /** The daemon's state mirror (`DaemonClient.state`), read synchronously. */
  state: () => DaemonState
  setup: SetupOpener
  /** Whether the app is quitting (`quit-sequence.ts` `isQuitting`): no window is opened then, as for the tray. */
  isQuitting: () => boolean
}

/** The IPC argument of `openRules`, read strictly: a non-empty string of at most `MAX_OPEN_RULES_ID_LENGTH`; anything else is `undefined`. */
export function readSessionId(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw === '' || raw.length > MAX_OPEN_RULES_ID_LENGTH) return undefined
  return raw
}

/** The handler of `openSettings`, for main's `handleFrom` (which checks the sender first). */
export function openSettingsHandler(deps: OverlayOpenDeps): () => void {
  return () => {
    if (!deps.isQuitting()) deps.setup.open({ showAll: true, tab: 'settings' })
  }
}

/**
 * The handler of `openRules`, for main's `handleFrom`. A malformed argument does nothing. Otherwise
 * the rules tab opens on the folder of the session with that id: its registry `cwd` from the
 * daemon's mirror in its display form (core `projectFolder`), which `rules-service.ts` accepts
 * because it is a listed session's `cwd`. A session the mirror does not list, or a `cwd` without a
 * project, opens the tab without a folder (`RulesTab` then keeps the project it shows, or else takes the first one the picker lists). The renderer
 * never sends a path.
 */
export function openRulesHandler(deps: OverlayOpenDeps): (raw: unknown) => void {
  return (raw) => {
    const sessionId = readSessionId(raw)
    if (sessionId === undefined || deps.isQuitting()) return
    const session = deps.state().sessions.find((candidate) => candidate.sessionId === sessionId)
    const folder = session === undefined ? undefined : projectFolder(session.cwd)
    deps.setup.open(folder === undefined ? { showAll: true, tab: 'rules' } : { showAll: true, tab: 'rules', folder })
  }
}
