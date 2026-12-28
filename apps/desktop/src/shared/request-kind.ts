import type { DecisionKind } from '@claudeswitcher/core'

/** The part of a request that tells whether it asks for a choice. */
export interface ChoiceRequest {
  kind: DecisionKind
  /** A `link` the user has opened from the app (`markOpenedLinks`): only its "done" is left. */
  linkOpened?: boolean | undefined
}

/**
 * True for a request that asks for more than a yes or a no: a question to answer, a plan to review,
 * an MCP server's form to fill in, or its link still to open; once opened, a link needs only its "done". The list's
 * waiting dot (`renderer/session-marker.ts`) and the tray icon (`main/tray-state.ts`) show these in
 * their own colour. An exhaustive switch over core's `DecisionKind`, so a new kind must be
 * classified here.
 */
export function asksForChoice(request: ChoiceRequest): boolean {
  switch (request.kind) {
    case 'question':
    case 'plan':
    case 'form':
      return true
    case 'link':
      return request.linkOpened !== true
    case 'tool':
    case 'edit':
      return false
  }
}

/** The requests, those whose link the user has opened (`opened`, by request id) marked `linkOpened`. */
export function markOpenedLinks<D extends { id: string }>(
  decisions: readonly D[],
  opened: { has: (id: string) => boolean },
): (D & { linkOpened?: boolean })[] {
  return decisions.map((decision) => (opened.has(decision.id) ? { ...decision, linkOpened: true } : decision))
}
